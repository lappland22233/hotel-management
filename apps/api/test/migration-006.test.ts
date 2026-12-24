/*
 * 迁移 006 测试：幂等记录表增加门店维度（表重建）。
 *
 * 测试目标：
 *   验证 `006_idempotency_hotel.sql` 把 idempotency_keys 的主键从
 *   (staff_id, method, path, key) 改为 (staff_id, hotel_id, method, path, key)，
 *   使「同一个幂等键」可以在不同门店各自独立存在，而同一门店内仍然去重。
 *
 * 业务背景：
 *   幂等键用于防止重复提交（如重复点击"创建预订"）。引入多门店后，
 *   不同门店的前台可能恰好用到相同的键（客户端生成策略可能按天递增），
 *   若仍全局唯一就会互相顶掉，导致"别人的请求返回我的响应"这种严重串店问题。
 *
 * 覆盖场景：
 *   1. 执行器能识别 006 含表重建、需要临时关闭外键；
 *   2. 执行器切分 SQL 语句时，注释（行注释/块注释）跟着下一条语句走，
 *      且加列语句是「已存在则跳过」的——这是迁移可重复执行的前提；
 *   3. 老库升级：历史记录全部归入默认门店 hotel-main，主键顺序含 hotel_id，
 *      外键一致性保持；
 *   4. 新约束语义：同键可跨店并存，同店同键被拦下；
 *   5. 重跑 006 幂等：行数不变、主键结构不变。
 */
// 严格断言模式，避免宽松比较掩盖类型错误
import assert from 'node:assert/strict'
// 读取迁移 SQL 源文件
import { readFileSync } from 'node:fs'
// 拼接路径
import { join } from 'node:path'
// Node 内置 SQLite，用于手工构造老库与内存库验证
import { DatabaseSync } from 'node:sqlite'
// 测试钩子与用例
import { after, before, describe, test } from 'node:test'
// 把模块 URL 转为文件路径
import { fileURLToPath } from 'node:url'

// 公共测试基础设施
import { prepareEnv, removeEnvDir } from './support.ts'

/**
 * 006：幂等记录增加门店维度（表重建）。
 *
 * 用「只应用过 001~005 且已有幂等记录」的老库验证：升级后历史记录归入 hotel-main、
 * 主键变成 (staff_id, hotel_id, method, path, key)（同键可跨店并存、同店重复仍被拦下）、
 * 外键一致性保持，且同一文件重复执行幂等。
 */
// migrations 目录绝对路径
const migrationsDir = fileURLToPath(new URL('../migrations', import.meta.url))

// 读取指定迁移文件的 SQL 文本
function migrationSql(name: string): string {
  return readFileSync(join(migrationsDir, name), 'utf8')
}

// 老库基线：跑到 005 为止（006 正是本测试要验证的迁移）
const LEGACY_MIGRATIONS = [
  '001_init.sql',
  '002_indexes.sql',
  '003_audit.sql',
  '004_multi_hotel.sql',
  '005_hotel_scoped_unique.sql',
]
// 被测迁移：幂等键按门店作用域
const NEW_MIGRATION = '006_idempotency_hotel.sql'
/** 006 之后还有 007（预订表加 checked_in_date），老库升级会连带执行。 */
// 升级会一路跑到最新，故返回值中要包含 007
const NEXT_MIGRATION = '007_checked_in_date.sql'
/** 007 之后还有 008（按门店时区回填实际入住日的 data-fix），同样会连带执行。 */
// 008 是数据修复迁移，也会被连带执行
const DATA_FIX_MIGRATION = '008_checked_in_date_timezone.sql'
/** 008 之后还有 009（限流计数持久化表），升级一路跑到最新同样会执行。 */
const RATE_LIMIT_MIGRATION = '009_rate_limits.sql'

