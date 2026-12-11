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

interface Hotel {
  id: string
  name: string
  currency: string
  enabled: boolean
}

interface RoomType {
  id: string
  name: string
}

interface Room {
  id: string
  roomNumber: string
  roomTypeId: string
  enabled: boolean
}

interface Reservation {
  id: string
  status: string
  roomId: string | null
}

interface Result<T> {
  status: number
  /** 成功时是资源本体，失败时是错误体。 */
  body: T & Partial<ErrorBody>
}

/**
 * 停止门店必须能走完「结清在途订单」的生命周期。
 *
 * 历史缺陷：停用门店只是一次 `enabled` 写入，门店里压着 `reserved` / `checked_in` 的订单
 * 之后既不能入住也不能结清（所有写接口都因门店停用返回 404），订单永久卡死。
 *
 * 修复后的口径（见 API.md「数据范围与酒店参数」）：
 * - 门店还有 `reserved` / `checked_in` 时 `PATCH /admin/hotels/:id { enabled: false }`
 *   返回 409 `INVALID_STATE`，message 为「该门店仍有未完成的预订或入住，请先结清后再停用」；
 * - `POST /admin/reservations/:id/cancel` 与 `POST /admin/reservations/:id/check-out`
 *   不校验门店启用，已停用门店的在途订单仍能结清（幂等作用域仍按门店）；
 * - `POST /admin/reservations/:id/check-in` 仍要求门店启用（不能开始新的入住）。
 *
 * 每个用例自建门店（名称带时间戳），互不干扰；「门店已被停用」的场景直接改库构造，
 * 绕过 PATCH 的前置校验来模拟历史遗留数据。
 */
