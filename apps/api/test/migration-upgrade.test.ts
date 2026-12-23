/*
 * 迁移执行器（migrate.ts）与「老库升级」路径测试。
 *
 * 测试目标：
 *   1. SQL 语句切分器必须足够"聪明"：忽略行注释（--）、块注释（/* *\/）中的分号，
 *      以及单引号字符串字面量中的分号，否则会把一条 SQL 误切成两条而执行失败。
 *   2. `applyMigrationSql` 必须让同一份迁移 SQL 可以重复执行：
 *      - `ALTER TABLE ... ADD COLUMN`：SQLite 无 `ADD COLUMN IF NOT EXISTS`，
 *        执行器需先查表结构，列已存在则跳过；
 *      - `INSERT`：靠 `ON CONFLICT DO NOTHING` 或类似机制避免重复写种子数据。
 *   3. 真实老库升级：只跑过 001~003 的库升级到最新版本后，
 *      旧数据被回填默认门店 hotel-main、新列补齐、默认门店存在，
 *      且人为重跑已应用的 004 不报错也不重复插数据。
 *
 * 覆盖场景：语句切分（注释/字面量）、单文件幂等（ALTER + INSERT）、
 *          全链路老库升级、迁移记录驱动的最小执行集合。
 *
 * 注意：`src/db/migrate.ts` 会间接加载 `src/config.ts`，所以必须在
 * prepareEnv() 之后动态 import，否则临时库路径不生效。
 */
// 严格断言
import assert from 'node:assert/strict'
// 读取迁移 SQL 源文件
import { readFileSync } from 'node:fs'
// 路径拼接
import { join } from 'node:path'
// Node 内置 SQLite 驱动，用于内存库与老库构造
import { DatabaseSync } from 'node:sqlite'
// 测试钩子与用例定义
import { after, before, describe, test } from 'node:test'
// 模块 URL → 文件路径，定位 migrations 目录
import { fileURLToPath } from 'node:url'

// 公共测试基础设施
import { prepareEnv, removeEnvDir } from './support.ts'

/**
 * 迁移执行器与「老库升级」。
 *
 * 004 用 `ALTER TABLE ... ADD COLUMN` 给既有表加 hotel_id，SQLite 没有
 * `ADD COLUMN IF NOT EXISTS`，因此执行器要保证同一文件重复执行不报错、
 * 不重复写数据。这里同时覆盖语句切分与真实老库升级两条路径。
 *
 * 注意：`src/db/migrate.ts` 会间接加载 `src/config.ts`，所以必须在
 * prepareEnv() 之后动态 import，否则临时库路径不生效。
 */
// migrations 目录绝对路径（相对测试文件为 ../migrations）
const migrationsDir = fileURLToPath(new URL('../migrations', import.meta.url))

// 读取指定迁移文件的 SQL 文本
function migrationSql(name: string): string {
  return readFileSync(join(migrationsDir, name), 'utf8')
}

// 老库基线：多门店改造之前的三个迁移（001 建表、002 索引、003 审计）
const LEGACY_MIGRATIONS = ['001_init.sql', '002_indexes.sql', '003_audit.sql']

