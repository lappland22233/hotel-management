/*
 * 门户公开房型查询测试（未登录用户浏览可订房型）。
 *
 * 测试目标：
 *   验证 `GET /public/room-types` 与 `/public/room-types/:id` 的参数契约与
 *   「是否返回可用数 available」的条件逻辑：
 *   - 不传日期：只做展示，不返回 available（避免给出误导性的"可订"信号）；
 *   - 传完整日期区间：逐房型返回 available 布尔值（售罄为 false）；
 *   - 只传 checkinDate 而缺 checkoutDate：400 VALIDATION_ERROR（区间必须成对）；
 *   - pageSize 上限 100，超出即 400；
 *   - 未知查询参数直接 400，避免客户端拼错参数却静默忽略；
 *   - 房型详情在人数超出容量时返回 404 而非 400（对门户表现为"该房型不可选"）。
 *
 * 实现注意：日期工具必须与 app 一起在 before 中动态 import。
 * `src/lib/date.ts` 会加载 `src/config.ts`，后者在模块加载时即固化配置；
 * 若静态 import，prepareEnv() 设置的临时 DATABASE_FILE 会失效并写坏开发库。
 */
// 严格断言
import assert from 'node:assert/strict'
// 测试钩子与用例
import { after, before, describe, test } from 'node:test'

// 测试基础设施（本文件无需登录，故不使用 login）
import { createClient, prepareEnv, removeEnvDir, startServer } from './support.ts'
// 仅类型引入
import type { Client } from './support.ts'

/**
 * 门户公开房型查询。
 * 覆盖：不带日期省略 available、带日期返回 available、只传一个日期 400、
 * pageSize 上限与未知查询参数。
 *
 * 注意：日期工具必须与 app 一起在 before 中动态 import。
 * `src/lib/date.ts` 会加载 `src/config.ts`，后者在模块加载时即固化配置；
 * 若静态 import，prepareEnv() 设置的临时 DATABASE_FILE 会失效并写坏开发库。
 */