describe('停用门店的在途订单生命周期', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let ops: Client
  let addDays: (date: string, days: number) => string
  let today = ''

  const stamp = `${Date.now()}`
  let counter = 3000

  function day(offset: number): string {
    return addDays(today, offset)
  }

  async function createHotel(label: string): Promise<Hotel> {
    const created = await ops.request<Hotel>('POST', '/admin/hotels', {
      body: {
        name: `${label}-${stamp}`,
        address: '',
        timeZone: 'Asia/Shanghai',
        currency: 'CNY',
        enabled: true,
      },
    })
    assert.equal(created.status, 201, `创建门店失败：${JSON.stringify(created.body)}`)
    return created.body
  }

  async function createRoomType(hotelId: string, label: string): Promise<RoomType> {
    const created = await ops.request<RoomType>('POST', '/admin/room-types', {
      body: {
        name: `${label}-${stamp}`,
        bedType: '1 张 1.8 米大床',
        capacity: 2,
        nightlyRateCents: 50_000,
        currency: 'CNY',
        enabled: true,
        hotelId,
      },
    })
    assert.equal(created.status, 201, `创建房型失败：${JSON.stringify(created.body)}`)
    return created.body
  }

  async function createRoom(hotelId: string, roomTypeId: string): Promise<Room> {
    counter += 1
    const created = await ops.request<Room>('POST', '/admin/rooms', {
      body: {
        roomNumber: `${counter}`,
        roomTypeId,
        floor: '9',
        enabled: true,
        hotelId,
      },
    })
    assert.equal(created.status, 201, `创建房间失败：${JSON.stringify(created.body)}`)
    return created.body
  }

  async function reserve(
    hotelId: string,
    roomTypeId: string,
    checkinOffset: number,
    checkoutOffset: number,
  ): Promise<Reservation> {
    const response = await ops.request<Reservation>('POST', '/admin/reservations', {
      body: {
        roomTypeId,
        checkinDate: day(checkinOffset),
        checkoutDate: day(checkoutOffset),
        guestCount: 1,
        contactName: '门店生命周期住客',
        contactPhone: '13900000022',
        hotelId,
      },
      idempotencyKey: nextIdempotencyKey('hotel-disable-reserve'),
    })
    assert.equal(response.status, 201, `创建预订失败：${JSON.stringify(response.body)}`)
    return response.body
  }

  async function checkIn(hotelId: string, reservationId: string, roomId: string): Promise<Result<Reservation>> {
    return ops.request<Reservation>('POST', `/admin/reservations/${reservationId}/check-in`, {
      body: { roomId, hotelId },
      idempotencyKey: nextIdempotencyKey('hotel-disable-checkin'),
    })
  }

  async function checkOut(hotelId: string, reservationId: string): Promise<Result<Reservation>> {
    return ops.request<Reservation>('POST', `/admin/reservations/${reservationId}/check-out`, {
      body: { hotelId },
      idempotencyKey: nextIdempotencyKey('hotel-disable-checkout'),
    })
  }

  async function cancel(hotelId: string, reservationId: string): Promise<Result<Reservation>> {
    return ops.request<Reservation>('POST', `/admin/reservations/${reservationId}/cancel`, {
      body: { hotelId },
      idempotencyKey: nextIdempotencyKey('hotel-disable-cancel'),
    })
  }

  function patchHotel(hotelId: string, body: Record<string, unknown>): Promise<Result<Hotel>> {
    return ops.request<Hotel>('PATCH', `/admin/hotels/${hotelId}`, { body })
  }

  /** 直接改库把门店置为停用：模拟「历史遗留」的停用门店，绕过 PATCH 的前置校验。 */
  async function forceDisableHotel(hotelId: string): Promise<void> {
    const { getDb } = await import('../src/db/index.ts')
    assert.equal(
      getDb().prepare('UPDATE hotels SET enabled = 0 WHERE id = ?').run(hotelId).changes,
      1,
    )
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
    addDays = dates.addDays
    today = dates.todayInHotelTimeZone()

    ops = createClient(baseUrl)
    assert.equal((await login(ops, 'ops', 'OpsAdmin@2026')).status, 200)
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('门店有 checked_in 的入住：停用返回 409，门店仍是启用状态', async () => {
    const hotel = await createHotel('在住门店')
    const roomType = await createRoomType(hotel.id, '在住房型')
    const room = await createRoom(hotel.id, roomType.id)
    const stay = await reserve(hotel.id, roomType.id, 600, 602)
    const checkedIn = await checkIn(hotel.id, stay.id, room.id)
    assert.equal(checkedIn.status, 200, JSON.stringify(checkedIn.body))
    assert.equal(checkedIn.body.status, 'checked_in')

    const blocked = await patchHotel(hotel.id, { enabled: false })
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body))
    assert.equal(blocked.body.code, 'INVALID_STATE')
    assert.equal(blocked.body.message, '该门店仍有未完成的预订或入住，请先结清后再停用')

    const list = await ops.request<{ items: Hotel[] }>('GET', '/admin/hotels')
    assert.equal(list.body.items.find((item) => item.id === hotel.id)?.enabled, true, '被拒绝的停用不能落库')
  })

  test('门店有 reserved 的待入住预订：停用返回 409', async () => {
    const hotel = await createHotel('待入住门店')
    const roomType = await createRoomType(hotel.id, '待入住房型')
    await createRoom(hotel.id, roomType.id)
    const reserved = await reserve(hotel.id, roomType.id, 610, 611)
    assert.equal(reserved.status, 'reserved')

    const blocked = await patchHotel(hotel.id, { enabled: false })
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body))
    assert.equal(blocked.body.code, 'INVALID_STATE')
    assert.equal(blocked.body.message, '该门店仍有未完成的预订或入住，请先结清后再停用')
  })

  test('先结清（退房 + 取消）再停用：200，且停用后不再出现在公开门店列表', async () => {
    const hotel = await createHotel('待结清门店')
    const roomType = await createRoomType(hotel.id, '待结清房型')
    const room = await createRoom(hotel.id, roomType.id)
    // 两间房才够同时容纳一条在住与一条待入住（两者日期重叠）
    await createRoom(hotel.id, roomType.id)
    const staying = await reserve(hotel.id, roomType.id, 620, 622)
    const arriving = await reserve(hotel.id, roomType.id, 620, 621)
    assert.equal((await checkIn(hotel.id, staying.id, room.id)).status, 200)

    // 还有在途订单时不能停用
    assert.equal((await patchHotel(hotel.id, { enabled: false })).status, 409)

    const checkedOut = await checkOut(hotel.id, staying.id)
    assert.equal(checkedOut.status, 200, JSON.stringify(checkedOut.body))
    assert.equal(checkedOut.body.status, 'checked_out')
    const cancelled = await cancel(hotel.id, arriving.id)
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body))
    assert.equal(cancelled.body.status, 'cancelled')

    const disabled = await patchHotel(hotel.id, { enabled: false })
    assert.equal(disabled.status, 200, `结清后应能停用：${JSON.stringify(disabled.body)}`)
    assert.equal(disabled.body.enabled, false)

    const anonymous = createClient(baseUrl)
    const publicHotels = await anonymous.request<{ items: Array<{ id: string }> }>('GET', '/public/hotels')
    assert.equal(publicHotels.status, 200)
    assert.equal(
      publicHotels.body.items.some((item) => item.id === hotel.id),
      false,
      '停用门店不能留在登录页的门店选择里',
    )
  })

  test('门店已被停用（直接改库）：旧预订仍能退房与取消，且幂等作用域仍按门店隔离', async () => {
    const hotel = await createHotel('遗留订单门店')
    const roomType = await createRoomType(hotel.id, '遗留订单房型')
    const room = await createRoom(hotel.id, roomType.id)
    const staying = await reserve(hotel.id, roomType.id, 630, 632)
    const arriving = await reserve(hotel.id, roomType.id, 633, 634)
    assert.equal((await checkIn(hotel.id, staying.id, room.id)).status, 200)

    await forceDisableHotel(hotel.id)

    const checkedOut = await checkOut(hotel.id, staying.id)
    assert.equal(checkedOut.status, 200, `停用门店仍必须能退房：${JSON.stringify(checkedOut.body)}`)
    assert.equal(checkedOut.body.status, 'checked_out')

    const cancelled = await cancel(hotel.id, arriving.id)
    assert.equal(cancelled.status, 200, `停用门店仍必须能取消：${JSON.stringify(cancelled.body)}`)
    assert.equal(cancelled.body.status, 'cancelled')

    // 结清动作仍按门店隔离：换一家门店的 hotelId 找不到这条预订
    const crossScope = await ops.request<ErrorBody>('POST', `/admin/reservations/${arriving.id}/cancel`, {
      body: { hotelId: 'hotel-main' },
      idempotencyKey: nextIdempotencyKey('hotel-disable-cross-scope'),
    })
    assert.equal(crossScope.status, 404, JSON.stringify(crossScope.body))
    assert.equal(crossScope.body.code, 'NOT_FOUND')

    const list = await ops.request<{ items: Reservation[] }>('GET', '/admin/reservations', {
      query: `hotelId=${hotel.id}&pageSize=100`,
    })
    assert.equal(list.status, 200, '停用门店的预订仍可读（对账）')
    const statuses = list.body.items.map((item) => item.status).sort()
    assert.deepEqual(statuses, ['cancelled', 'checked_out'])
  })

  test('停用门店上不能办理入住：check-in 返回 404，在该订单仍可被取消', async () => {
    const hotel = await createHotel('禁止入住门店')
    const roomType = await createRoomType(hotel.id, '禁止入住房型')
    const room = await createRoom(hotel.id, roomType.id)
    const reserved = await reserve(hotel.id, roomType.id, 640, 641)

    await forceDisableHotel(hotel.id)

    const blocked = await checkIn(hotel.id, reserved.id, room.id)
    assert.equal(blocked.status, 404, '停用门店不能再开始新的入住')
    assert.equal(blocked.body.code, 'NOT_FOUND')

    const cancelled = await cancel(hotel.id, reserved.id)
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body))
    assert.equal(cancelled.body.status, 'cancelled')
  })
})
