/*
 * 测试文件：apps/api/test/admin-reports.test.ts
 * 测试目标：营收报表（GET /admin/reports/revenue）与 CSV 导出（/admin/reports/revenue/export）的口径与契约，
 *          以及审计日志导出（/admin/audit-logs/export）的脱敏、排序与权限。
 * 数据构造策略：演示数据里有相对「今天」的预订，因此各用例把自己的房晚放在远期窗口（+200 天以后），
 *          互不干扰地断言「按日 / 按房型 / 合计」三个口径。
 * 覆盖场景：
 *   1) 三方恒等：byDate 金额之和 = byRoomType 金额之和 = totalCents，房晚数同理；已取消的预订不计入；
 *   2) 含尾区间 [from, to]：跨出 to 的预订只计到 to 当天；单日区间 from === to 计当天一晚；byDate 逐日补零；
 *   3) 跨月边界：只计区间内房晚，CSV 合计与报表一致；
 *   4) 参数校验：from 晚于 to、缺必填、未知参数、非法日期 -> 400；区间含首尾最多 366 天，367 天 400；
 *   5) 折算：displayCurrency=USD 返回 converted（汇率 6 位小数，允许 1 分取整误差），本币金额不受影响；
 *      目标币种缺汇率时整单 400 并指出币种，不静默省略；
 *   6) 多酒店隔离与权限：report:view 才可读（前台 403、未登录 401）；运维可查别家门店、经理传 hotelId 被忽略；
 *   7) CSV 契约：UTF-8 BOM、text/csv + charset、中文表头、按日 -> 按房型 -> 合计的段落结构、行数精确；
 *   8) 审计日志导出：含 BOM 与中文表头、不含 password 与明文密码、详情压成单行、created_at 倒序、分页参数不生效；
 *      以及 403/401/400 的权限与参数校验，报表导出同样要求 report:view。
 * 约定：本文件仅补充中文注释，未改动任何测试代码、断言值与用例名称。
 */
// 引入 Node 内置断言（strict 变体）
import assert from 'node:assert/strict'
// 引入 node:test 的钩子与用例声明
import { after, before, describe, test } from 'node:test'

// 从测试支撑模块导入工具（多行 import，逐个说明）
import {
  // createClient：创建带独立 Cookie 罐的客户端（经理 / 前台 / 运维 / 游客各一个）
  createClient,
  // login：封装登录并保存会话与 CSRF 令牌
  login,
  // nextIdempotencyKey：为下单与取消生成唯一幂等键
  nextIdempotencyKey,
  // prepareEnv：准备隔离的临时数据目录与数据库
  prepareEnv,
  // removeEnvDir：结束后删除临时目录
  removeEnvDir,
  // startServer：启动真实 HTTP 服务（验证响应头与二进制 BOM 必须走真实网络栈）
  startServer,
} from './support.ts'
// 以 type-only 方式引入 Client 类型用于变量标注
import type { Client } from './support.ts'

// 分页响应体形状（泛型 T 为条目类型）
interface PageBody<T> {
  // items：本页数据
  items: T[]
  // total：总条数（审计导出用例据此断言导出行数与列表一致）
  total: number
  // page：当前页码
  page: number
  // pageSize：每页条数
  pageSize: number
}

// 统一错误响应体形状
interface ErrorBody {
  // code：错误码（VALIDATION_ERROR / FORBIDDEN）
  code: string
  // message：提示文案（缺汇率用例会正则匹配其中的币种）
  message: string
}

// 按日聚合的报表行
interface RevenueByDate {
  // date：日期（YYYY-MM-DD，含尾区间内每一天都会出现）
  date: string
  // nights：该日房晚数（没有房晚则为 0）
  nights: number
  // amountCents：该日金额（分）
  amountCents: number
}

// 按房型聚合的报表行
interface RevenueByRoomType {
  // roomTypeId：房型主键
  roomTypeId: string
  // roomTypeName：房型名称（报表展示用）
  roomTypeName: string
  // nights：该房型的房晚数
  nights: number
  // amountCents：该房型的金额（分）
  amountCents: number
}

// 营收报表响应体形状
interface RevenueReport {
  // hotelId：报表所属门店（用于断言门店隔离）
  hotelId: string
  // currency：本币币种（等于门店本位币）
  currency: string
  // from：区间起（含）
  from: string
  // to：区间止（含尾）
  to: string
  // nights：区间内总房晚数
  nights: number
  // reservations：计入的预订条数（已取消的不算）
  reservations: number
  // totalCents：本币总金额（分）
  totalCents: number
  // byDate：按日明细（含尾区间内逐日补零）
  byDate: RevenueByDate[]
  // byRoomType：按房型明细（只含窗口内有房晚的房型）
  byRoomType: RevenueByRoomType[]
  // converted：按 displayCurrency 折算后的金额（仅当请求了 displayCurrency 且汇率存在时出现）
  converted?: { currency: string; ratePerCny: number; totalCents: number }
}

// 审计日志列表项（本文件只用到 id 与 createdAt，用于断言导出排序）
interface AuditLogItem {
  // id：审计主键
  id: string
  // createdAt：记录时间（导出按此倒序）
  createdAt: string
}

// 预订响应体形状（只用 id 与 status）
interface ReservationBody {
  // id：预订主键
  id: string
  // status：预订状态（创建后为 reserved，取消后为 cancelled）
  status: string
}

// 主门店常量
const MAIN = 'hotel-main'
// 河畔分店常量（用于门店隔离断言）
const RIVERSIDE = 'hotel-riverside'

// 文件级说明（原文保留）：远期窗口的数据构造策略
/**
 * 营收报表与 CSV 导出。
 *
 * 演示数据里有相对「今天」的预订，所以各用例把自己的房晚放在远期窗口（+200 天以后），
 * 互不干扰地断言「按日 / 按房型 / 合计」三个口径。
 */