// 006 迁移行为主测试组
describe('迁移 006：幂等记录增加门店维度', () => {
  // 临时目录，用于事后清理
  let dir = ''
  // 老库中的幂等记录条数，升级后用于比对"不丢记录"
  let legacyRows = 0

  // 造老库：应用 001~005，并写入两条历史幂等记录
  before(() => {
    // 准备隔离临时库与环境变量
    dir = prepareEnv()
    const databaseFile = process.env.DATABASE_FILE
    assert.ok(databaseFile, '测试库路径未设置')

    // 打开原生连接并开启外键：让"重建表时误删引用行"的风险可被复现
    const legacy = new DatabaseSync(databaseFile, { enableForeignKeyConstraints: true })
    try {
      // 迁移记录表：与执行器约定一致，升级时据此判断哪些迁移已应用
      legacy.exec(`
        CREATE TABLE IF NOT EXISTS _migrations (
          name TEXT PRIMARY KEY,
          applied_at TEXT NOT NULL
        );
      `)
      // 依次应用 001~005 并登记，形成"升级前"的生产库状态
      for (const name of LEGACY_MIGRATIONS) {
        legacy.exec(migrationSql(name))
        legacy
          .prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)')
          .run(name, '2025-12-01T00:00:00.000Z')
      }

      // 老版幂等表不含 hotel_id，只有 staff/method/path/key 维度；
      // 这里插两条历史记录，验证升级后它们会被回填到默认门店
      const insert = legacy.prepare(
        `INSERT INTO idempotency_keys
           (staff_id, method, path, key, request_hash, status_code, response_body, created_at)
         VALUES (?, 'POST', '/admin/reservations', ?, 'hash', 201, '{"id":"legacy-reservation"}', ?)`,
      )
      // 记录 1：legacy-key，created_at 用固定时间戳保证可复现
      insert.run('legacy-staff', 'legacy-key', '2025-12-01T00:00:00.000Z')
      // 记录 2：legacy-key-2，与记录 1 同员工同路径不同键，验证多行都被保留
      insert.run('legacy-staff', 'legacy-key-2', '2025-12-01T00:00:01.000Z')
      // 记录预期条数，供升级后断言"重建没有丢数据"
      legacyRows = 2
    } finally {
      // 关闭原生连接，避免 Windows 上文件占用
      legacy.close()
    }
  })

  // 收尾：关闭应用侧单例并清理临时目录
  after(async () => {
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  // 用例 1：006 是表重建迁移，执行器必须识别出"要临时关外键"
  test('迁移文件沿用表重建指令，执行器能识别', async () => {
    // 动态加载执行器的特征检测函数
    const { needsForeignKeysOff } = await import('../src/db/migrate.ts')
    // 若识别失败，DROP TABLE 会在外键开启状态下级联删除引用行（会话/密码重置等）
    assert.equal(needsForeignKeysOff(migrationSql(NEW_MIGRATION)), true)
  })

  // 用例 2：验证 SQL 切分与"ADD COLUMN 已存在则跳过"的行为——
  // 这是所有迁移可以重复执行（幂等）的基础机制
  test('注释在 ALTER 之前的加列语句同样能识别并跳过（可重复执行的前提）', async () => {
    // 取执行器内部用于"应用迁移 SQL"的函数
    const { applyMigrationSql } = await import('../src/db/migrate.ts')
    // 用内存库，避免污染临时库；:memory: 生命周期随连接
    const db = new DatabaseSync(':memory:')
    try {
      // 建一张最小化的表，模拟待加列的旧表
      db.exec('CREATE TABLE demo (id TEXT PRIMARY KEY);')
      // 构造一段"注释 + ALTER"交替的 SQL：
      // 执行器按语句切分时，注释必须粘在下一条语句上，否则切出的片段会是纯注释（空语句）
      // 或者导致"注释 + ALTER"整体无法被"列已存在"判断匹配到
      const sql = [
        '-- 行注释会跟着下一条语句一起被切分出来',
        "ALTER TABLE demo ADD COLUMN hotel_id TEXT NOT NULL DEFAULT 'hotel-main';",
        '/* 块注释同样要能被剥离 */',
        'ALTER TABLE demo ADD COLUMN second TEXT;',
      ].join('\n')

      // 第一次执行：两列都不存在，应成功新增
      applyMigrationSql(db, sql)
      // 第二次执行时两条 ALTER 都应被识别为「列已存在」而跳过，不会抛 duplicate column
      // 若跳过逻辑失效，这里会抛 "duplicate column name"，从而暴露回归
      applyMigrationSql(db, sql)

      // 读取最终列清单，验证两条 ALTER 都确实生效（不是被全部忽略）
      const columns = (
        db.prepare('SELECT name FROM pragma_table_info(?)').all('demo') as Array<{ name: string }>
      ).map((row) => row.name)
      // 排序后比较，避免受列顺序影响；集合应恰为 id + 两个新增列
      assert.deepEqual(columns.sort(), ['hotel_id', 'id', 'second'])
    } finally {
      // 释放内存库连接
      db.close()
    }
  })

  // 用例 3：老库升级的核心断言——历史数据回填、主键结构、外键完整
  test('老库升级：历史记录归入 hotel-main，主键带上 hotel_id', async () => {
    // 加载执行器与 db 单例
    const [{ runMigrations }, { getDb }] = await Promise.all([
      import('../src/db/migrate.ts'),
      import('../src/db/index.ts'),
    ])
    // 升级应补跑 006、007、008（001~005 已记录），顺序严格递增
    assert.deepEqual(runMigrations(), [
      NEW_MIGRATION,
      NEXT_MIGRATION,
      DATA_FIX_MIGRATION,
      RATE_LIMIT_MIGRATION,
    ])

    const db = getDb()
    // 按 key 排序读取升级后的幂等记录，便于逐行断言
    const rows = db
      .prepare('SELECT staff_id, hotel_id, method, path, key FROM idempotency_keys ORDER BY key')
      .all() as unknown as Array<{
      staff_id: string
      hotel_id: string
      method: string
      path: string
      key: string
    }>
    // 行数必须与老库一致：重建是"拷贝"而非"清空重建"
    assert.equal(rows.length, legacyRows, '重建不应丢记录')
    // 老记录没有门店信息，迁移必须回填默认门店 hotel-main，否则后续幂等查询会查不到
    for (const row of rows) {
      assert.equal(row.hotel_id, 'hotel-main', '历史记录统一归入默认门店')
    }

    // 结构断言：确认新列真实存在（而不是仅靠数据里恰好有值）
    const columns = (
      db.prepare('SELECT name FROM pragma_table_info(?)').all('idempotency_keys') as Array<{
        name: string
      }>
    ).map((row) => row.name)
    assert.ok(columns.includes('hotel_id'), 'idempotency_keys 应有 hotel_id 列')

    // 新主键的第一位仍是 staff_id，hotel_id 紧随其后
    // 用 pk > 0 过滤并按 pk 排序，可精确还原复合主键的列顺序；
    // 顺序很重要，因为 SQLite 的索引前缀匹配依赖列顺序
    const primaryKey = db
      .prepare(`SELECT name FROM pragma_table_info('idempotency_keys') WHERE pk > 0 ORDER BY pk`)
      .all() as unknown as Array<{ name: string }>
    assert.deepEqual(
      primaryKey.map((row) => row.name),
      ['staff_id', 'hotel_id', 'method', 'path', 'key'],
    )

    // 外键一致性检查：重建后不应出现指向不存在员工/门店的孤儿行
    const violations = db.prepare('SELECT * FROM pragma_foreign_key_check').all() as unknown as unknown[]
    assert.deepEqual(violations, [], '重建后不应存在外键不一致')
  })

  // 用例 4：验证新主键语义——门店维度真正参与去重
  test('同键可跨店并存，同店同键仍被唯一约束拦下', async () => {
    // 复用应用侧连接（此时已是 006 之后的结构）
    const { getDb } = await import('../src/db/index.ts')
    const db = getDb()
    // 新结构下必须提供 hotel_id；否则 NOT NULL 会失败
    const insert = db.prepare(
      `INSERT INTO idempotency_keys
         (staff_id, hotel_id, method, path, key, request_hash, status_code, response_body, created_at)
       VALUES (?, ?, 'POST', '/admin/reservations', ?, 'hash', 201, '{}', ?)`,
    )
    // 固定时间戳，避免时间字段干扰
    const stamp = '2025-12-02T00:00:00.000Z'

    // 同一员工、同一 key 在河畔分店插入成功：
    // 这正是 006 要实现的"跨店互不干扰"，老结构下这里会因主键冲突而失败
    insert.run('legacy-staff', 'hotel-riverside', 'legacy-key', stamp)
    // 同店同键再插一次必须失败：同门店内的重复提交仍需被幂等机制识别
    assert.throws(
      () => insert.run('legacy-staff', 'hotel-main', 'legacy-key', stamp),
      /UNIQUE constraint failed/,
      '同店同键不能重复',
    )

    // 统计该 key 的总行数：应为 2（hotel-main 的老记录 + hotel-riverside 的新记录），
    // 若约束误为全局唯一，第二行插不进去，count 会是 1
    const count = (
      db.prepare('SELECT COUNT(*) AS count FROM idempotency_keys WHERE key = ?').get('legacy-key') as {
        count: number
      }
    ).count
    assert.equal(count, 2, '同一键在两家门店各有一条')
  })

  // 用例 5：迁移幂等——重跑不产生数据变化
  test('重跑 006 幂等：行数不变，主键仍然带 hotel_id', async () => {
    // 加载执行器与 db 单例
    const [{ runMigrations }, { getDb }] = await Promise.all([
      import('../src/db/migrate.ts'),
      import('../src/db/index.ts'),
    ])
    const db = getDb()
    // 重跑前行数快照
    const before_ = (
      db.prepare('SELECT COUNT(*) AS count FROM idempotency_keys').get() as { count: number }
    ).count

    // 删掉 006 的迁移记录，模拟"该迁移未应用"，强制重跑
    db.prepare('DELETE FROM _migrations WHERE name = ?').run(NEW_MIGRATION)
    // 只有 006 会被重跑（007/008 记录仍在）
    assert.deepEqual(runMigrations(), [NEW_MIGRATION])

    // 重跑后行数一致：说明重建时正确替换了旧表，而不是重复追加
    const after_ = (
      db.prepare('SELECT COUNT(*) AS count FROM idempotency_keys').get() as { count: number }
    ).count
    assert.equal(after_, before_, '重复执行不应改变数据量')

    // 重跑后 hotel_id 维度仍然保留：若迁移误用老结构重建，这里会退化为单值 hotel-main
    const hotels = (
      db.prepare('SELECT DISTINCT hotel_id FROM idempotency_keys ORDER BY hotel_id').all() as unknown as Array<{
        hotel_id: string
      }>
    ).map((row) => row.hotel_id)
    assert.deepEqual(hotels, ['hotel-main', 'hotel-riverside'])
  })
})
