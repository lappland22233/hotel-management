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

interface AdminRoomType {
  id: string
  name: string
  currency: string
  nightlyRateCents: number
}

interface RevenueReport {
  hotelId: string
  currency: string
  nights: number
  reservations: number
  totalCents: number
  byDate: Array<{ date: string; nights: number; amountCents: number }>
  byRoomType: Array<{ roomTypeId: string; nights: number; amountCents: number }>
  converted?: { currency: string; ratePerCny: number; totalCents: number }
}

/**
 * 营收报表在**非人民币门店**下的本币口径。
 *
 * 历史缺陷：先把房型金额按 `amount / ratePerCny(房型币种)` 折成「CNY 分」，
 * 再把结果标成 `hotel.currency`。USD 门店里 100 USD/晚 会被算成 71839 分 CNY 却标成 USD，
 * 报表显示 7.18 USD（应为 100 USD）。
 *
 * 修复后的口径（见 API.md「营收报表与导出」）：以 CNY 为中转的通用换算
 * `amountBase = fromCny(toCny(amount, 房型币种), 门店本币)`，
 * `converted.totalCents = round(toCny(totalCents, 本币) × ratePerCny(target))`
 * （从**已展示的** `totalCents` 反算，同币种先判等短路，保证两个合计严格相等），
 * 任一环节缺汇率整单 400，`currency` 必须等于 `hotels.currency`。
 *
 * 汇率用种子里的 USD = 0.1392（1 CNY 兑换 0.1392 USD），用例显式覆盖以保证可复现。
 */
