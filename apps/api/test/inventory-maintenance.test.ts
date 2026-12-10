import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { createClient, login, nextIdempotencyKey, prepareEnv, removeEnvDir, startServer } from './support.ts'
import type { Client } from './support.ts'

interface PageBody<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

interface ErrorBody {
  code: string
  message: string
}

interface AdminRoomType {
  id: string
  name: string
  capacity: number
  enabled: boolean
}

interface Room {
  id: string
  roomNumber: string
  roomTypeId: string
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
 * 可售库存必须等于「真的能住进去的房量」。
 *
 * 覆盖两个口径问题：
 * 1. 维修中的房间不贡献库存：唯一房间维修时门户 available 为 false，下单 409 INVENTORY_CONFLICT；
 * 2. 停用/置维修不能吃掉已售库存：剩余可用房量少于「未分房的 reserved 预订数」时 409 INVALID_STATE。
 *
 * 用例自建房型与房间（名称/房号带时间戳），不依赖演示数据的房间数。
 */
describe('可售库存与房间维修/停用', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let manager: Client
  let anonymous: Client
  let day: (offset: number) => string

  const stamp = `${Date.now()}`
  let roomNumberCounter = 900

  async function listAll<T>(path: string, query = 'pageSize=100'): Promise<PageBody<T>> {
    const response = await manager.request<PageBody<T>>('GET', path, { query })
    assert.equal(response.status, 200, `${path} 查询失败`)
    return response.body
  }

  async function createRoomType(name: string): Promise<AdminRoomType> {
    const created = await manager.request<AdminRoomType>('POST', '/admin/room-types', {
      body: {
        name,
        bedType: '1 张 1.8 米大床',
        capacity: 2,
        nightlyRateCents: 45_000,
        currency: 'CNY',
        enabled: true,
      },
    })
    assert.equal(created.status, 201, '房型创建应成功')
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
    assert.equal(created.status, 201, '房间创建应成功')
    return created.body
  }

  /** 创建预订：成功时 body 为预订，失败时为错误体，交由用例断言状态码。 */
  async function createReservation(
    roomTypeId: string,
    contactName: string,
  ): Promise<{ status: number; body: Reservation & Partial<ErrorBody> }> {
    return manager.request<Reservation & Partial<ErrorBody>>('POST', '/admin/reservations', {
      body: {
        roomTypeId,
        checkinDate: day(120),
        checkoutDate: day(122),
        guestCount: 2,
        contactName,
        contactPhone: '13900000000',
      },
      idempotencyKey: nextIdempotencyKey('inventory-create'),
    })
  }

  /** 门户列表里某房型的 available；不带日期时该字段缺省，这里恒定带日期查询。 */
  async function publicAvailable(roomTypeId: string): Promise<boolean | undefined> {
    const response = await anonymous.request<PageBody<PublicRoomType>>('GET', '/public/room-types', {
      query: `checkinDate=${day(120)}&checkoutDate=${day(122)}&pageSize=100`,
    })
    assert.equal(response.status, 200)
    return response.body.items.find((item) => item.id === roomTypeId)?.available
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

  test('唯一房间的房型初始为可售：门户 available 为 true', async () => {
    const roomType = await createRoomType(`唯一房型-${stamp}`)
    await createRoom(roomType.id)
    assert.equal(await publicAvailable(roomType.id), true)
  })

  test('唯一房间置维修后门户 available 为 false，创建预订返回 409 INVENTORY_CONFLICT', async () => {
    const roomType = await createRoomType(`维修房型-${stamp}`)
    const room = await createRoom(roomType.id)
    assert.equal(await publicAvailable(roomType.id), true)

    const maintained = await manager.request<Room>('PATCH', `/admin/rooms/${room.id}`, {
      body: { maintenance: true },
    })
    assert.equal(maintained.status, 200)
    assert.equal(maintained.body.maintenance, true)

    // 列表与详情都按「可实际入住的房量」给 available
    assert.equal(await publicAvailable(roomType.id), false)
    const detail = await anonymous.request<PublicRoomType>(
      'GET',
      `/public/room-types/${roomType.id}`,
      { query: `checkinDate=${day(120)}&checkoutDate=${day(122)}` },
    )
    assert.equal(detail.status, 200)
    assert.equal(detail.body.available, false)

    const booking = await createReservation(roomType.id, '维修期住客')
    assert.equal(booking.status, 409)
    assert.equal(booking.body.code, 'INVENTORY_CONFLICT')
  })

  test('维修房间不计库存：下单直接 409，结束维修后恢复可售并可再次下单', async () => {
    const roomType = await createRoomType(`维修恢复房型-${stamp}`)
    const room = await createRoom(roomType.id)

    await manager.request<Room>('PATCH', `/admin/rooms/${room.id}`, {
      body: { maintenance: true },
    })

    const blocked = await manager.request<ErrorBody>('POST', '/admin/reservations', {
      body: {
        roomTypeId: roomType.id,
        checkinDate: day(120),
        checkoutDate: day(122),
        guestCount: 2,
        contactName: '维修期住客',
        contactPhone: '13900000000',
      },
      idempotencyKey: nextIdempotencyKey('maintenance-blocked'),
    })
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.code, 'INVENTORY_CONFLICT')

    const restored = await manager.request<Room>('PATCH', `/admin/rooms/${room.id}`, {
      body: { maintenance: false },
    })
    assert.equal(restored.status, 200)
    assert.equal(await publicAvailable(roomType.id), true)

    const welcome = await createReservation(roomType.id, '维修结束住客')
    assert.equal(welcome.status, 201)
    assert.equal(welcome.body.status, 'reserved')
  })

  test('存在未分房预订时，停用有第二间可用房的房间返回 200', async () => {
    const roomType = await createRoomType(`停用房型A-${stamp}`)
    const firstRoom = await createRoom(roomType.id)
    const secondRoom = await createRoom(roomType.id)

    const reserved = await createReservation(roomType.id, '未分房住客')
    assert.equal(reserved.status, 201)
    assert.equal(reserved.body.status, 'reserved')

    const disabled = await manager.request<Room>('PATCH', `/admin/rooms/${secondRoom.id}`, {
      body: { enabled: false },
    })
    assert.equal(disabled.status, 200)
    assert.equal(disabled.body.enabled, false)

    // 剩余 1 间可用房，仍能安置那 1 条未分房预订
    const rooms = await listAll<Room>('/admin/rooms')
    assert.equal(rooms.items.find((item) => item.id === firstRoom.id)?.enabled, true)
  })

  test('停用该房型最后一间可用房返回 409 INVALID_STATE，房间保持启用', async () => {
    const roomType = await createRoomType(`停用房型B-${stamp}`)
    const firstRoom = await createRoom(roomType.id)
    const secondRoom = await createRoom(roomType.id)

    const reserved = await createReservation(roomType.id, '未分房住客')
    assert.equal(reserved.status, 201)
    assert.equal(reserved.body.status, 'reserved')

    assert.equal(
      (await manager.request<Room>('PATCH', `/admin/rooms/${secondRoom.id}`, {
        body: { enabled: false },
      })).status,
      200,
    )

    const blocked = await manager.request<ErrorBody>('PATCH', `/admin/rooms/${firstRoom.id}`, {
      body: { enabled: false },
    })
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.code, 'INVALID_STATE')
    assert.match(blocked.body.message, /库存|入住/)

    const rooms = await listAll<Room>('/admin/rooms')
    assert.equal(rooms.items.find((item) => item.id === firstRoom.id)?.enabled, true)
  })

