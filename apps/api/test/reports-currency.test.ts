/*
 * 营收报表的跨币种折算测试。
 *
 * 测试目标：
 *   验证 `/admin/reports/revenue` 与 CSV 导出在"房型定价币种 ≠ 门店本币"时的折算口径，
 *   保证金额既不重复缩放，也不按 1:1 静默算错。
 *
 * 口径（API.md「营收报表与导出」）：
 *   金额先按 `amount / ratePerCny(房型币种)` 折成本币（ratePerCny 表示 1 本币 = X 外币），
 *   `byDate` / `byRoomType` / `totalCents` 一律输出**本币分**；
 *   `displayCurrency` 只是最后再从本币换算一次，用于展示。
 *   房型币种缺少汇率时必须整单 400，绝不猜成 1:1。
 *
 * 覆盖场景：
 *   1. USD 房型折本币 + displayCurrency=EUR 展示换算；
 *   2. CSV 导出用本币金额，表头写明「金额（本币元）」，且日期区间含尾；
 *   3. 本币房型不参与折算，结果与定价一致；
 *   4. 缺少 GBP 汇率时查询与导出都整单 400，且 message 指出缺失币种；
 *   5. 折算方向正确（除法而非累加），并验证 byDate / byRoomType / totalCents 三口径恒等。
 *
 * 隔离策略：各用例把自己的房晚放在互不重叠的远期窗口（W_USD_1/W_USD_2/W_GBP/W_CNY），
 * 汇率用 PUT 显式覆盖种子值，避免用例间互相干扰。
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

// 管理端房型：currency 决定该房型金额的折算来源币种
interface AdminRoomType {
  id: string
  name: string
  currency: string
  nightlyRateCents: number
}

// 营收报表响应：
// - currency：报表固定输出币种（门店本币 CNY）
// - byDate / byRoomType / totalCents：均为本币分
// - converted：仅当请求了 displayCurrency 且该币种有汇率时返回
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
  // 临时数据目录
  let dir = ''
  // 服务关闭函数
  let close: () => Promise<void>
  // 服务基地址
  let baseUrl = ''
  // 日期加减工具（须与 app 一起动态 import，避免 config 提前固化）
  let addDays: (date: string, days: number) => string
  // 门店时区下的今天：所有相对日期的基准
  let today = ''
  // 经理客户端：房型/房间/预订/报表都走经理权限
  let manager: Client
  // 运维客户端：汇率维护需要系统级权限
  let ops: Client

  // 各房间号递增，避免与演示数据或其它用例冲突
  // 同时这些偏移量也充当"互不重叠的时间窗口"，使各用例的房晚互不干扰
  const W_USD_1 = 400
  const W_USD_2 = 460
  const W_GBP = 420
  const W_CNY = 440

  // 房型定价（分）：USD 100/200、GBP 200、本币双床房 780
  const usd100Cents = 10_000
  const usd200Cents = 20_000
  const gbpCents = 20_000
  const twinCents = 78_000

  // before 阶段创建的外币房型，供各用例引用
  let usd100: AdminRoomType
  let usd200: AdminRoomType
  let gbp: AdminRoomType

  // 把"今天 + offset 天"转成 YYYY-MM-DD，统一用门店时区基准
  function day(offset: number): string {
    return addDays(today, offset)
  }

  // 登录辅助：断言 200，环境问题在准备阶段就暴露
  async function signIn(username: string, password: string): Promise<Client> {
    const client = createClient(baseUrl)
    const response = await login(client, username, password)
    assert.equal(response.status, 200, `${username} 登录失败`)
    return client
  }

  // 设置汇率：ratePerCny 表示 1 CNY = X 该币种
  // 显式覆盖种子里的演示汇率，保证断言可复现（不依赖种子数据的具体数值）
  async function setRate(currency: string, ratePerCny: number): Promise<void> {
    const response = await ops.request('PUT', `/admin/exchange-rates/${currency}`, {
      body: { ratePerCny },
    })
    assert.equal(response.status, 200, `设置 ${currency} 汇率失败`)
  }

  // 创建一个外币房型并配套一间房（预订需要具体房型，房型需要可售）
  async function createRoomType(
    name: string,
    currency: string,
    nightlyRateCents: number,
    roomNumber: string,
  ): Promise<AdminRoomType> {
    // 房型：currency 是本用例的关键变量，决定报表折算用的汇率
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

    // 房间：挂在刚建的房型下，roomNumber 由调用方指定（901/902/903 递增避免冲突）
    const room = await manager.request('POST', '/admin/rooms', {
      body: { roomNumber, roomTypeId: created.body.id, floor: '9', enabled: true },
    })
    assert.equal(room.status, 201, `创建房间失败：${JSON.stringify(room.body)}`)
    return created.body
  }

  // 创建预订：起止日期由偏移量决定，只住 nights 晚（默认 1 晚）
  // 每笔预订用唯一幂等键，避免与其它用例的请求体"撞键"而被去重
  async function createReservation(
    roomTypeId: string,
    checkinOffset: number,
    nights = 1,
  ): Promise<void> {
    const response = await manager.request('POST', '/admin/reservations', {
      body: {
        roomTypeId,
        // 入住：今天 + offset
        checkinDate: day(checkinOffset),
        // 退房：今天 + offset + nights，保证区间长度恰为 nights 晚
        checkoutDate: day(checkinOffset + nights),
        guestCount: 2,
        contactName: '外币报表测试',
        contactPhone: '13800000066',
      },
      // 唯一幂等键：防止重试或并行执行时被服务端判定为重复提交
      idempotencyKey: nextIdempotencyKey('report-currency'),
    })
    assert.equal(response.status, 201, `创建预订失败：${JSON.stringify(response.body)}`)
  }

  // 查询营收报表：断言 200 后返回正文，失败时打印响应体
  async function revenue(query: string): Promise<RevenueReport> {
    const response = await manager.request<RevenueReport>('GET', '/admin/reports/revenue', {
      query,
    })
    assert.equal(response.status, 200, `报表查询失败：${JSON.stringify(response.body)}`)
    return response.body
  }

  // 准备：隔离库 → 迁移 → 播种 → 起服务 → 设汇率 → 建房型/房间 → 建各窗口的预订
  before(async () => {
    dir = prepareEnv()
    const [{ createApp }, { runMigrations }, { seedDemoData }, dates] = await Promise.all([
      import('../src/app.ts'),
      import('../src/db/migrate.ts'),
      import('../src/db/seed.ts'),
      import('../src/lib/date.ts'),
    ])
    // 建表到最新版本（报表依赖预订与房型表结构）
    runMigrations()
    // 播种演示数据（含 deluxe-king / deluxe-twin 两个本币房型）
    seedDemoData()
    const server = await startServer(createApp())
    close = server.close
    baseUrl = server.baseUrl
    // 取日期工具与基准"今天"
    addDays = dates.addDays
    today = dates.todayInHotelTimeZone()

    // 经理建业务数据、运维维护汇率
    manager = await signIn('manager', 'Manager@2026')
    ops = await signIn('ops', 'OpsAdmin@2026')

    // 汇率：1 CNY = 1 USD、1 CNY = 0.5 EUR（覆盖种子里的演示汇率）
    // USD=1 便于验证"除以 1 不改变数值"，EUR=0.5 便于验证展示换算
    await setRate('USD', 1)
    await setRate('EUR', 0.5)

    // 三个外币房型，房间号 901/902/903 递增避免与演示房间冲突
    usd100 = await createRoomType('外币-100美元房', 'USD', usd100Cents, '901')
    usd200 = await createRoomType('外币-200美元房', 'USD', usd200Cents, '902')
    gbp = await createRoomType('外币-200英镑房', 'GBP', gbpCents, '903')

    // 三条外币预订各占一个互不重叠的窗口，保证用例之间不互相污染
    await createReservation(usd100.id, W_USD_1)
    await createReservation(usd200.id, W_USD_2)
    await createReservation(gbp.id, W_GBP)
    // 同一窗口里再放一条本币预订：验证缺汇率的行会让整单失败，而不是只跳过该行
    // （deluxe-king 是 CNY 房型，与 gbp 落在同一窗口，使该窗口"既有缺汇率行也有正常行"）
    await createReservation('deluxe-king', W_GBP)
    // 单独一个窗口的本币预订，供"本币不参与折算"用例使用
    await createReservation('deluxe-twin', W_CNY)
  })

  // 收尾清理
  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  // 用例 1：外币折本币 + 展示币种换算
  test('USD 房型按汇率折成本币：100 USD → 本币 100 元，displayCurrency=EUR → 50.00 EUR', async () => {
    // 前置确认房型币种是 USD，否则后面的折算断言就失去意义
    assert.equal(usd100.currency, 'USD')
    // 只查 1 天窗口（W_USD_1 当天），并请求展示币种 EUR
    const report = await revenue(
      `from=${day(W_USD_1)}&to=${day(W_USD_1 + 1)}&displayCurrency=EUR`,
    )

    // 报表内部口径永远是门店本币：displayCurrency 只影响 converted 段
    assert.equal(report.currency, 'CNY', '报表币种始终是门店本币')
    // 1 晚：验证窗口与房晚口径一致（1 晚 = 1 个间夜）
    assert.equal(report.nights, 1)
    // 10000 分 USD / 1（ratePerCny）= 本币 100 元 = 10000 分
    assert.equal(report.totalCents, usd100Cents, '100 USD / 1 = 本币 100 元（10000 分）')
    // 按日明细也必须是本币分（不能一栏本币一栏外币）
    assert.equal(report.byDate[0]?.amountCents, usd100Cents, 'byDate 也是本币分')
    // 按房型明细同理
    assert.equal(report.byRoomType[0]?.amountCents, usd100Cents, 'byRoomType 也是本币分')

    // EUR 有汇率（0.5），因此应返回 converted 段
    assert.ok(report.converted, 'EUR 有汇率时应返回 converted')
    // 展示币种回显正确
    assert.equal(report.converted?.currency, 'EUR')
    // 汇率回显正确，便于前端标注"按 1 CNY = 0.5 EUR 折算"
    assert.equal(report.converted?.ratePerCny, 0.5)
    // 本币 100 元 × 0.5 = 50 EUR = 5000 分（乘法的方向验证）
    assert.equal(report.converted?.totalCents, 5_000, '本币 100 元 × 0.5 = 50.00 EUR')
  })

  // 用例 2：CSV 导出与接口口径一致（用 requestRaw 才能保住 BOM/CRLF）
  test('报表 CSV 用本币金额，表头注明「金额（本币元）」', async () => {
    const raw = await manager.requestRaw('GET', '/admin/reports/revenue/export', {
      query: `from=${day(W_USD_1)}&to=${day(W_USD_1 + 1)}&format=csv`,
    })
    assert.equal(raw.status, 200)
    // 用原始字节解码后先剥掉 UTF-8 BOM（\uFEFF），再按 CRLF 切行。
    // 必须用 \r\n 切分：Excel 兼容性要求 CRLF，若实现返回 \n，行数断言会失败
    const lines = raw.text.replace(/^\uFEFF/, '').split('\r\n')
    // 去掉末尾因结尾换行产生的空元素，避免影响按索引断言
    lines.pop()

    // 表头必须明确标注"金额（本币元）"，提醒使用者不是原始外币金额
    assert.equal(lines[0], '日期,房晚数,金额（本币元）')
    // 第一行数据：100 USD 按汇率折本币后输出 100.00（两位小数、无货币符号）
    assert.equal(lines[1], `${day(W_USD_1)},1,100.00`, 'USD 房价按汇率折成本币后再输出')
    // 第二行是窗口尾日 to：日期列含 from..to（含尾），该日房晚为 0
    assert.equal(lines[2], `${day(W_USD_1 + 1)},0,0.00`, '日期列到 to 当天（含尾）')
    // 按日明细与按房型明细之间用空行分隔，替代省略号
    assert.equal(lines[3], '', '按日明细与按房型明细之间是空行')
    // 第二段表头
    assert.equal(lines[4], '房型,房晚数,金额（本币元）')
    // 房型明细的金额同样是本币，且房型名含中文（验证编码正确）
    assert.equal(lines[5], '外币-100美元房,1,100.00')
    // 分段后的空行，然后才是合计行——保证合计不会被误解析成明细
    assert.equal(lines[6], '')
    assert.equal(lines[7], '合计,1,100.00')
  })

  // 用例 3：本币房型不参与折算（回归保护：别把 CNY 也除以汇率）
  test('人民币房型的报表结果保持不变（不参与折算）', async () => {
    // 单独窗口查本币双床房
    const report = await revenue(`from=${day(W_CNY)}&to=${day(W_CNY + 1)}`)
    assert.equal(report.nights, 1)
    // 78000 分 = 780 元，必须原样输出；若实现"无脑除汇率"（如 EUR 0.5），这里会翻倍
    assert.equal(report.totalCents, twinCents, '本币房型金额不做任何乘除')
    // 按房型明细同样保持原值
    assert.equal(report.byRoomType[0]?.amountCents, twinCents)
  })

  // 用例 4：缺汇率的失败语义（宁报错不算错）
  test('缺少房型币种汇率时整单 400，message 指出缺失的币种', async () => {
    // GBP 从未设置过汇率（before 只设置了 USD/EUR），该窗口内既有 GBP 房型也有本币房型
    const response = await manager.request<ErrorBody>('GET', '/admin/reports/revenue', {
      query: `from=${day(W_GBP)}&to=${day(W_GBP + 1)}`,
    })
    // 整单 400：不能只跳过 GBP 行返回部分数据，否则用户会以为营收偏低是真实情况
    assert.equal(response.status, 400, '不能按 1:1 静默计入')
    assert.equal(response.body.code, 'VALIDATION_ERROR')
    // message 必须点名缺失的币种，运维才知道该去补哪条汇率
    assert.match(response.body.message, /GBP/, 'message 要指出缺失的币种')

    // 导出走同一口径，同样 400
    // 若导出忽略错误、输出 0 或 1:1 金额，会造成对外报表数据错误（比接口报错更危险）
    const exported = await manager.requestRaw('GET', '/admin/reports/revenue/export', {
      query: `from=${day(W_GBP)}&to=${day(W_GBP + 1)}&format=csv`,
    })
    assert.equal(exported.status, 400)
  })

  // 用例 5：折算方向（除法）与三口径恒等
  test('折算按房型币种的汇率做除法，而不是把外币金额当本币累加', async () => {
    // 1 CNY = 2 USD：200 USD/晚 → 本币 100 元；若按 1:1 累加会得到 200 元
    // 这个汇率值把"除法"与"累加"两种实现的差异放大到 2 倍，最容易发现方向错误
    await setRate('USD', 2)

    // 查 USD 200 房型所在窗口
    const report = await revenue(`from=${day(W_USD_2)}&to=${day(W_USD_2 + 1)}`)
    // 20000 分 USD / 2 = 10000 分本币（100 元）
    assert.equal(report.totalCents, 10_000, '200 USD / 2 = 本币 100 元')
    // 按房型明细口径一致
    assert.equal(report.byRoomType[0]?.amountCents, 10_000)

    // 三口径恒等
    // 即按日累加、按房型累加都必须等于总计：
    // 这是报表的基本不变量，能发现"某一维度漏乘/多乘汇率"的局部 bug
    const dateSum = report.byDate.reduce((sum, entry) => sum + entry.amountCents, 0)
    const typeSum = report.byRoomType.reduce((sum, entry) => sum + entry.amountCents, 0)
    assert.equal(dateSum, report.totalCents)
    assert.equal(typeSum, report.totalCents)
  })
})
