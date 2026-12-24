/*
 * 测试文件：apps/api/test/rate-limit.test.ts
 * 测试目标：验证限流从内存迁到 SQLite 后的全部关键语义——
 *   1. 内存实现（测试/默认）：阈值 5 次 / 5 分钟口径、窗口过期惰性清理、成功 reset 与 clear；
 *   2. SQLite 实现：跨实例 / 重建限流器仍生效，key 只存 SHA-256 摘要（不落原始 IP / 账号），
 *      窗口过期后记录被惰性删除，过期后再次失败重开窗口，scope 隔离互不影响；
 *   3. 真实 HTTP 链路：登录失败 5 次后第 6 次 429、成功登录会重置失败计数；
 *      找回密码链路 5 次后 429，且与登录计数隔离（不会把同账号登录也限流）。
 */
// 严格断言
import assert from 'node:assert/strict'
// 读取迁移 SQL 文本（用于在内存库上建限流表）
import { readFileSync } from 'node:fs'
// Node 内置 SQLite：内存库单元测试
import { DatabaseSync } from 'node:sqlite'
// 测试钩子与用例
import { after, before, describe, test } from 'node:test'

// 测试基础设施
import { createClient, login, prepareEnv, removeEnvDir, startServer } from './support.ts'

// 限流表迁移 SQL：与真实迁移执行器使用同一份文件
const RATE_LIMIT_MIGRATION_SQL = readFileSync(
  new URL('../migrations/009_rate_limits.sql', import.meta.url),
  'utf8',
)

// 错误响应体形状
interface ErrorBody {
  code: string
  message: string
}

// 限流模块类型（动态 import 后再取值，避免 config 早于环境变量加载）
type RateLimitModule = typeof import('../src/http/rate-limit.ts')

// 限流表行结构（直接查库断言用）
interface RateLimitRow {
  scope: string
  key_hash: string
  failures: number
  reset_at: number
}

