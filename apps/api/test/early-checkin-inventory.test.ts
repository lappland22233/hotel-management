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
  cleaningStatus: 'clean' | 'needs_cleaning'
}

interface Reservation {
  id: string
  status: string
  roomId: string | null
  checkinDate: string
  checkoutDate: string
  checkedInDate: string | null
}

/**
 * 「提前入住把当天已售出的库存占掉」的回归。
 *
 * 历史缺陷：`checkIn` 只用计划日期校验。房型只有 1 间房、当天与次日各有一笔
 * `reserved` 时，把**次日**的客人提前安排入住会返回 200 —— 当天的客人还没分房，
 * 房间维度查不到占用；但它实际上新增了「今天」这一晚的占用，库存却没跟着扣，
 * 随后当天客人办理入住才 409，两笔订单必然有一笔无房。
 *
 * 修复后入住按**实际占用窗口** `[min(计划入住, 今天), max(计划离店, 今天+1))` 校验：
 * 房型维度逐晚比较「本次入住 1 间 + 其他活跃预订覆盖该晚的数量」与
 * 「可入住房间数（enabled && !maintenance）」，任一晚需求 > 供给即 409
 * `ROOM_UNAVAILABLE`；房间维度用双方的实际占用窗口判断重叠。
 *
 * 每段用例自建房型与房间（名称/房号带时间戳），互不影响库存。
 */
