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
  enabled: boolean
}

interface AdminRoomType {
  id: string
  name: string
}

interface Room {
  id: string
  roomNumber: string
  roomTypeId: string
}

interface Reservation {
  id: string
  status: string
  checkinDate: string
  checkoutDate: string
}

/** 部署时区（`HOTEL_TIME_ZONE`）：与门店时区不同，模拟跨时区部署。 */
const DEPLOY_TIME_ZONE = 'America/Los_Angeles'
/** 门店时区：UTC+14，比洛杉矶快 21~22 小时，日期通常比部署时区早一天。 */
const STORE_TIME_ZONE = 'Pacific/Kiritimati'

/**
 * 维修校验必须用**门店时区**的「今天」，不能用部署时区。
 *
 * 历史缺陷：`PATCH /admin/rooms/:id` 的逐晚库存校验用 `todayInHotelTimeZone()`（部署时区）。
 * 跨时区门店的今天与部署时区的今天可能差一天，于是「按门店时区昨天应退的在住记录」
 * 被当成已退房，把备用房置维修就放行了，等给今天待入住的客人办入住才发现无房。
 *
 * 修复后统一走 `hotelToday(hotelId)`（读 `hotels.time_zone`，缺失/非法时回落部署时区）。
 * 本文件把部署时区设为 `America/Los_Angeles`，再用一家 `Pacific/Kiritimati` 的门店复现。
 */
