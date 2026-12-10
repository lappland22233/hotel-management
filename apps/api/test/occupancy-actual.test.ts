import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import {
  createClient,
  login,
  nextIdempotencyKey,
  prepareEnv,
  removeEnvDir,
  startServer,
} from './support.ts'
import type { Client } from './support.ts'

interface ErrorBody {
  code: string
  message: string
}

interface AdminRoomType {
  id: string
  name: string
}

interface Room {
  id: string
  roomNumber: string
  roomTypeId: string
  floor: string
  enabled: boolean
  maintenance: boolean
}

interface PublicRoomType {
  id: string
  available?: boolean
}

interface Reservation {
  id: string
  status: string
}

/**
 * 「先维修、后下单仍会超卖」的回归。
 *
 * 历史缺陷：可售查询（`isRoomTypeAvailable`）与 `POST /admin/reservations` 仍按
 * **计划离店日**统计占用。于是「A 逾期未退（`checked_in`，计划离店日已过）+ B 置维修」
 * 的房型在当天门户显示 `available: true`，后台也能创建当天预订，随后两间房都住不进人。
 *
 * 修复后占用改按**实际窗口**：`reserved` 用计划区间；`checked_in` 在退房前持续占用，
 * 计划离店日已到/已过时延到「门店今天 + 1」。查询、下单与维修校验共用同一口径。
 *
 * 每段用例自建房型与房间（名称/房号带时间戳），互不影响。
 */