/** 登录与找回密码限流（持久化存储）。 */
describe('限流持久化与状态管理', () => {
  // 临时目录（收尾清理）
  let dir = ''
  // 服务关闭函数
  let close: () => Promise<void>
  // 服务基地址
  let baseUrl = ''
  // 限流模块（类、存储实现与单例）
  let rateLimit: RateLimitModule
  // 迁移 SQL 应用器（在内存库上执行 009）
  let applyMigrationSql: (db: DatabaseSync, sql: string) => void
  // 全局数据库连接访问器（用于检查 SQLite 中的限流行）
  let getDb: () => DatabaseSync

  before(async () => {
    dir = prepareEnv()
    // 显式固定非生产环境：演示密码在测试环境可用
    process.env.NODE_ENV = 'test'
    const [{ createApp }, migrate, { seedDemoData }, db, rl] = await Promise.all([
      import('../src/app.ts'),
      import('../src/db/migrate.ts'),
      import('../src/db/seed.ts'),
      import('../src/db/index.ts'),
      import('../src/http/rate-limit.ts'),
    ])
    rateLimit = rl
    applyMigrationSql = migrate.applyMigrationSql
    getDb = db.getDb
    // 建表并种入会话相关的演示账号，供真实 HTTP 链路用例使用
    migrate.runMigrations()
    seedDemoData()
    const server = await startServer(createApp())
    close = server.close
    baseUrl = server.baseUrl
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  // 用内存库 + 真实 009 迁移建一张独立的限流表，避免污染临时文件库
  function openSqliteDb(): DatabaseSync {
    const db = new DatabaseSync(':memory:')
    applyMigrationSql(db, RATE_LIMIT_MIGRATION_SQL)
    return db
  }

  test('内存实现：阈值、窗口过期惰性清理、reset 与 clear', () => {
    const store = new rateLimit.MemoryRateLimitStore()
    const limiter = new rateLimit.LoginRateLimiter(3, 1000, store)
    const key = '198.51.100.7|alice'
    const t0 = 1_000_000

    // 未失败过：放行
    assert.equal(limiter.retryAfterSeconds(key, t0), null)
    // 前 2 次失败未达阈值 3：仍放行
    limiter.recordFailure(key, t0)
    limiter.recordFailure(key, t0)
    assert.equal(limiter.retryAfterSeconds(key, t0), null)
    assert.equal(store.size, 1)

    // 第 3 次失败达到阈值：返回剩余等待秒数（≥1）
    limiter.recordFailure(key, t0)
    assert.equal(limiter.retryAfterSeconds(key, t0), 1)
    assert.equal(limiter.retryAfterSeconds(key, t0 + 999), 1)

    // 窗口过期：读取时惰性删除并放行，内存记录归零（不会无限增长）
    assert.equal(limiter.retryAfterSeconds(key, t0 + 1000), null)
    assert.equal(store.size, 0)

    // 过期后再次失败：重开新窗口，失败次数从 1 起算（未达阈值）
    limiter.recordFailure(key, t0 + 1000)
    assert.equal(limiter.retryAfterSeconds(key, t0 + 1000), null)
    limiter.recordFailure(key, t0 + 1000)
    assert.equal(limiter.retryAfterSeconds(key, t0 + 1000), null)
    limiter.recordFailure(key, t0 + 1000)
    assert.equal(limiter.retryAfterSeconds(key, t0 + 1000), 1)

    // reset：清空单个 key 的计数（登录成功场景）
    limiter.reset(key)
    assert.equal(limiter.retryAfterSeconds(key, t0 + 1000), null)
    assert.equal(store.size, 0)

    // clear：清空全部
    limiter.recordFailure(key, t0)
    limiter.recordFailure('198.51.100.7|bob', t0)
    assert.equal(store.size, 2)
    limiter.clear()
    assert.equal(store.size, 0)

    // 不注入存储时默认使用内存实现
    const defaultLimiter = new rateLimit.LoginRateLimiter(1, 1000)
    defaultLimiter.recordFailure('k', t0)
    assert.equal(defaultLimiter.retryAfterSeconds('k', t0), 1)
    defaultLimiter.clear()
    assert.equal(defaultLimiter.retryAfterSeconds('k', t0), null)
  })

  test('SQLite 实现：重建/跨实例仍生效，只存 SHA-256 哈希且不落原始账号', () => {
    const db = openSqliteDb()
    try {
      const store1 = new rateLimit.SqliteRateLimitStore('login', () => db)
      const store2 = new rateLimit.SqliteRateLimitStore('login', () => db)
      const limiter1 = new rateLimit.LoginRateLimiter(2, 1000, store1)
      const key = '203.0.113.9|Bob@Example.Test'
      const t0 = 2_000_000

      // 实例 1 记录一次失败
      limiter1.recordFailure(key, t0)
      // 模拟进程重启 / 另一实例：重新构造限流器与存储，仍读到同一份计数
      const rebuilt = new rateLimit.LoginRateLimiter(2, 1000, store2)
      assert.equal(rebuilt.retryAfterSeconds(key, t0 + 10), null)
      // 重建后的实例再记一次失败，累计达到阈值 2
      rebuilt.recordFailure(key, t0 + 10)
      // 两个实例都看到已达阈值
      assert.equal(rebuilt.retryAfterSeconds(key, t0 + 20), 1)
      assert.equal(limiter1.retryAfterSeconds(key, t0 + 20), 1)

      // 库里只存 scope / key 的 SHA-256 摘要 / 失败次数 / 重置时间
      const rows = db
        .prepare('SELECT scope, key_hash, failures, reset_at FROM rate_limits')
        .all() as unknown as RateLimitRow[]
      assert.equal(rows.length, 1)
      assert.equal(rows[0]?.scope, 'login')
      assert.equal(rows[0]?.key_hash, rateLimit.hashRateLimitKey(key))
      assert.equal(rows[0]?.key_hash.length, 64)
      assert.notEqual(rows[0]?.key_hash, key)
      // 原始 IP 与账号都不应出现在存储中
      assert.equal(JSON.stringify(rows).includes('203.0.113.9'), false)
      assert.equal(JSON.stringify(rows).includes('Bob@Example.Test'), false)
      assert.equal(Number(rows[0]?.failures), 2)
      // 窗口从第一次失败起算，后续失败不会顺延重置时间
      assert.equal(Number(rows[0]?.reset_at), t0 + 1000)

      // 窗口过期：读取时惰性删除该行并放行
      assert.equal(rebuilt.retryAfterSeconds(key, t0 + 1000), null)
      const remaining = (
        db.prepare('SELECT COUNT(*) AS count FROM rate_limits').get() as { count: number }
      ).count
      assert.equal(remaining, 0)

      // 过期后未读直接再失败：UPSERT 重开窗口（失败次数重置为 1，reset_at 从当前时刻重算）
      limiter1.recordFailure(key, t0)
      limiter1.recordFailure(key, t0)
      assert.equal(limiter1.retryAfterSeconds(key, t0), 1)
      limiter1.recordFailure(key, t0 + 5000)
      const reopened = db
        .prepare('SELECT failures, reset_at FROM rate_limits WHERE scope = ? AND key_hash = ?')
        .get('login', rateLimit.hashRateLimitKey(key)) as
        | { failures: number; reset_at: number }
        | undefined
      assert.equal(Number(reopened?.failures), 1)
      assert.equal(Number(reopened?.reset_at), t0 + 6000)
      // 新窗口内仅 1 次失败，未达阈值（之前满窗口的记录不会残留拖累）
      assert.equal(limiter1.retryAfterSeconds(key, t0 + 5000), null)
    } finally {
      db.close()
    }
  })

  test('SQLite 实现：过期清理不会删掉读后刚刷新的窗口', () => {
    const db = openSqliteDb()
    try {
      const keyHash = rateLimit.hashRateLimitKey('203.0.113.11|race')
      const t0 = 4_000_000
      db.prepare(
        'INSERT INTO rate_limits (scope, key_hash, failures, reset_at) VALUES (?, ?, ?, ?)',
      ).run('login', keyHash, 5, t0)

      // 模拟另一连接在 SELECT 与 DELETE 之间重开窗口。
      const racingDb = {
        prepare(sql: string) {
          const statement = db.prepare(sql)
          if (!sql.includes('SELECT failures, reset_at')) {
            return statement
          }
          return {
            get(...args: string[]) {
              const row = statement.get(...args)
              db.prepare(
                'UPDATE rate_limits SET failures = 4, reset_at = ? WHERE scope = ? AND key_hash = ?',
              ).run(t0 + 5000, 'login', keyHash)
              return row
            },
          }
        },
      } as unknown as DatabaseSync

      const store = new rateLimit.SqliteRateLimitStore('login', () => racingDb)
      assert.equal(store.read(keyHash, t0), undefined)

      const remaining = db
        .prepare('SELECT failures, reset_at FROM rate_limits WHERE scope = ? AND key_hash = ?')
        .get('login', keyHash) as { failures: number; reset_at: number } | undefined
      assert.equal(Number(remaining?.failures), 4)
      assert.equal(Number(remaining?.reset_at), t0 + 5000)
    } finally {
      db.close()
    }
  })

  test('SQLite 实现：scope 隔离，clear/reset 只影响当前链路', () => {
    const db = openSqliteDb()
    try {
      const loginStore = new rateLimit.SqliteRateLimitStore('login', () => db)
      const resetStore = new rateLimit.SqliteRateLimitStore('password_reset', () => db)
      const loginLimiter = new rateLimit.LoginRateLimiter(2, 1000, loginStore)
      const resetLimiter = new rateLimit.LoginRateLimiter(2, 1000, resetStore)
      const key = '203.0.113.10|carol'
      const t0 = 3_000_000

      // 同一 key 在两条链路各自计数、互不影响
      loginLimiter.recordFailure(key, t0)
      loginLimiter.recordFailure(key, t0)
      assert.equal(loginLimiter.retryAfterSeconds(key, t0), 1)
      assert.equal(resetLimiter.retryAfterSeconds(key, t0), null)

      resetLimiter.recordFailure(key, t0)
      assert.equal(resetLimiter.retryAfterSeconds(key, t0), null)
      resetLimiter.recordFailure(key, t0)
      assert.equal(resetLimiter.retryAfterSeconds(key, t0), 1)
      assert.equal(loginLimiter.retryAfterSeconds(key, t0), 1)

      // 清空找回密码链路：登录链路仍保持锁定
      resetLimiter.clear()
      assert.equal(resetLimiter.retryAfterSeconds(key, t0), null)
      assert.equal(loginLimiter.retryAfterSeconds(key, t0), 1)

      // 登录成功 reset：只清 login 链路
      resetLimiter.recordFailure(key, t0)
      resetLimiter.recordFailure(key, t0)
      loginLimiter.reset(key)
      assert.equal(loginLimiter.retryAfterSeconds(key, t0), null)
      assert.equal(resetLimiter.retryAfterSeconds(key, t0), 1)

      // login 行已被 reset 删除，只剩 password_reset 一行
      const scopes = (
        db.prepare('SELECT scope FROM rate_limits ORDER BY scope').all() as unknown as Array<{
          scope: string
        }>
      ).map((row) => row.scope)
      assert.deepEqual(scopes, ['password_reset'])
    } finally {
      db.close()
    }
  })

  test('HTTP 登录链路：失败 5 次后第 6 次 429，成功登录会重置失败计数', async () => {
    const { loginRateLimiter } = rateLimit
    loginRateLimiter.clear()
    try {
      const client = createClient(baseUrl)
      // 先错 4 次（未达阈值 5）
      for (let attempt = 1; attempt <= 4; attempt += 1) {
        const failed = await login(client, 'attendant', `错误密码${attempt}`)
        assert.equal(failed.status, 401)
      }
      // 第 5 次用正确密码成功：应把该 key 的失败计数清零
      const success = await login(client, 'attendant', 'Attendant@2026')
      assert.equal(success.status, 200)

      // 清零后再错 5 次仍应是 401（若没有 reset，第 2 次就会提前 429）
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const failed = await login(client, 'attendant', `再次错误${attempt}`)
        assert.equal(failed.status, 401, `第 ${attempt} 次失败应仍为 401`)
      }
      // 第 6 次触发 429 并带 Retry-After
      const limited = await client.request<ErrorBody>('POST', '/auth/login', {
        body: { username: 'attendant', password: '再来一次' },
        csrf: false,
      })
      assert.equal(limited.status, 429)
      assert.equal(limited.body.code, 'RATE_LIMITED')
      assert.ok(Number(limited.headers.get('retry-after')) > 0)

      // 计数持久化在 SQLite 的 login scope，且只存哈希
      const rows = getDb()
        .prepare('SELECT scope, key_hash, failures FROM rate_limits WHERE scope = ?')
        .all('login') as unknown as RateLimitRow[]
      assert.equal(rows.length, 1)
      assert.equal(Number(rows[0]?.failures), 5)
      assert.equal(rows[0]?.key_hash.length, 64)
      assert.equal(rows[0]?.key_hash.includes('attendant'), false)
    } finally {
      loginRateLimiter.clear()
    }
  })

  test('HTTP 找回密码链路：5 次后 429，与同账号登录计数隔离', async () => {
    const { loginRateLimiter, passwordResetRateLimiter } = rateLimit
    loginRateLimiter.clear()
    passwordResetRateLimiter.clear()
    try {
      const anonymous = createClient(baseUrl)
      // 前 5 次申请均受理（每次请求都计数，无论账号是否存在）
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const requested = await anonymous.request<{ delivery: string }>(
          'POST',
          '/auth/password-reset/request',
          { csrf: false, body: { username: 'housekeeping' } },
        )
        assert.equal(requested.status, 202)
      }
      // 第 6 次触发限流
      const limited = await anonymous.request<ErrorBody>('POST', '/auth/password-reset/request', {
        csrf: false,
        body: { username: 'housekeeping' },
      })
      assert.equal(limited.status, 429)
      assert.equal(limited.body.code, 'RATE_LIMITED')
      assert.ok(Number(limited.headers.get('retry-after')) > 0)

      // 找回密码的计数落在 password_reset scope：只存哈希
      const rows = getDb()
        .prepare('SELECT scope, key_hash, failures FROM rate_limits WHERE scope = ?')
        .all('password_reset') as unknown as RateLimitRow[]
      assert.equal(rows.length, 1)
      assert.equal(Number(rows[0]?.failures), 5)
      assert.equal(rows[0]?.key_hash.length, 64)
      assert.equal(rows[0]?.key_hash.includes('housekeeping'), false)

      // 同一 IP + 同一账号登录不受找回密码限流影响（scope 隔离，避免互相污染）
      const loginClient = createClient(baseUrl)
      const loggedIn = await login(loginClient, 'housekeeping', 'HouseKeeping@2026')
      assert.equal(loggedIn.status, 200)
    } finally {
      loginRateLimiter.clear()
      passwordResetRateLimiter.clear()
    }
  })
})
