/*
 * 测试文件：apps/api/test/seed-password-guard.test.ts
 * 测试目标：验证演示种子账号密码的生产环境保护——
 *   - NODE_ENV=production 时，使用 .env.example 中的示例密码必须被拒绝并指出具体变量名；
 *   - NODE_ENV=production 时，缺少任一必需密码必须被拒绝并指出缺失变量；
 *   - NODE_ENV=production 且全部替换为真实密码时放行；
 *   - 本地开发/测试环境使用示例密码不报错（行为不变）；
 *   - 真实入口 seedInto 在写入前调用校验，校验失败时不产生任何员工数据。
 */
// 严格断言
import assert from 'node:assert/strict'
// 仅导入类型：SQLite 连接与测试钩子
import type { DatabaseSync } from 'node:sqlite'
import { after, before, describe, test } from 'node:test'

// 测试基础设施：隔离临时库路径与环境变量设置
import { prepareEnv, removeEnvDir } from './support.ts'

// 五类演示账号密码变量与 .env.example 中的示例值（用于构造测试输入）
const PASSWORD_VARS = [
  'SEED_MANAGER_PASSWORD',
  'SEED_FRONT_DESK_PASSWORD',
  'SEED_HOUSEKEEPING_PASSWORD',
  'SEED_ATTENDANT_PASSWORD',
  'SEED_OPS_PASSWORD',
] as const

// 与 .env.example 一致的示例密码（公开值，不可用于生产）
const EXAMPLE_PASSWORDS: Record<(typeof PASSWORD_VARS)[number], string> = {
  SEED_MANAGER_PASSWORD: 'Manager@2026',
  SEED_FRONT_DESK_PASSWORD: 'FrontDesk@2026',
  SEED_HOUSEKEEPING_PASSWORD: 'HouseKeeping@2026',
  SEED_ATTENDANT_PASSWORD: 'Attendant@2026',
  SEED_OPS_PASSWORD: 'OpsAdmin@2026',
}

// 全部替换为真实密码后的环境（不含任何示例值）
const STRONG_PASSWORDS: Record<(typeof PASSWORD_VARS)[number], string> = {
  SEED_MANAGER_PASSWORD: 'Strong-Manager-9f3a!',
  SEED_FRONT_DESK_PASSWORD: 'Strong-FrontDesk-7c21!',
  SEED_HOUSEKEEPING_PASSWORD: 'Strong-HouseKeeping-4b8e!',
  SEED_ATTENDANT_PASSWORD: 'Strong-Attendant-2d6f!',
  SEED_OPS_PASSWORD: 'Strong-Ops-8a1c!',
}

/** 生产环境种子密码保护。 */
describe('演示种子密码的生产环境防护', () => {
  // 临时目录（收尾清理）
  let dir = ''
  // 被测的可测试校验函数（动态导入，确保环境变量先于 config 固化）
  let assertSeedPasswordsSafe: (env?: NodeJS.ProcessEnv) => void
  // 真实种子入口：验证校验确实在 seedInto 内被调用
  let seedInto: (db: DatabaseSync) => unknown
  // 数据库连接单例访问器
  let getDb: () => DatabaseSync
  // 关闭连接（after 使用）
  let closeDb: () => void

  before(async () => {
    dir = prepareEnv()
    const [seed, db] = await Promise.all([
      import('../src/db/seed.ts'),
      import('../src/db/index.ts'),
    ])
    assertSeedPasswordsSafe = seed.assertSeedPasswordsSafe
    seedInto = seed.seedInto
    getDb = db.getDb
    closeDb = db.closeDb
  })

  after(() => {
    closeDb()
    removeEnvDir(dir)
  })

  test('生产环境使用任一示例密码被拒绝，并列出全部违规变量', () => {
    assert.throws(
      () => assertSeedPasswordsSafe({ NODE_ENV: 'production', ...EXAMPLE_PASSWORDS }),
      (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.match(error.message, /生产环境禁止使用 \.env\.example 中的示例密码/)
        for (const name of PASSWORD_VARS) {
          assert.ok(error.message.includes(name), `错误信息应指出 ${name}`)
        }
        return true
      },
    )
  })

  test('生产环境部分替换示例密码仍被拒绝，只列出仍为示例值的变量', () => {
    assert.throws(
      () =>
        assertSeedPasswordsSafe({
          NODE_ENV: 'production',
          ...STRONG_PASSWORDS,
          SEED_FRONT_DESK_PASSWORD: 'FrontDesk@2026',
        }),
      (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.match(error.message, /SEED_FRONT_DESK_PASSWORD/)
        // 已替换为强密码的变量不应出现在违规清单中
        assert.equal(error.message.includes('SEED_MANAGER_PASSWORD'), false)
        return true
      },
    )
  })

  test('生产环境缺少必需密码被拒绝，并指出缺失变量', () => {
    const env: NodeJS.ProcessEnv = { NODE_ENV: 'production', ...STRONG_PASSWORDS }
    delete env.SEED_OPS_PASSWORD
    assert.throws(() => assertSeedPasswordsSafe(env), /生产环境缺少必填的种子账号密码.*SEED_OPS_PASSWORD/)
  })

  test('生产环境全部使用真实密码时通过校验', () => {
    assert.doesNotThrow(() =>
      assertSeedPasswordsSafe({ NODE_ENV: 'production', ...STRONG_PASSWORDS }),
    )
    // NODE_ENV 大小写不影响判定
    assert.throws(() =>
      assertSeedPasswordsSafe({ NODE_ENV: ' Production ', ...EXAMPLE_PASSWORDS }),
    )
  })

  test('本地开发/测试环境允许示例密码，保持原有行为', () => {
    assert.doesNotThrow(() =>
      assertSeedPasswordsSafe({ NODE_ENV: 'development', ...EXAMPLE_PASSWORDS }),
    )
    assert.doesNotThrow(() => assertSeedPasswordsSafe({ NODE_ENV: 'test', ...EXAMPLE_PASSWORDS }))
    assert.doesNotThrow(() => assertSeedPasswordsSafe({ ...EXAMPLE_PASSWORDS }))
    // 非生产环境的缺失密码由原有 requireEnv 在读取种子时给出提示，这里不提前拦截
    assert.doesNotThrow(() => assertSeedPasswordsSafe({ NODE_ENV: 'development' }))
  })

  test('seedInto 在生产环境拒绝示例密码，且不写入任何员工账号', async () => {
    // 建表：seedInto 依赖 staff 等表存在
    const { runMigrations } = await import('../src/db/migrate.ts')
    runMigrations()
    const db = getDb()

    // prepareEnv 注入的正是 .env.example 示例密码，满足违规前提
    const previous = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    try {
      assert.throws(() => seedInto(db), /生产环境禁止使用 \.env\.example 中的示例密码/)
    } finally {
      // 恢复原值，避免影响同文件或后续用例
      if (previous === undefined) {
        delete process.env.NODE_ENV
      } else {
        process.env.NODE_ENV = previous
      }
    }

    // 校验发生在任何 INSERT 之前：员工表仍为空
    const count = (
      db.prepare('SELECT COUNT(*) AS count FROM staff').get() as { count: number }
    ).count
    assert.equal(count, 0)
  })
})