  test('存在未分房预订时，置维修有第二间可用房的房间返回 200', async () => {
    const roomType = await createRoomType(`维修房型A-${stamp}`)
    const firstRoom = await createRoom(roomType.id)
    const secondRoom = await createRoom(roomType.id)

    const reserved = await createReservation(roomType.id, '未分房住客')
    assert.equal(reserved.status, 201)
    assert.equal(reserved.body.status, 'reserved')

    const maintained = await manager.request<Room>('PATCH', `/admin/rooms/${secondRoom.id}`, {
      body: { maintenance: true },
    })
    assert.equal(maintained.status, 200)
    assert.equal(maintained.body.maintenance, true)

    const rooms = await listAll<Room>('/admin/rooms')
    assert.equal(rooms.items.find((item) => item.id === firstRoom.id)?.maintenance, false)
  })

  test('置维修该房型最后一间可用房返回 409 INVALID_STATE，房间保持非维修', async () => {
    const roomType = await createRoomType(`维修房型B-${stamp}`)
    const firstRoom = await createRoom(roomType.id)
    const secondRoom = await createRoom(roomType.id)

    const reserved = await createReservation(roomType.id, '未分房住客')
    assert.equal(reserved.status, 201)
    assert.equal(reserved.body.status, 'reserved')

    assert.equal(
      (await manager.request<Room>('PATCH', `/admin/rooms/${secondRoom.id}`, {
        body: { maintenance: true },
      })).status,
      200,
    )

    const blocked = await manager.request<ErrorBody>('PATCH', `/admin/rooms/${firstRoom.id}`, {
      body: { maintenance: true },
    })
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.code, 'INVALID_STATE')

    const rooms = await listAll<Room>('/admin/rooms')
    assert.equal(rooms.items.find((item) => item.id === firstRoom.id)?.maintenance, false)
  })
})
