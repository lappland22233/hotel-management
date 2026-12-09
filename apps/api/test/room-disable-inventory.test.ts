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
  enabled: boolean
  maintenance: boolean
}

interface Reservation {
  id: string
  status: string
}

interface Result<T> {
  status: number
  /** 成功时是资源本体，失败时是错误体。 */
  body: T & Partial<ErrorBody>
}

/**
 * 停用 / 维修房间时对「已售库存」的保护必须**逐晚按需**校验。
 *
 * 历史缺陷（旧口径只比较「剩余可售房量」与「未分房 reserved 总数」）：
 * (a) 忽略同晚已分房的占用：房间 A 已入住、房间 B 有待入住预订时，把 B 置维修仍会成功，
 *     A 那晚以外的客人（B 的预订）无房；
 * (b) 不区分日期：两笔日期完全不重叠的预订被当成同时占用，导致合法请求被误拒。
 *
 * 修复后：取该房型所有活跃预订（`reserved` / `checked_in`）的 `[min(checkin), max(checkout))`，
 * 逐晚比较「重叠预订数（含已分房）」与「变更后可用房量」，任一晚不足即 409 并指出日期。
 *
 * 每个用例自建房型与房间（名称/房号带时间戳），日期用互不重叠的远期窗口。
 */
describe('停用/维修房间的逐晚库存校验', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let manager: Client
  let day: (offset: number) => string

  const stamp = `${Date.now()}`
  let roomNumberCounter = 1000

  async function createRoomType(name: string): Promise<AdminRoomType> {
    const created = await manager.request<AdminRoomType>('POST', '/admin/room-types', {
      body: {
        name: `${name}-${stamp}`,
        bedType: '1 张 1.8 米大床',
        capacity: 2,
        nightlyRateCents: 50_000,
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
        contactName: '库存校验住客',
        contactPhone: '13900000011',
      },
      idempotencyKey: nextIdempotencyKey('room-disable'),
    })
    assert.equal(response.status, 201, `创建预订失败：${JSON.stringify(response.body)}`)
    return response.body
  }

  async function checkIn(reservationId: string, roomId: string): Promise<void> {
    const response = await manager.request<Reservation>(
      'POST',
      `/admin/reservations/${reservationId}/check-in`,
      { body: { roomId }, idempotencyKey: nextIdempotencyKey('room-disable-checkin') },
    )
    assert.equal(response.status, 200, `办理入住失败：${JSON.stringify(response.body)}`)
    assert.equal(response.body.status, 'checked_in')
  }

  function patchRoom(roomId: string, body: Record<string, unknown>): Promise<Result<Room>> {
    return manager.request<Room>('PATCH', `/admin/rooms/${roomId}`, { body })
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

  test('同晚「A 已入住 + B 有待入住预订」：把 B 置维修返回 409，并指出具体日期', async () => {
    const roomType = await createRoomType('入住冲突房型')
    const roomA = await createRoom(roomType.id)
    const roomB = await createRoom(roomType.id)

    const stay = await reserve(roomType.id, 400, 402)
    await checkIn(stay.id, roomA.id)
    await reserve(roomType.id, 400, 402)

    const blocked = await patchRoom(roomB.id, { maintenance: true })
    assert.equal(blocked.status, 409, '已入住的当晚仍占着一间房，置维修会让待入住的客人无房')
    assert.equal(blocked.body.code, 'INVALID_STATE')
    assert.match(blocked.body.message ?? '', new RegExp(day(400)), 'message 要指出具体日期')
    assert.match(blocked.body.message ?? '', /库存|入住/)

    // 同样的场景，停用也必须被拦
    const disabledAttempt = await patchRoom(roomB.id, { enabled: false })
    assert.equal(disabledAttempt.status, 409)
    assert.equal(disabledAttempt.body.code, 'INVALID_STATE')
    assert.match(disabledAttempt.body.message ?? '', new RegExp(day(400)))
  })

  test('已分房的占用计入需求但不重复算供给：3 间房时停用多余的一间返回 200', async () => {
    const roomType = await createRoomType('三间房型')
    const roomA = await createRoom(roomType.id)
    const roomB = await createRoom(roomType.id)
    const roomC = await createRoom(roomType.id)

    const stay = await reserve(roomType.id, 404, 406)
    await checkIn(stay.id, roomA.id)
    await reserve(roomType.id, 404, 406)

    // 变更后仍可用 A、B 两间：需求 2（A 上的入住 + 1 条未分房），供给 2
    const disabled = await patchRoom(roomC.id, { enabled: false })
    assert.equal(disabled.status, 200, JSON.stringify(disabled.body))
    assert.equal(disabled.body.enabled, false)

    const stillThere = await patchRoom(roomB.id, { maintenance: true })
    assert.equal(stillThere.status, 409, '再减一间后只剩 A，仍有 2 条需求')
    assert.equal(stillThere.body.code, 'INVALID_STATE')
  })

  test('两笔日期不重叠的预订 + 2 间房：停用其中一间返回 200（旧口径会误拒）', async () => {
    const roomType = await createRoomType('不重叠房型')
    const roomX = await createRoom(roomType.id)
    const roomY = await createRoom(roomType.id)

    const first = await reserve(roomType.id, 410, 411)
    await checkIn(first.id, roomX.id)
    await reserve(roomType.id, 415, 416)

    const disabled = await patchRoom(roomY.id, { enabled: false })
    assert.equal(disabled.status, 200, `日期不重叠时供给 1 仍够：${JSON.stringify(disabled.body)}`)
    assert.equal(disabled.body.enabled, false)
  })

  test('两笔不重叠的未分房预订 + 2 间房：置维修返回 200（全局计数会算成 2 > 1）', async () => {
    const roomType = await createRoomType('不重叠未分房房型')
    await createRoom(roomType.id)
    const roomY = await createRoom(roomType.id)

    await reserve(roomType.id, 420, 421)
    await reserve(roomType.id, 425, 426)

    const maintained = await patchRoom(roomY.id, { maintenance: true })
    assert.equal(maintained.status, 200, JSON.stringify(maintained.body))
    assert.equal(maintained.body.maintenance, true)
  })

  test('仅 1 间可用房 + 1 条未分房预订：停用唯一房间 409，有 2 间时 200', async () => {
    const singleType = await createRoomType('单间房型')
    const onlyRoom = await createRoom(singleType.id)
    await reserve(singleType.id, 430, 432)

    const blocked = await patchRoom(onlyRoom.id, { enabled: false })
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.code, 'INVALID_STATE')
    assert.match(blocked.body.message ?? '', new RegExp(day(430)))

    const pairType = await createRoomType('双间房型')
    const firstRoom = await createRoom(pairType.id)
    const secondRoom = await createRoom(pairType.id)
    await reserve(pairType.id, 430, 432)

    const allowed = await patchRoom(secondRoom.id, { enabled: false })
    assert.equal(allowed.status, 200, '剩余 1 间仍能安置那 1 条未分房预订')
    assert.equal(allowed.body.enabled, false)

    const blockedSecond = await patchRoom(firstRoom.id, { enabled: false })
    assert.equal(blockedSecond.status, 409, '最后一间可用房不能停用')
  })

  test('停用有绑定房间的活跃预订的房间 409（回归）', async () => {
    const roomType = await createRoomType('已绑定房型')
    const roomA = await createRoom(roomType.id)
    await createRoom(roomType.id)

    const stay = await reserve(roomType.id, 435, 437)
    await checkIn(stay.id, roomA.id)

    const blocked = await patchRoom(roomA.id, { enabled: false })
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.code, 'INVALID_STATE')
    assert.match(blocked.body.message ?? '', /预订|入住/)

    const maintained = await patchRoom(roomA.id, { maintenance: true })
    assert.equal(maintained.status, 409)
    assert.equal(maintained.body.code, 'INVALID_STATE')
  })

  test('enabled=false 与 maintenance=true 行为一致：同场景都因库存不足 409，房间状态不变', async () => {
    const roomType = await createRoomType('口径一致房型')
    const roomA = await createRoom(roomType.id)
    const roomB = await createRoom(roomType.id)

    const stay = await reserve(roomType.id, 440, 442)
    await checkIn(stay.id, roomA.id)
    await reserve(roomType.id, 440, 442)

    const byMaintenance = await patchRoom(roomB.id, { maintenance: true })
    const byEnabled = await patchRoom(roomB.id, { enabled: false })

    assert.equal(byMaintenance.status, byEnabled.status, '两种退出库存的方式必须同样判断')
    assert.equal(byMaintenance.status, 409)
    assert.equal(byMaintenance.body.code, byEnabled.body.code)
    assert.equal(byMaintenance.body.code, 'INVALID_STATE')
    assert.equal(byMaintenance.body.message, byEnabled.body.message, '两种口径的文案一致')

    const rooms = await manager.request<{ items: Room[] }>('GET', '/admin/rooms', {
      query: 'pageSize=100',
    })
    assert.equal(rooms.status, 200)
    const kept = rooms.body.items.find((item) => item.id === roomB.id)
    assert.equal(kept?.enabled, true, '被拒绝的变更不能落库')
    assert.equal(kept?.maintenance, false)
  })
})