describe('维修校验按门店时区判断今天', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let ops: Client
  let storeHotel: Hotel
  let storeManager: Client
  /** 门店时区（Kiritimati）的今天。 */
  let storeToday = ''
  /** 部署时区（Los Angeles）的今天：用于对照「旧口径会误判」。 */
  let deployToday = ''
  let addDays: (date: string, days: number) => string
  let nightDates: (checkin: string, checkout: string) => string[]
  let todayInTimeZone: (timeZone: string) => string
  let config: { hotelTimeZone: string }
  let hotelToday: (hotelId: string) => string

  const stamp = `${Date.now()}`
  let roomNumberCounter = 3000

  async function createHotel(label: string, timeZone: string): Promise<Hotel> {
    const created = await ops.request<Hotel>('POST', '/admin/hotels', {
      body: {
        name: `${label}-${stamp}`,
        address: '时区测试路 1 号',
        timeZone,
        currency: 'CNY',
        enabled: true,
      },
    })
    assert.equal(created.status, 201, `创建门店失败：${JSON.stringify(created.body)}`)
    return created.body
  }

  /** 在指定门店建一个经理账号并登录，返回该门店视角的客户端。 */
  async function managerFor(hotelId: string, label: string): Promise<Client> {
    const username = `tz-${label}-${stamp}`
    const password = `TzManager@${stamp}`
    const created = await ops.request<ErrorBody>('POST', '/admin/staff', {
      body: {
        username,
        displayName: `时区经理 ${label}`,
        role: 'manager',
        enabled: true,
        password,
        hotelId,
      },
    })
    assert.equal(created.status, 201, `创建员工失败：${JSON.stringify(created.body)}`)
    const client = createClient(baseUrl)
    assert.equal((await login(client, username, password)).status, 200)
    return client
  }

  async function createRoomType(client: Client, name: string): Promise<AdminRoomType> {
    const created = await client.request<AdminRoomType>('POST', '/admin/room-types', {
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

  async function createRoom(client: Client, roomTypeId: string): Promise<Room> {
    roomNumberCounter += 1
    const created = await client.request<Room>('POST', '/admin/rooms', {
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
    client: Client,
    roomTypeId: string,
    checkinDate: string,
    checkoutDate: string,
  ): Promise<Reservation> {
    const response = await client.request<Reservation>('POST', '/admin/reservations', {
      body: {
        roomTypeId,
        checkinDate,
        checkoutDate,
        guestCount: 1,
        contactName: '时区住客',
        contactPhone: '13900000031',
      },
      idempotencyKey: nextIdempotencyKey('timezone'),
    })
    assert.equal(response.status, 201, `创建预订失败：${JSON.stringify(response.body)}`)
    return response.body
  }

  async function checkIn(client: Client, reservationId: string, roomId: string): Promise<void> {
    const response = await client.request<Reservation>(
      'POST',
      `/admin/reservations/${reservationId}/check-in`,
      { body: { roomId }, idempotencyKey: nextIdempotencyKey('timezone-checkin') },
    )
    assert.equal(response.status, 200, `办理入住失败：${JSON.stringify(response.body)}`)
  }

  function setMaintenance(
    client: Client,
    roomId: string,
  ): Promise<{ status: number; body: Room & Partial<ErrorBody> }> {
    return client.request<Room & Partial<ErrorBody>>('PATCH', `/admin/rooms/${roomId}`, {
      body: { maintenance: true },
    })
  }

  /**
   * 旧口径（部署时区）对同一批数据会给出的结论。
   *
   * 这里刻意重写一遍历史实现：`checked_in` 的占用右端 = `max(离店日, 部署今天 + 1)`，
   * 逐晚比较需求与变更后供给。用来证明「按部署时区算会放行，实际按门店时区拦下了」。
   */
  function legacyDeployTimeZoneVerdict(args: {
    overdue: { checkin: string; checkout: string }
    arrival: { checkin: string; checkout: string }
    supply: number
  }): 'block' | 'allow' {
    const endOf = (row: { checkout: string }): string =>
      row.checkout > deployToday ? row.checkout : addDays(deployToday, 1)
    const from =
      args.overdue.checkin < args.arrival.checkin ? args.overdue.checkin : args.arrival.checkin
    const to = endOf(args.overdue) > endOf(args.arrival) ? endOf(args.overdue) : endOf(args.arrival)
    for (const night of nightDates(from, to)) {
      let demand = 0
      if (args.overdue.checkin <= night && night < endOf(args.overdue)) {
        demand += 1
      }
      if (args.arrival.checkin <= night && night < endOf(args.arrival)) {
        demand += 1
      }
      if (demand > args.supply) {
        return 'block'
      }
    }
    return 'allow'
  }

  before(async () => {
    dir = prepareEnv()
    // 部署时区与门店时区故意设成不同的两片大陆
    process.env.HOTEL_TIME_ZONE = DEPLOY_TIME_ZONE
    const [{ createApp }, { runMigrations }, { seedDemoData }, dates, configModule, availability] =
      await Promise.all([
        import('../src/app.ts'),
        import('../src/db/migrate.ts'),
        import('../src/db/seed.ts'),
        import('../src/lib/date.ts'),
        import('../src/config.ts'),
        import('../src/modules/shared/availability.ts'),
      ])
    runMigrations()
    seedDemoData()
    const server = await startServer(createApp())
    close = server.close
    baseUrl = server.baseUrl

    config = configModule.config
    addDays = dates.addDays
    nightDates = dates.nightDates
    todayInTimeZone = dates.todayInTimeZone
    hotelToday = availability.hotelToday
    deployToday = dates.todayInTimeZone(config.hotelTimeZone)
    storeToday = dates.todayInTimeZone(STORE_TIME_ZONE)

    ops = createClient(baseUrl)
    assert.equal((await login(ops, 'ops', 'OpsAdmin@2026')).status, 200)
    storeHotel = await createHotel('跨时区门店', STORE_TIME_ZONE)
    storeManager = await managerFor(storeHotel.id, 'store')
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('hotelToday 读门店时区；门店缺失或时区非法时回落部署时区', async () => {
    assert.equal(config.hotelTimeZone, DEPLOY_TIME_ZONE, '部署时区按用例设定生效')
    assert.equal(hotelToday(storeHotel.id), storeToday, '取的是门店时区的今天')
    assert.equal(hotelToday('hotel-not-exists'), deployToday, '门店缺失时回落部署时区')

    const { getDb } = await import('../src/db/index.ts')
    getDb()
      .prepare('UPDATE hotels SET time_zone = ? WHERE id = ?')
      .run('Not/AZone', storeHotel.id)
    assert.equal(hotelToday(storeHotel.id), deployToday, '时区非法时回落部署时区')
    getDb()
      .prepare('UPDATE hotels SET time_zone = ? WHERE id = ?')
      .run(STORE_TIME_ZONE, storeHotel.id)
    assert.equal(hotelToday(storeHotel.id), storeToday, '恢复门店时区')

    // 无论何时运行，总能找到一家「今天」与部署时区不同日的门店
    // （UTC 偏移最多相差 26 小时，不可能全世界的日期都一样）：
    // 用它断言 hotelToday 读的是门店行而不是 config.hotelTimeZone。
    const differingZone = [STORE_TIME_ZONE, 'Pacific/Midway'].find(
      (timeZone) => todayInTimeZone(timeZone) !== deployToday,
    )
    assert.ok(differingZone, '总有一个门店时区与部署时区不同日')
    const differingHotel = await createHotel('异日门店', differingZone)
    assert.equal(hotelToday(differingHotel.id), todayInTimeZone(differingZone))
    assert.notEqual(hotelToday(differingHotel.id), deployToday, '没有使用部署时区的今天')
  })

  test('按门店时区「昨天应退 + 今天待入住」：把备用房置维修 409，且日期指向门店的今天', async () => {
    const roomType = await createRoomType(storeManager, '跨时区房型')
    const roomA = await createRoom(storeManager, roomType.id)
    const roomB = await createRoom(storeManager, roomType.id)

    const overdueCheckout = addDays(storeToday, -1)
    const overdue = await reserve(
      storeManager,
      roomType.id,
      addDays(storeToday, -2),
      overdueCheckout,
    )
    await checkIn(storeManager, overdue.id, roomA.id)
    const arrival = await reserve(storeManager, roomType.id, storeToday, addDays(storeToday, 1))

    const blocked = await setMaintenance(storeManager, roomB.id)
    assert.equal(
      blocked.status,
      409,
      `逾期未退仍占住门店的今天，减掉 B 会让今天的客人无房：${JSON.stringify(blocked.body)}`,
    )
    assert.equal(blocked.body.code, 'INVALID_STATE')
    assert.match(blocked.body.message ?? '', new RegExp(storeToday), 'message 要指出门店时区的今天')
    assert.match(blocked.body.message ?? '', /库存|入住/)

    // 同一批数据若按部署时区解释：部署时区还停在「门店的昨天」，
    // 逾期记录会被当作已退房（窗口在门店今天之前结束），需求只剩今天那笔，
    // 供给 1 间也够 → 旧口径会放行。实际返回 409，说明用的是门店时区。
    const legacy = legacyDeployTimeZoneVerdict({
      overdue: { checkin: addDays(storeToday, -2), checkout: overdueCheckout },
      arrival: { checkin: arrival.checkinDate, checkout: arrival.checkoutDate },
      supply: 1,
    })
    if (storeToday !== deployToday) {
      assert.equal(
        legacy,
        'allow',
        `按部署时区算会把这次置维修误判为可放行（门店今天 ${storeToday}，部署今天 ${deployToday}）`,
      )
    } else {
      // Kiritimati（UTC+14）与洛杉矶（UTC-8）相差 21~22 小时，
      // 每天有约 2~3 小时两者落在同一天（Kiritimati 21:00 之后）。此时两种口径的
      // 占用窗口必然完全相同，构造不出差异 —— 那种时刻由上一个用例的
      // 「异日门店」断言负责证明 hotelToday 读的是门店时区。
      assert.equal(legacy, 'block', '同日时两种口径一致，都该拦下')
    }
    assert.equal(blocked.status, 409, '实际按门店时区拦截')
  })

  test('对照：门店时区与部署时区一致时，200 / 409 判断正确', async () => {
    const alignedHotel = await createHotel('同时区门店', DEPLOY_TIME_ZONE)
    const client = await managerFor(alignedHotel.id, 'aligned')
    const today = deployToday

    const roomType = await createRoomType(client, '同时区房型')
    const roomA = await createRoom(client, roomType.id)
    const roomB = await createRoom(client, roomType.id)
    const roomC = await createRoom(client, roomType.id)

    const overdue = await reserve(client, roomType.id, addDays(today, -2), addDays(today, -1))
    await checkIn(client, overdue.id, roomA.id)
    await reserve(client, roomType.id, today, addDays(today, 1))

    // 需求 2（逾期占用 + 今天待入住），变更后供给 2（A、B）→ 允许
    const allowed = await setMaintenance(client, roomC.id)
    assert.equal(allowed.status, 200, `供给仍够时不该误拒：${JSON.stringify(allowed.body)}`)

    // 再减一间后供给只剩 1，今天的 2 条需求安置不下 → 409
    const blocked = await setMaintenance(client, roomB.id)
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body))
    assert.equal(blocked.body.code, 'INVALID_STATE')
    assert.match(blocked.body.message ?? '', new RegExp(today))
  })
})
