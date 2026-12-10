import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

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
const migrationsDir = fileURLToPath(new URL('../migrations', import.meta.url))

function migrationSql(name: string): string {
  return readFileSync(join(migrationsDir, name), 'utf8')
}

const LEGACY_MIGRATIONS = ['001_init.sql', '002_indexes.sql', '003_audit.sql']

describe('迁移执行器与老库升级', () => {
  let dir = ''

  before(() => {
    dir = prepareEnv()
  })

  after(async () => {
    // 升级用例会打开全局连接，Windows 上不关闭会锁住临时库文件
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('语句切分跳过注释与字符串字面量中的分号', async () => {
    const { splitSqlStatements } = await import('../src/db/migrate.ts')
    const statements = splitSqlStatements(
      [
        '-- 注释里的分号; 不应切分',
        "SELECT ';' AS semi;",
        '/* 块注释; 也不切分 */',
        'SELECT 2;',
        '',
      ].join('\n'),
    )
    assert.equal(statements.length, 2)
    assert.ok(statements[0]?.includes("';' AS semi"))
    assert.ok(statements[0]?.includes('注释里的分号'))
    assert.ok(statements[1]?.includes('SELECT 2'))

    // ALTER TABLE 加列语句能识别出表名与列名
    const alter = splitSqlStatements('ALTER TABLE rooms ADD COLUMN hotel_id TEXT;')
    assert.equal(alter.length, 1)
  })

  test('同一迁移 SQL 重复执行不报错，也不重复插入数据', async () => {
    const { applyMigrationSql } = await import('../src/db/migrate.ts')
    const db = new DatabaseSync(':memory:')
    try {
      for (const name of LEGACY_MIGRATIONS) {
        applyMigrationSql(db, migrationSql(name))
      }
      const sql = migrationSql('004_multi_hotel.sql')
      applyMigrationSql(db, sql)
      const hotelsAfterFirst = (
        db.prepare('SELECT COUNT(*) AS count FROM hotels').get() as { count: number }
      ).count
      assert.equal(hotelsAfterFirst, 1)

      // 第二次执行：ALTER TABLE 因列已存在被跳过，INSERT 命中 ON CONFLICT
      applyMigrationSql(db, sql)
      const hotelsAfterSecond = (
        db.prepare('SELECT COUNT(*) AS count FROM hotels').get() as { count: number }
      ).count
      assert.equal(hotelsAfterSecond, 1)
      const rateRows = db
        .prepare('SELECT COUNT(*) AS count FROM exchange_rates')
        .get() as { count: number }
      assert.equal(rateRows.count, 0)
    } finally {
      db.close()
    }
  })

  test('老库（仅 001~003）升级后旧数据归入 hotel-main 且补齐新列', async () => {
    const databaseFile = process.env.DATABASE_FILE
    assert.ok(databaseFile, '测试库路径未设置')

    // 1) 造一个「只应用过 001~003」的老库，并写入一条旧数据
    const legacy = new DatabaseSync(databaseFile)
    try {
      legacy.exec(`
        CREATE TABLE IF NOT EXISTS _migrations (
          name TEXT PRIMARY KEY,
          applied_at TEXT NOT NULL
        );
      `)
      for (const name of LEGACY_MIGRATIONS) {
        legacy.exec(migrationSql(name))
        legacy
          .prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)')
          .run(name, '2025-12-01T00:00:00.000Z')
      }
      legacy
        .prepare(
          `INSERT INTO room_types (
             id, name, description, bed_type, capacity, amenities, image_urls,
             nightly_rate_cents, currency, enabled, created_at, updated_at
           ) VALUES ('legacy-room-type', '老库房型', '', '1 张大床', 2, '[]', '[]',
                     50_000, 'CNY', 1, ?, ?)`,
        )
        .run('2025-12-01T00:00:00.000Z', '2025-12-01T00:00:00.000Z')
      legacy
        .prepare(
          `INSERT INTO rooms (
             id, room_number, room_type_id, floor, enabled, maintenance,
             cleaning_status, created_at, updated_at
           ) VALUES ('legacy-room-101', '101', 'legacy-room-type', '1', 1, 0, 'clean', ?, ?)`,
        )
        .run('2025-12-01T00:00:00.000Z', '2025-12-01T00:00:00.000Z')
    } finally {
      legacy.close()
    }

    // 2) 跑全套迁移：001~003 已在记录里，只会执行 004
    const [{ runMigrations }, { getDb }] = await Promise.all([
      import('../src/db/migrate.ts'),
      import('../src/db/index.ts'),
    ])
    const executed = runMigrations()
    assert.deepEqual(executed, [
      '004_multi_hotel.sql',
      '005_hotel_scoped_unique.sql',
      '006_idempotency_hotel.sql',
      '007_checked_in_date.sql',
      '008_checked_in_date_timezone.sql',
    ])

    const db = getDb()
    // 旧数据的门店归属被默认值回填
    const roomType = db
      .prepare('SELECT hotel_id FROM room_types WHERE id = ?')
      .get('legacy-room-type') as { hotel_id: string }
    assert.equal(roomType.hotel_id, 'hotel-main')
    const room = db.prepare('SELECT hotel_id FROM rooms WHERE id = ?').get('legacy-room-101') as {
      hotel_id: string
    }
    assert.equal(room.hotel_id, 'hotel-main')

    // 新列已补齐
    for (const table of ['room_types', 'rooms', 'reservations', 'staff', 'audit_logs']) {
      const columns = (
        db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>
      ).map((row) => row.name)
      assert.ok(columns.includes('hotel_id'), `${table} 缺少 hotel_id 列`)
    }

    // 默认门店已就位
    const hotels = db.prepare('SELECT id FROM hotels ORDER BY id').all() as Array<{ id: string }>
    assert.deepEqual(
      hotels.map((row) => row.id),
      ['hotel-main'],
    )

    // 3) 人为重跑已应用的 004：不报错、不重复插入数据
    db.prepare('DELETE FROM _migrations WHERE name = ?').run('004_multi_hotel.sql')
    const roomTypesBefore = (
      db.prepare('SELECT COUNT(*) AS count FROM room_types').get() as { count: number }
    ).count
    assert.deepEqual(runMigrations(), ['004_multi_hotel.sql'])
    const roomTypesAfter = (
      db.prepare('SELECT COUNT(*) AS count FROM room_types').get() as { count: number }
    ).count
    assert.equal(roomTypesAfter, roomTypesBefore)
    const hotelCount = (
      db.prepare('SELECT COUNT(*) AS count FROM hotels').get() as { count: number }
    ).count
    assert.equal(hotelCount, 1)
  })
})