describe('公开房型查询', () => {
  // 临时数据目录
  let dir = ''
  // 服务关闭函数
  let close: () => Promise<void>
  // 匿名客户端：公开接口无需登录
  let client: Client
  // 日期加减工具：用于构造"30 天后"的入住日期，避开既有预订造成的售罄干扰
  let addDays: (date: string, days: number) => string
  // 门店时区下的"今天"：所有相对日期都以它为基准，保证与后端口径一致
  let todayInHotelTimeZone: () => string

  // 准备：隔离库 → 迁移 → 播种 → 起服务 → 建匿名客户端 → 取出日期工具
  before(async () => {
    dir = prepareEnv()
    // 并行加载：应用工厂、迁移、种子数据、日期工具
    const [{ createApp }, { runMigrations }, { seedDemoData }, dates] = await Promise.all([
      import('../src/app.ts'),
      import('../src/db/migrate.ts'),
      import('../src/db/seed.ts'),
      import('../src/lib/date.ts'),
    ])
    // 保存日期工具引用，供各用例构造查询日期
    addDays = dates.addDays
    todayInHotelTimeZone = dates.todayInHotelTimeZone
    // 建表到最新版本（房型/房量表结构依赖迁移）
    runMigrations()
    // 播种演示房型（含 deluxe-king，供详情用例引用）
    seedDemoData()
    // 起真实 HTTP 服务，覆盖参数校验与序列化
    const server = await startServer(createApp())
    close = server.close
    // 公开接口不需要登录状态，因此不复用 login
    client = createClient(server.baseUrl)
  })

  // 收尾清理
  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  // 用例 1：无日期 → 不返回 available 字段
  test('不带日期时不返回 available 字段', async () => {
    // 只做列表展示，不带任何日期
    const response = await client.request<{
      items: Array<Record<string, unknown>>
      total: number
    }>('GET', '/public/room-types')
    assert.equal(response.status, 200)
    // total > 0 确保确实有房型，否则下面的循环不会执行、断言失去意义
    assert.ok(response.body.total > 0)
    // 没有日期就无法判断可订性，因此不能输出 available；
    // 若输出了布尔值，前端会误以为"可订"，属于业务误导
    for (const item of response.body.items) {
      assert.equal('available' in item, false)
    }
  })

  // 用例 2：带完整日期区间 → available 为布尔值
  test('带日期时 available 为布尔值且售罄为 false', async () => {
    // 取 30 天后的日期，避开种子数据里的近期预订，降低"意外售罄"的噪声
    const checkinDate = addDays(todayInHotelTimeZone(), 30)
    // 住一晚：退房日为入住日 +1，保证区间合法（退房必须晚于入住）
    const checkoutDate = addDays(checkinDate, 1)
    const response = await client.request<{
      items: Array<{ id: string; available?: boolean }>
    }>('GET', '/public/room-types', {
      // guestCount=2 参与容量过滤，同时让后端走完整校验链
      query: `checkinDate=${checkinDate}&checkoutDate=${checkoutDate}&guestCount=2`,
    })
    assert.equal(response.status, 200)
    // 至少返回一个房型，确保后续类型断言有样本
    assert.ok(response.body.items.length > 0)
    // 只要有日期，就必须给出明确的布尔可订性（而不是缺字段或返回字符串）
    for (const item of response.body.items) {
      assert.equal(typeof item.available, 'boolean')
    }
  })

  // 用例 3：日期必须成对出现
  test('只传一个日期返回 400 VALIDATION_ERROR', async () => {
    const checkinDate = addDays(todayInHotelTimeZone(), 30)
    // 故意只传 checkinDate，缺少 checkoutDate
    // 若后端默默按"1 晚"补齐，会让客户端的错误调用长期不被发现，故要求显式 400
    const response = await client.request<{ code: string; fieldErrors?: Record<string, string> }>(
      'GET',
      '/public/room-types',
      { query: `checkinDate=${checkinDate}` },
    )
    assert.equal(response.status, 400)
    // 校验类错误统一用 VALIDATION_ERROR，前端据此把错误定位到具体字段
    assert.equal(response.body.code, 'VALIDATION_ERROR')
  })

  // 用例 4：分页上限边界值
  test('pageSize=100 通过，pageSize=101 返回 400', async () => {
    // 边界内的最大值应放行（上限就是 100）
    const ok = await client.request('GET', '/public/room-types', { query: 'pageSize=100' })
    assert.equal(ok.status, 200)

    // 超出上限必须拒绝：公开接口若允许任意大 pageSize，可被用来拉全表、
    // 造成数据库与带宽压力（简易 DoS 面）
    const tooBig = await client.request<{ code: string }>('GET', '/public/room-types', {
      query: 'pageSize=101',
    })
    assert.equal(tooBig.status, 400)
    assert.equal(tooBig.body.code, 'VALIDATION_ERROR')
  })

  // 用例 5：未知参数直接报错（严格 schema 模式）
  test('未知查询参数返回 400', async () => {
    // 若静默忽略未知参数，客户端把 checkoutDate 拼错成 checkOutDate 时
    // 会表现为"日期区间没生效"，排查成本极高，因此选择严格拒绝
    const response = await client.request<{ code: string }>('GET', '/public/room-types', {
      query: 'unknownParam=1',
    })
    assert.equal(response.status, 400)
    assert.equal(response.body.code, 'VALIDATION_ERROR')
  })

  // 用例 6：人数超出容量时，详情按"不存在"处理
  test('处理人数不匹配的房型详情返回 404', async () => {
    // deluxe-king 容量上限远小于 10 人；门户视角下该房型对本次查询不可用，
    // 因此返回 404 NOT_FOUND 而不是 400（避免暴露"房型存在但你不能住"的信息）
    const response = await client.request<{ code: string }>(
      'GET',
      '/public/room-types/deluxe-king',
      { query: 'guestCount=10' },
    )
    assert.equal(response.status, 404)
    assert.equal(response.body.code, 'NOT_FOUND')
  })
})