describe('提前入住按实际占用窗口径校验库存', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let manager: Client
  let day: (offset: number) => string

  const stamp = `${Date.now()}`
  let roomNumberCounter = 9000

  async function createRoomType(name: string): Promise<AdminRoomType> {
    const created = await manager.request<AdminRoomType>('POST', '/admin/room-types', {
      body: {
        name: `${name}-${stamp}`,
        bedType: '1 张 1.8 米大床',
        capacity: 2,
        nightlyRateCents: 46_000,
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
        floor: '8',
        enabled: true,
      },
    })
    assert.equal(created.status, 201, `创建房间失败：${JSON.stringify(created.body)}`)
    return created.body
  }

  /** 按「今天 + offset」建预订（成功 201）。 */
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
        contactName: '提前入住库存住客',
        contactPhone: '13900000041',
      },
      idempotencyKey: nextIdempotencyKey('early-inv-create'),
    })
    assert.equal(response.status, 201, `创建预订失败：${JSON.stringify(response.body)}`)
    return response.body
  }

  function requestCheckIn(
    reservationId: string,
    roomId: string,
  ): Promise<{ status: number; body: Reservation & Partial<ErrorBody> }> {
    return manager.request<Reservation & Partial<ErrorBody>>(
      'POST',
      `/admin/reservations/${reservationId}/check-in`,
      { body: { roomId }, idempotencyKey: nextIdempotencyKey('early-inv-checkin') },
    )
  }

  async function checkIn(reservationId: string, roomId: string): Promise<Reservation> {
    const response = await requestCheckIn(reservationId, roomId)
    assert.equal(response.status, 200, `办理入住失败：${JSON.stringify(response.body)}`)
    assert.equal(response.body.status, 'checked_in')
    return response.body
  }

  async function loadReservation(id: string): Promise<Reservation> {
    const response = await manager.request<Reservation>('GET', `/admin/reservations/${id}`)
    assert.equal(response.status, 200, JSON.stringify(response.body))
    return response.body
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
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('1 间房：当天已售出时，次日客人提前入住 409；当天客人随后仍可入住', async () => {
    const roomType = await createRoomType('提前入住拦截房型')
    const roomA = await createRoom(roomType.id)

    // 当天的客人（尚未分房）与次日的客人各一笔
    const todayGuest = await reserve(roomType.id, 0, 1)
    const tomorrowGuest = await reserve(roomType.id, 1, 2)

    const blocked = await requestCheckIn(tomorrowGuest.id, roomA.id)
    assert.equal(
      blocked.status,
      409,
      `当天最后一间房已售出，提前入住必须被拒：${JSON.stringify(blocked.body)}`,
    )
    assert.equal(blocked.body.code, 'ROOM_UNAVAILABLE')
    assert.match(
      String(blocked.body.message),
      /提前入住会占用当天已售出的库存/,
      '文案要说明提前入住新增了今天这一晚的占用',
    )

    // 当天客人（计划入住日就是今天）不受影响
    const checkedIn = await checkIn(todayGuest.id, roomA.id)
    assert.equal(checkedIn.status, 'checked_in')
    assert.equal(checkedIn.roomId, roomA.id)
    assert.equal(checkedIn.checkedInDate, day(0), '实际入住日期按门店时区记录')
  })

  test('2 间房同场景：提前入住放行，当天客人仍可入住（供给够）', async () => {
    const roomType = await createRoomType('提前入住放行房型')
    const roomA = await createRoom(roomType.id)
    const roomB = await createRoom(roomType.id)

    const todayGuest = await reserve(roomType.id, 0, 1)
    const tomorrowGuest = await reserve(roomType.id, 1, 2)

    // 供给 2、需求 2（本次入住 + 当天那笔）→ 允许
    const early = await checkIn(tomorrowGuest.id, roomA.id)
    assert.equal(early.checkedInDate, day(0))

    const sameDay = await checkIn(todayGuest.id, roomB.id)
    assert.equal(sameDay.status, 'checked_in')
    assert.equal(sameDay.roomId, roomB.id)
  })

  test('提前入住被拒后数据库无变化：两笔仍 reserved、房间无绑定', async () => {
    const roomType = await createRoomType('提前入住回滚房型')
    const roomA = await createRoom(roomType.id)

    const todayGuest = await reserve(roomType.id, 0, 1)
    const tomorrowGuest = await reserve(roomType.id, 1, 2)

    const blocked = await requestCheckIn(tomorrowGuest.id, roomA.id)
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body))

    const { getDb } = await import('../src/db/index.ts')
    const rows = getDb()
      .prepare(
        `SELECT id, status, room_id, checked_in_at, checked_in_by, checked_in_date
           FROM reservations WHERE id IN (?, ?) ORDER BY id`,
      )
      .all(todayGuest.id, tomorrowGuest.id) as unknown as Array<{
      id: string
      status: string
      room_id: string | null
      checked_in_at: string | null
      checked_in_by: string | null
      checked_in_date: string | null
    }>
    assert.equal(rows.length, 2)
    for (const row of rows) {
      assert.equal(row.status, 'reserved', '被拒的入住不能落库')
      assert.equal(row.room_id, null, '房间不得被绑定')
      assert.equal(row.checked_in_at, null)
      assert.equal(row.checked_in_by, null)
      assert.equal(row.checked_in_date, null)
    }

    // 接口读回来的状态同样没变
    assert.equal((await loadReservation(tomorrowGuest.id)).status, 'reserved')
    assert.equal((await loadReservation(tomorrowGuest.id)).roomId, null)
    assert.equal((await loadReservation(tomorrowGuest.id)).checkedInDate, null)
  })

  test('同房间已有在住客人时提前入住 409（既有在住校验不回归）', async () => {
    const roomType = await createRoomType('同房间在住房型')
    const roomA = await createRoom(roomType.id)
    await createRoom(roomType.id)

    // 第一位客人今天入住并占住 roomA
    const first = await reserve(roomType.id, 0, 1)
    await checkIn(first.id, roomA.id)

    // 第二位客人计划明天入住（库存够），但被安排到同一间房 → 前一位还没退房
    const second = await reserve(roomType.id, 1, 2)
    const blocked = await requestCheckIn(second.id, roomA.id)
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body))
    assert.equal(blocked.body.code, 'ROOM_UNAVAILABLE')
    assert.match(String(blocked.body.message), /未退房/)
  })

  test('正常当天入住不受影响：库存够则 200，并写入 checkedInDate', async () => {
    const roomType = await createRoomType('正常当天入住房型')
    const roomA = await createRoom(roomType.id)

    const guest = await reserve(roomType.id, 0, 2)
    const checkedIn = await checkIn(guest.id, roomA.id)

    assert.equal(checkedIn.status, 'checked_in')
    assert.equal(checkedIn.checkedInDate, day(0))
    assert.equal(checkedIn.checkinDate, day(0), '计划入住日不变')
    assert.equal(checkedIn.roomId, roomA.id)

    const stored = await loadReservation(guest.id)
    assert.equal(stored.checkedInDate, day(0), '详情回读实际入住日期')
  })
})
