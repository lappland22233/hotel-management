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

interface Room {
  id: string
  roomNumber: string
  roomTypeId: string
  floor: string
  enabled: boolean
  maintenance: boolean
  cleaningStatus: 'clean' | 'needs_cleaning'
}

interface RoomStatusItem {
  roomId: string
  roomNumber: string
  roomTypeId: string
  floor: string
  status: string
}

interface AdminRoomType {
  id: string
  name: string
  capacity: number
}

interface ReservationSummary {
  id: string
  roomTypeId: string
  checkinDate: string
  checkoutDate: string
  guestCount: number
  contactName: string
  status: string
  roomId: string | null
  createdAt: string
  updatedAt: string
}

interface Reservation extends ReservationSummary {
  contactPhone: string
}

type ReservationBody = Record<string, unknown>

/**
 * 预订全流程与状态机。
 * 覆盖幂等键、入住退房与房态联动、状态机约束、房型库存、日期校验与列表字段裁剪。
 * 各用例使用互不重叠的日期区间，避免相互影响库存。
 */
describe('预订全流程与状态机', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let staff: Client
  let today = ''
  let addDays: (date: string, days: number) => string

  /** 以「今天 + offset」的方式生成酒店时区日历日，不写死日期。 */
  function day(offset: number): string {
    return addDays(today, offset)
  }

  function reservationBody(overrides: ReservationBody = {}): ReservationBody {
    return {
      roomTypeId: 'deluxe-king',
      checkinDate: day(40),
      checkoutDate: day(42),
      guestCount: 2,
      contactName: '测试住客',
      contactPhone: '13800000000',
      ...overrides,
    }
  }

  async function listAll<T>(path: string, query = 'pageSize=100'): Promise<PageBody<T>> {
    const response = await staff.request<PageBody<T>>('GET', path, { query })
    assert.equal(response.status, 200, `${path} 查询失败`)
    return response.body
  }

  /**
   * 取一间该房型下可入住、且在看板上确实空闲的房间。
   * 除了启用/未维修/已清洁，还要排除看板上 non-available 的房间。
   *
   * 看板按**实际占用窗口**判断入住中（提前入住从今天起算），同一间房在「查询日」空闲、
   * 但今天还住着人时仍不能办理入住（`hasOccupyingStay` 与日期无关）。这里的用例都在
   * 「今天」就办理入住，所以必须同时要求 `stayDate` 与今天都空闲，否则会挑到在住房间。
   */
  async function findCleanRoom(roomTypeId: string, stayDate: string): Promise<Room> {
    const [rooms, board, todayBoard] = await Promise.all([
      listAll<Room>('/admin/rooms'),
      listAll<RoomStatusItem>('/admin/room-status', `date=${stayDate}&pageSize=100`),
      stayDate === today
        ? undefined
        : listAll<RoomStatusItem>('/admin/room-status', `date=${today}&pageSize=100`),
    ])
    const idleRoomIds = new Set(
      board.items.filter((item) => item.status === 'available').map((item) => item.roomId),
    )
    const freeNowIds = new Set(
      (todayBoard?.items ?? board.items)
        .filter((item) => item.status === 'available')
        .map((item) => item.roomId),
    )
    const room = rooms.items.find(
      (item) =>
        item.roomTypeId === roomTypeId &&
        item.enabled &&
        !item.maintenance &&
        item.cleaningStatus === 'clean' &&
        idleRoomIds.has(item.id) &&
        freeNowIds.has(item.id),
    )
    assert.ok(room, `未找到 ${roomTypeId} 的可入住房间`)
    return room
  }

  async function roomStatusOn(date: string, roomId: string): Promise<string | undefined> {
    const page = await listAll<RoomStatusItem>('/admin/room-status', `date=${date}&pageSize=100`)
    return page.items.find((item) => item.roomId === roomId)?.status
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
    today = dates.todayInHotelTimeZone()
    addDays = dates.addDays
    stayCheckinDate = addDays(today, 50)
    stayCheckoutDate = addDays(today, 52)

    staff = createClient(baseUrl)
    const session = await login(staff, 'manager', 'Manager@2026')
    assert.equal(session.status, 200)
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('缺少 Idempotency-Key 的创建请求返回 400 VALIDATION_ERROR', async () => {
    const response = await staff.request<ErrorBody>('POST', '/admin/reservations', {
      body: reservationBody({ checkinDate: day(38), checkoutDate: day(39) }),
    })
    assert.equal(response.status, 400)
    assert.equal(response.body.code, 'VALIDATION_ERROR')
  })

  test('创建返回 201，同键同体重放原样返回且不新增记录', async () => {
    const key = nextIdempotencyKey('reservation-create')
    const body = reservationBody({ checkinDate: day(40), checkoutDate: day(42) })

    const created = await staff.request<Reservation>('POST', '/admin/reservations', {
      body,
      idempotencyKey: key,
    })
    assert.equal(created.status, 201)
    assert.equal(created.body.status, 'reserved')
    assert.equal(created.body.roomId, null)
    assert.equal(created.body.contactPhone, '13800000000')

    const totalAfterCreate = (await listAll<ReservationSummary>('/admin/reservations')).total

    const replay = await staff.request<Reservation>('POST', '/admin/reservations', {
      body,
      idempotencyKey: key,
    })
    assert.equal(replay.status, created.status)
    assert.equal(replay.body.id, created.body.id)

    const totalAfterReplay = (await listAll<ReservationSummary>('/admin/reservations')).total
    assert.equal(totalAfterReplay, totalAfterCreate)
  })

  test('同键不同体返回 409 IDEMPOTENCY_CONFLICT', async () => {
    const key = nextIdempotencyKey('reservation-conflict')
    const body = reservationBody({ checkinDate: day(43), checkoutDate: day(44) })

    const created = await staff.request<Reservation>('POST', '/admin/reservations', {
      body,
      idempotencyKey: key,
    })
    assert.equal(created.status, 201)

    const conflict = await staff.request<ErrorBody>('POST', '/admin/reservations', {
      body: { ...body, guestCount: 1 },
      idempotencyKey: key,
    })
    assert.equal(conflict.status, 409)
    assert.equal(conflict.body.code, 'IDEMPOTENCY_CONFLICT')
  })

  // 入住/退房用例共享同一笔在住预订，按顺序执行。
  let stayReservationId = ''
  let stayRoomId = ''
  let stayCheckinDate = ''
  let stayCheckoutDate = ''

  test('办理入住返回 200，房态看板按入住日显示 occupied', async () => {
    const created = await staff.request<Reservation>('POST', '/admin/reservations', {
      body: reservationBody({
        roomTypeId: 'deluxe-king',
        checkinDate: stayCheckinDate,
        checkoutDate: stayCheckoutDate,
      }),
      idempotencyKey: nextIdempotencyKey('stay-create'),
    })
    assert.equal(created.status, 201)

    const room = await findCleanRoom('deluxe-king', stayCheckinDate)
    const checkIn = await staff.request<Reservation>(
      'POST',
      `/admin/reservations/${created.body.id}/check-in`,
      { body: { roomId: room.id }, idempotencyKey: nextIdempotencyKey('stay-checkin') },
    )
    assert.equal(checkIn.status, 200)
    assert.equal(checkIn.body.status, 'checked_in')
    assert.equal(checkIn.body.roomId, room.id)
    assert.ok(checkIn.body.contactPhone.length > 0)

    stayReservationId = created.body.id
    stayRoomId = room.id

    assert.equal(await roomStatusOn(stayCheckinDate, stayRoomId), 'occupied')
  })

  test('退房返回 200 并置房间待清洁，同房间再次入住返回 409，确认清洁后房态恢复可用', async () => {
    assert.ok(stayReservationId !== '' && stayRoomId !== '', '退房用例依赖入住用例的前置状态')

    const checkOut = await staff.request<Reservation>(
      'POST',
      `/admin/reservations/${stayReservationId}/check-out`,
      { idempotencyKey: nextIdempotencyKey('stay-checkout') },
    )
    assert.equal(checkOut.status, 200)
    assert.equal(checkOut.body.status, 'checked_out')

    const rooms = await listAll<Room>('/admin/rooms')
    assert.equal(rooms.items.find((item) => item.id === stayRoomId)?.cleaningStatus, 'needs_cleaning')

    const another = await staff.request<Reservation>('POST', '/admin/reservations', {
      body: reservationBody({
        roomTypeId: 'deluxe-king',
        checkinDate: stayCheckinDate,
        checkoutDate: stayCheckoutDate,
        contactName: '后到住客',
      }),
      idempotencyKey: nextIdempotencyKey('stay-second-create'),
    })
    assert.equal(another.status, 201)

    const blocked = await staff.request<ErrorBody>(
      'POST',
      `/admin/reservations/${another.body.id}/check-in`,
      {
        body: { roomId: stayRoomId },
        idempotencyKey: nextIdempotencyKey('stay-second-checkin'),
      },
    )
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.code, 'ROOM_UNAVAILABLE')

    const cleaned = await staff.request<Room>('POST', `/admin/rooms/${stayRoomId}/mark-clean`)
    assert.equal(cleaned.status, 200)
    assert.equal(cleaned.body.cleaningStatus, 'clean')

    assert.equal(await roomStatusOn(stayCheckinDate, stayRoomId), 'available')
  })

  test('状态机：已入住不可修改，已退房不可再退房，已取消不可再取消', async () => {
    // 已入住 PATCH → 409
    const created = await staff.request<Reservation>('POST', '/admin/reservations', {
      body: reservationBody({ checkinDate: day(60), checkoutDate: day(62) }),
      idempotencyKey: nextIdempotencyKey('state-create'),
    })
    assert.equal(created.status, 201)

    const room = await findCleanRoom('deluxe-king', day(60))
    const checkIn = await staff.request<Reservation>(
      'POST',
      `/admin/reservations/${created.body.id}/check-in`,
      { body: { roomId: room.id }, idempotencyKey: nextIdempotencyKey('state-checkin') },
    )
    assert.equal(checkIn.status, 200)

    const patch = await staff.request<ErrorBody>('PATCH', `/admin/reservations/${created.body.id}`, {
      body: { guestCount: 1 },
    })
    assert.equal(patch.status, 409)
    assert.equal(patch.body.code, 'INVALID_STATE')

    // 已退房再退房 → 409
    const checkOut = await staff.request<Reservation>(
      'POST',
      `/admin/reservations/${created.body.id}/check-out`,
      { idempotencyKey: nextIdempotencyKey('state-checkout') },
    )
    assert.equal(checkOut.status, 200)

    const checkOutAgain = await staff.request<ErrorBody>(
      'POST',
      `/admin/reservations/${created.body.id}/check-out`,
      { idempotencyKey: nextIdempotencyKey('state-checkout-again') },
    )
    assert.equal(checkOutAgain.status, 409)
    assert.equal(checkOutAgain.body.code, 'INVALID_STATE')

    // 已取消再取消 → 409
    const cancellable = await staff.request<Reservation>('POST', '/admin/reservations', {
      body: reservationBody({ checkinDate: day(70), checkoutDate: day(71) }),
      idempotencyKey: nextIdempotencyKey('state-cancel-create'),
    })
    assert.equal(cancellable.status, 201)

    const cancelled = await staff.request<Reservation>(
      'POST',
      `/admin/reservations/${cancellable.body.id}/cancel`,
      { idempotencyKey: nextIdempotencyKey('state-cancel') },
    )
    assert.equal(cancelled.status, 200)
    assert.equal(cancelled.body.status, 'cancelled')

    const cancelAgain = await staff.request<ErrorBody>(
      'POST',
      `/admin/reservations/${cancellable.body.id}/cancel`,
      { idempotencyKey: nextIdempotencyKey('state-cancel-again') },
    )
    assert.equal(cancelAgain.status, 409)
    assert.equal(cancelAgain.body.code, 'INVALID_STATE')

    // 清理现场：该房间退房后为待清洁，恢复为干净以便后续用例挑房
    await staff.request('POST', `/admin/rooms/${room.id}/mark-clean`)
  })

  test('房型库存：可售量等于启用房间数，取消后可再售', async () => {
    const roomTypeId = 'family-room'
    const rooms = await listAll<Room>('/admin/rooms')
    const capacityRooms = rooms.items.filter(
      (item) => item.roomTypeId === roomTypeId && item.enabled,
    ).length
    assert.ok(capacityRooms > 0, '该房型应至少有一间启用房间')

    const checkinDate = day(80)
    const checkoutDate = day(81)
    const createdIds: string[] = []
    for (let index = 0; index < capacityRooms; index += 1) {
      const response = await staff.request<Reservation>('POST', '/admin/reservations', {
        body: reservationBody({
          roomTypeId,
          checkinDate,
          checkoutDate,
          guestCount: 2,
          contactName: `库存住客${index + 1}`,
        }),
        idempotencyKey: nextIdempotencyKey(`inventory-${index}`),
      })
      assert.equal(response.status, 201, `第 ${index + 1} 条预订应成功`)
      createdIds.push(response.body.id)
    }

    const overflow = await staff.request<ErrorBody>('POST', '/admin/reservations', {
      body: reservationBody({
        roomTypeId,
        checkinDate,
        checkoutDate,
        guestCount: 2,
        contactName: '超额住客',
      }),
      idempotencyKey: nextIdempotencyKey('inventory-overflow'),
    })
    assert.equal(overflow.status, 409)
    assert.equal(overflow.body.code, 'INVENTORY_CONFLICT')

    const firstId = createdIds[0]
    assert.ok(firstId !== undefined)
    const cancelled = await staff.request<Reservation>(
      'POST',
      `/admin/reservations/${firstId}/cancel`,
      { idempotencyKey: nextIdempotencyKey('inventory-cancel') },
    )
    assert.equal(cancelled.status, 200)
    assert.equal(cancelled.body.status, 'cancelled')

    const refill = await staff.request<Reservation>('POST', '/admin/reservations', {
      body: reservationBody({
        roomTypeId,
        checkinDate,
        checkoutDate,
        guestCount: 2,
        contactName: '补位住客',
      }),
      idempotencyKey: nextIdempotencyKey('inventory-refill'),
    })
    assert.equal(refill.status, 201)
  })

  test('日期与人数校验：离店日不晚于入住日、人数超房型容量均返回 400', async () => {
    const sameDay = await staff.request<ErrorBody>('POST', '/admin/reservations', {
      body: reservationBody({ checkinDate: day(90), checkoutDate: day(90) }),
      idempotencyKey: nextIdempotencyKey('invalid-range'),
    })
    assert.equal(sameDay.status, 400)
    assert.equal(sameDay.body.code, 'VALIDATION_ERROR')

    const roomTypes = await listAll<AdminRoomType>('/admin/room-types')
    const deluxe = roomTypes.items.find((item) => item.id === 'deluxe-king')
    assert.ok(deluxe)

    const overCapacity = await staff.request<ErrorBody>('POST', '/admin/reservations', {
      body: reservationBody({
        roomTypeId: deluxe.id,
        checkinDate: day(92),
        checkoutDate: day(93),
        guestCount: deluxe.capacity + 1,
      }),
      idempotencyKey: nextIdempotencyKey('invalid-guest-count'),
    })
    assert.equal(overCapacity.status, 400)
    assert.equal(overCapacity.body.code, 'VALIDATION_ERROR')
    assert.ok(overCapacity.body.code.length > 0)
  })

  test('待入住预订可修改，返回 200 且只改提供的字段', async () => {
    const created = await staff.request<Reservation>('POST', '/admin/reservations', {
      body: reservationBody({
        checkinDate: day(95),
        checkoutDate: day(96),
        contactName: '待改住客',
      }),
      idempotencyKey: nextIdempotencyKey('edit-create'),
    })
    assert.equal(created.status, 201)

    const patched = await staff.request<Reservation>('PATCH', `/admin/reservations/${created.body.id}`, {
      body: { guestCount: 1 },
    })
    assert.equal(patched.status, 200)
    assert.equal(patched.body.guestCount, 1)
    assert.equal(patched.body.contactName, '待改住客')
    assert.equal(patched.body.checkinDate, created.body.checkinDate)
    assert.equal(patched.body.checkoutDate, created.body.checkoutDate)
    assert.equal(patched.body.status, 'reserved')
  })

  test('列表按状态筛选只返回匹配记录', async () => {
    const page = await listAll<ReservationSummary>('/admin/reservations', 'status=cancelled&pageSize=100')
    assert.ok(page.total > 0, '应存在已取消的预订')
    assert.equal(page.total, page.items.length)
    for (const item of page.items) {
      assert.equal(item.status, 'cancelled')
    }
  })

  test('列表起止过滤校验，列表省略联系电话而详情包含', async () => {
    const invalidFilter = await staff.request<ErrorBody>('GET', '/admin/reservations', {
      query: `checkinDateFrom=${day(10)}&checkinDateTo=${day(5)}`,
    })
    assert.equal(invalidFilter.status, 400)
    assert.equal(invalidFilter.body.code, 'VALIDATION_ERROR')

    const page = await listAll<Record<string, unknown>>('/admin/reservations')
    assert.ok(page.items.length > 0)
    for (const item of page.items) {
      assert.equal('contactPhone' in item, false, '列表不应包含联系电话')
    }

    const first = page.items[0]
    assert.ok(first !== undefined)
    const detail = await staff.request<Reservation>(
      'GET',
      `/admin/reservations/${String(first['id'])}`,
    )
    assert.equal(detail.status, 200)
    assert.equal(typeof detail.body.contactPhone, 'string')
    assert.ok(detail.body.contactPhone.length > 0)
  })

  /**
   * 回归：同一房间不能同时存在两条在住记录。
   *
   * 前一位客人 [110, 112) 到期未退房（status 仍为 checked_in），
   * 下一位客人 [112, 114) 与他的日期区间不重叠，旧实现只比较日期区间会放行，
   * 数据库里就会留下两条 checked_in。
   */
  const overdueCheckinDate = (): string => day(110)
  const overdueCheckoutDate = (): string => day(112)
  const nextCheckinDate = (): string => day(112)
  const nextCheckoutDate = (): string => day(114)
  let overdueReservationId = ''
  let overdueRoomId = ''
  let nextGuestReservationId = ''

  test('前一位住客未退房时，日期不重叠的下一位同样无法入住同一房间（409 且不产生第二条在住）', async () => {
    const overdue = await staff.request<Reservation>('POST', '/admin/reservations', {
      body: reservationBody({
        roomTypeId: 'executive-suite',
        checkinDate: overdueCheckinDate(),
        checkoutDate: overdueCheckoutDate(),
        contactName: '超期未退住客',
      }),
      idempotencyKey: nextIdempotencyKey('overdue-create'),
    })
    assert.equal(overdue.status, 201)

    const room = await findCleanRoom('executive-suite', overdueCheckinDate())
    const checkedIn = await staff.request<Reservation>(
      'POST',
      `/admin/reservations/${overdue.body.id}/check-in`,
      { body: { roomId: room.id }, idempotencyKey: nextIdempotencyKey('overdue-check-in') },
    )
    assert.equal(checkedIn.status, 200)
    assert.equal(checkedIn.body.status, 'checked_in')

    // 下一位客人的入住日等于上一位的离店日，日期区间不重叠
    const next = await staff.request<Reservation>('POST', '/admin/reservations', {
      body: reservationBody({
        roomTypeId: 'executive-suite',
        checkinDate: nextCheckinDate(),
        checkoutDate: nextCheckoutDate(),
        contactName: '后到住客',
      }),
      idempotencyKey: nextIdempotencyKey('overdue-next-create'),
    })
    assert.equal(next.status, 201)

    // 看板按**实际占用窗口**判断入住中：上一位住客已入住且未退房，
    // 实际窗口是 [今天, 计划离店日)，所以「今天」与计划区间内的房晚都显示入住中。
    // 计划离店日当天（nextCheckinDate）不在窗口内，属于正常的房晚交接日。
    assert.equal(await roomStatusOn(today, room.id), 'occupied')
    assert.notEqual(
      await roomStatusOn(overdueCheckoutDate(), room.id),
      'occupied',
      '计划离店日不在实际占用窗口内，属于房晚交接日',
    )
    assert.equal(
      await roomStatusOn(day(111), room.id),
      'occupied',
      '计划离店日的前一晚（day(112) 的前一天）仍是在住',
    )

    const blocked = await staff.request<ErrorBody>(
      'POST',
      `/admin/reservations/${next.body.id}/check-in`,
      { body: { roomId: room.id }, idempotencyKey: nextIdempotencyKey('overdue-next-check-in') },
    )
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.code, 'ROOM_UNAVAILABLE')
    assert.match(blocked.body.message, /未退房/)

    // 该房间仍然只有一条在住记录，没有第二条 checked_in
    const staying = await listAll<ReservationSummary>(
      '/admin/reservations',
      'status=checked_in&pageSize=100',
    )
    assert.equal(staying.items.filter((item) => item.roomId === room.id).length, 1)

    overdueReservationId = overdue.body.id
    overdueRoomId = room.id
    nextGuestReservationId = next.body.id
  })

  test('前一位住客退房并清洁后，日期不重叠的下一位可以入住（200）', async () => {
    assert.ok(overdueReservationId !== '', '依赖上一用例创建的在住预订')
    assert.ok(overdueRoomId !== '')
    assert.ok(nextGuestReservationId !== '')

    const checkOut = await staff.request<Reservation>(
      'POST',
      `/admin/reservations/${overdueReservationId}/check-out`,
      { idempotencyKey: nextIdempotencyKey('overdue-check-out') },
    )
    assert.equal(checkOut.status, 200)
    assert.equal(checkOut.body.status, 'checked_out')

    // 退房后看板不再显示入住中（窗口已结束，房间转待清洁）
    assert.notEqual(await roomStatusOn(today, overdueRoomId), 'occupied')
    assert.equal(await roomStatusOn(today, overdueRoomId), 'needs_cleaning')

    const cleaned = await staff.request<Room>('POST', `/admin/rooms/${overdueRoomId}/mark-clean`)
    assert.equal(cleaned.status, 200)

    const checkedIn = await staff.request<Reservation>(
      'POST',
      `/admin/reservations/${nextGuestReservationId}/check-in`,
      { body: { roomId: overdueRoomId }, idempotencyKey: nextIdempotencyKey('overdue-recheck-in') },
    )
    assert.equal(checkedIn.status, 200)
    assert.equal(checkedIn.body.status, 'checked_in')
    assert.equal(checkedIn.body.roomId, overdueRoomId)
  })
})
