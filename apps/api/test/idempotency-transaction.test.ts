/*
 * 测试文件：apps/api/test/idempotency-transaction.test.ts
 * 测试目标：验证「幂等记录必须与业务写入在同一个事务里提交」这一原子性要求，
 *          以及事务工具 withTransaction 的嵌套语义（内层不重复 BEGIN，深层抛错由最外层统一回滚）。
 * 缺陷背景：旧实现先跑 handler（其内部事务已提交预订），再单独插入 idempotency_keys。
 *          一旦幂等记录写入失败，接口返回 500 但预订已经落库；客户端拿同一个键重试会再下一单。
 * 模拟手段：用 SQLite 临时触发器（BEFORE INSERT ON idempotency_keys ... RAISE(ABORT)）
 *          人为让幂等表插入失败，从而在真实服务栈上复现该故障，并在 finally 中丢弃触发器恢复环境。
 * 覆盖场景：
 *   1) 嵌套事务：内层抛错 -> 内外层写入全部回滚；回滚后嵌套深度复位，新事务仍可正常提交；
 *   2) 幂等表写失败 -> 请求 500 INTERNAL_ERROR，且预订总数不变（业务写入被一起回滚）；
 *   3) 去掉触发器后同键重试 -> 201，只新增一单；再次重试仅回放，不新增；
 *   4) 失败过的键在回滚后仍可用：重试成功 201，之后再重试只回放同一条。
 * 约定：本文件仅补充中文注释，未改动任何测试代码、断言值与用例名称。
 */
// 引入 Node 内置断言（strict 变体：equal 为全等比较）
import assert from 'node:assert/strict'
// 引入 node:test 的钩子与用例声明
import { after, before, describe, test } from 'node:test'

// 引入测试支撑工具：createClient/login 建会话，nextIdempotencyKey 生成幂等键，prepareEnv/removeEnvDir 管理隔离环境，startServer 起服务
import { createClient, login, nextIdempotencyKey, prepareEnv, removeEnvDir, startServer } from './support.ts'
// 以 type-only 方式引入 Client 类型用于变量标注
import type { Client } from './support.ts'

// 分页响应体形状（泛型 T 为条目类型）
interface PageBody<T> {
  // items：本页数据
  items: T[]
  // total：满足条件的总条数——本文件用它统计「预订是否多出一单」
  total: number
  // page：当前页码
  page: number
  // pageSize：每页条数
  pageSize: number
}

// 统一错误响应体形状
interface ErrorBody {
  // code：错误码，例如 INTERNAL_ERROR
  code: string
  // message：提示文案
  message: string
}

// 预订响应体形状（只声明本文件用到的字段）
interface Reservation {
  // id：预订主键，用于判断「重试是否回放同一条」
  id: string
  // status：预订状态，成功创建后应为 reserved
  status: string
  // checkinDate：入住日期
  checkinDate: string
  // checkoutDate：离店日期
  checkoutDate: string
}

// 文件级说明（原文保留）：问题成因、模拟手段与额外验证点
/**
 * 幂等记录必须与业务写入同事务提交。
 *
 * 旧实现先执行 handler（内部事务已提交预订）再单独写 idempotency_keys：
 * 幂等记录写失败时接口 500，但预订已经落库，同键重试会再下一单。
 *
 * 这里用 SQLite 临时触发器让 idempotency_keys 插入失败来模拟该场景，
 * 并顺带验证 withTransaction 的嵌套语义（内层不 BEGIN、深层抛错由最外层回滚）。
 */
