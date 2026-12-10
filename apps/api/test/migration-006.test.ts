import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { prepareEnv, removeEnvDir } from './support.ts'

/**
 * 006：幂等记录增加门店维度（表重建）。
 *
 * 用「只应用过 001~005 且已有幂等记录」的老库验证：升级后历史记录归入 hotel-main、
 * 主键变成 (staff_id, hotel_id, method, path, key)（同键可跨店并存、同店重复仍被拦下）、
 * 外键一致性保持，且同一文件重复执行幂等。
 */
const migrationsDir = fileURLToPath(new URL('../migrations', import.meta.url))

function migrationSql(name: string): string {
  return readFileSync(join(migrationsDir, name), 'utf8')
}

const LEGACY_MIGRATIONS = [
  '001_init.sql',
  '002_indexes.sql',
  '003_audit.sql',
  '004_multi_hotel.sql',
  '005_hotel_scoped_unique.sql',
]
const NEW_MIGRATION = '006_idempotency_hotel.sql'
/** 006 之后还有 007（预订表加 checked_in_date），老库升级会连带执行。 */
const NEXT_MIGRATION = '007_checked_in_date.sql'
/** 007 之后还有 008（按门店时区回填实际入住日的 data-fix），同样会连带执行。 */
const DATA_FIX_MIGRATION = '008_checked_in_date_timezone.sql'

describe('迁移 006：幂等记录增加门店维度', () => {
  let dir = ''
  let legacyRows = 0

  before(() => {
    dir = prepareEnv()
    const databaseFile = process.env.DATABASE_FILE
    assert.ok(databaseFile, '测试库路径未设置')

    const legacy = new DatabaseSync(databaseFile, { enableForeignKeyConstraints: true })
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

      const insert = legacy.prepare(
        `INSERT INTO idempotency_keys
           (staff_id, method, path, key, request_hash, status_code, response_body, created_at)
         VALUES (?, 'POST', '/admin/reservations', ?, 'hash', 201, '{"id":"legacy-reservation"}', ?)`,
      )
      insert.run('legacy-staff', 'legacy-key', '2025-12-01T00:00:00.000Z')
      insert.run('legacy-staff', 'legacy-key-2', '2025-12-01T00:00:01.000Z')
      legacyRows = 2
    } finally {
      legacy.close()
    }
  })

  after(async () => {
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('迁移文件沿用表重建指令，执行器能识别', async () => {
    const { needsForeignKeysOff } = await import('../src/db/migrate.ts')
    assert.equal(needsForeignKeysOff(migrationSql(NEW_MIGRATION)), true)
  })

  test('注释在 ALTER 之前的加列语句同样能识别并跳过（可重复执行的前提）', async () => {
    const { applyMigrationSql } = await import('../src/db/migrate.ts')
    const db = new DatabaseSync(':memory:')
    try {
      db.exec('CREATE TABLE demo (id TEXT PRIMARY KEY);')
      const sql = [
        '-- 行注释会跟着下一条语句一起被切分出来',
        "ALTER TABLE demo ADD COLUMN hotel_id TEXT NOT NULL DEFAULT 'hotel-main';",
        '/* 块注释同样要能被剥离 */',
        'ALTER TABLE demo ADD COLUMN second TEXT;',
      ].join('\n')

      applyMigrationSql(db, sql)
      // 第二次执行时两条 ALTER 都应被识别为「列已存在」而跳过，不会抛 duplicate column
      applyMigrationSql(db, sql)

      const columns = (
        db.prepare('SELECT name FROM pragma_table_info(?)').all('demo') as Array<{ name: string }>
      ).map((row) => row.name)
      assert.deepEqual(columns.sort(), ['hotel_id', 'id', 'second'])
    } finally {
      db.close()
    }
  })

  test('老库升级：历史记录归入 hotel-main，主键带上 hotel_id', async () => {
    const [{ runMigrations }, { getDb }] = await Promise.all([
      import('../src/db/migrate.ts'),
      import('../src/db/index.ts'),
    ])
    assert.deepEqual(runMigrations(), [NEW_MIGRATION, NEXT_MIGRATION, DATA_FIX_MIGRATION])

    const db = getDb()
    const rows = db
      .prepare('SELECT staff_id, hotel_id, method, path, key FROM idempotency_keys ORDER BY key')
      .all() as unknown as Array<{
      staff_id: string
      hotel_id: string
      method: string
      path: string
      key: string
    }>
    assert.equal(rows.length, legacyRows, '重建不应丢记录')
    for (const row of rows) {
      assert.equal(row.hotel_id, 'hotel-main', '历史记录统一归入默认门店')
    }

    const columns = (
      db.prepare('SELECT name FROM pragma_table_info(?)').all('idempotency_keys') as Array<{
        name: string
      }>
    ).map((row) => row.name)
    assert.ok(columns.includes('hotel_id'), 'idempotency_keys 应有 hotel_id 列')

    // 新主键的第一位仍是 staff_id，hotel_id 紧随其后
    const primaryKey = db
      .prepare(`SELECT name FROM pragma_table_info('idempotency_keys') WHERE pk > 0 ORDER BY pk`)
      .all() as unknown as Array<{ name: string }>
    assert.deepEqual(
      primaryKey.map((row) => row.name),
      ['staff_id', 'hotel_id', 'method', 'path', 'key'],
    )

    const violations = db.prepare('SELECT * FROM pragma_foreign_key_check').all() as unknown as unknown[]
    assert.deepEqual(violations, [], '重建后不应存在外键不一致')
  })

  test('同键可跨店并存，同店同键仍被唯一约束拦下', async () => {
    const { getDb } = await import('../src/db/index.ts')
    const db = getDb()
    const insert = db.prepare(
      `INSERT INTO idempotency_keys
         (staff_id, hotel_id, method, path, key, request_hash, status_code, response_body, created_at)
       VALUES (?, ?, 'POST', '/admin/reservations', ?, 'hash', 201, '{}', ?)`,
    )
    const stamp = '2025-12-02T00:00:00.000Z'

    insert.run('legacy-staff', 'hotel-riverside', 'legacy-key', stamp)
    assert.throws(
      () => insert.run('legacy-staff', 'hotel-main', 'legacy-key', stamp),
      /UNIQUE constraint failed/,
      '同店同键不能重复',
    )

    const count = (
      db.prepare('SELECT COUNT(*) AS count FROM idempotency_keys WHERE key = ?').get('legacy-key') as {
        count: number
      }
    ).count
    assert.equal(count, 2, '同一键在两家门店各有一条')
  })

  test('重跑 006 幂等：行数不变，主键仍然带 hotel_id', async () => {
    const [{ runMigrations }, { getDb }] = await Promise.all([
      import('../src/db/migrate.ts'),
      import('../src/db/index.ts'),
    ])
    const db = getDb()
    const before_ = (
      db.prepare('SELECT COUNT(*) AS count FROM idempotency_keys').get() as { count: number }
    ).count

    db.prepare('DELETE FROM _migrations WHERE name = ?').run(NEW_MIGRATION)
    assert.deepEqual(runMigrations(), [NEW_MIGRATION])

    const after_ = (
      db.prepare('SELECT COUNT(*) AS count FROM idempotency_keys').get() as { count: number }
    ).count
    assert.equal(after_, before_, '重复执行不应改变数据量')

    const hotels = (
      db.prepare('SELECT DISTINCT hotel_id FROM idempotency_keys ORDER BY hotel_id').all() as unknown as Array<{
        hotel_id: string
      }>
    ).map((row) => row.hotel_id)
    assert.deepEqual(hotels, ['hotel-main', 'hotel-riverside'])
  })
})