describe('占用按实际状态统计（逾期未退占住今天）', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let manager: Client
  let anonymous: Client
  let day: (offset: number) => string

  const stamp = `${Date.now()}`
  let roomNumberCounter = 2000

  async function createRoomType(name: string): Promise<AdminRoomType> {
    const created = await manager.request<AdminRoomType>('POST', '/admin/room-types', {
      body: {
        name: `${name}-${stamp}`,
        bedType: '1 张 1.8 米大床',
        capacity: 2,
        nightlyRateCents: 52_000,
        currency: 'CNY',
        enabled: true,
      },
    })
    assert.equal(created.status, 201, `创建房型失败：${JSON.stringify(created.body)}`)
    return created.body
  }

  async function createRoom(roomTypeId: string): Promise<Room> {
    roomNumberCounter += 1
    const created = await manager.request<Room>('POST', '/admin/rooms', {
      body: {
        roomNumber: `${roomNumberCounter}`,
        roomTypeId,
        floor: '9',
        enabled: true,
      },
    })
    assert.equal(created.status, 201, `创建房间失败：${JSON.stringify(created.body)}`)
    return created.body
  }

  async function reserve(
    roomTypeId: string,
    checkinOffset: number,
    checkoutOffset: number,
  ): Promise<Reservation> {
    const response = await manager.request<Reservation>('POST', '/admin/reservations', {
      body: {
        roomTypeId,
        checkinDate: day(checkinOffset),
        checkoutDate: day(checkoutOffset),
        guestCount: 1,
        contactName: '占用口径住客',
        contactPhone: '13900000021',
      },
      idempotencyKey: nextIdempotencyKey('occupancy'),
    })
    assert.equal(response.status, 201, `创建预订失败：${JSON.stringify(response.body)}`)
    return response.body
  }

  async function checkIn(reservationId: string, roomId: string): Promise<void> {
    const response = await manager.request<Reservation>(
      'POST',
      `/admin/reservations/${reservationId}/check-in`,
      { body: { roomId }, idempotencyKey: nextIdempotencyKey('occupancy-checkin') },
    )
    assert.equal(response.status, 200, `办理入住失败：${JSON.stringify(response.body)}`)
    assert.equal(response.body.status, 'checked_in')
  }

  async function checkOut(reservationId: string): Promise<void> {
    const response = await manager.request<Reservation>(
      'POST',
      `/admin/reservations/${reservationId}/check-out`,
      { idempotencyKey: nextIdempotencyKey('occupancy-checkout') },
    )
    assert.equal(response.status, 200, `办理退房失败：${JSON.stringify(response.body)}`)
    assert.equal(response.body.status, 'checked_out')
  }

  function setMaintenance(
    roomId: string,
    value: boolean,
  ): Promise<{ status: number; body: Room & Partial<ErrorBody> }> {
    return manager.request<Room & Partial<ErrorBody>>('PATCH', `/admin/rooms/${roomId}`, {
      body: { maintenance: value },
    })
  }

  /** 门户列表里某房型的 available（恒定带日期查询）。 */
  async function publicAvailable(
    roomTypeId: string,
    checkinOffset: number,
    checkoutOffset: number,
  ): Promise<boolean | undefined> {
    const response = await anonymous.request<{ items: PublicRoomType[] }>(
      'GET',
      '/public/room-types',
      {
        query: `checkinDate=${day(checkinOffset)}&checkoutDate=${day(checkoutOffset)}&pageSize=100`,
      },
    )
    assert.equal(response.status, 200, JSON.stringify(response.body))
    return response.body.items.find((item) => item.id === roomTypeId)?.available
  }

  async function publicDetailAvailable(
    roomTypeId: string,
    checkinOffset: number,
    checkoutOffset: number,
  ): Promise<boolean | undefined> {
    const response = await anonymous.request<PublicRoomType>(
      'GET',
      `/public/room-types/${roomTypeId}`,
      { query: `checkinDate=${day(checkinOffset)}&checkoutDate=${day(checkoutOffset)}` },
    )
    assert.equal(response.status, 200, JSON.stringify(response.body))
    return response.body.available
  }

  /** 后台下单：成功 201，库存不足 409 INVENTORY_CONFLICT。 */
  function book(
    roomTypeId: string,
    checkinOffset: number,
    checkoutOffset: number,
  ): Promise<{ status: number; body: Reservation & Partial<ErrorBody> }> {
    return manager.request<Reservation & Partial<ErrorBody>>('POST', '/admin/reservations', {
      body: {
        roomTypeId,
        checkinDate: day(checkinOffset),
        checkoutDate: day(checkoutOffset),
        guestCount: 1,
        contactName: '占用口径下单',
        contactPhone: '13900000022',
      },
      idempotencyKey: nextIdempotencyKey('occupancy-book'),
    })
  }

  /**
   * 造一条「逾期未退」的在住记录：计划离店日早于今天，客人还没退房。
   * 先建预订（过去区间）再办入住，与真实业务路径一致。
   */
  async function checkInOverdue(roomTypeId: string, roomId: string): Promise<Reservation> {
    const overdue = await reserve(roomTypeId, -3, -1)
    await checkIn(overdue.id, roomId)
    return overdue
  }

  before(async () => {
    dir = prepareEnv()
    const [{ createApp }, { runMigrations }, { seedDemoData }, dates] = await Promise.all([
      import('../src/app.ts'),
      import('../src/db/migrate.ts'),
      import('../src/db/seed.ts'),
      import('../src/lib/date.ts'),
    ])
    runMigrations()
    seedDemoData()
    const server = await startServer(createApp())
    close = server.close
    baseUrl = server.baseUrl
    const today = dates.todayInHotelTimeZone()
    day = (offset: number) => dates.addDays(today, offset)

    manager = createClient(baseUrl)
    assert.equal((await login(manager, 'manager', 'Manager@2026')).status, 200)
    anonymous = createClient(baseUrl)
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('2 间房：A 逾期在住 + B 维修 → 列表与详情 available 为 false，下单 409', async () => {
    const roomType = await createRoomType('逾期超卖房型')
    const roomA = await createRoom(roomType.id)
    const roomB = await createRoom(roomType.id)

    await checkInOverdue(roomType.id, roomA.id)
    // B 置维修时供给仍有 1 间（A），需求只有 A 自己的逾期占用，所以允许
    const maintained = await setMaintenance(roomB.id, true)
    assert.equal(maintained.status, 200, '此时还没有当天的客人，减掉 B 不冲突')

    // 复现点：A 逾期未退仍占着今晚，B 在维修 → 当天没有可售量
    assert.equal(
      await publicAvailable(roomType.id, 0, 1),
      false,
      '逾期在住仍占住今晚，门户不能显示可售',
    )
    assert.equal(await publicDetailAvailable(roomType.id, 0, 1), false, '详情同口径')

    const blocked = await book(roomType.id, 0, 1)
    assert.equal(blocked.status, 409, `当天下单必须被拒：${JSON.stringify(blocked.body)}`)
    assert.equal(blocked.body.code, 'INVENTORY_CONFLICT')
  })

  test('A 退房后恢复可售：available 为 true 且能下单', async () => {
    const roomType = await createRoomType('退房恢复房型')
    const roomA = await createRoom(roomType.id)
    const roomB = await createRoom(roomType.id)

    const overdue = await checkInOverdue(roomType.id, roomA.id)
    assert.equal((await setMaintenance(roomB.id, true)).status, 200)
    assert.equal(await publicAvailable(roomType.id, 0, 1), false)

    await checkOut(overdue.id)
    assert.equal(await publicAvailable(roomType.id, 0, 1), true, '客人退房后今晚空出一间')
    assert.equal(await publicDetailAvailable(roomType.id, 0, 1), true)

    const bookable = await book(roomType.id, 0, 1)
    assert.equal(bookable.status, 201, JSON.stringify(bookable.body))
    assert.equal(bookable.body.status, 'reserved')
  })

  test('逾期在住 + 3 间房、仅 1 间维修 → 仍可售且可下单（供给够）', async () => {
    const roomType = await createRoomType('逾期三间房型')
    const roomA = await createRoom(roomType.id)
    await createRoom(roomType.id)
    const roomC = await createRoom(roomType.id)

    await checkInOverdue(roomType.id, roomA.id)
    const maintained = await setMaintenance(roomC.id, true)
    assert.equal(maintained.status, 200, JSON.stringify(maintained.body))

    // 供给 2（A 以外还有一间）、需求 1（A 的逾期占用）→ 当天仍可售
    assert.equal(await publicAvailable(roomType.id, 0, 1), true)
    const bookable = await book(roomType.id, 0, 1)
    assert.equal(bookable.status, 201, JSON.stringify(bookable.body))
  })

  test('逾期只占用今天：查询明天 available 为 true', async () => {
    const roomType = await createRoomType('逾期明日可售房型')
    const roomA = await createRoom(roomType.id)
    const roomB = await createRoom(roomType.id)

    await checkInOverdue(roomType.id, roomA.id)
    assert.equal((await setMaintenance(roomB.id, true)).status, 200)

    assert.equal(await publicAvailable(roomType.id, 0, 1), false, '今晚被逾期占用')
    assert.equal(await publicAvailable(roomType.id, 1, 2), true, '明天不再被逾期记录占用')
    assert.equal(await publicDetailAvailable(roomType.id, 1, 2), true)

    const tomorrow = await book(roomType.id, 1, 2)
    assert.equal(tomorrow.status, 201, JSON.stringify(tomorrow.body))
  })

  test('reserved 仍按计划日期：逾期延长规则不适用于未入住记录', async () => {
    const roomType = await createRoomType('计划日期房型')
    await createRoom(roomType.id)

    // 一条计划离店日已过的 `reserved`（客人一直没来）：它只占计划区间，不占今天
    await reserve(roomType.id, -5, -3)

    assert.equal(await publicAvailable(roomType.id, -5, -4), false, '计划区间当晚仍算占用')
    assert.equal(await publicAvailable(roomType.id, 0, 1), true, '过期的 reserved 不额外占用今天')
    const bookable = await book(roomType.id, 0, 1)
    assert.equal(bookable.status, 201, JSON.stringify(bookable.body))
  })

  test('房间列表与直接改房间不回归：维修状态照旧、确认清洁仍可用', async () => {
    const roomType = await createRoomType('房间接口回归房型')
    const roomA = await createRoom(roomType.id)
    const roomB = await createRoom(roomType.id)

    await checkInOverdue(roomType.id, roomA.id)
    assert.equal((await setMaintenance(roomB.id, true)).status, 200)

    // 列表仍按真实字段返回（GET /admin/rooms 是房间读取入口，契约无 /admin/rooms/:id）
    const rooms = await manager.request<{ items: Room[] }>('GET', '/admin/rooms', {
      query: 'pageSize=100',
    })
    assert.equal(rooms.status, 200)
    const keptB = rooms.body.items.find((item) => item.id === roomB.id)
    assert.equal(keptB?.maintenance, true)
    assert.equal(keptB?.enabled, true)
    const keptA = rooms.body.items.find((item) => item.id === roomA.id)
    assert.equal(keptA?.enabled, true, '在住房间仍在库存里（房间本身可用）')

    // 直接操作房间：重复置维修是幂等的，确认清洁不受库存口径影响
    const again = await setMaintenance(roomB.id, true)
    assert.equal(again.status, 200, JSON.stringify(again.body))
    const cleaned = await manager.request<Room>('POST', `/admin/rooms/${roomA.id}/mark-clean`)
    assert.equal(cleaned.status, 200, JSON.stringify(cleaned.body))
    assert.equal(cleaned.body.id, roomA.id)
  })
})