// 主测试组：报表口径、参数校验、折算、门店隔离与 CSV / 审计导出的契约
describe('营收报表与导出', () => {
  // dir：本次测试的隔离临时目录
  let dir = ''
  // close：HTTP 服务关闭函数
  let close: () => Promise<void>
  // baseUrl：随机端口服务根地址
  let baseUrl = ''
  // addDays：日期加减工具（来自业务代码，保证与报表同一套日期实现）
  let addDays: (date: string, days: number) => string
  // today：酒店时区下的今天（所有窗口偏移的基准）
  let today = ''
  // manager：经理客户端（报表与导出的主力角色，拥有 report:view）
  let manager: Client
  // frontDesk：前台客户端（无 report:view，用于验证 403）
  let frontDesk: Client
  // ops：运维客户端（可跨店查询，用于验证门店隔离）
  let ops: Client
  // anonymous：游客客户端（未登录，用于验证 401）
  let anonymous: Client

  // W1：3 天窗口，两种房型，另有一条已取消的预订
  // W1 窗口起点（今天 +200 天）：主用例的三天窗口
  const W1_START = 200
  // W1 窗口终点（今天 +203 天），含尾共 4 个日期
  const W1_END = 203
  // W2：用来验证跨边界裁剪
  // W2 窗口起点（今天 +210 天）：用于验证跨边界裁剪
  const W2_START = 210
  // W2 窗口终点（今天 +213 天）
  const W2_END = 213
  // W3：单日区间（from === to）的用例
  // W3 起点（今天 +600 天）：单日区间（from === to）的用例
  const W3_START = 600
  // 跨月边界用例的起点（取其所在月份的月末日作为 to）
  // 跨月边界用例的起点偏移（今天 +620 天），其所在月的月末日作为 to
  const W_MONTH = 620

  // 高级大床房每晚价格（分）：与种子数据一致，报表金额据此推算
  const KING_RATE = 68_000
  // 豪华双床房每晚价格（分）
  const TWIN_RATE = 78_000
  // 家庭房每晚价格（分）
  const FAMILY_RATE = 98_000

  // 辅助函数 day：把「今天 + offset 天」格式化为日期字符串
  function day(offset: number): string {
    // 复用业务的 addDays，避免用例自己算日期与业务口径不一致
    return addDays(today, offset)
  }

  // 辅助函数说明（原文保留）：offset 之后（含当天）第一个「月末日」
  /** `offset` 之后（含当天）第一个「月末日」，用来构造跨月边界的用例。 */
  // 辅助函数 firstMonthEndAfter：从 offset 那天向后找到第一个月末日
  function firstMonthEndAfter(offset: number): string {
    // 从该日期开始逐日推进
    let date = day(offset)
    // 只要「下一天」的日号不是 01，就说明当前日期不是月末
    while (addDays(date, 1).slice(8, 10) !== '01') {
      // 继续向后推进一天
      date = addDays(date, 1)
    }
    // 返回找到的月末日
    return date
  }

  // 辅助函数 signIn：登录指定账号并断言成功，返回已持有会话的客户端
  async function signIn(username: string, password: string): Promise<Client> {
    // 每个角色用独立客户端，Cookie 罐互不干扰
    const client = createClient(baseUrl)
    // 调用登录接口（同时保存会话与 CSRF 令牌）
    const response = await login(client, username, password)
    // 断言登录成功：前置失败会让后续所有断言失去意义
    assert.equal(response.status, 200, `${username} 登录失败`)
    // 返回已登录客户端
    return client
  }

  // 辅助函数 createReservation：为报表造数据——创建一条远期预订并断言成功
  async function createReservation(
    // 发起请求的客户端（决定门店作用域）
    client: Client,
    // 房型
    roomTypeId: string,
    // 入住日
    checkinDate: string,
    // 离店日
    checkoutDate: string,
    // 可选的门店 id（跨店造数据时使用）
    hotelId?: string,
  ): Promise<ReservationBody> {
    // POST /admin/reservations
    const response = await client.request<ReservationBody>('POST', '/admin/reservations', {
      // 请求体
      body: {
        // 房型
        roomTypeId,
        // 入住日
        checkinDate,
        // 离店日
        checkoutDate,
        // 1 位住客
        guestCount: 1,
        // 联系人（便于在数据里识别报表测试数据）
        contactName: '报表测试',
        // 电话
        contactPhone: '13800000088',
        // 可选追加 hotelId
        ...(hotelId === undefined ? {} : { hotelId }),
      },
      // 幂等键
      idempotencyKey: nextIdempotencyKey('report'),
    })
    // 断言 201；失败消息带响应体便于排查（如库存不足）
    assert.equal(response.status, 201, `创建预订失败：${JSON.stringify(response.body)}`)
    // 返回预订对象
    return response.body
  }

  // 辅助函数 revenue：以经理身份查询营收报表并断言成功，返回报表体
  async function revenue(query: string): Promise<RevenueReport> {
    // GET /admin/reports/revenue，查询串由调用方给出（from / to / displayCurrency 等）
    const response = await manager.request<RevenueReport>('GET', '/admin/reports/revenue', { query })
    // 断言 200；失败消息带响应体
    assert.equal(response.status, 200, `报表查询失败：${JSON.stringify(response.body)}`)
    // 返回报表体
    return response.body
  }

  // before：环境准备 + 四个角色登录 + 预置 W1/W2/W3 三个窗口的报表数据
  before(async () => {
    // 创建隔离临时目录并注入数据库等环境变量
    dir = prepareEnv()
    // 并行动态导入应用、迁移器、种子脚本与日期工具
    const [{ createApp }, { runMigrations }, { seedDemoData }, dates] = await Promise.all([
      // createApp：装配中间件与路由
      import('../src/app.ts'),
      // runMigrations：建表（含报表查询需要的预订、房型、汇率表）
      import('../src/db/migrate.ts'),
      // seedDemoData：写入演示门店、房型、房间、汇率与账号
      import('../src/db/seed.ts'),
      // 日期工具：按门店时区求今天并做偏移
      import('../src/lib/date.ts'),
    ])
    // 执行迁移
    runMigrations()
    // 灌入种子数据（房型价格与汇率是金额断言的依据）
    seedDemoData()
    // 启动真实 HTTP 服务
    const server = await startServer(createApp())
    // 记录关闭函数
    close = server.close
    // 记录根地址
    baseUrl = server.baseUrl
    // 保存日期加减函数
    addDays = dates.addDays
    // 取酒店时区下的今天
    today = dates.todayInHotelTimeZone()

    // 经理（有 report:view 权限）
    manager = await signIn('manager', 'Manager@2026')
    // 前台（无 report:view 权限，用于验证 403）
    frontDesk = await signIn('frontdesk', 'FrontDesk@2026')
    // 运维（可跨店查询）
    ops = await signIn('ops', 'OpsAdmin@2026')
    // 游客（未登录，用于验证 401）
    anonymous = createClient(baseUrl)

    // W1：高级大床房 2 晚、豪华双床房 2 晚、一条已取消（3 晚但不计入）
    // W1：高级大床房 2 晚（+200 → +202）
    await createReservation(manager, 'deluxe-king', day(W1_START), day(W1_START + 2))
    // W1：豪华双床房 2 晚（+201 → +203），与上一单相差一天从而有重叠日
    await createReservation(manager, 'deluxe-twin', day(W1_START + 1), day(W1_START + 3))
    // W1：一条 3 晚的预订（稍后取消，用于验证已取消预订不计入报表）
    const cancelled = await createReservation(
      // 请求方：经理
      manager,
      // 房型：豪华双床房
      'deluxe-twin',
      // 入住日 +200
      day(W1_START),
      // 离店日 +203（住 3 晚）
      day(W1_START + 3),
    )
    // 取消这条预订（报表统计必须排除 cancelled）
    const cancel = await manager.request<ReservationBody>(
      // 方法：POST
      'POST',
      // 路径：该预订的 cancel 动作
      `/admin/reservations/${cancelled.id}/cancel`,
      // 请求体只带幂等键
      { idempotencyKey: nextIdempotencyKey('report-cancel') },
    )
    // 断言取消成功 200
    assert.equal(cancel.status, 200)
    // 断言状态变为 cancelled
    assert.equal(cancel.body.status, 'cancelled')

    // W2：两条都跨出了窗口左/右边界
    // W2：高级大床房从 +208 住到 +211，入住日跨出窗口左边界（from = +210）
    await createReservation(manager, 'deluxe-king', day(W2_START - 2), day(W2_START + 1))
    // W2：家庭房从 +212 住到 +216，离店日跨出窗口右边界（to = +213）
    await createReservation(manager, 'family-room', day(W2_START + 2), day(W2_START + 6))

    // W3：单日区间用例，2 晚（占用 W3_START 与 W3_START + 1）
    // W3：高级大床房 2 晚（+600 → +602），单日区间用例据此断言 nights = 1
    await createReservation(manager, 'deluxe-king', day(W3_START), day(W3_START + 2))
  })

  // after：释放服务、数据库连接与临时目录
  after(async () => {
    // 关闭 HTTP 服务
    await close()
    // 动态导入数据库模块以取得 closeDb
    const { closeDb } = await import('../src/db/index.ts')
    // 关闭 SQLite 连接句柄
    closeDb()
    // 删除临时目录
    removeEnvDir(dir)
  })

  // 用例 1（核心）：按日 / 按房型 / 合计三口径互相一致，且已取消的预订不计入
  test('按日、按房型与合计三个口径互相一致，已取消的预订不计入', async () => {
    // 查询 W1 窗口 [from, to] 的报表（含尾区间，共 4 个日期）
    const report = await revenue(`from=${day(W1_START)}&to=${day(W1_END)}`)

    // 断言 hotelId 为主门店：经理只能看到本店数据
    assert.equal(report.hotelId, MAIN)
    // 断言报表币种为门店本位币 CNY
    assert.equal(report.currency, 'CNY')
    // 断言回显的 from 与请求一致
    assert.equal(report.from, day(W1_START))
    // 断言回显的 to 与请求一致
    assert.equal(report.to, day(W1_END))
    // 断言总房晚数为 4（2 晚大床房 + 2 晚双床房；被取消的 3 晚不计）
    assert.equal(report.nights, 4, '2 晚大床房 + 2 晚双床房')
    // 断言预订条数为 2：已取消的预订既不计房晚也不计条数
    assert.equal(report.reservations, 2, '已取消的预订不计入条数')
    // 断言总金额 2920.00 元 = 68_000*2 + 78_000*2
    assert.equal(report.totalCents, 292_000)

    // 按日：含尾区间 [from, to] 的每一天都要出现，无房晚的日期为 0
    // 断言 byDate 的日期序列恰好覆盖 from 到 to 的每一天（含 to），顺序稳定
    assert.deepEqual(
      // 映射出日期数组
      report.byDate.map((entry) => entry.date),
      // 期望：连续四天（末位即 to）
      [day(W1_START), day(W1_START + 1), day(W1_START + 2), day(W1_END)],
      // 断言消息：含尾区间必须逐日列出
      'byDate 覆盖 from 到 to 的每一天（含 to）',
    )
    // 建 date -> 行 的映射，便于按日期精确断言
    const byDate = new Map(report.byDate.map((entry) => [entry.date, entry]))
    // +200：只有大床房 1 晚
    assert.equal(byDate.get(day(W1_START))?.nights, 1)
    // 断言该日金额为 680.00 元
    assert.equal(byDate.get(day(W1_START))?.amountCents, KING_RATE)
    // +201：大床房与双床房同时占用，2 晚
    assert.equal(byDate.get(day(W1_START + 1))?.nights, 2)
    // 断言该日金额为两房型单价之和（1460.00 元）
    assert.equal(byDate.get(day(W1_START + 1))?.amountCents, KING_RATE + TWIN_RATE)
    // +202：只剩双床房 1 晚（大床房离店日不计）
    assert.equal(byDate.get(day(W1_START + 2))?.nights, 1)
    // 断言该日金额为 780.00 元
    assert.equal(byDate.get(day(W1_START + 2))?.amountCents, TWIN_RATE)
    // +203（to 当天）：已无人续住，但仍必须出现在 byDate 中且为 0
    assert.equal(byDate.get(day(W1_END))?.nights, 0, 'to 当天已无人续住，但仍出现在 byDate 里')
    // 断言该日金额为 0
    assert.equal(byDate.get(day(W1_END))?.amountCents, 0)

    // 按房型：只统计落在窗口内的房晚
    // 建 roomTypeId -> 行 的映射
    const byType = new Map(report.byRoomType.map((entry) => [entry.roomTypeId, entry]))
    // 断言大床房名称为「高级大床房」（报表需带可读名称）
    assert.equal(byType.get('deluxe-king')?.roomTypeName, '高级大床房')
    // 断言大床房房晚数为 2
    assert.equal(byType.get('deluxe-king')?.nights, 2)
    // 断言大床房金额为单价 × 2
    assert.equal(byType.get('deluxe-king')?.amountCents, KING_RATE * 2)
    // 断言双床房房晚数为 2
    assert.equal(byType.get('deluxe-twin')?.nights, 2)
    // 断言双床房金额为单价 × 2
    assert.equal(byType.get('deluxe-twin')?.amountCents, TWIN_RATE * 2)
    // 断言 byRoomType 只有 2 项：被取消预订的房型不会出现（否则会多一项）
    assert.equal(report.byRoomType.length, 2, '已取消的房型不出现')

    // 三方恒等
    // 三方恒等校验 1：按日金额之和
    const dateSum = report.byDate.reduce((sum, entry) => sum + entry.amountCents, 0)
    // 三方恒等校验 2：按房型金额之和
    const typeSum = report.byRoomType.reduce((sum, entry) => sum + entry.amountCents, 0)
    // 按日房晚之和
    const dateNights = report.byDate.reduce((sum, entry) => sum + entry.nights, 0)
    // 按房型房晚之和
    const typeNights = report.byRoomType.reduce((sum, entry) => sum + entry.nights, 0)
    // 断言按日金额之和等于合计（否则前端两个视图会对不上账）
    assert.equal(dateSum, report.totalCents)
    // 断言按房型金额之和等于合计
    assert.equal(typeSum, report.totalCents)
    // 断言按日房晚之和等于合计房晚
    assert.equal(dateNights, report.nights)
    // 断言按房型房晚之和等于合计房晚
    assert.equal(typeNights, report.nights)
  })

  // 用例 2：预订跨出窗口边界时按含尾区间裁剪 —— 只计落在 [from, to] 内的房晚
  test('跨出 to 的预订按含尾区间 [from, to] 裁剪房晚，只计到 to 当天', async () => {
    // 查询 W2 窗口 [+210, +213] 的报表
    const report = await revenue(`from=${day(W2_START)}&to=${day(W2_END)}`)

    // 大床房 208→211 只计 210 一晚；家庭房 212→216 计 212、213 两晚（213 即 to 当天）
    // 断言总房晚 3：大床房 +210 一晚 + 家庭房 +212、+213 两晚
    assert.equal(report.nights, 3, '两条预订共有 3 个房晚落在含尾区间内')
    // 断言两条预订都被计入（即使各自跨出了窗口）
    assert.equal(report.reservations, 2)
    // 断言金额为大床房 1 晚 + 家庭房 2 晚
    assert.equal(report.totalCents, KING_RATE + FAMILY_RATE * 2)

    // 断言 byDate 长度等于窗口天数（+210 到 +213 共 4 天）
    assert.equal(report.byDate.length, W2_END - W2_START + 1, 'byDate 含 from 到 to 的每一天')
    // 建 date -> 行 映射
    const byDate = new Map(report.byDate.map((entry) => [entry.date, entry]))
    // +210：入住日早于 from 的预订只计区间内那一晚
    assert.equal(byDate.get(day(W2_START))?.amountCents, KING_RATE, '入住日早于 from 的只算区间内那晚')
    // +211：当天无房晚，必须补 0 且仍然出现
    assert.equal(byDate.get(day(W2_START + 1))?.amountCents, 0, '无房晚的日期为 0')
    // +212：离店日晚于 to 的预订只计区间内那一晚（此处为家庭房首晚）
    assert.equal(
      // 该日金额
      byDate.get(day(W2_START + 2))?.amountCents,
      // 期望家庭房单价
      FAMILY_RATE,
      // 断言消息说明跨出右边界时只计区间内那晚
      '离店日晚于 to 的只算区间内那晚',
    )
    // +213（to 当天）计入：右边界是「含尾」的
    assert.equal(byDate.get(day(W2_END))?.amountCents, FAMILY_RATE, 'to 当天计入：右边界含尾')
    // to 之后一天不应出现在 byDate 里（右端不得越界多算）
    assert.equal(byDate.get(addDays(day(W2_END), 1)), undefined, 'to 之后不再出现')

    // 按房型金额之和
    const typeSum = report.byRoomType.reduce((sum, entry) => sum + entry.amountCents, 0)
    // 断言裁剪后的三方仍然恒等
    assert.equal(typeSum, report.totalCents)
  })

  // 用例 3：单日区间 from === to —— 只计当天一晚，byDate 只有一天
  test('单日区间 from === to 计入当天房晚：nights=1、byDate 只有 1 天', async () => {
    // 查询 W3 起点的单日区间
    const report = await revenue(`from=${day(W3_START)}&to=${day(W3_START)}`)

    // 断言 from 回显
    assert.equal(report.from, day(W3_START))
    // 断言 to 回显（与 from 相同）
    assert.equal(report.to, day(W3_START))
    // 断言只有 1 条预订被计入
    assert.equal(report.reservations, 1)
    // 断言只算 1 晚：2 晚的预订在单日区间里只算入住当天
    assert.equal(report.nights, 1, '2 晚的预订在单日区间里只算入住当天这一晚')
    // 断言金额为大床房单价
    assert.equal(report.totalCents, KING_RATE)
    // 断言 byDate 只含 1 天
    assert.equal(report.byDate.length, 1, 'byDate 只含 from 当天')
    // 整体比较该日明细行
    assert.deepEqual(report.byDate[0], {
      // 日期为 W3 起点
      date: day(W3_START),
      // 1 晚
      nights: 1,
      // 金额为大床房单价
      amountCents: KING_RATE,
    })
    // 断言 byRoomType 只有 1 项
    assert.equal(report.byRoomType.length, 1)
    // 断言房晚为 1
    assert.equal(report.byRoomType[0]?.nights, 1)
    // 断言金额为大床房单价
    assert.equal(report.byRoomType[0]?.amountCents, KING_RATE)
  })

  // 用例 4：单日区间的 CSV 导出契约 —— 行内容与报表逐字段一致
  test('单日区间的 CSV 导出：日期列到 to 当天，合计与报表一致', async () => {
    // requestRaw 取原始响应（含字节与响应头），用于校验 BOM 与精确文本
    const raw = await manager.requestRaw('GET', '/admin/reports/revenue/export', {
      // from = to = W3 起点；format=csv
      query: `from=${day(W3_START)}&to=${day(W3_START)}&format=csv`,
    })
    // 断言 200
    assert.equal(raw.status, 200)
    // 去掉 UTF-8 BOM 后按 CRLF 分行
    const lines = raw.text.replace(/^\uFEFF/, '').split('\r\n')
    // 弹出结尾换行产生的空串，使数组与真实行一一对应
    lines.pop()
    // 整体比较 CSV：表头 + 按日行 + 空行 + 房型表头 + 房型行 + 空行 + 合计行
    assert.deepEqual(lines, [
      // 按日段落表头（金额单位为「本币元」，即已由分换算为元）
      '日期,房晚数,金额（本币元）',
      // 按日行：日期,房晚数,金额（680.00 元）
      `${day(W3_START)},1,680.00`,
      // 段落之间的空行
      '',
      // 按房型段落表头
      '房型,房晚数,金额（本币元）',
      // 按房型行
      '高级大床房,1,680.00',
      // 段落之间的空行
      '',
      // 合计行
      '合计,1,680.00',
    ])
  })

  // 用例 5：跨月边界 —— 预订跨出 to 时只计到月末当天，CSV 合计与报表一致
  test('跨月边界：预订跨出 to 时只计到 to 当天，CSV 合计与报表一致', async () => {
    // 取 +620 天所在月的月末日作为 to
    const monthEnd = firstMonthEndAfter(W_MONTH)
    // 月末前一天入住，住到月末之后：区间 [月末 - 2, 月末] 只应计入 2 晚
    // 造一条跨月末的预订：月末前一天入住，住到月末之后
    await createReservation(
      // 请求方：经理
      manager,
      // 房型：豪华双床房
      'deluxe-twin',
      // 入住日 = 月末 -1
      addDays(monthEnd, -1),
      // 离店日 = 月末 +3（跨到下个月）
      addDays(monthEnd, 3),
    )

    // 区间起点 = 月末 -2
    const from = addDays(monthEnd, -2)
    // 查询 [月末-2, 月末] 的报表
    const report = await revenue(`from=${from}&to=${monthEnd}`)

    // 断言 to 为月末日
    assert.equal(report.to, monthEnd)
    // 断言只计 2 晚：月末前一天与月末当天，跨到下月的房晚不计
    assert.equal(report.nights, 2, '月末前一天与月末当天各 1 晚，跨到下月的房晚不计')
    // 断言金额为双床房单价 × 2
    assert.equal(report.totalCents, TWIN_RATE * 2)
    // 断言 byDate 共 3 天（月末-2、月末-1、月末）
    assert.equal(report.byDate.length, 3)
    // 断言最后一天就是 to（月末），日期列不越界
    assert.equal(report.byDate.at(-1)?.date, monthEnd, '日期列到 to 当天（月末）')
    // 建 date -> 行 映射
    const byDate = new Map(report.byDate.map((entry) => [entry.date, entry]))
    // 断言月末当天计 1 晚
    assert.equal(byDate.get(monthEnd)?.nights, 1)
    // 断言月末当天金额为双床房单价
    assert.equal(byDate.get(monthEnd)?.amountCents, TWIN_RATE)
    // 断言下月首日不在区间内（否则会多算一晚）」
    assert.equal(byDate.get(addDays(monthEnd, 1)), undefined, '下月首日不在区间内')

    // 导出同一区间的 CSV
    const raw = await manager.requestRaw('GET', '/admin/reports/revenue/export', {
      // from / to / format 与报表查询一致
      query: `from=${from}&to=${monthEnd}&format=csv`,
    })
    // 断言导出成功
    assert.equal(raw.status, 200)
    // 从 CSV 中找出合计行
    const csvTotal = raw.text
      // 去掉 BOM
      .replace(/^\uFEFF/, '')
      // 按 CRLF 分行
      .split('\r\n')
      // 定位以「合计,」开头的那一行
      .find((line) => line.startsWith('合计,'))
    // 断言 CSV 合计为「合计,2,1560.00」：与报表 nights/totalCents 完全一致
    assert.equal(csvTotal, '合计,2,1560.00', 'CSV 合计与报表 totalCents 一致')
  })

  // 用例 6：含尾区间 —— checkin === to 的房晚要计入 to 当天，byDate 逐日补零
  test('含尾区间：当天入住（checkin === to）的房晚计入 to 当天，byDate 逐日补零', async () => {
    // from = +700
    const from = day(700)
    // to = +704（含尾共 5 天）
    const to = day(704)
    // 造一条「当天入住（checkin === to）」的 1 晚预订
    await createReservation(manager, 'deluxe-king', to, addDays(to, 1))

    // 查询该窗口的报表
    const report = await revenue(`from=${from}&to=${to}`)

    // 断言 byDate 长度为 5（from 到 to 每一天）
    assert.equal(report.byDate.length, 5, 'byDate 覆盖 from 到 to 的每一天（含 to）')
    // 断言日期序列恰好是连续五天
    assert.deepEqual(
      // 日期数组
      report.byDate.map((entry) => entry.date),
      // 期望的连续日期（末位为 to）
      [day(700), day(701), day(702), day(703), day(704)],
    )
    // 断言只有 to 当天这一晚被计入
    assert.equal(report.nights, 1, '只有 to 当天这一晚')
    // 断言金额为大床房单价
    assert.equal(report.totalCents, KING_RATE)
    // 整体断言最后一天（to）的明细行
    assert.deepEqual(report.byDate.at(-1), { date: to, nights: 1, amountCents: KING_RATE })
    // 断言前 4 天都是 0
    assert.equal(
      // 逐日检查 nights 与 amountCents 都为 0
      report.byDate.slice(0, 4).every((entry) => entry.nights === 0 && entry.amountCents === 0),
      // 期望 true
      true,
      // 断言消息：无房晚的日期要补 0，前端图表才不会断档
      '无房晚的日期补 0',
    )
  })

  // 用例 7：参数校验 —— 反向区间、缺少必填、未知参数、非法日期都应 400
  test('from 晚于 to、缺少必填参数、未声明的参数都返回 400', async () => {
    // from 晚于 to
    const reversed = await manager.request<ErrorBody>('GET', '/admin/reports/revenue', {
      // 查询串：+220 -> +219（反向）
      query: `from=${day(220)}&to=${day(219)}`,
    })
    // 断言 400
    assert.equal(reversed.status, 400)
    // 断言错误码 VALIDATION_ERROR
    assert.equal(reversed.body.code, 'VALIDATION_ERROR')

    // 只给 from，缺少 to
    const missingTo = await manager.request<ErrorBody>('GET', '/admin/reports/revenue', {
      // 查询串只带 from
      query: `from=${day(220)}`,
    })
    // 断言 400：to 是必填
    assert.equal(missingTo.status, 400)
    // 断言错误码 VALIDATION_ERROR
    assert.equal(missingTo.body.code, 'VALIDATION_ERROR')

    // 两个必填参数都不给
    const missingAll = await manager.request<ErrorBody>('GET', '/admin/reports/revenue')
    // 断言 400
    assert.equal(missingAll.status, 400)

    // 附带一个未声明的参数
    const unknownParam = await manager.request<ErrorBody>('GET', '/admin/reports/revenue', {
      // 查询串：合法区间 + unknown=1
      query: `from=${day(220)}&to=${day(221)}&unknown=1`,
    })
    // 断言 400：严格 schema 拒绝未知参数，避免拼写错误被静默忽略
    assert.equal(unknownParam.status, 400)
    // 断言错误码 VALIDATION_ERROR
    assert.equal(unknownParam.body.code, 'VALIDATION_ERROR')

    // 日历上不存在的日期（2 月 30 日）
    const badDate = await manager.request<ErrorBody>('GET', '/admin/reports/revenue', {
      // 查询串：非法 from
      query: 'from=2026-02-30&to=2026-03-01',
    })
    // 断言 400：日期必须真实存在，不能被宽松解析成 3 月 2 日
    assert.equal(badDate.status, 400)
  })

  // 用例 8：区间跨度上限 —— 含首尾 366 天放行，367 天拒绝（防止一次查几年的报表拖垮服务）
  test('区间跨度上限：含首尾 366 天通过、367 天返回 400', async () => {
    // 起点 +220
    const start = day(220)
    // 含首尾 366 天的区间（+220 到 +220+365）应通过
    const allowed = await revenue(`from=${start}&to=${addDays(start, 365)}`)
    // 断言 byDate 恰好 366 天
    assert.equal(allowed.byDate.length, 366, '含首尾共 366 天')
    // 断言房晚为 0：该远期窗口内本文件没有造数据
    assert.equal(allowed.nights, 0)
    // 断言金额为 0，与房晚一致
    assert.equal(allowed.totalCents, 0)

    // 再加一天（含首尾 367 天）应被拒
    const tooLong = await manager.request<ErrorBody>('GET', '/admin/reports/revenue', {
      // 查询串：+220 到 +220+366
      query: `from=${start}&to=${addDays(start, 366)}`,
    })
    // 断言 400：含首尾 367 天超出上限
    assert.equal(tooLong.status, 400, '含首尾 367 天超出上限')
    // 断言错误码 VALIDATION_ERROR
    assert.equal(tooLong.body.code, 'VALIDATION_ERROR')
  })

  // 用例 9：displayCurrency=USD 时返回按汇率折算的 converted（本币金额不受影响）
  test('displayCurrency=USD 返回按汇率折算的 converted', async () => {
    // 在 W1 窗口上追加 displayCurrency=USD
    const report = await revenue(`from=${day(W1_START)}&to=${day(W1_END)}&displayCurrency=USD`)

    // 断言返回了 converted：种子数据里有 USD 汇率，因此必须能折算
    assert.ok(report.converted, '配置了美元汇率时应返回 converted')
    // 断言折算目标币种为 USD
    assert.equal(report.converted?.currency, 'USD')
    // 断言汇率取 0.1392（数据库存 6 位小数，必须逐位一致）
    assert.equal(report.converted?.ratePerCny, 0.1392, '汇率取 6 位小数截断后的数值')
    // 校验折算金额：允许 1 分以内的取整误差
    assert.ok(
      // 折算金额（分）与期望值的绝对差
      Math.abs((report.converted?.totalCents ?? 0) - report.totalCents * 0.1392) <= 1,
      // 断言误差不超过 1 分，避免因四舍五入方式不同而脆弱
      '折算金额允许 1 分以内的取整误差',
    )
    // 本币金额不受折算影响
    // 断言本币金额仍是 292_000：折算只影响 converted，不改写 totalCents
    assert.equal(report.totalCents, 292_000)
  })

  // 用例 10：displayCurrency 指定的币种缺汇率时整单 400，不再静默省略 converted
  test('displayCurrency 缺汇率时整单 400，不再静默省略 converted', async () => {
    // 新口径：目标币种缺汇率与房型币种/门店本币缺汇率同等对待，一律 400，
    // 避免返回一个「币种与金额对不上」的报表。
    // 请求 GBP（种子汇率里没有这个币种）
    const response = await manager.request<ErrorBody>('GET', '/admin/reports/revenue', {
      // 查询串：W1 窗口 + displayCurrency=GBP
      query: `from=${day(W1_START)}&to=${day(W1_END)}&displayCurrency=GBP`,
    })
    // 断言 400：避免返回一个「币种与金额对不上」的报表
    assert.equal(response.status, 400)
    // 断言错误码 VALIDATION_ERROR
    assert.equal(response.body.code, 'VALIDATION_ERROR')
    // 断言 message 里点出缺失的币种 GBP，便于运营补录汇率
    assert.match(response.body.message, /GBP/, 'message 要指出缺失的币种')

    // 不带 displayCurrency 时本币口径完全不受影响
    // 不带 displayCurrency 时本币口径完全不受影响
    const report = await revenue(`from=${day(W1_START)}&to=${day(W1_END)}`)
    // 断言 totalCents 仍为 292_000
    assert.equal(report.totalCents, 292_000)
    // 断言响应里没有 converted 字段（本币口径不应出现折算信息）
    assert.equal('converted' in report, false)
  })

  // 用例 11：门店隔离与权限 —— 前台 403、未登录 401、运维可查别店且看到 0、经理传 hotelId 被忽略
  test('报表按门店隔离，且需要 report:view 权限', async () => {
    // 前台（无 report:view）尝试读取报表
    const forbidden = await frontDesk.request<ErrorBody>('GET', '/admin/reports/revenue', {
      // 查询串：W1 窗口
      query: `from=${day(W1_START)}&to=${day(W1_END)}`,
    })
    // 断言 403：已认证但缺 report:view 权限
    assert.equal(forbidden.status, 403)
    // 断言错误码 FORBIDDEN
    assert.equal(forbidden.body.code, 'FORBIDDEN')

    // 未登录客户端读取报表
    const unauthenticated = await anonymous.request<ErrorBody>('GET', '/admin/reports/revenue', {
      // 查询串：W1 窗口
      query: `from=${day(W1_START)}&to=${day(W1_END)}`,
    })
    // 断言 401：先判身份再判权限
    assert.equal(unauthenticated.status, 401)

    // 同一时间窗口在别家门店没有预订
    // 运维显式指定河畔分店查询同一时间窗口
    const riverside = await ops.request<RevenueReport>('GET', '/admin/reports/revenue', {
      // 查询串：hotelId=河畔分店 + W1 窗口
      query: `hotelId=${RIVERSIDE}&from=${day(W1_START)}&to=${day(W1_END)}`,
    })
    // 断言 200：运维可跨店查看
    assert.equal(riverside.status, 200)
    // 断言报表归属河畔分店
    assert.equal(riverside.body.hotelId, RIVERSIDE)
    // 断言金额为 0：别家门店在该窗口没有预订，证明统计按门店隔离（不会串到主门店的数据）
    assert.equal(riverside.body.totalCents, 0)

    // 经理传入 hotelId 会被忽略，仍返回本店数据
    // 经理传入 hotelId=河畔分店
    const ignored = await manager.request<RevenueReport>('GET', '/admin/reports/revenue', {
      // 查询串：故意指定别家门店
      query: `hotelId=${RIVERSIDE}&from=${day(W1_START)}&to=${day(W1_END)}`,
    })
    // 断言 200（不报错，直接忽略该参数）
    assert.equal(ignored.status, 200)
    // 断言报表仍是本店（MAIN）：普通角色不能被 hotelId 引导去看别家门店
    assert.equal(ignored.body.hotelId, MAIN)
    // 断言金额仍为 292_000，进一步证明没有跨店
    assert.equal(ignored.body.totalCents, 292_000)
  })

  // 用例 12：报表 CSV 的格式契约 —— BOM、响应头、三段结构与精确行数
  test('报表 CSV：BOM、表头、按日 → 按房型 → 汇总的段落结构', async () => {
    // 取原始响应以校验字节级 BOM
    const raw = await manager.requestRaw(
      // 方法：GET
      'GET',
      // 路径：报表导出
      '/admin/reports/revenue/export',
      // 查询串：W1 窗口 + format=csv
      { query: `from=${day(W1_START)}&to=${day(W1_END)}&format=csv` },
    )
    // 断言 200
    assert.equal(raw.status, 200)
    // 断言 Content-Type 为 text/csv
    assert.match(raw.headers.get('content-type') ?? '', /text\/csv/)
    // 断言声明 charset=utf-8：否则 Excel 打开中文会乱码
    assert.match(raw.headers.get('content-type') ?? '', /charset=utf-8/i)
    // 断言前 3 字节为 EF BB BF（UTF-8 BOM）：Excel 靠它识别编码
    assert.deepEqual([...raw.bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], 'CSV 应带 UTF-8 BOM')
    // 断言解码后的文本以 BOM 字符开头（文本层面一致）
    assert.ok(raw.text.startsWith('\uFEFF'))

    // 去掉 BOM 并按 CRLF 分行
    const lines = raw.text.replace(/^\uFEFF/, '').split('\r\n')
    lines.pop() // 结尾换行产生的空串

    // 第 0 行：按日段落的表头
    assert.equal(lines[0], '日期,房晚数,金额（本币元）')
    // 第 1 行：+200 当天 1 晚 680.00 元
    assert.equal(lines[1], `${day(W1_START)},1,680.00`)
    // 第 2 行：+201 当天 2 晚 1460.00 元
    assert.equal(lines[2], `${day(W1_START + 1)},2,1460.00`)
    // 第 3 行：+202 当天 1 晚 780.00 元
    assert.equal(lines[3], `${day(W1_START + 2)},1,780.00`)
    // 第 4 行：to 当天 0 晚 0.00 元（含尾，必须出现）
    assert.equal(lines[4], `${day(W1_END)},0,0.00`, '日期列到 to 当天（含尾）')
    // 第 5 行：按日与按房型两段之间是空行
    assert.equal(lines[5], '', '按日明细与按房型明细之间是空行')
    // 第 6 行：按房型段落的表头
    assert.equal(lines[6], '房型,房晚数,金额（本币元）')
    // 第 7 行：豪华双床房 2 晚 1560.00 元
    assert.equal(lines[7], '豪华双床房,2,1560.00')
    // 第 8 行：高级大床房 2 晚 1360.00 元
    assert.equal(lines[8], '高级大床房,2,1360.00')
    // 第 9 行：空行
    assert.equal(lines[9], '')
    // 第 10 行：合计行（4 晚 2920.00 元）
    assert.equal(lines[10], '合计,4,2920.00')
    // 断言总行数恰为 11：多一段或少一段都会被这条抓住
    assert.equal(lines.length, 11, '没有多余的段落')
  })

  // 用例 13：单日区间且无房晚时，报表与 CSV 仍要保留当天行与合计行（不能输出空文件）
  test('单日区间（from === to）无房晚时返回当天零金额，CSV 仍保留该日行与合计行', async () => {
    // 查询一个没有预订的单日区间（+240）
    const empty = await revenue(`from=${day(240)}&to=${day(240)}`)
    // 断言房晚为 0
    assert.equal(empty.nights, 0)
    // 断言预订条数为 0
    assert.equal(empty.reservations, 0)
    // 断言金额为 0
    assert.equal(empty.totalCents, 0)
    // byDate 至少含 from 当天（含尾区间）
    assert.deepEqual(
      // 日期为 +240
      empty.byDate,
      // 0 晚
      [{ date: day(240), nights: 0, amountCents: 0 }],
      // 0 元
      '含尾区间至少含 from 当天',
    // 断言消息：含尾区间至少含 from 当天
    )
    // 断言 byRoomType 为空数组（没有房型有房晚）
    assert.deepEqual(empty.byRoomType, [])

    // 导出同区间的 CSV
    const raw = await manager.requestRaw('GET', '/admin/reports/revenue/export', {
      // 查询串：单日区间 + format=csv
      query: `from=${day(240)}&to=${day(240)}&format=csv`,
    })
    // 断言 200
    assert.equal(raw.status, 200)
    // 去 BOM 后按 CRLF 分行
    const lines = raw.text.replace(/^\uFEFF/, '').split('\r\n')
    // 弹出结尾空串
    lines.pop()
    // 整体比较：按日行仍是 0，房型段落没有数据行但表头仍在，合计为 0
    assert.deepEqual(lines, [
      // 按日表头
      '日期,房晚数,金额（本币元）',
      // 当天 0 晚 0.00 元
      `${day(240)},0,0.00`,
      // 空行
      '',
      // 房型表头（即使没有数据也要保留，保证段落结构稳定）
      '房型,房晚数,金额（本币元）',
      // 空行
      '',
      // 合计行
      '合计,0,0.00',
    ])
  })

  // 用例 14：审计日志 CSV 导出 —— 按门店导出、BOM、中文表头、脱敏、单行、倒序、忽略分页
  test('审计日志 CSV：按门店导出，含 BOM 与中文表头且不含密码', async () => {
    // 造一条带密码的写操作，确认导出内容已脱敏
    // 造一条带密码的写操作，确认导出内容已脱敏
    const username = `audit-csv-${Date.now()}`
    // 由经理创建一名前台员工（请求体含明文密码）
    const created = await manager.request<{ id: string }>('POST', '/admin/staff', {
      // 请求体
      body: {
        // 用户名（带时间戳唯一）
        username,
        // 显示名
        displayName: '审计导出',
        // 角色：前台
        role: 'front_desk',
        // 启用
        enabled: true,
        // 明文密码：绝不应出现在导出的 CSV 里
        password: 'Secret@2026',
      },
    })
    // 断言创建成功 201
    assert.equal(created.status, 201)

    // 读取审计日志列表（用于对比导出行数与排序）
    const list = await manager.request<PageBody<AuditLogItem>>('GET', '/admin/audit-logs', {
      // 查询串：一页 100 条
      query: 'pageSize=100',
    })
    // 断言列表成功
    assert.equal(list.status, 200)
    // 断言至少 5 条审计记录（before 里的多次写操作会产生多条）
    assert.ok(list.body.total >= 5)

    // 导出审计日志 CSV
    const raw = await manager.requestRaw('GET', '/admin/audit-logs/export', {
      // 查询串：format=csv
      query: 'format=csv',
    })
    // 断言 200
    assert.equal(raw.status, 200)
    // 断言 Content-Type 为 text/csv
    assert.match(raw.headers.get('content-type') ?? '', /text\/csv/)
    // 断言 charset=utf-8
    assert.match(raw.headers.get('content-type') ?? '', /charset=utf-8/i)
    // 断言带 UTF-8 BOM（前 3 字节 EF BB BF）
    assert.deepEqual([...raw.bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], 'CSV 应带 UTF-8 BOM')

    // 去 BOM 后按 CRLF 分行
    const lines = raw.text.replace(/^\uFEFF/, '').split('\r\n')
    // 弹出结尾空串
    lines.pop()
    // 断言首行为中文表头
    assert.equal(
      // 实际表头文本
      lines[0],
      // 期望表头（时间,操作人,角色,动作,资源类型,资源ID,状态码,详情）
      '时间,操作人,角色,动作,资源类型,资源ID,状态码,详情',
      // 断言消息：中文表头便于运营直接用 Excel 阅读
      '审计 CSV 表头为中文',
    )
    // 断言数据行数（去掉表头）等于列表 total：导出不受单页限制
    assert.equal(lines.length - 1, list.body.total, '导出行数与列表 total 一致')

    // 断言 CSV 文本中不含 password 字样（明细已脱敏）
    assert.equal(raw.text.includes('password'), false, 'CSV 不应出现 password 字段')
    // 断言不含刚提交的明文密码
    assert.equal(raw.text.includes('Secret@2026'), false, 'CSV 不应出现明文密码')

    // 详情压成单行 JSON：没有被换行撑破的数据行
    // 逐行检查：详情压成单行 JSON 后，不应有数据行被换行符撑破
    for (const line of lines.slice(1)) {
      // 断言该行不含换行符
      assert.equal(line.includes('\n'), false)
    }

    // 排序校验：应与列表一致，即 created_at 倒序（最新在上）
    // 排序与列表一致：created_at DESC
    // 取每行第一列（时间）
    const createdAts = lines.slice(1).map((line) => line.split(',')[0] ?? '')
    // 手工构造倒序排序结果（降序比较器）
    const sorted = [...createdAts].sort((left, right) => (left < right ? 1 : left > right ? -1 : 0))
    // 断言导出顺序就是倒序，前端/财务才能看到最新记录在最前
    assert.deepEqual(createdAts, sorted)

    // 分页参数不参与导出
    // 分页参数不参与导出：带 page/pageSize 再导一次
    const paged = await manager.requestRaw('GET', '/admin/audit-logs/export', {
      // 查询串：format=csv + page=2 + pageSize=1
      query: 'format=csv&page=2&pageSize=1',
    })
    // 断言 200
    assert.equal(paged.status, 200)
    // 断言文本与不带分页参数时完全相同：导出永远是全量
    assert.equal(paged.text, raw.text, 'page / pageSize 不应影响导出结果')
  })

  // 用例 15：审计导出的权限与参数校验（含报表导出同样要求 report:view）
  test('审计导出的权限与参数校验', async () => {
    // 前台尝试导出审计日志
    const forbidden = await frontDesk.request<ErrorBody>('GET', '/admin/audit-logs/export', {
      // 查询串：format=csv
      query: 'format=csv',
    })
    // 断言 403
    assert.equal(forbidden.status, 403)
    // 断言错误码 FORBIDDEN
    assert.equal(forbidden.body.code, 'FORBIDDEN')

    // 未登录客户端尝试导出
    const unauthenticated = await anonymous.request<ErrorBody>(
      // 方法：GET
      'GET',
      // 路径：审计导出
      '/admin/audit-logs/export',
      // 查询串：format=csv
      { query: 'format=csv' },
    )
    // 断言 401
    assert.equal(unauthenticated.status, 401)

    // 指定不支持的导出格式（json）
    const unsupportedFormat = await manager.request<ErrorBody>('GET', '/admin/audit-logs/export', {
      // 查询串：format=json
      query: 'format=json',
    })
    // 断言 400：只支持 csv，其他格式必须明确拒绝而不是默默返回空
    assert.equal(unsupportedFormat.status, 400)
    // 断言错误码 VALIDATION_ERROR
    assert.equal(unsupportedFormat.body.code, 'VALIDATION_ERROR')

    // 反向日期区间（dateFrom 晚于 dateTo）
    const reversed = await manager.request<ErrorBody>('GET', '/admin/audit-logs/export', {
      // 查询串：2026-03-02 -> 2026-03-01
      query: 'format=csv&dateFrom=2026-03-02&dateTo=2026-03-01',
    })
    // 断言 400
    assert.equal(reversed.status, 400)

    // 报表导出同样要求 report:view
    // 报表导出同样要求 report:view：前台尝试导出营收报表
    const reportForbidden = await frontDesk.request<ErrorBody>(
      // 方法：GET
      'GET',
      // 路径：报表导出
      '/admin/reports/revenue/export',
      // 查询串：W1 窗口 + format=csv
      { query: `from=${day(W1_START)}&to=${day(W1_END)}&format=csv` },
    )
    // 断言 403
    assert.equal(reportForbidden.status, 403)
  })
})
