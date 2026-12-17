/*
 * 营收报表在「非人民币门店」下的本币口径测试。
 *
 * 测试目标：
 *   验证报表输出的金额与币种始终等于**门店本币**（hotels.currency），
 *   跨币种换算必须经过 CNY 中转（fromCny/toCny），而不是把外币金额直接当 CNY 或反之。
 *
 * 历史缺陷（本文件的核心回归点）：
 *   旧实现先把房型金额按 `amount / ratePerCny(房型币种)` 折成「CNY 分」，
 *   然后把结果直接标成 `hotel.currency`。于是在 USD 门店里，
 *   100 USD/晚 被算成 71839 分却标成 USD，报表显示 7.18 USD（应为 100 USD）。
 *
 * 修复后的口径（见 API.md「营收报表与导出」）：
 *   `amountBase = fromCny(toCny(amount, 房型币种), 门店本币)`
 *   `converted.totalCents = round(toCny(totalCents, 本币) × ratePerCny(target))`
 *   —— 即从**已展示的** totalCents 反算，同币种先判等短路，保证两个合计严格相等；
 *   任一环节缺汇率整单 400；`currency` 必须等于 `hotels.currency`。
 *
 * 覆盖场景：
 *   1. USD 门店 + USD 房型：本币金额 = 房价本身，currency 等于 hotels.currency；
 *   2. USD 门店 + displayCurrency=CNY：converted 以 CNY 计价（约 718.39 元）；
 *   3. CNY 门店 + USD 房型：折成本币 718.39 元（不是 10000 分），再折回 USD 可逆；
 *   4. 缺目标币种汇率 / 缺门店本币汇率：整单 400 且 message 指出币种；
 *   5. 临时删除门店本币汇率 → 400；恢复汇率 → 报表正常（验证不依赖缓存）；
 *   6. CSV 表头按门店本币动态生成（非 CNY 门店写「金额（USD 元）」）；
 *   7. 同币种下 converted.totalCents 与 totalCents 严格相等（逐晚取整 vs 未取整的 1 分偏差回归）；
 *   8. 跨币种允许 1 分误差，但口径必须一致；
 *   9. 三口径相等（byDate / byRoomType / totalCents，含房晚数）。
 *
 * 汇率用种子里的 USD = 0.1392（1 CNY 兑换 0.1392 USD）、EUR = 0.1286，
 * 用例显式 PUT 覆盖以保证可复现。
 */
// 严格断言
import assert from 'node:assert/strict'
// 测试钩子与用例
import { after, before, describe, test } from 'node:test'

// 测试基础设施：含幂等键生成器（创建预订必须带 Idempotency-Key）
import {
  createClient,
  login,
  nextIdempotencyKey,
  prepareEnv,
  removeEnvDir,
  startServer,
} from './support.ts'
// 仅类型引入
import type { Client } from './support.ts'

// 统一错误响应体
interface ErrorBody {
  code: string
  message: string
}

// 门店资源：currency 即门店本币，是报表的输出币种
interface Hotel {
  id: string
  name: string
  currency: string
  enabled: boolean
}

// 管理端房型：currency 是该房型定价的币种
interface AdminRoomType {
  id: string
  name: string
  currency: string
  nightlyRateCents: number
}

