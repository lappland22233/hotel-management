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

interface PageBody<T> {
  items: T[]
  total: number
}

interface Reservation {
  id: string
  status: string
}

const MAIN = 'hotel-main'
const RIVERSIDE = 'hotel-riverside'

/**
 * 停用门店不能接单。
 *
 * 口径（见 API.md「数据范围与酒店参数」）：
 * - 公开房型查询指向停用门店 → 404，`GET /public/hotels` 不返回它；
 * - 管理侧 `ops_admin` 显式指定停用门店：**读**接口允许（对账），**写**接口 404；
 * - 普通角色所属门店被停用后，写接口一律 404；
 * - 停用门店前必须结清在途订单（`reserved` / `checked_in`），否则 `PATCH /admin/hotels/:id` 409；
 * - 已停用门店的在途订单仍可被 `cancel` / `check-out` 结清（这两个动作不校验门店启用），
 *   但不能再 `check-in`；
 * - `PATCH /admin/hotels/:id` 不受限制，停用门店必须还能被编辑与重新启用。
 */
describe('停用门店不再接单', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let addDays: (date: string, days: number) => string
  let today = ''
  let ops: Client
  let riversideFrontDesk: Client
  let anonymous: Client

  const stamp = `${Date.now()}`
  const staffUsername = `riverside-fd-${stamp}`
  const staffPassword = 'River@2026'
  const W_OFFSET = 500

  function day(offset: number): string {
    return addDays(today, offset)
  }

  function reservationBody(hotelId?: string): Record<string, unknown> {
    return {
      roomTypeId: 'riverside-queen',
      checkinDate: day(W_OFFSET),
      checkoutDate: day(W_OFFSET + 1),
      guestCount: 1,
      contactName: '停用门店测试',
      contactPhone: '13800000099',
      ...(hotelId === undefined ? {} : { hotelId }),
    }
  }

  async function publicHotelIds(): Promise<string[]> {
    const response = await anonymous.request<{ items: Array<{ id: string }> }>('GET', '/public/hotels')
    assert.equal(response.status, 200)
    return response.body.items.map((item) => item.id)
  }

  before(async () => {
    dir = prepareEnv()
    const [{ createApp }, { runMigrations }, { seedDemoData }] = await Promise.all([
      import('../src/app.ts'),
      import('../src/db/migrate.ts'),
      import('../src/db/seed.ts'),
    ])
    runMigrations()
    seedDemoData()
    const server = await startServer(createApp())
    close = server.close
    baseUrl = server.baseUrl
    const dates = await import('../src/lib/date.ts')
    addDays = dates.addDays
    today = dates.todayInHotelTimeZone()

    anonymous = createClient(baseUrl)
    ops = createClient(baseUrl)
    assert.equal((await login(ops, 'ops', 'OpsAdmin@2026')).status, 200)

    // 河畔分店的前台账号：用来验证「所属门店被停用后写接口 404」
    const createdStaff = await ops.request('POST', '/admin/staff', {
      body: {
        username: staffUsername,
        displayName: '河畔前台',
        role: 'front_desk',
        enabled: true,
        password: staffPassword,
        hotelId: RIVERSIDE,
      },
    })
    assert.equal(createdStaff.status, 201, JSON.stringify(createdStaff.body))

    riversideFrontDesk = createClient(baseUrl)
    const signedIn = await login(riversideFrontDesk, staffUsername, staffPassword)
    assert.equal(signedIn.status, 200)
    assert.equal(signedIn.body.user.hotelId, RIVERSIDE)

    // 停用河畔分店前先结清它的在途订单：新语义下门店还有 reserved/checked_in 时 409
    const settled = await ops.request<Reservation>(
      'POST',
      '/admin/reservations/reservation-riverside-reserved/cancel',
      { body: { hotelId: RIVERSIDE }, idempotencyKey: nextIdempotencyKey('disabled-hotel-settle') },
    )
    assert.equal(settled.status, 200, `结清河畔分店预订失败：${JSON.stringify(settled.body)}`)

    // 停用河畔分店
    const disabled = await ops.request<Hotel>('PATCH', `/admin/hotels/${RIVERSIDE}`, {
      body: { enabled: false },
    })
    assert.equal(disabled.status, 200, JSON.stringify(disabled.body))
    assert.equal(disabled.body.enabled, false)
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('公开接口不再暴露停用门店：房型查询 404，门店列表不含它', async () => {
    const list = await anonymous.request<ErrorBody>('GET', '/public/room-types', {
      query: `hotelId=${RIVERSIDE}`,
    })
    assert.equal(list.status, 404)
    assert.equal(list.body.code, 'NOT_FOUND')

    const detail = await anonymous.request<ErrorBody>('GET', '/public/room-types/riverside-queen', {
      query: `hotelId=${RIVERSIDE}`,
    })
    assert.equal(detail.status, 404)
    assert.equal(detail.body.code, 'NOT_FOUND')

    const hotels = await publicHotelIds()
    assert.equal(hotels.includes(RIVERSIDE), false, '停用门店不能出现在登录页的门店选择里')
    assert.ok(hotels.includes(MAIN), '启用门店不受影响')

    // 缺省门店仍取首家启用门店，门户原有调用不受影响
    const fallback = await anonymous.request<PageBody<{ id: string }>>('GET', '/public/room-types')
    assert.equal(fallback.status, 200)
  })

  test('ops 指定停用门店：写接口 404，读接口仍可对账', async () => {
    const reservation = await ops.request<ErrorBody>('POST', '/admin/reservations', {
      body: reservationBody(RIVERSIDE),
      idempotencyKey: nextIdempotencyKey('disabled-hotel'),
    })
    assert.equal(reservation.status, 404)
    assert.equal(reservation.body.code, 'NOT_FOUND')

    const roomType = await ops.request<ErrorBody>('POST', '/admin/room-types', {
      body: {
        name: `停用门店房型-${stamp}`,
        bedType: '1 张 1.8 米大床',
        capacity: 2,
        nightlyRateCents: 50_000,
        currency: 'CNY',
        enabled: true,
        hotelId: RIVERSIDE,
      },
    })
    assert.equal(roomType.status, 404)
    assert.equal(roomType.body.code, 'NOT_FOUND')

    const room = await ops.request<ErrorBody>('POST', '/admin/rooms', {
      body: {
        roomNumber: `R${stamp}`,
        roomTypeId: 'riverside-queen',
        floor: '9',
        enabled: true,
        hotelId: RIVERSIDE,
      },
    })
    assert.equal(room.status, 404)

    const staff = await ops.request<ErrorBody>('POST', '/admin/staff', {
      body: {
        username: `blocked-${stamp}`,
        displayName: '停用门店新员工',
        role: 'front_desk',
        enabled: true,
        password: 'Blocked@2026',
        hotelId: RIVERSIDE,
      },
    })
    assert.equal(staff.status, 404)

    // 读接口允许：运维需要查停用门店的历史数据做对账
    const roomTypes = await ops.request<PageBody<{ id: string }>>('GET', '/admin/room-types', {
      query: `hotelId=${RIVERSIDE}&pageSize=100`,
    })
    assert.equal(roomTypes.status, 200)
    assert.ok(roomTypes.body.items.length >= 2)

    const reservations = await ops.request<PageBody<{ id: string }>>('GET', '/admin/reservations', {
      query: `hotelId=${RIVERSIDE}&pageSize=100`,
    })
    assert.equal(reservations.status, 200)

    const report = await ops.request('GET', '/admin/reports/revenue', {
      query: `hotelId=${RIVERSIDE}&from=${day(W_OFFSET)}&to=${day(W_OFFSET + 1)}`,
    })
    assert.equal(report.status, 200)
  })

  test('停用门店的预订动作：改期/入住仍 404，结清动作不再被门店启用卡住，详情仍可读', async () => {
    const list = await ops.request<PageBody<{ id: string }>>('GET', '/admin/reservations', {
      query: `hotelId=${RIVERSIDE}&pageSize=100`,
    })
    assert.equal(list.status, 200)
    const target = list.body.items[0]
    assert.ok(target, '演示数据里河畔分店应有历史预订')
    const targetId = target.id

    const patched = await ops.request<ErrorBody>('PATCH', `/admin/reservations/${targetId}`, {
      body: { guestCount: 1, hotelId: RIVERSIDE },
    })
    assert.equal(patched.status, 404)
    assert.equal(patched.body.code, 'NOT_FOUND')

    // 不能开始新入住：门店停用后 check-in 仍按写接口校验门店启用
    const checkInBlocked = await ops.request<ErrorBody>(
      'POST',
      `/admin/reservations/${targetId}/check-in`,
      {
        body: { roomId: 'room-riverside-501', hotelId: RIVERSIDE },
        idempotencyKey: nextIdempotencyKey('disabled-hotel-checkin'),
      },
    )
    assert.equal(checkInBlocked.status, 404, '停用门店不能办理入住')
    assert.equal(checkInBlocked.body.code, 'NOT_FOUND')

    // 结清动作（取消 / 退房）不校验门店启用：先在库里放回一条在途订单，再逐个结清
    const { getDb } = await import('../src/db/index.ts')
    getDb()
      .prepare(`UPDATE reservations SET status = 'reserved', room_id = NULL WHERE id = ?`)
      .run(targetId)
    const cancelled = await ops.request<Reservation>(
      'POST',
      `/admin/reservations/${targetId}/cancel`,
      { body: { hotelId: RIVERSIDE }, idempotencyKey: nextIdempotencyKey('disabled-hotel-cancel') },
    )
    assert.equal(cancelled.status, 200, `停用门店仍必须能取消在途订单：${JSON.stringify(cancelled.body)}`)
    assert.equal(cancelled.body.status, 'cancelled')

    getDb()
      .prepare(`UPDATE reservations SET status = 'checked_in', room_id = ? WHERE id = ?`)
      .run('room-riverside-501', targetId)
    const checkedOut = await ops.request<Reservation>(
      'POST',
      `/admin/reservations/${targetId}/check-out`,
      {
        body: { hotelId: RIVERSIDE },
        idempotencyKey: nextIdempotencyKey('disabled-hotel-checkout'),
      },
    )
    assert.equal(checkedOut.status, 200, `停用门店仍必须能退房：${JSON.stringify(checkedOut.body)}`)
    assert.equal(checkedOut.body.status, 'checked_out')

    // 详情属于读接口，运维仍可用于对账
    const detail = await ops.request('GET', `/admin/reservations/${targetId}`, {
      query: `hotelId=${RIVERSIDE}`,
    })
    assert.equal(detail.status, 200)
  })

  test('所属门店被停用的普通员工：写接口 404，读接口仍可看本店', async () => {
    const blocked = await riversideFrontDesk.request<ErrorBody>('POST', '/admin/reservations', {
      body: reservationBody(),
      idempotencyKey: nextIdempotencyKey('disabled-hotel-staff'),
    })
    assert.equal(blocked.status, 404, '本店已停用，不能再接单')
    assert.equal(blocked.body.code, 'NOT_FOUND')

    const readable = await riversideFrontDesk.request<PageBody<{ id: string }>>(
      'GET',
      '/admin/reservations',
      { query: 'pageSize=100' },
    )
    assert.equal(readable.status, 200, '读接口不受停用影响')
  })

  test('停用门店仍可被编辑（改名称等），PATCH /admin/hotels/:id 不做写权限断言', async () => {
    const renamed = await ops.request<Hotel>('PATCH', `/admin/hotels/${RIVERSIDE}`, {
      body: { name: `河畔分店-停用中-${stamp}` },
    })
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body))
    assert.equal(renamed.body.name, `河畔分店-停用中-${stamp}`)
    assert.equal(renamed.body.enabled, false, '改名不会顺手启用门店')
  })

  test('重新启用门店后恢复接单：公开查询与写接口都正常', async () => {
    const enabled = await ops.request<Hotel>('PATCH', `/admin/hotels/${RIVERSIDE}`, {
      body: { enabled: true },
    })
    assert.equal(enabled.status, 200, JSON.stringify(enabled.body))
    assert.equal(enabled.body.enabled, true)

    const hotels = await publicHotelIds()
    assert.ok(hotels.includes(RIVERSIDE), '启用后重新出现在公开门店列表')

    const publicRoomTypes = await anonymous.request<PageBody<{ id: string }>>(
      'GET',
      '/public/room-types',
      { query: `hotelId=${RIVERSIDE}&pageSize=100` },
    )
    assert.equal(publicRoomTypes.status, 200)

    const created = await ops.request<Reservation>('POST', '/admin/reservations', {
      body: reservationBody(RIVERSIDE),
      idempotencyKey: nextIdempotencyKey('disabled-hotel-reenabled'),
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    assert.equal(created.body.status, 'reserved')

    const viaStaff = await riversideFrontDesk.request<Reservation>('POST', '/admin/reservations', {
      body: reservationBody(),
      idempotencyKey: nextIdempotencyKey('disabled-hotel-staff-reenabled'),
    })
    assert.equal(viaStaff.status, 201, '门店重新启用后本店员工可以继续接单')
  })
})
