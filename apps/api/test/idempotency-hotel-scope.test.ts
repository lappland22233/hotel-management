/*
 * 测试文件：apps/api/test/idempotency-hotel-scope.test.ts
 * 测试目标：验证幂等键的作用域必须是「门店 + 幂等键」，而不是全局幂等键（对应 006 迁移给 idempotency_keys 增加 hotel_id）。
 * 业务背景：运维账号可以在多家酒店间切换（通过 hotelId 查询参数），如果幂等键全局唯一，
 *          那么「在 A 店用键 K 创建成功，再到 B 店用同一个键 K」就会错误地回放 A 店的预订（跨租户数据泄露），
 *          或者因为键已被别家门店占用而返回 409（把正常操作误判为冲突）。
 * 覆盖场景：
 *   1) 同店 + 同键 + 同内容 -> 回放同一条预订（幂等基础语义不能被破坏，回归保护）；
 *   2) 切店后同键同内容 -> 不回放 A 店记录，也不出现 A 店的预订 id；因 B 店无该房型而在业务校验阶段 400；
 *   3) 切店后同键 + B 店自己的房型 -> 201 正常新建且 id 与 A 店不同；新作用域内重试回放新记录；A 店重试仍回放 A 店记录；
 *   4) 直接查库确认 idempotency_keys 表里两家门店各自拥有幂等记录。
 * 约定：本文件仅补充中文注释，未改动任何测试代码、断言值与用例名称。
 */
// 引入 Node 内置断言（strict 变体）
import assert from 'node:assert/strict'
// 引入 node:test 的生命周期钩子与用例声明
import { after, before, describe, test } from 'node:test'

// 从测试支撑模块导入工具（多行 import，逐个说明）
import {
  // createClient：创建带独立 Cookie 罐的请求客户端
  createClient,
  // login：封装登录并保存会话与 CSRF 令牌
  login,
  // nextIdempotencyKey：生成唯一的幂等键（带前缀便于定位是哪个用例产生的）
  nextIdempotencyKey,
  // prepareEnv：准备隔离的临时数据目录与数据库
  prepareEnv,
  // removeEnvDir：结束后删除临时目录
  removeEnvDir,
  // startServer：启动真实 HTTP 服务
  startServer,
} from './support.ts'
// 以 type-only 方式引入 Client 类型用于变量标注
import type { Client } from './support.ts'

// 统一错误响应体形状
interface ErrorBody {
  // code：错误码，如 VALIDATION_ERROR
  code: string
  // message：提示文案
  message: string
}

// 预订响应体形状（只声明本文件关心的字段）
interface Reservation {
  // id：预订主键；回放场景必须与首次创建完全一致，跨店场景必须不同
  id: string
  // hotelId：所属门店（可选，因为部分响应可能不回显）
  hotelId?: string
  // roomTypeId：房型标识，用来确认这条预订落在哪家门店的房型上
  roomTypeId: string
  // status：预订状态（如 confirmed）
  status: string
}

// 主门店常量：种子数据里的默认酒店
const MAIN = 'hotel-main'
// 河畔分店常量：用于验证「切店」后的作用域隔离
const RIVERSIDE = 'hotel-riverside'

// 文件级说明（原文保留）：核心规则是「键属于新门店的新作用域」
/**
 * 幂等键必须带门店作用域（006 迁移）。
 *
 * `ops_admin` 切店后用同一个键重试时，键属于新门店的新作用域：
 * 既不能回放另一家门店的旧响应，也不能因为别家门店用过该键而报 409。
 * 同一门店内同键同内容仍然回放同一条记录。
 */