// 营收报表响应结构（与 reports-currency.test.ts 保持一致）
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
  // 临时数据目录
  let dir = ''
  // 服务关闭函数
  let close: () => Promise<void>
  // 服务基地址
  let baseUrl = ''
  // 日期加减工具
  let addDays: (date: string, days: number) => string
  // 门店时区下的今天（相对日期基准）
  let today = ''
  // 运维客户端：跨门店建数据、维护汇率、查任意门店报表
  let ops: Client
  // 经理客户端：本店报表与导出（用于验证 CNY 门店的既有契约）
  let manager: Client

  // 汇率常量：ratePerCny 表示 1 CNY 可兑换多少该币种
  const RATE_USD = 0.1392
  const RATE_EUR = 0.1286
  // 房型定价：100 美元 = 10000 分
  const usd100Cents = 10_000

  // 各用例使用互不重叠的远期窗口，避免互相污染
  // （每个常量都是一个"今天 + N 天"的偏移量）
  const W_USD_HOTEL = 300
  const W_CNY_HOTEL_USD_TYPE = 320
  const W_CHF_HOTEL = 330
  const W_EUR_HOTEL = 340
  const W_CNY_HOTEL_EUR_TYPE_3N = 350
  const W_USD_HOTEL_3N = 360
  const W_CNY_HOTEL_3N = 370

  /** 逐晚 3333 分：三晚累加后与「未取整总额再取整」会差 1 分，用来暴露同币种两个合计的偏差。 */
  // 选择 3333 是为了让"先取整再累加"与"先累加再取整"必然产生 1 分差，从而能被断言捕获
  const ODD_NIGHTLY_CENTS = 3333

  // before 阶段创建的三家非 CNY 门店
  let usdHotel: Hotel
  let chfHotel: Hotel
  let eurHotel: Hotel

  // 把"今天 + offset 天"转成 YYYY-MM-DD（统一以门店时区为基准）
  function day(offset: number): string {
    return addDays(today, offset)
  }

  // 登录辅助：断言 200，环境问题在准备阶段暴露
  async function signIn(username: string, password: string): Promise<Client> {
    const client = createClient(baseUrl)
    const response = await login(client, username, password)
    assert.equal(response.status, 200, `${username} 登录失败`)
    return client
  }

  // 设置汇率：ratePerCny 表示 1 CNY = X 该币种；显式覆盖种子值保证断言可复现
  async function setRate(currency: string, ratePerCny: number): Promise<void> {
    const response = await ops.request('PUT', `/admin/exchange-rates/${currency}`, {
      body: { ratePerCny },
    })
    assert.equal(response.status, 200, `设置 ${currency} 汇率失败`)
  }

  /** 通过门店列表读出 `hotels.currency`，用来断言报表币种与门店本币一致。 */
  // 用接口读而不是直接查库：确保断言的是应用真实对外暴露的门店本币
  async function hotelCurrency(hotelId: string): Promise<string> {
    const response = await ops.request<{ items: Hotel[] }>('GET', '/admin/hotels')
    assert.equal(response.status, 200)
    const hotel = response.body.items.find((item) => item.id === hotelId)
    // 门店不存在说明准备数据有问题，直接失败而不是返回 undefined 让后续断言变得含糊
    assert.ok(hotel, `门店 ${hotelId} 不存在`)
    return hotel.currency
  }

  // 创建门店：currency 决定该门店报表的输出币种
  async function createHotel(name: string, currency: string): Promise<Hotel> {
    const created = await ops.request<Hotel>('POST', '/admin/hotels', {
      body: { name, address: '', timeZone: 'Asia/Shanghai', currency, enabled: true },
    })
    assert.equal(created.status, 201, `创建门店失败：${JSON.stringify(created.body)}`)
    return created.body
  }

  /** 在指定门店里建一个「单房型 + 单房间 + 一条 `nights` 晚预订」的最小可报表场景。 */
  // 用 ops 而非 manager 创建，是因为要跨门店写数据（manager 只能操作本店）
  // hotelId 显式传入，使数据落在目标门店而不是操作人所属门店
  async function seedStay(options: {
    hotelId: string
    roomTypeName: string
    roomNumber: string
    currency: string
    nightlyRateCents: number
    nightOffset: number
    nights?: number
  }): Promise<AdminRoomType> {
    // 房型：currency 是折算的起点币种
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

    // 房间：挂在刚建的房型下；房间号由调用方给出，避免同店内重复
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

    // 预订：区间长度 = nights（默认 1 晚），是报表"房晚数"的来源
    const reservation = await ops.request('POST', '/admin/reservations', {
      body: {
        roomTypeId: roomType.body.id,
        checkinDate: day(options.nightOffset),
        // 退房 = 入住 + nights，保证刚好 nights 个间夜
        checkoutDate: day(options.nightOffset + (options.nights ?? 1)),
        guestCount: 1,
        contactName: '门店本位币测试',
        contactPhone: '13800000077',
        hotelId: options.hotelId,
      },
      // 唯一幂等键：避免多次 seedStay 因请求体相似而被服务端去重
      idempotencyKey: nextIdempotencyKey('report-base-currency'),
    })
    assert.equal(reservation.status, 201, `创建预订失败：${JSON.stringify(reservation.body)}`)
    return roomType.body
  }

  // 查询营收报表（ops 身份可指定 hotelId 查任意门店）
  async function revenue(query: string): Promise<RevenueReport> {
    const response = await ops.request<RevenueReport>('GET', '/admin/reports/revenue', { query })
    assert.equal(response.status, 200, `报表查询失败：${JSON.stringify(response.body)}`)
    return response.body
  }

  // 准备：隔离库 → 迁移 → 播种 → 起服务 → 设汇率 → 建三家门店 → 各组最小可报表场景
  before(async () => {
    dir = prepareEnv()
    const [{ createApp }, { runMigrations }, { seedDemoData }, dates] = await Promise.all([
      import('../src/app.ts'),
      import('../src/db/migrate.ts'),
      import('../src/db/seed.ts'),
      import('../src/lib/date.ts'),
    ])
    // 建表到最新版本
    runMigrations()
    // 播种演示数据（含 hotel-main 这家 CNY 门店）
    seedDemoData()
    const server = await startServer(createApp())
    close = server.close
    baseUrl = server.baseUrl
    addDays = dates.addDays
    today = dates.todayInHotelTimeZone()

    // ops 用于跨门店操作，manager 用于验证本店既有契约
    ops = await signIn('ops', 'OpsAdmin@2026')
    manager = await signIn('manager', 'Manager@2026')

    // 汇率固定为种子值，避免依赖外部状态
    await setRate('USD', RATE_USD)
    await setRate('EUR', RATE_EUR)

    // 三家非人民币门店；CHF 故意不给汇率（用于"缺门店本币汇率"用例）
    usdHotel = await createHotel('美元门店', 'USD')
    chfHotel = await createHotel('法郎门店', 'CHF')
    eurHotel = await createHotel('欧元门店', 'EUR')

    // 场景 1：USD 门店 + USD 房型（同币种，不应有任何缩放）
    await seedStay({
      hotelId: usdHotel.id,
      roomTypeName: '美元房型-100',
      roomNumber: 'U901',
      currency: 'USD',
      nightlyRateCents: usd100Cents,
      nightOffset: W_USD_HOTEL,
    })
    // CNY 门店 + USD 房型：本币金额应是 718.39 元，而不是 100 元
    // 这是"必须换算"的正向场景，与场景 1 形成对照
    await seedStay({
      hotelId: 'hotel-main',
      roomTypeName: '本币门店的美元房型',
      roomNumber: '951',
      currency: 'USD',
      nightlyRateCents: usd100Cents,
      nightOffset: W_CNY_HOTEL_USD_TYPE,
    })
    // CHF 没有任何汇率：门店本币缺汇率
    // 房型用 CNY（有汇率），确保失败原因只能来自"门店本币缺汇率"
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
    // 组 1：CNY 门店 + EUR 房型（必须换算，最容易产生取整差）
    await seedStay({
      hotelId: 'hotel-main',
      roomTypeName: '本币门店的欧元房型-3333',
      roomNumber: '952',
      currency: 'EUR',
      nightlyRateCents: ODD_NIGHTLY_CENTS,
      nightOffset: W_CNY_HOTEL_EUR_TYPE_3N,
      nights: 3,
    })
    // 组 2：USD 门店 + USD 房型（同币种，等价于"无换算"，不应有取整差）
    await seedStay({
      hotelId: usdHotel.id,
      roomTypeName: '美元房型-3333',
      roomNumber: 'U902',
      currency: 'USD',
      nightlyRateCents: ODD_NIGHTLY_CENTS,
      nightOffset: W_USD_HOTEL_3N,
      nights: 3,
    })
    // 组 3：CNY 门店 + CNY 房型（纯本币，最纯粹的对照组）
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

  // 收尾清理
  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  // 用例 1：非 CNY 门店的同币种场景——金额不得被任何缩放
  test('USD 门店 + 100 USD/晚：本币金额是 10000 分 USD，且 currency 等于 hotels.currency', async () => {
    // 只查该门店该窗口的 1 天
    const report = await revenue(
      `hotelId=${usdHotel.id}&from=${day(W_USD_HOTEL)}&to=${day(W_USD_HOTEL + 1)}`,
    )

    // 从门店接口读出本币，供下面交叉验证
    const hotelBase = await hotelCurrency(usdHotel.id)
    assert.equal(hotelBase, 'USD')
    // 报表币种必须是门店本币：这是历史缺陷的直接检测点
    assert.equal(report.currency, 'USD', '报表币种必须是门店本币')
    // 与 hotels.currency 交叉断言，避免"硬编码 USD"式的伪修复
    assert.equal(report.currency, hotelBase, 'currency 与 hotels.currency 必须一致')
    assert.equal(report.nights, 1)
    // 100 USD 就是 10000 分 USD：若被当成 CNY 再折回，会得到 71839 分（7.18 USD）
    assert.equal(report.totalCents, usd100Cents, '100 USD 就该是 10000 分 USD，不能被当成 CNY')
    // 两个明细维度同样不得缩放
    assert.equal(report.byDate[0]?.amountCents, usd100Cents)
    assert.equal(report.byRoomType[0]?.amountCents, usd100Cents)

    // 三口径恒等（此处保持原有注释语境）：按日/按房型累加都应等于总计
    const dateSum = report.byDate.reduce((sum, entry) => sum + entry.amountCents, 0)
    const typeSum = report.byRoomType.reduce((sum, entry) => sum + entry.amountCents, 0)
    assert.equal(dateSum, report.totalCents)
    assert.equal(typeSum, report.totalCents)
  })

  // 用例 2：非 CNY 门店请求 CNY 展示（中转换算的"反向"路径）
  test('USD 门店 displayCurrency=CNY：converted 以 CNY 计价，约为 718.39 元', async () => {
    const report = await revenue(
      `hotelId=${usdHotel.id}&from=${day(W_USD_HOTEL)}&to=${day(W_USD_HOTEL + 1)}&displayCurrency=CNY`,
    )

    // 本币口径不因 displayCurrency 改变：totalCents 仍是 USD 分
    assert.equal(report.totalCents, usd100Cents, '本币口径不受 displayCurrency 影响')
    // CNY 是换算基准币种，必然有汇率（恒为 1）
    assert.ok(report.converted, 'CNY 是汇率基准币种，必须有 converted')
    assert.equal(report.converted?.currency, 'CNY', 'converted 的币种与金额必须同币种')
    // 基准币种汇率必须是 1，否则整个换算体系不成立
    assert.equal(report.converted?.ratePerCny, 1)

    // 100 USD ÷ 0.1392 = 718.3908… CNY，按分四舍五入
    // 用计算而不是写死数字，使期望值随常量变化自动同步
    const expectedCents = Math.round(usd100Cents / RATE_USD)
    // 允许 1 分误差：中间可能经历"先转 CNY 再取整"的两步取整
    assert.ok(
      Math.abs((report.converted?.totalCents ?? 0) - expectedCents) <= 1,
      `converted.totalCents 应在 ${expectedCents} 附近（允许 1 分误差），实际 ${report.converted?.totalCents}`,
    )
    // 再以"元"为单位断言一次，直观对应业务预期 718.39 元
    assert.ok(
      Math.abs((report.converted?.totalCents ?? 0) / 100 - 718.39) <= 0.01,
      '折算后应约为 718.39 元',
    )
  })

  // 用例 3：CNY 门店 + USD 房型的正换算与可逆性
  test('CNY 门店 + 100 USD/晚：折成本币 718.39 元（不是 10000 分）', async () => {
    const report = await revenue(
      `from=${day(W_CNY_HOTEL_USD_TYPE)}&to=${day(W_CNY_HOTEL_USD_TYPE + 1)}`,
    )

    // 未指定 hotelId 时默认查本店（manager/ops 所属的 hotel-main）
    assert.equal(report.currency, 'CNY')
    // 与门店本币交叉一致
    assert.equal(report.currency, await hotelCurrency('hotel-main'))
    const expected = Math.round(usd100Cents / RATE_USD)
    assert.ok(
      Math.abs(report.totalCents - expected) <= 1,
      `100 USD 应折成约 ${expected} 分 CNY，实际 ${report.totalCents}`,
    )
    // 关键反向断言：若实现"直接累加外币金额"，结果会恰好等于 10000，这里能立刻发现
    assert.notEqual(report.totalCents, usd100Cents, '不能把外币金额直接当本币累加')

    // 再折回 USD 应回到 10000 分附近（中转换算可逆）
    // 验证换算方向一致：CNY→USD 用的是乘法（× ratePerCny），而不是又除一次
    const backToUsd = await revenue(
      `from=${day(W_CNY_HOTEL_USD_TYPE)}&to=${day(W_CNY_HOTEL_USD_TYPE + 1)}&displayCurrency=USD`,
    )
    assert.equal(backToUsd.converted?.currency, 'USD')
    assert.ok(
      Math.abs((backToUsd.converted?.totalCents ?? 0) - usd100Cents) <= 1,
      `折回 USD 应约为 ${usd100Cents} 分，实际 ${backToUsd.converted?.totalCents}`,
    )
  })

  // 用例 4a：缺「目标展示币种」汇率 → 400
  test('缺目标币种汇率：整单 400，message 指出缺失的币种', async () => {
    // USD 门店请求 displayCurrency=GBP，而 GBP 从未设置汇率
    const missingTarget = await ops.request<ErrorBody>('GET', '/admin/reports/revenue', {
      query: `hotelId=${usdHotel.id}&from=${day(W_USD_HOTEL)}&to=${day(W_USD_HOTEL + 1)}&displayCurrency=GBP`,
    })
    assert.equal(missingTarget.status, 400)
    assert.equal(missingTarget.body.code, 'VALIDATION_ERROR')
    // message 必须点名 GBP，运维才知道补哪条汇率
    assert.match(missingTarget.body.message, /GBP/)

    // 导出走同一口径
    // 若导出忽略错误输出 0 或 1:1 金额，会产生对外错误报表（比接口报错更危险）
    const exported = await ops.requestRaw('GET', '/admin/reports/revenue/export', {
      query: `hotelId=${usdHotel.id}&from=${day(W_USD_HOTEL)}&to=${day(W_USD_HOTEL + 1)}&displayCurrency=GBP&format=csv`,
    })
    assert.equal(exported.status, 400)
  })

  // 用例 4b：缺「门店本币」汇率 → 400
  test('缺门店本币汇率：整单 400，message 指出门店本币', async () => {
    // CHF 门店：房型是 CNY（有汇率），但门店本币 CHF 没有汇率
    const response = await ops.request<ErrorBody>('GET', '/admin/reports/revenue', {
      query: `hotelId=${chfHotel.id}&from=${day(W_CHF_HOTEL)}&to=${day(W_CHF_HOTEL + 1)}`,
    })
    // 必须报错而不是按 1:1 记成 CHF：那会把 100 元当成 100 法郎
    assert.equal(response.status, 400, '门店本币 CHF 没有汇率，不能按 1:1 静默计入')
    assert.equal(response.body.code, 'VALIDATION_ERROR')
    // 明确指出缺的是 CHF（门店本币），便于区分是"缺目标币种"还是"缺本币"
    assert.match(response.body.message, /CHF/)
  })

  // 用例 5：汇率的增删对报表的影响是即时生效的（无过期缓存问题）
  test('临时删除门店本币的汇率后同样 400，恢复汇率后报表正常', async () => {
    // 先确认 EUR 门店在汇率存在时结果正常
    const before = await revenue(`hotelId=${eurHotel.id}&from=${day(W_EUR_HOTEL)}&to=${day(W_EUR_HOTEL + 1)}`)
    assert.equal(before.currency, 'EUR')
    // EUR 门店 + EUR 房型：同币种，金额即房价本身
    assert.equal(before.totalCents, usd100Cents, 'EUR 门店的 100 EUR/晚仍是 10000 分 EUR')

    // 直接删掉 EUR 的汇率记录（模拟运维误删或数据未同步）
    const { getDb } = await import('../src/db/index.ts')
    // changes === 1 确认确实删掉了一行，避免"删除语句没命中"让用例假通过
    assert.equal(
      getDb().prepare('DELETE FROM exchange_rates WHERE currency = ?').run('EUR').changes,
      1,
    )
    try {
      // 缺门店本币汇率：报表必须 400，而不是静默返回错误数字
      const missingBase = await ops.request<ErrorBody>('GET', '/admin/reports/revenue', {
        query: `hotelId=${eurHotel.id}&from=${day(W_EUR_HOTEL)}&to=${day(W_EUR_HOTEL + 1)}`,
      })
      assert.equal(missingBase.status, 400)
      assert.equal(missingBase.body.code, 'VALIDATION_ERROR')
      assert.match(missingBase.body.message, /EUR/)
    } finally {
      // 无论断言是否成功都要恢复汇率，否则后续用例与其它测试文件都会受影响
      await setRate('EUR', RATE_EUR)
    }

    // 恢复汇率后报表立即恢复正常：证明没有把"缺汇率"的失败结果缓存下来
    const restored = await revenue(
      `hotelId=${eurHotel.id}&from=${day(W_EUR_HOTEL)}&to=${day(W_EUR_HOTEL + 1)}`,
    )
    assert.equal(restored.totalCents, usd100Cents)
  })

  // 用例 6：CSV 表头随门店本币动态变化
  test('CSV 表头按门店本币动态生成：非 CNY 门店写「金额（USD 元）」', async () => {
    const raw = await ops.requestRaw('GET', '/admin/reports/revenue/export', {
      query: `hotelId=${usdHotel.id}&from=${day(W_USD_HOTEL)}&to=${day(W_USD_HOTEL + 1)}&format=csv`,
    })
    assert.equal(raw.status, 200)
    // 保留原始字节解码后剥 BOM、按 CRLF 切行（Excel 兼容性要求 CRLF）
    const lines = raw.text.replace(/^\uFEFF/, '').split('\r\n')
    // 去掉结尾换行产生的空元素
    lines.pop()

    // 表头必须写明 USD，否则使用者会误以为金额是人民币
    assert.equal(lines[0], '日期,房晚数,金额（USD 元）')
    assert.equal(lines[1], `${day(W_USD_HOTEL)},1,100.00`, '本币金额就是 100.00 USD')
    // 第二段的房型表头同样带币种（索引 4 表示中间隔了"to 日"与空行）
    assert.equal(lines[4], '房型,房晚数,金额（USD 元）')
    assert.equal(lines[5], '美元房型-100,1,100.00')
    // 合计行
    assert.equal(lines[7], '合计,1,100.00')

    // 本币仍是 CNY 时沿用原表头，保持既有契约
    // 这条断言防止"为了支持多币种而把 CNY 表头也改成「金额（CNY 元）」"破坏旧客户端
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
  // 用例 7a：CNY 门店 + EUR 房型（需换算）+ displayCurrency=CNY
  test('门店 CNY + displayCurrency=CNY：converted.totalCents 与 totalCents 严格相等', async () => {
    // 房型币种是 EUR，逐晚折成本币后再取整：25918 × 3 = 77754，
    // 而「未取整总额」25917.57 × 3 取整是 77753 —— 旧口径正好差 1 分。
    const report = await revenue(
      `from=${day(W_CNY_HOTEL_EUR_TYPE_3N)}&to=${day(W_CNY_HOTEL_EUR_TYPE_3N + 2)}&displayCurrency=CNY`,
    )

    // 逐晚取整的期望值：Math.round(3333 / 0.1286) = 25918 分/晚
    const perNight = Math.round(ODD_NIGHTLY_CENTS / RATE_EUR)
    // 3 晚累加：25918 × 3 = 77754
    const expectedTotal = perNight * 3
    assert.equal(report.currency, 'CNY')
    // 3 晚：区间 to = from + 2，覆盖 3 个间夜
    assert.equal(report.nights, 3)
    assert.equal(report.totalCents, expectedTotal, `逐晚取整后累加应为 ${expectedTotal} 分`)
    // 同币种展示：converted 的币种与基准汇率都应回显本币
    assert.equal(report.converted?.currency, 'CNY')
    assert.equal(report.converted?.ratePerCny, 1)
    // 核心断言：同币种下两个合计必须完全相等，不能出现 9.99 与 10.00 两个数字
    assert.equal(
      report.converted?.totalCents,
      report.totalCents,
      '同币种必须严格相等，不能出现两个合计',
    )
    // 旧口径（未取整总额再取整）确实会差 1 分，证明这个用例能拦住回归
    // 若有人改回"从未取整总额反算"，上面的相等断言会先失败，这里作为补充说明
    assert.notEqual(
      Math.round((ODD_NIGHTLY_CENTS / RATE_EUR) * 3),
      report.converted?.totalCents,
      'converted 不能再从未取整的中转总额反算',
    )

    // 纯 CNY 房型（无需换算）同样严格相等
    // 这是最朴素的场景，防止修复引入"CNY 也要跑一遍换算"的退化
    const plain = await revenue(
      `from=${day(W_CNY_HOTEL_3N)}&to=${day(W_CNY_HOTEL_3N + 2)}&displayCurrency=CNY`,
    )
    assert.equal(plain.totalCents, ODD_NIGHTLY_CENTS * 3)
    assert.equal(plain.converted?.totalCents, plain.totalCents)
  })

  // 用例 7b：USD 门店同币种同样必须严格相等
  test('门店 USD + displayCurrency=USD：converted.totalCents 与 totalCents 严格相等', async () => {
    const report = await revenue(
      `hotelId=${usdHotel.id}&from=${day(W_USD_HOTEL_3N)}&to=${day(W_USD_HOTEL_3N + 2)}&displayCurrency=USD`,
    )

    // 报表币种为门店本币 USD
    assert.equal(report.currency, 'USD')
    assert.equal(report.nights, 3)
    // 3333 分 × 3 晚 = 9999 分，同币种无需任何换算，应精确等于这个值
    assert.equal(report.totalCents, ODD_NIGHTLY_CENTS * 3, '100 USD/晚的房型仍是整数分本币')
    assert.equal(report.converted?.currency, 'USD')
    // 同币种短路：两个合计严格相等（旧实现在此处会差 1 分）
    assert.equal(report.converted?.totalCents, report.totalCents)
  })

  // 用例 8：跨币种展示允许 1 分舍入误差，但方向必须一致
  test('门店 CNY + displayCurrency=USD：与本币金额按汇率换算一致（允许 1 分）', async () => {
    const report = await revenue(
      `from=${day(W_CNY_HOTEL_3N)}&to=${day(W_CNY_HOTEL_3N + 2)}&displayCurrency=USD`,
    )

    // 期望 = 本币总额 × ratePerCny（CNY→USD 是乘法）
    const expected = Math.round(report.totalCents * RATE_USD)
    assert.equal(report.converted?.currency, 'USD')
    // 回显汇率便于前端标注换算依据
    assert.equal(report.converted?.ratePerCny, RATE_USD)
    assert.ok(
      Math.abs((report.converted?.totalCents ?? 0) - expected) <= 1,
      `converted.totalCents 应在 ${expected} 附近（允许 1 分误差），实际 ${report.converted?.totalCents}`,
    )
    // 反算回本币也应在 1 分内（跨币种允许四舍五入误差，但口径必须一致）
    // 这条断言能发现"换算方向被写反"（乘变除会得到数十倍的偏差，远超 1 分）
    const back = Math.round((report.converted?.totalCents ?? 0) / RATE_USD)
    assert.ok(Math.abs(back - report.totalCents) <= 1)
  })

  // 用例 9：三个报表维度的严格一致性（含房晚数）
  test('三口径相等：byDate / byRoomType / totalCents 累加结果一致（3 晚回归）', async () => {
    // 三种币种组合各查一次：换算型（EUR→CNY）、同外币型（USD→USD）、纯本币型（CNY→CNY）
    for (const query of [
      `from=${day(W_CNY_HOTEL_EUR_TYPE_3N)}&to=${day(W_CNY_HOTEL_EUR_TYPE_3N + 2)}`,
      `hotelId=${usdHotel.id}&from=${day(W_USD_HOTEL_3N)}&to=${day(W_USD_HOTEL_3N + 2)}`,
      `from=${day(W_CNY_HOTEL_3N)}&to=${day(W_CNY_HOTEL_3N + 2)}`,
    ]) {
      const report = await revenue(query)
      // 按日累加金额
      const dateSum = report.byDate.reduce((sum, entry) => sum + entry.amountCents, 0)
      // 按房型累加金额
      const typeSum = report.byRoomType.reduce((sum, entry) => sum + entry.amountCents, 0)
      assert.equal(report.nights, 3)
      // 房晚数也要能对上：避免"金额对但房晚数错"的错位统计
      assert.equal(
        report.byDate.reduce((sum, entry) => sum + entry.nights, 0),
        3,
        '房晚数也要与合计一致',
      )
      // 两个维度都必须严格等于总计（同币种内不允许误差）
      // 把 query 拼进断言消息，便于定位是哪一组组合失败
      assert.equal(dateSum, report.totalCents, `byDate 与合计不一致：${query}`)
      assert.equal(typeSum, report.totalCents, `byRoomType 与合计不一致：${query}`)
    }
  })
})