// 迁移执行器行为主测试组
describe('迁移执行器与老库升级', () => {
  // 临时目录，收尾时清理
  let dir = ''

  // 用例前准备隔离临时库与 SEED_* 等环境变量
  before(() => {
    dir = prepareEnv()
  })

  // 收尾：关闭应用侧数据库单例并删除临时目录
  after(async () => {
    // 升级用例会打开全局连接，Windows 上不关闭会锁住临时库文件
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  // 用例 1：语句切分必须对"非语句边界的分号"免疫
  test('语句切分跳过注释与字符串字面量中的分号', async () => {
    // 动态导入切分函数
    const { splitSqlStatements } = await import('../src/db/migrate.ts')
    // 构造一段混合 SQL：行注释含分号、字符串含分号、块注释含分号、末尾空行
    const statements = splitSqlStatements(
      [
        '-- 注释里的分号; 不应切分',
        "SELECT ';' AS semi;",
        '/* 块注释; 也不切分 */',
        'SELECT 2;',
        '',
      ].join('\n'),
    )
    // 只应切出 2 条真实语句：注释与字面量里的分号都不能算边界
    assert.equal(statements.length, 2)
    // 第一条应完整保留字符串字面量（若被切断，'和;会被拆散导致语法错误）
    assert.ok(statements[0]?.includes("';' AS semi"))
    // 行注释在切分时应与下一条语句粘在一起（便于后续剥离），而不是单独成段
    assert.ok(statements[0]?.includes('注释里的分号'))
    // 第二条是 SELECT 2，验证序号正确递进
    assert.ok(statements[1]?.includes('SELECT 2'))

    // ALTER TABLE 加列语句能识别出表名与列名
    // 这条语句是"列已存在则跳过"逻辑的输入，必须切成恰好 1 条
    const alter = splitSqlStatements('ALTER TABLE rooms ADD COLUMN hotel_id TEXT;')
    assert.equal(alter.length, 1)
  })

  // 用例 2：同一份迁移 SQL 重复执行的安全性与幂等性
  test('同一迁移 SQL 重复执行不报错，也不重复插入数据', async () => {
    // 取执行器的"应用迁移 SQL"入口
    const { applyMigrationSql } = await import('../src/db/migrate.ts')
    // 用内存库做沙箱：不污染临时文件库，也不需要清理
    const db = new DatabaseSync(':memory:')
    try {
      // 先应用 001~003 建好基础表结构
      for (const name of LEGACY_MIGRATIONS) {
        applyMigrationSql(db, migrationSql(name))
      }
      // 取出 004（给多张表加 hotel_id 并插入默认门店），准备连续执行两次
      const sql = migrationSql('004_multi_hotel.sql')
      // 第一次执行：应成功加列并插入默认门店
      applyMigrationSql(db, sql)
      // 默认门店应有且仅有 1 条，作为后续"不重复插入"的基线
      const hotelsAfterFirst = (
        db.prepare('SELECT COUNT(*) AS count FROM hotels').get() as { count: number }
      ).count
      assert.equal(hotelsAfterFirst, 1)

      // 第二次执行：ALTER TABLE 因列已存在被跳过，INSERT 命中 ON CONFLICT
      // 若跳过逻辑缺失，这里会抛 "duplicate column name"；若 INSERT 无冲突处理则变 2 条
      applyMigrationSql(db, sql)
      // 门店数量仍是 1：证明 INSERT 的冲突处理生效
      const hotelsAfterSecond = (
        db.prepare('SELECT COUNT(*) AS count FROM hotels').get() as { count: number }
      ).count
      assert.equal(hotelsAfterSecond, 1)
      // 汇率表不应被迁移写入种子数据（业务上由运维维护），
      // 若迁移里误塞了样例汇率，这里会暴露
      const rateRows = db
        .prepare('SELECT COUNT(*) AS count FROM exchange_rates')
        .get() as { count: number }
      assert.equal(rateRows.count, 0)
    } finally {
      // 释放内存库
      db.close()
    }
  })

  // 用例 3：真实"老库升级"端到端路径
  test('老库（仅 001~003）升级后旧数据归入 hotel-main 且补齐新列', async () => {
    const databaseFile = process.env.DATABASE_FILE
    // 断言临时库路径存在，否则会误用已存在的开发库
    assert.ok(databaseFile, '测试库路径未设置')

    // 1) 造一个「只应用过 001~003」的老库，并写入一条旧数据
    // 此处不显式开启外键，模拟最朴素的老库连接方式
    const legacy = new DatabaseSync(databaseFile)
    try {
      // 迁移记录表：让执行器知道 001~003 已完成
      legacy.exec(`
        CREATE TABLE IF NOT EXISTS _migrations (
          name TEXT PRIMARY KEY,
          applied_at TEXT NOT NULL
        );
      `)
      // 逐条应用 001~003 并登记，固定时间戳保证可复现
      for (const name of LEGACY_MIGRATIONS) {
        legacy.exec(migrationSql(name))
        legacy
          .prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)')
          .run(name, '2025-12-01T00:00:00.000Z')
      }
      // 老结构房型：注意没有 hotel_id 列，正是需要靠 004 的默认值回填
      legacy
        .prepare(
          `INSERT INTO room_types (
             id, name, description, bed_type, capacity, amenities, image_urls,
             nightly_rate_cents, currency, enabled, created_at, updated_at
           ) VALUES ('legacy-room-type', '老库房型', '', '1 张大床', 2, '[]', '[]',
                     50_000, 'CNY', 1, ?, ?)`,
        )
        .run('2025-12-01T00:00:00.000Z', '2025-12-01T00:00:00.000Z')
      // 老结构房间：同样没有 hotel_id，引用上面的房型
      legacy
        .prepare(
          `INSERT INTO rooms (
             id, room_number, room_type_id, floor, enabled, maintenance,
             cleaning_status, created_at, updated_at
           ) VALUES ('legacy-room-101', '101', 'legacy-room-type', '1', 1, 0, 'clean', ?, ?)`,
        )
        .run('2025-12-01T00:00:00.000Z', '2025-12-01T00:00:00.000Z')
    } finally {
      // 关闭手写连接，避免与后续应用侧连接争抢文件锁
      legacy.close()
    }

    // 2) 跑全套迁移：001~003 已在记录里，只会执行 004
    const [{ runMigrations }, { getDb }] = await Promise.all([
      import('../src/db/migrate.ts'),
      import('../src/db/index.ts'),
    ])
    // 返回的是本次真正执行过的迁移列表（未应用的那些），按文件名顺序
    // 断言完整列表，可防止"跳过某个迁移"或"顺序错乱"的回归
    const executed = runMigrations()
    assert.deepEqual(executed, [
      '004_multi_hotel.sql',
      '005_hotel_scoped_unique.sql',
      '006_idempotency_hotel.sql',
      '007_checked_in_date.sql',
      '008_checked_in_date_timezone.sql',
      '009_rate_limits.sql',
    ])

    // 取应用侧连接，读取升级后的真实状态
    const db = getDb()
    // 旧数据的门店归属被默认值回填
    // 老行没有 hotel_id，ALTER 加列时用 DEFAULT 'hotel-main' 补上，
    // 若默认值缺失会变成 NULL，导致后续按门店查询查不到这些历史数据
    const roomType = db
      .prepare('SELECT hotel_id FROM room_types WHERE id = ?')
      .get('legacy-room-type') as { hotel_id: string }
    assert.equal(roomType.hotel_id, 'hotel-main')
    // 房间同样归属默认门店
    const room = db.prepare('SELECT hotel_id FROM rooms WHERE id = ?').get('legacy-room-101') as {
      hotel_id: string
    }
    assert.equal(room.hotel_id, 'hotel-main')

    // 新列已补齐
    // 逐表核对 hotel_id：004 的职责就是把所有业务表改造成多门店结构
    for (const table of ['room_types', 'rooms', 'reservations', 'staff', 'audit_logs']) {
      const columns = (
        db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>
      ).map((row) => row.name)
      assert.ok(columns.includes('hotel_id'), `${table} 缺少 hotel_id 列`)
    }

    // 默认门店已就位
    // 迁移应插入且只插入一条 hotel-main，作为历史数据的归属地
    const hotels = db.prepare('SELECT id FROM hotels ORDER BY id').all() as Array<{ id: string }>
    assert.deepEqual(
      hotels.map((row) => row.id),
      ['hotel-main'],
    )

    // 3) 人为重跑已应用的 004：不报错、不重复插入数据
    // 删除迁移记录模拟"该迁移未应用"，强制执行器重跑 004
    db.prepare('DELETE FROM _migrations WHERE name = ?').run('004_multi_hotel.sql')
    // 重跑前记录房型条数
    const roomTypesBefore = (
      db.prepare('SELECT COUNT(*) AS count FROM room_types').get() as { count: number }
    ).count
    // 只重跑 004（005~008 记录仍在）
    assert.deepEqual(runMigrations(), ['004_multi_hotel.sql'])
    // 重跑后房型条数不变：ALTER 被跳过、种子 INSERT 未重复执行
    const roomTypesAfter = (
      db.prepare('SELECT COUNT(*) AS count FROM room_types').get() as { count: number }
    ).count
    assert.equal(roomTypesAfter, roomTypesBefore)
    // 默认门店仍只有 1 条，证明 INSERT 的冲突处理在重跑时同样有效
    const hotelCount = (
      db.prepare('SELECT COUNT(*) AS count FROM hotels').get() as { count: number }
    ).count
    assert.equal(hotelCount, 1)
  })
})
