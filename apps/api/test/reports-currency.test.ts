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
 * 营收报表的跨币种折算。
 *
 * 口径（API.md「营收报表与导出」）：金额先按 `amount / ratePerCny(房型币种)` 折成本币，
 * `byDate` / `byRoomType` / `totalCents` 一律是本币分，`displayCurrency` 再从本币换算。
 * 房型币种缺少汇率时必须整单 400，绝不按 1:1 静默算错。
 *
 * 各用例把自己的房晚放在互不重叠的远期窗口，汇率用 PUT 显式覆盖种子值。
 */
describe('营收报表跨币种折算', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let addDays: (date: string, days: number) => string
  let today = ''
  let manager: Client
  let ops: Client

  // 各房间号递增，避免与演示数据或其它用例冲突
  const W_USD_1 = 400
  const W_USD_2 = 460
  const W_GBP = 420
  const W_CNY = 440

  const usd100Cents = 10_000
  const usd200Cents = 20_000
  const gbpCents = 20_000
  const twinCents = 78_000

  let usd100: AdminRoomType
  let usd200: AdminRoomType
  let gbp: AdminRoomType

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

  async function createRoomType(
    name: string,
    currency: string,
    nightlyRateCents: number,
    roomNumber: string,
  ): Promise<AdminRoomType> {
    const created = await manager.request<AdminRoomType>('POST', '/admin/room-types', {
      body: {
        name,
        bedType: '1 张 1.8 米大床',
        capacity: 2,
        nightlyRateCents,
        currency,
        enabled: true,
      },
    })
    assert.equal(created.status, 201, `创建房型失败：${JSON.stringify(created.body)}`)

    const room = await manager.request('POST', '/admin/rooms', {
      body: { roomNumber, roomTypeId: created.body.id, floor: '9', enabled: true },
    })
    assert.equal(room.status, 201, `创建房间失败：${JSON.stringify(room.body)}`)
    return created.body
  }

  async function createReservation(
    roomTypeId: string,
    checkinOffset: number,
    nights = 1,
  ): Promise<void> {
    const response = await manager.request('POST', '/admin/reservations', {
      body: {
        roomTypeId,
        checkinDate: day(checkinOffset),
        checkoutDate: day(checkinOffset + nights),
        guestCount: 2,
        contactName: '外币报表测试',
        contactPhone: '13800000066',
      },
      idempotencyKey: nextIdempotencyKey('report-currency'),
    })
    assert.equal(response.status, 201, `创建预订失败：${JSON.stringify(response.body)}`)
  }

  async function revenue(query: string): Promise<RevenueReport> {
    const response = await manager.request<RevenueReport>('GET', '/admin/reports/revenue', {
      query,
    })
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

    manager = await signIn('manager', 'Manager@2026')
    ops = await signIn('ops', 'OpsAdmin@2026')

    // 汇率：1 CNY = 1 USD、1 CNY = 0.5 EUR（覆盖种子里的演示汇率）
    await setRate('USD', 1)
    await setRate('EUR', 0.5)

    usd100 = await createRoomType('外币-100美元房', 'USD', usd100Cents, '901')
    usd200 = await createRoomType('外币-200美元房', 'USD', usd200Cents, '902')
    gbp = await createRoomType('外币-200英镑房', 'GBP', gbpCents, '903')

    await createReservation(usd100.id, W_USD_1)
    await createReservation(usd200.id, W_USD_2)
    await createReservation(gbp.id, W_GBP)
    // 同一窗口里再放一条本币预订：验证缺汇率的行会让整单失败，而不是只跳过该行
    await createReservation('deluxe-king', W_GBP)
    await createReservation('deluxe-twin', W_CNY)
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('USD 房型按汇率折成本币：100 USD → 本币 100 元，displayCurrency=EUR → 50.00 EUR', async () => {
    assert.equal(usd100.currency, 'USD')
    const report = await revenue(
      `from=${day(W_USD_1)}&to=${day(W_USD_1 + 1)}&displayCurrency=EUR`,
    )

    assert.equal(report.currency, 'CNY', '报表币种始终是门店本币')
    assert.equal(report.nights, 1)
    assert.equal(report.totalCents, usd100Cents, '100 USD / 1 = 本币 100 元（10000 分）')
    assert.equal(report.byDate[0]?.amountCents, usd100Cents, 'byDate 也是本币分')
    assert.equal(report.byRoomType[0]?.amountCents, usd100Cents, 'byRoomType 也是本币分')

    assert.ok(report.converted, 'EUR 有汇率时应返回 converted')
    assert.equal(report.converted?.currency, 'EUR')
    assert.equal(report.converted?.ratePerCny, 0.5)
    assert.equal(report.converted?.totalCents, 5_000, '本币 100 元 × 0.5 = 50.00 EUR')
  })

  test('报表 CSV 用本币金额，表头注明「金额（本币元）」', async () => {
    const raw = await manager.requestRaw('GET', '/admin/reports/revenue/export', {
      query: `from=${day(W_USD_1)}&to=${day(W_USD_1 + 1)}&format=csv`,
    })
    assert.equal(raw.status, 200)
    const lines = raw.text.replace(/^\uFEFF/, '').split('\r\n')
    lines.pop()

    assert.equal(lines[0], '日期,房晚数,金额（本币元）')
    assert.equal(lines[1], `${day(W_USD_1)},1,100.00`, 'USD 房价按汇率折成本币后再输出')
    assert.equal(lines[2], `${day(W_USD_1 + 1)},0,0.00`, '日期列到 to 当天（含尾）')
    assert.equal(lines[3], '', '按日明细与按房型明细之间是空行')
    assert.equal(lines[4], '房型,房晚数,金额（本币元）')
    assert.equal(lines[5], '外币-100美元房,1,100.00')
    assert.equal(lines[6], '')
    assert.equal(lines[7], '合计,1,100.00')
  })

  test('人民币房型的报表结果保持不变（不参与折算）', async () => {
    const report = await revenue(`from=${day(W_CNY)}&to=${day(W_CNY + 1)}`)
    assert.equal(report.nights, 1)
    assert.equal(report.totalCents, twinCents, '本币房型金额不做任何乘除')
    assert.equal(report.byRoomType[0]?.amountCents, twinCents)
  })

  test('缺少房型币种汇率时整单 400，message 指出缺失的币种', async () => {
    const response = await manager.request<ErrorBody>('GET', '/admin/reports/revenue', {
      query: `from=${day(W_GBP)}&to=${day(W_GBP + 1)}`,
    })
    assert.equal(response.status, 400, '不能按 1:1 静默计入')
    assert.equal(response.body.code, 'VALIDATION_ERROR')
    assert.match(response.body.message, /GBP/, 'message 要指出缺失的币种')

    // 导出走同一口径，同样 400
    const exported = await manager.requestRaw('GET', '/admin/reports/revenue/export', {
      query: `from=${day(W_GBP)}&to=${day(W_GBP + 1)}&format=csv`,
    })
    assert.equal(exported.status, 400)
  })

  test('折算按房型币种的汇率做除法，而不是把外币金额当本币累加', async () => {
    // 1 CNY = 2 USD：200 USD/晚 → 本币 100 元；若按 1:1 累加会得到 200 元
    await setRate('USD', 2)

    const report = await revenue(`from=${day(W_USD_2)}&to=${day(W_USD_2 + 1)}`)
    assert.equal(report.totalCents, 10_000, '200 USD / 2 = 本币 100 元')
    assert.equal(report.byRoomType[0]?.amountCents, 10_000)

    // 三口径恒等
    const dateSum = report.byDate.reduce((sum, entry) => sum + entry.amountCents, 0)
    const typeSum = report.byRoomType.reduce((sum, entry) => sum + entry.amountCents, 0)
    assert.equal(dateSum, report.totalCents)
    assert.equal(typeSum, report.totalCents)
  })
})
