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

interface RoomStatusItem {
  roomId: string
  status: string
}

interface PublicRoomType {
  id: string
  available?: boolean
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
 * 「占用起点必须固定在实际入住日」的回归。
 *
 * 历史缺陷：`occupancyWindow` 用 `min(计划入住日, 查询时的今天)` 当起点，起点会随日期移动。
 * 客人 10 日入住（计划 12 日到店），11 日回查 10 日时起点被抬到 11 日，
 * 已经被住过的那一晚又显示成可用。
 *
 * 修复后办理入住时把门店当天的日期写进 `checked_in_date`，起点固定为
 * `min(计划入住日, checked_in_date ?? 计划入住日)`，跨过午夜也不回退。
 * 看板（`MIN(checkin_date, COALESCE(checked_in_date, checkin_date))`）与门户可售
 * （`isRoomTypeAvailable` → `occupancyWindow`）共用同一口径。
 *
 * 历史日期无法用接口造出来，测试里直接改库写 `checked_in_date` 与 `checked_in_at`
 * （测试库允许）：计划入住日保持在未来，实际入住日改成两天前。
 */
describe('实际入住日期固定占用起点（跨午夜不回退）', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let manager: Client
  let anonymous: Client
  let day: (offset: number) => string

  const stamp = `${Date.now()}`
  let roomNumberCounter = 8000

  async function createRoomType(name: string): Promise<AdminRoomType> {
    const created = await manager.request<AdminRoomType>('POST', '/admin/room-types', {
      body: {
        name: `${name}-${stamp}`,
        bedType: '1 张 1.8 米大床',
        capacity: 2,
        nightlyRateCents: 44_000,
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
        contactName: '实际入住日住客',
        contactPhone: '13900000033',
      },
      idempotencyKey: nextIdempotencyKey('actual-create'),
    })
    assert.equal(response.status, 201, `创建预订失败：${JSON.stringify(response.body)}`)
    return response.body
  }

  async function checkIn(reservationId: string, roomId: string): Promise<Reservation> {
    const response = await manager.request<Reservation>(
      'POST',
      `/admin/reservations/${reservationId}/check-in`,
      { body: { roomId }, idempotencyKey: nextIdempotencyKey('actual-checkin') },
    )
    assert.equal(response.status, 200, `办理入住失败：${JSON.stringify(response.body)}`)
    assert.equal(response.body.status, 'checked_in')
    return response.body
  }

  async function checkOut(reservationId: string): Promise<void> {
    const response = await manager.request<Reservation>(
      'POST',
      `/admin/reservations/${reservationId}/check-out`,
      { idempotencyKey: nextIdempotencyKey('actual-checkout') },
    )
    assert.equal(response.status, 200, `办理退房失败：${JSON.stringify(response.body)}`)
  }

  /** 房态看板上某房间在指定日期的状态。 */
  async function boardStatus(date: string, roomId: string): Promise<string | undefined> {
    const response = await manager.request<{ items: RoomStatusItem[] }>(
      'GET',
      '/admin/room-status',
      { query: `date=${date}&pageSize=100` },
    )
    assert.equal(response.status, 200, JSON.stringify(response.body))
    return response.body.items.find((item) => item.roomId === roomId)?.status
  }

  /** 门户房型列表里某房型的 available。 */
  async function publicAvailable(
    roomTypeId: string,
    checkinDate: string,
    checkoutDate: string,
  ): Promise<boolean | undefined> {
    const response = await anonymous.request<{ items: PublicRoomType[] }>(
      'GET',
      '/public/room-types',
      { query: `checkinDate=${checkinDate}&checkoutDate=${checkoutDate}&pageSize=100` },
    )
    assert.equal(response.status, 200, JSON.stringify(response.body))
    return response.body.items.find((item) => item.id === roomTypeId)?.available
  }

  /** 直接改库：把实际入住日回写成历史日期（模拟「两天前办的入住」）。 */
  async function backdateCheckIn(reservationId: string, date: string): Promise<void> {
    const { getDb } = await import('../src/db/index.ts')
    const result = getDb()
      .prepare(
        `UPDATE reservations
            SET checked_in_date = ?, checked_in_at = ?
          WHERE id = ?`,
      )
      .run(date, `${date}T06:30:00.000Z`, reservationId)
    assert.equal(Number(result.changes), 1, '回写历史入住日期失败')
  }

  /**
   * 造一条「计划入住日还在未来、实际入住日改到 offset 天前」的在住记录。
   * 计划区间取 [今天+3, 今天+5)，实际入住日 / checked_in_at 回写成历史日期。
   */
  async function earlyStayWithHistoricalCheckIn(
    roomTypeId: string,
    roomId: string,
    checkInOffset: number,
  ): Promise<Reservation> {
    const reservation = await reserve(roomTypeId, 3, 5)
    const checkedIn = await checkIn(reservation.id, roomId)
    assert.equal(checkedIn.checkedInDate, day(0), '办理入住先记门店今天')
    await backdateCheckIn(reservation.id, day(checkInOffset))
    return checkedIn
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

  test('纯函数：起点取实际入住日，跨午夜不回退', async () => {
    const { occupancyWindow } = await import('../src/modules/shared/availability.ts')

    // 客人 2026-12-10 实际入住、计划 12-12 到店，12-11 回查
    const window = occupancyWindow(
      {
        status: 'checked_in',
        checkin_date: '2026-12-12',
        checkout_date: '2026-12-14',
        checked_in_date: '2026-12-10',
      },
      '2026-12-11',
    )
    assert.equal(window.start, '2026-12-10', '起点固定在实际入住日，不随查询日期前移')
    assert.equal(window.endExclusive, '2026-12-14', '终点仍是计划离店日')

    // 缺 checked_in_date（升级遗留、且回填写不出日期的脏数据）时退回计划入住日：
    // 正因如此迁移 007 用 substr(checked_in_at, 1, 10) 回填了既有在住记录。
    const fallback = occupancyWindow(
      {
        status: 'checked_in',
        checkin_date: '2026-12-12',
        checkout_date: '2026-12-14',
        checked_in_date: null,
      },
      '2026-12-11',
    )
    assert.equal(fallback.start, '2026-12-12', '没有实际入住日时退回计划入住日')

    // 逾期未退仍占住今天：起点不晚于实际入住日，终点延到 today+1
    const overdue = occupancyWindow(
      {
        status: 'checked_in',
        checkin_date: '2026-12-01',
        checkout_date: '2026-12-05',
        checked_in_date: '2026-12-01',
      },
      '2026-12-11',
    )
    assert.equal(overdue.start, '2026-12-01')
    assert.equal(overdue.endExclusive, '2026-12-12')

    // 提前入住当天的房晚：计划 12-14、实际 12-10，占住 12-10 这一晚
    const early = occupancyWindow(
      {
        status: 'checked_in',
        checkin_date: '2026-12-14',
        checkout_date: '2026-12-16',
        checked_in_date: '2026-12-10',
      },
      '2026-12-12',
    )
    assert.equal(early.start, '2026-12-10')
    assert.ok(early.start <= '2026-12-10' && '2026-12-10' < early.endExclusive)
  })

  test('看板：实际入住日当天仍是 occupied，前一天不再 occupied', async () => {
    const roomType = await createRoomType('实际入住日看板房型')
    const roomA = await createRoom(roomType.id)

    await earlyStayWithHistoricalCheckIn(roomType.id, roomA.id, -2)

    assert.equal(
      await boardStatus(day(-2), roomA.id),
      'occupied',
      '实际入住日那一晚被住过，跨过午夜后仍显示入住中',
    )
    assert.notEqual(
      await boardStatus(day(-3), roomA.id),
      'occupied',
      '实际入住日之前还没住进来，不能显示入住中',
    )
    assert.equal(await boardStatus(day(-3), roomA.id), 'available', '实际入住日之前是可用的')
    assert.equal(await boardStatus(day(0), roomA.id), 'occupied', '今天同样在住')
  })

  test('门户可售：实际入住日当天不可售，前一天仍可售', async () => {
    const roomType = await createRoomType('实际入住日门户房型')
    const roomA = await createRoom(roomType.id)

    await earlyStayWithHistoricalCheckIn(roomType.id, roomA.id, -2)

    assert.equal(await publicAvailable(roomType.id, day(-2), day(-1)), false, '实际入住日已被占用')
    assert.equal(
      await publicAvailable(roomType.id, day(-3), day(-2)),
      true,
      '实际入住日之前的房晚没有被占',
    )
  })

  test('退房后不再占用实际入住日（回归）', async () => {
    const roomType = await createRoomType('实际入住日退房房型')
    const roomA = await createRoom(roomType.id)

    const stay = await earlyStayWithHistoricalCheckIn(roomType.id, roomA.id, -2)
    assert.equal(await boardStatus(day(-2), roomA.id), 'occupied')
    assert.equal(await publicAvailable(roomType.id, day(-2), day(-1)), false)

    await checkOut(stay.id)

    assert.equal(
      await boardStatus(day(-2), roomA.id),
      'needs_cleaning',
      '退房后转待清洁，不再算入住中',
    )
    assert.equal(await publicAvailable(roomType.id, day(-2), day(-1)), true, 'checked_out 不占库存')
  })
})

/**
 * 「提前入住后，实际已占用的房间仍可出售」的回归。
 *
 * 历史缺陷：`occupancyWindow` 对 `checked_in` 只延长**结束**（逾期未退），
 * 起点仍用计划 `checkin_date`。客人提前一天办完入住（计划入住日 = 明天，实际今天已 `checked_in`）时，
 * 当天的房态看板仍显示「可用」、门户 `available` 仍为 `true`、当天还能下单，
 * 新客人到店办理入住才 409 `ROOM_UNAVAILABLE`。
 *
 * 修复后 `checked_in` 的占用窗口是
 * `[min(计划入住日, 实际入住日), max(计划离店日, 门店今天+1))`：
 * 提前入住从实际入住当天开始占用（起点固定，不随查询日期移动），逾期未退仍占住今天。
 * 看板、门户可售量、下单与入住校验共用同一口径。
 *
 * 每段用例自建房型与房间（名称/房号唯一），互不影响库存。
 */
describe('提前入住按实际占用窗口统计（今天起即占库存）', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let manager: Client
  let anonymous: Client
  let day: (offset: number) => string

  const stamp = `${Date.now()}`
  let roomNumberCounter = 7000

  async function createRoomType(name: string): Promise<AdminRoomType> {
    const created = await manager.request<AdminRoomType>('POST', '/admin/room-types', {
      body: {
        name: `${name}-${stamp}`,
        bedType: '1 张 1.8 米大床',
        capacity: 2,
        nightlyRateCents: 48_000,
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
        floor: '7',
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
        contactName: '提前入住住客',
        contactPhone: '13900000031',
      },
      idempotencyKey: nextIdempotencyKey('early-create'),
    })
    assert.equal(response.status, 201, `创建预订失败：${JSON.stringify(response.body)}`)
    return response.body
  }

  async function checkIn(reservationId: string, roomId: string): Promise<Reservation> {
    const response = await manager.request<Reservation>(
      'POST',
      `/admin/reservations/${reservationId}/check-in`,
      { body: { roomId }, idempotencyKey: nextIdempotencyKey('early-checkin') },
    )
    assert.equal(response.status, 200, `办理入住失败：${JSON.stringify(response.body)}`)
    assert.equal(response.body.status, 'checked_in')
    return response.body
  }

  async function checkOut(reservationId: string): Promise<void> {
    const response = await manager.request<Reservation>(
      'POST',
      `/admin/reservations/${reservationId}/check-out`,
      { idempotencyKey: nextIdempotencyKey('early-checkout') },
    )
    assert.equal(response.status, 200, `办理退房失败：${JSON.stringify(response.body)}`)
    assert.equal(response.body.status, 'checked_out')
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
        contactName: '提前入住下单住客',
        contactPhone: '13900000032',
      },
      idempotencyKey: nextIdempotencyKey('early-book'),
    })
  }

  /** 房态看板上某房间在指定日期的状态。 */
  async function boardStatus(date: string, roomId: string): Promise<string | undefined> {
    const response = await manager.request<{ items: RoomStatusItem[] }>(
      'GET',
      '/admin/room-status',
      { query: `date=${date}&pageSize=100` },
    )
    assert.equal(response.status, 200, JSON.stringify(response.body))
    return response.body.items.find((item) => item.roomId === roomId)?.status
  }

  /** 门户房型列表里某房型的 available（恒定带日期查询）。 */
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

  /**
   * 造一条「提前入住」：计划入住日 = 明天、计划离店日 = 后天，客人今天就办完入住。
   * 与真实业务路径一致（先建预订再办入住），也正好落在旧口径漏掉的那条 SQL 条件上：
   * `checkin_date(明天) < 今天` 为假，候选集会把这条在住记录整条丢掉。
   */
  async function checkInEarly(roomTypeId: string, roomId: string): Promise<Reservation> {
    const early = await reserve(roomTypeId, 1, 2)
    await checkIn(early.id, roomId)
    return early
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

  test('提前入住后，房态看板「今天」显示该房间 occupied', async () => {
    const roomType = await createRoomType('提前入住看板房型')
    const roomA = await createRoom(roomType.id)

    // 入住前今天是可用的
    assert.equal(await boardStatus(day(0), roomA.id), 'available')

    await checkInEarly(roomType.id, roomA.id)

    assert.equal(
      await boardStatus(day(0), roomA.id),
      'occupied',
      '客人今天已住进去，看板不能还显示可用',
    )
  })

  test('提前入住后，门户同房型「今天」available 为 false', async () => {
    const roomType = await createRoomType('提前入住门户房型')
    const roomA = await createRoom(roomType.id)

    await checkInEarly(roomType.id, roomA.id)

    assert.equal(await publicAvailable(roomType.id, 0, 1), false, '今晚已被实际占用')
  })

  test('提前入住后，今天下单返回 409 INVENTORY_CONFLICT', async () => {
    const roomType = await createRoomType('提前入住下单房型')
    const roomA = await createRoom(roomType.id)

    await checkInEarly(roomType.id, roomA.id)

    const blocked = await book(roomType.id, 0, 1)
    assert.equal(blocked.status, 409, `当天下单必须被拒：${JSON.stringify(blocked.body)}`)
    assert.equal(blocked.body.code, 'INVENTORY_CONFLICT')
  })

  test('提前入住后查询计划入住日（明天）仍为 occupied', async () => {
    const roomType = await createRoomType('提前入住明日房型')
    const roomA = await createRoom(roomType.id)

    await checkInEarly(roomType.id, roomA.id)

    assert.equal(await boardStatus(day(1), roomA.id), 'occupied', '在住区间覆盖计划入住日')
    assert.equal(await publicAvailable(roomType.id, 1, 2), false, '计划入住那晚同样不可售')
    const blocked = await book(roomType.id, 1, 2)
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.code, 'INVENTORY_CONFLICT')
  })

  test('退房后当天：房间转待清洁、房型恢复可售，清洁后可下单并入住', async () => {
    const roomType = await createRoomType('提前入住退房房型')
    const roomA = await createRoom(roomType.id)

    const early = await checkInEarly(roomType.id, roomA.id)
    assert.equal(await boardStatus(day(0), roomA.id), 'occupied')

    await checkOut(early.id)

    assert.equal(
      await boardStatus(day(0), roomA.id),
      'needs_cleaning',
      '退房后房间转待清洁，不再是在住',
    )
    assert.equal(await publicAvailable(roomType.id, 0, 1), true, 'checked_out 不占库存')

    const cleaned = await manager.request<Room>('POST', `/admin/rooms/${roomA.id}/mark-clean`)
    assert.equal(cleaned.status, 200, JSON.stringify(cleaned.body))
    assert.equal(cleaned.body.cleaningStatus, 'clean')
    assert.equal(await boardStatus(day(0), roomA.id), 'available')

    const bookable = await book(roomType.id, 0, 1)
    assert.equal(bookable.status, 201, JSON.stringify(bookable.body))
    await checkIn(bookable.body.id, roomA.id)
  })

  test('同房型 2 间、仅 1 间提前入住：仍可售且可下单（供给够）', async () => {
    const roomType = await createRoomType('提前入住两间房型')
    const roomA = await createRoom(roomType.id)
    await createRoom(roomType.id)

    await checkInEarly(roomType.id, roomA.id)

    assert.equal(await boardStatus(day(0), roomA.id), 'occupied')
    assert.equal(await publicAvailable(roomType.id, 0, 1), true, '还有一间空房')
    const bookable = await book(roomType.id, 0, 1)
    assert.equal(bookable.status, 201, JSON.stringify(bookable.body))
  })

  test('不改变逾期未退的既有行为：今天仍显示入住中、仍占库存', async () => {
    const roomType = await createRoomType('逾期未退回归房型')
    const roomA = await createRoom(roomType.id)

    // 计划区间 [今天-3, 今天-1)，客人一直没退房
    const overdue = await reserve(roomType.id, -3, -1)
    await checkIn(overdue.id, roomA.id)

    assert.equal(await boardStatus(day(0), roomA.id), 'occupied', '逾期未退今天仍是在住')
    assert.equal(await publicAvailable(roomType.id, 0, 1), false, '逾期未退仍占住今晚')

    const blocked = await book(roomType.id, 0, 1)
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.code, 'INVENTORY_CONFLICT')
  })
})