describe('营收报表：非人民币门店的本币金额与币种', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let addDays: (date: string, days: number) => string
  let today = ''
  let ops: Client
  let manager: Client

  const RATE_USD = 0.1392
  const RATE_EUR = 0.1286
  const usd100Cents = 10_000

  // 各用例使用互不重叠的远期窗口，避免互相污染
  const W_USD_HOTEL = 300
  const W_CNY_HOTEL_USD_TYPE = 320
  const W_CHF_HOTEL = 330
  const W_EUR_HOTEL = 340
  const W_CNY_HOTEL_EUR_TYPE_3N = 350
  const W_USD_HOTEL_3N = 360
  const W_CNY_HOTEL_3N = 370

  /** 逐晚 3333 分：三晚累加后与「未取整总额再取整」会差 1 分，用来暴露同币种两个合计的偏差。 */
  const ODD_NIGHTLY_CENTS = 3333

  let usdHotel: Hotel
  let chfHotel: Hotel
  let eurHotel: Hotel

  function day(offset: number): string {
    return addDays(today, offset)
  }

  async function signIn(username: string, password: string): Promise<Client> {
    const client = createClient(baseUrl)
    const response = await login(client, username, password)
    assert.equal(response.status, 200, `${username} 登录失败`)
    return client
  }

  async function setRate(currency: string, ratePerCny: number): Promise<void> {
    const response = await ops.request('PUT', `/admin/exchange-rates/${currency}`, {
      body: { ratePerCny },
    })
    assert.equal(response.status, 200, `设置 ${currency} 汇率失败`)
  }

  /** 通过门店列表读出 `hotels.currency`，用来断言报表币种与门店本币一致。 */
  async function hotelCurrency(hotelId: string): Promise<string> {
    const response = await ops.request<{ items: Hotel[] }>('GET', '/admin/hotels')
    assert.equal(response.status, 200)
    const hotel = response.body.items.find((item) => item.id === hotelId)
    assert.ok(hotel, `门店 ${hotelId} 不存在`)
    return hotel.currency
  }

  async function createHotel(name: string, currency: string): Promise<Hotel> {
    const created = await ops.request<Hotel>('POST', '/admin/hotels', {
      body: { name, address: '', timeZone: 'Asia/Shanghai', currency, enabled: true },
    })
    assert.equal(created.status, 201, `创建门店失败：${JSON.stringify(created.body)}`)
    return created.body
  }

  /** 在指定门店里建一个「单房型 + 单房间 + 一条 `nights` 晚预订」的最小可报表场景。 */
  async function seedStay(options: {
    hotelId: string
    roomTypeName: string
    roomNumber: string
    currency: string
    nightlyRateCents: number
    nightOffset: number
    nights?: number
  }): Promise<AdminRoomType> {
    const roomType = await ops.request<AdminRoomType>('POST', '/admin/room-types', {
      body: {
        name: options.roomTypeName,
        bedType: '1 张 1.8 米大床',
        capacity: 2,
        nightlyRateCents: options.nightlyRateCents,
        currency: options.currency,
        enabled: true,
        hotelId: options.hotelId,
      },
    })
    assert.equal(roomType.status, 201, `创建房型失败：${JSON.stringify(roomType.body)}`)

    const room = await ops.request('POST', '/admin/rooms', {
      body: {
        roomNumber: options.roomNumber,
        roomTypeId: roomType.body.id,
        floor: '9',
        enabled: true,
        hotelId: options.hotelId,
      },
    })
    assert.equal(room.status, 201, `创建房间失败：${JSON.stringify(room.body)}`)

    const reservation = await ops.request('POST', '/admin/reservations', {
      body: {
        roomTypeId: roomType.body.id,
        checkinDate: day(options.nightOffset),
        checkoutDate: day(options.nightOffset + (options.nights ?? 1)),
        guestCount: 1,
        contactName: '门店本位币测试',
        contactPhone: '13800000077',
        hotelId: options.hotelId,
      },
      idempotencyKey: nextIdempotencyKey('report-base-currency'),
    })
    assert.equal(reservation.status, 201, `创建预订失败：${JSON.stringify(reservation.body)}`)
    return roomType.body
  }

  async function revenue(query: string): Promise<RevenueReport> {
    const response = await ops.request<RevenueReport>('GET', '/admin/reports/revenue', { query })
    assert.equal(response.status, 200, `报表查询失败：${JSON.stringify(response.body)}`)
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
    addDays = dates.addDays
    today = dates.todayInHotelTimeZone()

    ops = await signIn('ops', 'OpsAdmin@2026')
    manager = await signIn('manager', 'Manager@2026')

    // 汇率固定为种子值，避免依赖外部状态
    await setRate('USD', RATE_USD)
    await setRate('EUR', RATE_EUR)

    usdHotel = await createHotel('美元门店', 'USD')
    chfHotel = await createHotel('法郎门店', 'CHF')
    eurHotel = await createHotel('欧元门店', 'EUR')

    await seedStay({
      hotelId: usdHotel.id,
      roomTypeName: '美元房型-100',
      roomNumber: 'U901',
      currency: 'USD',
      nightlyRateCents: usd100Cents,
      nightOffset: W_USD_HOTEL,
    })
    // CNY 门店 + USD 房型：本币金额应是 718.39 元，而不是 100 元
    await seedStay({
      hotelId: 'hotel-main',
      roomTypeName: '本币门店的美元房型',
      roomNumber: '951',
      currency: 'USD',
      nightlyRateCents: usd100Cents,
      nightOffset: W_CNY_HOTEL_USD_TYPE,
    })
    // CHF 没有任何汇率：门店本币缺汇率
    await seedStay({
      hotelId: chfHotel.id,
      roomTypeName: '法郎门店的人民币房型',
      roomNumber: 'C901',
      currency: 'CNY',
      nightlyRateCents: usd100Cents,
      nightOffset: W_CHF_HOTEL,
    })
    // EUR 有汇率：用于「临时删除门店本币汇率」的用例
    await seedStay({
      hotelId: eurHotel.id,
      roomTypeName: '欧元房型-100',
      roomNumber: 'E901',
      currency: 'EUR',
      nightlyRateCents: usd100Cents,
      nightOffset: W_EUR_HOTEL,
    })
    // 以下三组都用「逐晚 3333 分 × 3 晚」：逐晚取整后累加与「未取整总额再取整」会差 1 分，
    // 用来确认同币种下 converted.totalCents 与 totalCents 严格相等。
    await seedStay({
      hotelId: 'hotel-main',
      roomTypeName: '本币门店的欧元房型-3333',
      roomNumber: '952',
      currency: 'EUR',
      nightlyRateCents: ODD_NIGHTLY_CENTS,
      nightOffset: W_CNY_HOTEL_EUR_TYPE_3N,
      nights: 3,
    })
    await seedStay({
      hotelId: usdHotel.id,
      roomTypeName: '美元房型-3333',
      roomNumber: 'U902',
      currency: 'USD',
      nightlyRateCents: ODD_NIGHTLY_CENTS,
      nightOffset: W_USD_HOTEL_3N,
      nights: 3,
    })
    await seedStay({
      hotelId: 'hotel-main',
      roomTypeName: '人民币房型-3333',
      roomNumber: '953',
      currency: 'CNY',
      nightlyRateCents: ODD_NIGHTLY_CENTS,
      nightOffset: W_CNY_HOTEL_3N,
      nights: 3,
    })
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('USD 门店 + 100 USD/晚：本币金额是 10000 分 USD，且 currency 等于 hotels.currency', async () => {
    const report = await revenue(
      `hotelId=${usdHotel.id}&from=${day(W_USD_HOTEL)}&to=${day(W_USD_HOTEL + 1)}`,
    )

    const hotelBase = await hotelCurrency(usdHotel.id)
    assert.equal(hotelBase, 'USD')
    assert.equal(report.currency, 'USD', '报表币种必须是门店本币')
    assert.equal(report.currency, hotelBase, 'currency 与 hotels.currency 必须一致')
    assert.equal(report.nights, 1)
    assert.equal(report.totalCents, usd100Cents, '100 USD 就该是 10000 分 USD，不能被当成 CNY')
    assert.equal(report.byDate[0]?.amountCents, usd100Cents)
    assert.equal(report.byRoomType[0]?.amountCents, usd100Cents)

    const dateSum = report.byDate.reduce((sum, entry) => sum + entry.amountCents, 0)
    const typeSum = report.byRoomType.reduce((sum, entry) => sum + entry.amountCents, 0)
    assert.equal(dateSum, report.totalCents)
    assert.equal(typeSum, report.totalCents)
  })

  test('USD 门店 displayCurrency=CNY：converted 以 CNY 计价，约为 718.39 元', async () => {
    const report = await revenue(
      `hotelId=${usdHotel.id}&from=${day(W_USD_HOTEL)}&to=${day(W_USD_HOTEL + 1)}&displayCurrency=CNY`,
    )

    assert.equal(report.totalCents, usd100Cents, '本币口径不受 displayCurrency 影响')
    assert.ok(report.converted, 'CNY 是汇率基准币种，必须有 converted')
    assert.equal(report.converted?.currency, 'CNY', 'converted 的币种与金额必须同币种')
    assert.equal(report.converted?.ratePerCny, 1)

    // 100 USD ÷ 0.1392 = 718.3908… CNY，按分四舍五入
    const expectedCents = Math.round(usd100Cents / RATE_USD)
    assert.ok(
      Math.abs((report.converted?.totalCents ?? 0) - expectedCents) <= 1,
      `converted.totalCents 应在 ${expectedCents} 附近（允许 1 分误差），实际 ${report.converted?.totalCents}`,
    )
    assert.ok(
      Math.abs((report.converted?.totalCents ?? 0) / 100 - 718.39) <= 0.01,
      '折算后应约为 718.39 元',
    )
  })

  test('CNY 门店 + 100 USD/晚：折成本币 718.39 元（不是 10000 分）', async () => {
    const report = await revenue(
      `from=${day(W_CNY_HOTEL_USD_TYPE)}&to=${day(W_CNY_HOTEL_USD_TYPE + 1)}`,
    )

    assert.equal(report.currency, 'CNY')
    assert.equal(report.currency, await hotelCurrency('hotel-main'))
    const expected = Math.round(usd100Cents / RATE_USD)
    assert.ok(
      Math.abs(report.totalCents - expected) <= 1,
      `100 USD 应折成约 ${expected} 分 CNY，实际 ${report.totalCents}`,
    )
    assert.notEqual(report.totalCents, usd100Cents, '不能把外币金额直接当本币累加')

    // 再折回 USD 应回到 10000 分附近（中转换算可逆）
    const backToUsd = await revenue(
      `from=${day(W_CNY_HOTEL_USD_TYPE)}&to=${day(W_CNY_HOTEL_USD_TYPE + 1)}&displayCurrency=USD`,
    )
    assert.equal(backToUsd.converted?.currency, 'USD')
    assert.ok(
      Math.abs((backToUsd.converted?.totalCents ?? 0) - usd100Cents) <= 1,
      `折回 USD 应约为 ${usd100Cents} 分，实际 ${backToUsd.converted?.totalCents}`,
    )
  })

  test('缺目标币种汇率：整单 400，message 指出缺失的币种', async () => {
    const missingTarget = await ops.request<ErrorBody>('GET', '/admin/reports/revenue', {
      query: `hotelId=${usdHotel.id}&from=${day(W_USD_HOTEL)}&to=${day(W_USD_HOTEL + 1)}&displayCurrency=GBP`,
    })
    assert.equal(missingTarget.status, 400)
    assert.equal(missingTarget.body.code, 'VALIDATION_ERROR')
    assert.match(missingTarget.body.message, /GBP/)

    // 导出走同一口径
    const exported = await ops.requestRaw('GET', '/admin/reports/revenue/export', {
      query: `hotelId=${usdHotel.id}&from=${day(W_USD_HOTEL)}&to=${day(W_USD_HOTEL + 1)}&displayCurrency=GBP&format=csv`,
    })
    assert.equal(exported.status, 400)
  })

  test('缺门店本币汇率：整单 400，message 指出门店本币', async () => {
    const response = await ops.request<ErrorBody>('GET', '/admin/reports/revenue', {
      query: `hotelId=${chfHotel.id}&from=${day(W_CHF_HOTEL)}&to=${day(W_CHF_HOTEL + 1)}`,
    })
    assert.equal(response.status, 400, '门店本币 CHF 没有汇率，不能按 1:1 静默计入')
    assert.equal(response.body.code, 'VALIDATION_ERROR')
    assert.match(response.body.message, /CHF/)
  })

  test('临时删除门店本币的汇率后同样 400，恢复汇率后报表正常', async () => {
    const before = await revenue(`hotelId=${eurHotel.id}&from=${day(W_EUR_HOTEL)}&to=${day(W_EUR_HOTEL + 1)}`)
    assert.equal(before.currency, 'EUR')
    assert.equal(before.totalCents, usd100Cents, 'EUR 门店的 100 EUR/晚仍是 10000 分 EUR')

    const { getDb } = await import('../src/db/index.ts')
    assert.equal(
      getDb().prepare('DELETE FROM exchange_rates WHERE currency = ?').run('EUR').changes,
      1,
    )
    try {
      const missingBase = await ops.request<ErrorBody>('GET', '/admin/reports/revenue', {
        query: `hotelId=${eurHotel.id}&from=${day(W_EUR_HOTEL)}&to=${day(W_EUR_HOTEL + 1)}`,
      })
      assert.equal(missingBase.status, 400)
      assert.equal(missingBase.body.code, 'VALIDATION_ERROR')
      assert.match(missingBase.body.message, /EUR/)
    } finally {
      await setRate('EUR', RATE_EUR)
    }

    const restored = await revenue(
      `hotelId=${eurHotel.id}&from=${day(W_EUR_HOTEL)}&to=${day(W_EUR_HOTEL + 1)}`,
    )
    assert.equal(restored.totalCents, usd100Cents)
  })

  test('CSV 表头按门店本币动态生成：非 CNY 门店写「金额（USD 元）」', async () => {
    const raw = await ops.requestRaw('GET', '/admin/reports/revenue/export', {
      query: `hotelId=${usdHotel.id}&from=${day(W_USD_HOTEL)}&to=${day(W_USD_HOTEL + 1)}&format=csv`,
    })
    assert.equal(raw.status, 200)
    const lines = raw.text.replace(/^\uFEFF/, '').split('\r\n')
    lines.pop()

    assert.equal(lines[0], '日期,房晚数,金额（USD 元）')
    assert.equal(lines[1], `${day(W_USD_HOTEL)},1,100.00`, '本币金额就是 100.00 USD')
    assert.equal(lines[4], '房型,房晚数,金额（USD 元）')
    assert.equal(lines[5], '美元房型-100,1,100.00')
    assert.equal(lines[7], '合计,1,100.00')

    // 本币仍是 CNY 时沿用原表头，保持既有契约
    const cny = await manager.requestRaw('GET', '/admin/reports/revenue/export', {
      query: `from=${day(W_CNY_HOTEL_USD_TYPE)}&to=${day(W_CNY_HOTEL_USD_TYPE + 1)}&format=csv`,
    })
    assert.equal(cny.status, 200)
    assert.equal(cny.text.replace(/^\uFEFF/, '').split('\r\n')[0], '日期,房晚数,金额（本币元）')
  })

  /**
   * 同币种报表只能有一个合计。
   *
   * 历史缺陷：`converted.totalCents` 由**未取整**的 CNY 中转总额反算，
   * 而 `totalCents` 是逐晚取整后的累加，同币种时会差 1 分（9.99 与 10.00）。
   * 修复后 converted 从已展示的 `totalCents` 反算，同币种先判等短路，严格相等。
   */
  test('门店 CNY + displayCurrency=CNY：converted.totalCents 与 totalCents 严格相等', async () => {
    // 房型币种是 EUR，逐晚折成本币后再取整：25918 × 3 = 77754，
    // 而「未取整总额」25917.57 × 3 取整是 77753 —— 旧口径正好差 1 分。
    const report = await revenue(
      `from=${day(W_CNY_HOTEL_EUR_TYPE_3N)}&to=${day(W_CNY_HOTEL_EUR_TYPE_3N + 2)}&displayCurrency=CNY`,
    )

    const perNight = Math.round(ODD_NIGHTLY_CENTS / RATE_EUR)
    const expectedTotal = perNight * 3
    assert.equal(report.currency, 'CNY')
    assert.equal(report.nights, 3)
    assert.equal(report.totalCents, expectedTotal, `逐晚取整后累加应为 ${expectedTotal} 分`)
    assert.equal(report.converted?.currency, 'CNY')
    assert.equal(report.converted?.ratePerCny, 1)
    assert.equal(
      report.converted?.totalCents,
      report.totalCents,
      '同币种必须严格相等，不能出现两个合计',
    )
    // 旧口径（未取整总额再取整）确实会差 1 分，证明这个用例能拦住回归
    assert.notEqual(
      Math.round((ODD_NIGHTLY_CENTS / RATE_EUR) * 3),
      report.converted?.totalCents,
      'converted 不能再从未取整的中转总额反算',
    )

    // 纯 CNY 房型（无需换算）同样严格相等
    const plain = await revenue(
      `from=${day(W_CNY_HOTEL_3N)}&to=${day(W_CNY_HOTEL_3N + 2)}&displayCurrency=CNY`,
    )
    assert.equal(plain.totalCents, ODD_NIGHTLY_CENTS * 3)
    assert.equal(plain.converted?.totalCents, plain.totalCents)
  })

  test('门店 USD + displayCurrency=USD：converted.totalCents 与 totalCents 严格相等', async () => {
    const report = await revenue(
      `hotelId=${usdHotel.id}&from=${day(W_USD_HOTEL_3N)}&to=${day(W_USD_HOTEL_3N + 2)}&displayCurrency=USD`,
    )

    assert.equal(report.currency, 'USD')
    assert.equal(report.nights, 3)
    assert.equal(report.totalCents, ODD_NIGHTLY_CENTS * 3, '100 USD/晚的房型仍是整数分本币')
    assert.equal(report.converted?.currency, 'USD')
    assert.equal(report.converted?.totalCents, report.totalCents)
  })

  test('门店 CNY + displayCurrency=USD：与本币金额按汇率换算一致（允许 1 分）', async () => {
    const report = await revenue(
      `from=${day(W_CNY_HOTEL_3N)}&to=${day(W_CNY_HOTEL_3N + 2)}&displayCurrency=USD`,
    )

    const expected = Math.round(report.totalCents * RATE_USD)
    assert.equal(report.converted?.currency, 'USD')
    assert.equal(report.converted?.ratePerCny, RATE_USD)
    assert.ok(
      Math.abs((report.converted?.totalCents ?? 0) - expected) <= 1,
      `converted.totalCents 应在 ${expected} 附近（允许 1 分误差），实际 ${report.converted?.totalCents}`,
    )
    // 反算回本币也应在 1 分内（跨币种允许四舍五入误差，但口径必须一致）
    const back = Math.round((report.converted?.totalCents ?? 0) / RATE_USD)
    assert.ok(Math.abs(back - report.totalCents) <= 1)
  })

  test('三口径相等：byDate / byRoomType / totalCents 累加结果一致（3 晚回归）', async () => {
    for (const query of [
      `from=${day(W_CNY_HOTEL_EUR_TYPE_3N)}&to=${day(W_CNY_HOTEL_EUR_TYPE_3N + 2)}`,
      `hotelId=${usdHotel.id}&from=${day(W_USD_HOTEL_3N)}&to=${day(W_USD_HOTEL_3N + 2)}`,
      `from=${day(W_CNY_HOTEL_3N)}&to=${day(W_CNY_HOTEL_3N + 2)}`,
    ]) {
      const report = await revenue(query)
      const dateSum = report.byDate.reduce((sum, entry) => sum + entry.amountCents, 0)
      const typeSum = report.byRoomType.reduce((sum, entry) => sum + entry.amountCents, 0)
      assert.equal(report.nights, 3)
      assert.equal(
        report.byDate.reduce((sum, entry) => sum + entry.nights, 0),
        3,
        '房晚数也要与合计一致',
      )
      assert.equal(dateSum, report.totalCents, `byDate 与合计不一致：${query}`)
      assert.equal(typeSum, report.totalCents, `byRoomType 与合计不一致：${query}`)
    }
  })
})