// 主测试组：全部用例使用同一个运维账号，通过切换 hotelId 模拟跨店操作
describe('幂等记录按门店隔离', () => {
  // dir：本次测试的隔离临时目录
  let dir = ''
  // close：HTTP 服务关闭函数
  let close: () => Promise<void>
  // baseUrl：随机端口服务根地址
  let baseUrl = ''
  // ops：运维账号客户端（可跨店操作，是本文件的主角）
  let ops: Client
  // day：把「今天 + N 天」格式化成 YYYY-MM-DD 的工具函数，在 before 里基于酒店时区初始化
  let day: (offset: number) => string

  // 入住日期相对今天偏移 120 天：远离众多种子数据与其它用例的日期范围，避免撞上已有预订导致库存冲突
  const checkinOffset = 120

  // 构造创建预订的请求体：同一份内容会被反复用于「重放」和「切店」对比，因此抽成函数保证逐字节一致
  function body(roomTypeId: string): Record<string, unknown> {
    // 房型由调用方指定：切店时需要用各店自己的房型
    return {
      roomTypeId,
      // 入住日期：今天 + 120 天
      checkinDate: day(checkinOffset),
      // 离店日期：次日（1 晚）
      checkoutDate: day(checkinOffset + 1),
      // 入住人数 2 人
      guestCount: 2,
      // 联系人姓名：便于在数据库里定位本测试产生的数据
      contactName: '幂等跨店测试',
      // 联系电话
      contactPhone: '13800000077',
    }
  }

  // before：一次性准备（迁移 + 种子 + 起服务 + 时区日期工具 + 运维登录）
  before(async () => {
    // 创建隔离临时目录并注入环境变量
    dir = prepareEnv()
    // 并行动态导入应用、迁移器、种子脚本与日期工具（数据库路径需在 import 前设置好）
    const [{ createApp }, { runMigrations }, { seedDemoData }, dates] = await Promise.all([
      // createApp：装配中间件与路由
      import('../src/app.ts'),
      // runMigrations：建表；006 迁移负责给 idempotency_keys 增加 hotel_id 并调整唯一约束
      import('../src/db/migrate.ts'),
      // seedDemoData：写入 hotel-main 与 hotel-riverside 两家门店及其房型
      import('../src/db/seed.ts'),
      // 日期工具：按酒店时区计算「今天」，避免用 UTC 日期在跨时区场景下算错一天
      import('../src/lib/date.ts'),
    ])
    // 执行迁移（含 006 幂等门店作用域迁移）
    runMigrations()
    // 灌入种子数据（两家门店与各自房型是跨店用例的前提）
    seedDemoData()
    // 启动真实 HTTP 服务
    const server = await startServer(createApp())
    // 记录关闭函数
    close = server.close
    // 记录根地址
    baseUrl = server.baseUrl

    // 取酒店时区下的今天：预订日期必须基于门店本地日期，否则可能出现「入住日已过」被拒
    const today = dates.todayInHotelTimeZone()
    // 基于今天做偏移，得到用例需要的日期字符串
    day = (offset: number) => dates.addDays(today, offset)

    // 运维客户端（一个客户端即可跨店，切店靠 hotelId 查询参数）
    ops = createClient(baseUrl)
    // 登录运维账号并断言成功：跨店写预订需要足够的权限
    assert.equal((await login(ops, 'ops', 'OpsAdmin@2026')).status, 200)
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

  // 用例 1（回归）：同一门店内「同键 + 同内容」必须回放第一次的响应，这是幂等语义的基本盘
  test('同店同键同内容仍然回放同一条预订（回归）', async () => {
    // 生成一个新的幂等键（前缀 same-hotel 便于排查）
    const key = nextIdempotencyKey('same-hotel')
    // 准备好请求体：后面重放时要用完全相同的对象
    const payload = body('deluxe-twin')

    // 第一次请求：创建预订，带上幂等键
    const created = await ops.request<Reservation>('POST', '/admin/reservations', {
      // 请求体（与重放时完全一致）
      body: payload,
      // 幂等键放在请求头，服务端同店同键会命中已有记录
      idempotencyKey: key,
    })
    // 断言 201 Created：首次创建用 201 表示资源已新建
    assert.equal(created.status, 201)

    // 第二次请求：同键同内容，模拟客户端超时后重试
    const replay = await ops.request<Reservation>('POST', '/admin/reservations', {
      // 请求体与首次完全相同
      body: payload,
      // 同一个幂等键
      idempotencyKey: key,
    })
    // 断言 201：回放复用首次的响应语义（而非 200/409），让客户端无需区分首次与重试
    assert.equal(replay.status, 201)
    // 断言返回的预订 id 与首次相同：说明没有重复插入新预订，也没有把别处的记录回放过来
    assert.equal(replay.body.id, created.body.id, '同店同键必须回放同一条')
  })

  // 用例 2：切店后同键同内容不得回放另一家门店的预订（跨租户数据泄露防线）
  test('切店后同键同内容不会回放另一家门店的预订', async () => {
    // 新幂等键
    const key = nextIdempotencyKey('cross-hotel-replay')
    // 同样的请求体：用 hotel-main 存在的房型 deluxe-twin
    const payload = body('deluxe-twin')

    // 先在主门店用该键创建成功，使全局（若作用域错误）留下一条键记录
    const inMain = await ops.request<Reservation>('POST', '/admin/reservations', {
      // 请求体同上
      body: payload,
      // 同一幂等键
      idempotencyKey: key,
    })
    // 断言主门店创建成功 201，确保「键已被占用」这个前提成立
    assert.equal(inMain.status, 201)

    // 切到河畔分店：路径与请求体完全相同（只有 hotelId 查询串不同）
    // 切到河畔分店：路径与请求体完全相同，只有 hotelId 查询串不同，从而把差异限制在门店作用域上
    const inRiverside = await ops.request<Reservation & ErrorBody>('POST', '/admin/reservations', {
      // 请求体与主门店的完全相同（deluxe-twin 是主门店房型，河畔分店没有）
      body: payload,
      // 故意复用同一个幂等键
      idempotencyKey: key,
      // 通过 hotelId 查询参数切换门店（运维可跨店）
      query: `hotelId=${RIVERSIDE}`,
    })
    // 断言状态码不是 201：若实现按全局键匹配，这里会回放 hotel-main 的预订并返回 201，即跨店串号
    assert.notEqual(inRiverside.status, 201, '不得回放 hotel-main 的预订')
    // 断言响应体中不含 id 字段：绝不能把另一家门店的预订 id 泄露给当前门店的请求
    assert.equal('id' in inRiverside.body, false, '响应里不该出现另一家门店的预订 id')
    // 断言是 VALIDATION_ERROR：河畔分店没有 deluxe-twin 房型，说明请求真正走到了新门店的业务校验，而不是命中旧幂等记录
    assert.equal(inRiverside.body.code, 'VALIDATION_ERROR', '河畔分店没有该房型，按业务校验失败')
  })

  // 用例 3：同键在另一家门店应视为全新请求（既不回放也不 409 冲突），新作用域内可正常回放
  test('切店后同键可建立该店自己的新预订：201 且 id 不同', async () => {
    // 新幂等键，避免与前面用例互相干扰
    const key = nextIdempotencyKey('cross-hotel-create')

    // 主门店用键创建 deluxe-king 预订
    const inMain = await ops.request<Reservation>('POST', '/admin/reservations', {
      // 主门店自己的房型
      body: body('deluxe-king'),
      // 幂等键（不带 hotelId，默认落到 hotel-main）
      idempotencyKey: key,
    })
    // 断言 201；断言消息带上响应体 JSON，失败时可直接看到服务端返回的错误原因
    assert.equal(inMain.status, 201, JSON.stringify(inMain.body))

    // 同一个键、河畔分店自己的房型：键在新门店作用域内不存在，正常创建
    // 河畔分店自己的房型，用于证明「同键 + 不同店」是两次独立创建
    const riversidePayload = body('riverside-queen')
    // 用同一个幂等键在河畔分店创建
    const inRiverside = await ops.request<Reservation>('POST', '/admin/reservations', {
      // 请求体换成河畔分店的房型
      body: riversidePayload,
      // 同一个幂等键
      idempotencyKey: key,
      // 切到河畔分店
      query: `hotelId=${RIVERSIDE}`,
    })
    // 断言 201：键在河畔分店作用域内不存在，应走正常创建流程（而非 409 冲突）
    assert.equal(inRiverside.status, 201, '同一键不属于该门店，应作为新请求执行')
    // 断言两条预订 id 不同：确认是两条独立记录，不是同一条被两家门店共享
    assert.notEqual(inRiverside.body.id, inMain.body.id, '两家门店两条不同的预订')
    // 断言新房型为 riverside-queen：确认落库数据来自本次请求，而不是旧请求的回放
    assert.equal(inRiverside.body.roomTypeId, 'riverside-queen')

    // 新作用域内的重试照常回放
    // 在河畔分店的作用域内用同键同内容重试，应命中刚创建的那条记录
    const replay = await ops.request<Reservation>('POST', '/admin/reservations', {
      // 请求体与河畔创建时一致
      body: riversidePayload,
      // 同一个幂等键
      idempotencyKey: key,
      // 同一个门店
      query: `hotelId=${RIVERSIDE}`,
    })
    // 断言 201：幂等回放沿用首次响应语义
    assert.equal(replay.status, 201)
    // 断言回放的是河畔分店那条记录的 id
    assert.equal(replay.body.id, inRiverside.body.id)

    // 原来那家门店的键仍然指向自己的记录
    // 回到主门店重试同键：旧的键记录仍然只指向主门店自己的那条预订
    const mainReplay = await ops.request<Reservation>('POST', '/admin/reservations', {
      // 请求体需与主门店首次创建时一致，才会被判为同内容回放
      body: body('deluxe-king'),
      // 同一个幂等键
      idempotencyKey: key,
    })
    // 断言 201
    assert.equal(mainReplay.status, 201)
    // 断言 id 仍是主门店最初创建的那条：证明河畔分店的写入没有覆盖或挪用主门店的键记录
    assert.equal(mainReplay.body.id, inMain.body.id)
  })

  // 用例 4：直接查库确认幂等记录确实带上了 hotel_id（数据层落地验证，而非只看接口行为）
  test('幂等记录落库时带上门店 ID', async () => {
    // 动态导入数据库模块以取得 getDb
    const { getDb } = await import('../src/db/index.ts')
    // 查询 idempotency_keys 表中所有出现过的 hotel_id
    const rows = getDb()
      // 预编译 SQL 语句（参数化/可复用）
      .prepare(
        // DISTINCT 去重 + ORDER BY 保证结果稳定可比较：期望每家门店一行
        `SELECT DISTINCT hotel_id FROM idempotency_keys ORDER BY hotel_id`,
      // all() 取全部行，并按类型断言为 { hotel_id } 数组
      )
      .all() as unknown as Array<{ hotel_id: string }>
    // 整体比较去重后的门店列表
    assert.deepEqual(
      // 提取 hotel_id 数组
      rows.map((row) => row.hotel_id),
      // 期望恰好是主门店与河畔分店两家（按升序：hotel-main < hotel-riverside）
      [MAIN, RIVERSIDE],
      // 断言消息说明：两家门店各自拥有独立的幂等记录，证明写入时带上了门店作用域
      '两个门店各自拥有幂等记录',
    )
  })
})