// 主测试组：用触发器注入故障，验证事务边界与幂等回放的正确组合行为
describe('幂等记录与业务写入同事务', () => {
  // dir：本次测试的隔离临时目录
  let dir = ''
  // close：HTTP 服务关闭函数
  let close: () => Promise<void>
  // manager：酒店经理客户端（有创建预订的权限）
  let manager: Client
  // day：把「酒店时区下的今天 + N 天」格式化为日期字符串
  let day: (offset: number) => string

  // 本次运行的时间戳后缀：直插数据库的测试门店 id 用它保证唯一，避免与其它运行/用例冲突
  const stamp = `${Date.now()}`

  // 辅助函数 listAll：查询列表接口并断言成功，返回分页体（默认 pageSize=100 一页取完，便于用 total 统计）
  async function listAll<T>(path: string, query = 'pageSize=100'): Promise<PageBody<T>> {
    // 发起 GET 列表请求，query 默认取一页 100 条
    const response = await manager.request<PageBody<T>>('GET', path, { query })
    // 断言查询成功：统计口径依赖这次请求的结果
    assert.equal(response.status, 200, `${path} 查询失败`)
    // 返回分页响应体
    return response.body
  }

  // 构造创建预订的请求体：退房比入住晚 2 晚；房型固定 deluxe-twin（种子数据里存在且库存充足）
  function reservationBody(checkinOffset: number): Record<string, unknown> {
    // 请求体对象
    return {
      // 房型：豪华双床房
      roomTypeId: 'deluxe-twin',
      // 入住日期 = 今天 + checkinOffset 天
      checkinDate: day(checkinOffset),
      // 离店日期 = 入住 + 2 天（住 2 晚）
      checkoutDate: day(checkinOffset + 2),
      // 入住人数 2 人
      guestCount: 2,
      // 联系人姓名（便于在数据里定位本测试产生的记录）
      contactName: '幂等测试住客',
      // 联系电话
      contactPhone: '13911112222',
    }
  }

  // before：一次性准备环境（迁移 + 种子 + 起服务 + 日期工具 + 经理登录）
  before(async () => {
    // 创建隔离临时目录并注入数据库等环境变量
    dir = prepareEnv()
    // 并行动态导入应用、迁移器、种子脚本与日期工具（须在环境变量设置后执行）
    const [{ createApp }, { runMigrations }, { seedDemoData }, dates] = await Promise.all([
      // createApp：装配中间件与路由
      import('../src/app.ts'),
      // runMigrations：建表，含 idempotency_keys 与 reservations
      import('../src/db/migrate.ts'),
      // seedDemoData：写入酒店、房型、库存与各角色账号
      import('../src/db/seed.ts'),
      // 日期工具：按门店时区计算今天，避免用 UTC 日期算错一天
      import('../src/lib/date.ts'),
    ])
    // 执行迁移
    runMigrations()
    // 灌入种子数据
    seedDemoData()
    // 启动真实 HTTP 服务
    const server = await startServer(createApp())
    // 记录关闭函数
    close = server.close
    // 取酒店时区下的今天，作为所有相对日期的基准
    const today = dates.todayInHotelTimeZone()
    // 生成偏移后的日期字符串，供各用例构造互不重叠的入住区间
    day = (offset: number) => dates.addDays(today, offset)

    // 经理客户端（创建预订的权限足够）
    manager = createClient(server.baseUrl)
    // 登录并断言成功，保证后续 201/500 的差异不是「未登录」造成的
    assert.equal((await login(manager, 'manager', 'Manager@2026')).status, 200)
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

  // 用例 1：withTransaction 嵌套语义——内层事务不重复 BEGIN，深层抛错由最外层统一回滚
  test('withTransaction 嵌套：内层抛错时最外层整体回滚', async () => {
    // 动态导入数据库模块，取得连接与事务包装器 withTransaction
    const { getDb, withTransaction } = await import('../src/db/index.ts')
    // 拿到原始 better-sqlite3 连接，用于直插数据与执行 SQL（绕过 HTTP 层，专注于事务语义）
    const db = getDb()
    // 外层写入的主键（带时间戳后缀保证唯一）
    const outerId = `nested-outer-${stamp}`
    // 内层写入的主键
    const innerId = `nested-inner-${stamp}`
    // 小工具函数：插入一条 hotels 记录（最简必填字段），用于观察事务是否回滚
    const insertHotel = (id: string): void => {
      // 预编译 INSERT 语句
      db.prepare(
        // SQL：只填必填列，时区与币种取固定值，created_at/updated_at 用固定字符串避免时间差异
        `INSERT INTO hotels (id, name, address, time_zone, currency, enabled, created_at, updated_at)
         VALUES (?, '嵌套事务测试店', '', 'Asia/Shanghai', 'CNY', 1, ?, ?)`,
      // 执行插入并绑定参数
      ).run(id, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
    }

    // 断言嵌套事务抛出错误：错误必须向上冒泡，不能被内层吞掉
    assert.throws(
      // 用箭头函数包裹事务体，交给 assert.throws 执行
      () =>
        // 外层事务：先插一条 hotels
        withTransaction(() => {
          // 外层写入（若整体回滚，这行也会被撤销）
          insertHotel(outerId)
          // 内层事务：同一连接上再次进入 withTransaction，应复用外层事务而不重新 BEGIN
          withTransaction(() => {
            // 内层写入
            insertHotel(innerId)
            // 内层主动抛错，模拟业务校验失败
            throw new Error('内层失败')
          })
        }),
      // 断言抛出的错误消息匹配 /内层失败/（证明是这个错误被冒泡，而不是别的异常）
      /内层失败/,
    )

    // 统计这两个 id 是否还在表中
    const row = db
      // 用 IN 一次统计两条记录（COUNT 只统计存在的行）
      .prepare('SELECT COUNT(*) AS count FROM hotels WHERE id IN (?, ?)')
      // 取第一行并断言为 { count } 形状
      .get(outerId, innerId) as { count: number }
    // 断言 count 为 0：内层与外层的写入都必须被最外层回滚，不能出现「外层已提交」的半成品
    assert.equal(row.count, 0, '内层与外层的写入都应被最外层回滚')

    // 回滚后嵌套深度已复位，后续事务仍能正常提交
    // 回滚后再次开事务：验证嵌套深度计数器已正确复位（否则后续事务会因「已在事务中」而失效）
    withTransaction(() => {
      // 只做一次正常写入
      insertHotel(outerId)
    })
    // 统计该 id 的记录数
    const committed = db
      // 查询单条记录是否存在
      .prepare('SELECT COUNT(*) AS count FROM hotels WHERE id = ?')
      // 取结果并断言形状
      .get(outerId) as { count: number }
    // 断言 count 为 1：说明事务能力恢复正常，可以正常提交
    assert.equal(committed.count, 1)
    // 清理这条临时酒店记录，避免污染后续用例如「酒店列表」条数断言
    db.prepare('DELETE FROM hotels WHERE id = ?').run(outerId)
  })

  // 用例 2：核心回归——幂等记录插入失败时，业务写入（预订）必须一起回滚，接口返回 500
  test('幂等记录写入失败时整体回滚：请求 500，预订总数不变', async () => {
    // 动态导入数据库模块以取得 getDb
    const { getDb } = await import('../src/db/index.ts')
    // 原始连接，用于安装/卸载故障触发器
    const db = getDb()
    // 记录操作前的预订总数，作为「没有多出一单」的基线
    const totalBefore = (await listAll('/admin/reservations')).total
    // 本次使用的幂等键
    const key = nextIdempotencyKey('idempotency-failure')
    // 请求体：今天 +70 天入住，与其他用例的日期区间错开
    const body = reservationBody(70)

    // 安装临时触发器：任何向 idempotency_keys 的插入都 RAISE(ABORT,'boom')，模拟幂等记录写入失败
    db.exec(
      // BEFORE INSERT 触发器，作用范围仅 idempotency_keys 表
      `CREATE TRIGGER fail_idempotency_insert BEFORE INSERT ON idempotency_keys
       BEGIN SELECT RAISE(ABORT, 'boom'); END;`,
    )
    // 声明变量以保存失败响应（状态码 + 错误体），便于在 try 之外断言
    let failed: { status: number; body: ErrorBody }
    // try/finally 保证无论请求成败都卸载触发器，避免污染后面的用例
    try {
      // 发起创建预订请求（带幂等键），期望因幂等记录写失败而整体失败
      failed = await manager.request<ErrorBody>('POST', '/admin/reservations', {
        // 请求体
        body,
        // 幂等键：触发幂等表插入
        idempotencyKey: key,
      })
    } finally {
      // 卸载触发器，恢复表的正常写入能力
      db.exec('DROP TRIGGER fail_idempotency_insert')
    }

    // 断言 500：幂等记录写失败属于服务端错误，不能返回 2xx 让客户端误以为成功
    assert.equal(failed.status, 500, '幂等记录写失败应整体失败')
    // 断言错误码 INTERNAL_ERROR，走统一错误处理而不是暴露 SQL 细节
    assert.equal(failed.body.code, 'INTERNAL_ERROR')

    // 查询失败后的预订总数
    const totalAfterFailure = (await listAll<Reservation>('/admin/reservations')).total
    // 断言总数与操作前一致：预订写入必须随幂等记录一起回滚，否则客户端重试就会重复下单（这正是被修复的缺陷）
    assert.equal(totalAfterFailure, totalBefore, '预订写入必须随幂等记录一起回滚')
  })

  // 用例 3：故障解除后，同键重试应成功创建 201，且只新增一单
  test('删除触发器后同键重试返回 201，且只新增一单', async () => {
    // 记录基线总数
    const totalBefore = (await listAll('/admin/reservations')).total
    // 新的幂等键（上一个键因事务回滚已被彻底撤销，这里另起一个更清晰）
    const key = nextIdempotencyKey('idempotency-retry')
    // 请求体：今天 +75 天入住
    const body = reservationBody(75)

    // 首次带键创建预订
    const retry = await manager.request<Reservation>('POST', '/admin/reservations', {
      // 请求体
      body,
      // 幂等键
      idempotencyKey: key,
    })
    // 断言 201：创建成功
    assert.equal(retry.status, 201)
    // 断言初始状态为 reserved，确认业务逻辑完整执行（而非只写了一条空记录）
    assert.equal(retry.body.status, 'reserved')

    // 查询创建后的总数
    const totalAfterRetry = (await listAll<Reservation>('/admin/reservations')).total
    // 断言恰好 +1：幂等键只应产生一条预订
    assert.equal(totalAfterRetry, totalBefore + 1)

    // 再重试同键只回放原结果，不再新增
    // 用同一个键、同一份内容再请求一次（模拟网络重试）
    const replay = await manager.request<Reservation>('POST', '/admin/reservations', {
      // 请求体完全一致
      body,
      // 同一个幂等键
      idempotencyKey: key,
    })
    // 断言 201：回放沿用首次响应语义
    assert.equal(replay.status, 201)
    // 断言回放的是同一条预订 id
    assert.equal(replay.body.id, retry.body.id)

    // 查询回放后的总数
    const totalAfterReplay = (await listAll<Reservation>('/admin/reservations')).total
    // 断言仍是 +1：回放不得新增数据，这是幂等的定义
    assert.equal(totalAfterReplay, totalBefore + 1)
  })

  // 用例 4：失败过的键在事务回滚后必须「干净可用」，不得残留半成品导致后续被判为冲突或回放空结果
  test('同键重试跨过失败后仍只保留一条预订：失败键在回滚后可用', async () => {
    // 动态导入数据库模块以取得 getDb
    const { getDb } = await import('../src/db/index.ts')
    // 原始连接，用于安装/卸载触发器
    const db = getDb()
    // 本用例的幂等键
    const key = nextIdempotencyKey('idempotency-rollback-key')
    // 请求体：今天 +80 天入住
    const body = reservationBody(80)
    // 基线总数
    const totalBefore = (await listAll<Reservation>('/admin/reservations')).total

    // 再次安装故障触发器，制造第一次失败
    db.exec(
      // 同样的 BEFORE INSERT 触发器
      `CREATE TRIGGER fail_idempotency_insert BEFORE INSERT ON idempotency_keys
       BEGIN SELECT RAISE(ABORT, 'boom'); END;`,
    )
    // try/finally 保证触发器一定被卸载（即使断言失败也要清理环境）
    try {
      // 第一次尝试：期望 500
      const failed = await manager.request<ErrorBody>('POST', '/admin/reservations', {
        // 请求体
        body,
        // 幂等键（此处失败，键不应被落库）
        idempotencyKey: key,
      })
      // 断言 500：幂等记录写失败导致整体失败
      assert.equal(failed.status, 500)
    } finally {
      // 卸载触发器
      db.exec('DROP TRIGGER fail_idempotency_insert')
    }
    // 断言失败后预订总数未变：证明业务写入与幂等记录同事务，一起回滚了
    assert.equal((await listAll<Reservation>('/admin/reservations')).total, totalBefore)

    // 用同一个键重试：若键在失败时残留在表里，这里会错误回放或报冲突
    const retry = await manager.request<Reservation>('POST', '/admin/reservations', {
      // 请求体与失败时一致（同键同内容）
      body,
      // 同一个幂等键
      idempotencyKey: key,
    })
    // 断言 201：键在回滚后已彻底消失，因此能作为全新请求成功创建
    assert.equal(retry.status, 201)

    // 幂等键已落库：同键第三次请求直接回放，不再产生新单
    // 第三次请求同键：此时幂等记录已正常落库，应回放而非新建
    const replay = await manager.request<Reservation>('POST', '/admin/reservations', {
      // 请求体一致
      body,
      // 同一个幂等键
      idempotencyKey: key,
    })
    // 断言 201
    assert.equal(replay.status, 201)
    // 断言回放的是重试成功那次创建的预订 id
    assert.equal(replay.body.id, retry.body.id)
    // 断言总数只 +1：三次请求（1 失败 + 1 成功 + 1 回放）最终只落一条预订，正是幂等与事务一起生效的结果
    assert.equal((await listAll<Reservation>('/admin/reservations')).total, totalBefore + 1)
  })
})
