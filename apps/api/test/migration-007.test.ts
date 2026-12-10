import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { prepareEnv, removeEnvDir } from './support.ts'

/**
 * 007：预订表增加实际入住日期 `checked_in_date`（表重建）。
 *
 * 用「只应用过 001~006 且已有在住记录」的老库验证：升级后
 * - 列已存在；
 * - 既有 `checked_in` 记录的实际入住日被回填（占用起点从此固定）。
 *   回填**不在 007 里**：007 只在 SQL 里加列与拷贝，回填由紧随其后的 008 用 data-fix
 *   按**门店时区**换算（详见 checked-in-date-timezone.test.ts）。本文件的老库门店是
 *   hotel-main / Asia/Shanghai，下面两条 `checked_in_at` 落在当地同一天，所以两种口径
 *   结果一致，这里的期望值不变；
 * - 未入住的记录保持 NULL，`checked_in_at` 为空的行不会被写成空串；
 * - 重建后行数、外键一致性与 002/004 的索引都还在；
 * - 同一文件重复执行幂等（不会把已回填的值覆盖回 NULL）。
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
  '006_idempotency_hotel.sql',
]
const NEW_MIGRATION = '007_checked_in_date.sql'
/** 007 之后紧跟着 008：按门店时区回填实际入住日的数据修正。 */
const DATA_FIX_MIGRATION = '008_checked_in_date_timezone.sql'
const STAMP = '2025-12-01T00:00:00.000Z'

describe('迁移 007：记录实际入住日期', () => {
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
        legacy.prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)').run(name, STAMP)
      }

      legacy
        .prepare(
          `INSERT INTO room_types (
             id, hotel_id, name, description, bed_type, capacity, amenities, image_urls,
             nightly_rate_cents, currency, enabled, created_at, updated_at
           ) VALUES ('legacy-type', 'hotel-main', '老库大床房', '', '1 张大床', 2, '[]', '[]',
                     50_000, 'CNY', 1, ?, ?)`,
        )
        .run(STAMP, STAMP)
      legacy
        .prepare(
          `INSERT INTO rooms (
             id, hotel_id, room_number, room_type_id, floor, enabled, maintenance,
             cleaning_status, created_at, updated_at
           ) VALUES ('legacy-room-201', 'hotel-main', '201', 'legacy-type', '2', 1, 0, 'clean', ?, ?)`,
        )
        .run(STAMP, STAMP)

      const insert = legacy.prepare(
        `INSERT INTO reservations (
           id, hotel_id, room_type_id, room_id, checkin_date, checkout_date, guest_count,
           contact_name, contact_phone, status, checked_in_at, checked_in_by,
           checked_out_at, checked_out_by, created_at, updated_at
         ) VALUES (?, 'hotel-main', 'legacy-type', ?, ?, ?, 1, ?, '13800000000',
                   ?, ?, ?, ?, ?, ?, ?)`,
      )
      // 在住：提前入住过（实际入住日早于计划入住日）
      insert.run(
        'legacy-checked-in',
        'legacy-room-201',
        '2025-11-20',
        '2025-11-23',
        '在住老客',
        'checked_in',
        '2025-11-18T06:30:00.000Z',
        'legacy-staff',
        null,
        null,
        STAMP,
        STAMP,
      )
      // 已退房：同样有 checked_in_at，一并回填（历史核对用）
      insert.run(
        'legacy-checked-out',
        'legacy-room-201',
        '2025-11-10',
        '2025-11-12',
        '已退老客',
        'checked_out',
        '2025-11-10T07:00:00.000Z',
        'legacy-staff',
        '2025-11-12T04:00:00.000Z',
        'legacy-staff',
        STAMP,
        STAMP,
      )
      // 待入住：没有 checked_in_at，必须保持 NULL
      insert.run(
        'legacy-reserved',
        null,
        '2025-12-05',
        '2025-12-07',
        '待入住老客',
        'reserved',
        null,
        null,
        null,
        null,
        STAMP,
        STAMP,
      )
      legacyRows = 3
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

  test('老库升级：补列并由 008 回填实际入住日，未入住的记录保持 NULL', async () => {
    const [{ runMigrations }, { getDb }] = await Promise.all([
      import('../src/db/migrate.ts'),
      import('../src/db/index.ts'),
    ])
    // 007 只建列，回填由 008 的 data-fix 完成，所以两个文件都会执行
    assert.deepEqual(runMigrations(), [NEW_MIGRATION, DATA_FIX_MIGRATION])

    const db = getDb()
    const columns = (
      db.prepare('SELECT name FROM pragma_table_info(?)').all('reservations') as Array<{
        name: string
      }>
    ).map((row) => row.name)
    assert.ok(columns.includes('checked_in_date'), 'reservations 应有 checked_in_date 列')

    const rows = db
      .prepare('SELECT id, checked_in_at, checked_in_date FROM reservations ORDER BY id')
      .all() as unknown as Array<{
      id: string
      checked_in_at: string | null
      checked_in_date: string | null
    }>
    assert.equal(rows.length, legacyRows, '重建不应丢记录')

    const byId = new Map(rows.map((row) => [row.id, row]))
    assert.equal(
      byId.get('legacy-checked-in')?.checked_in_date,
      '2025-11-18',
      '实际入住日取 checked_in_at 在门店时区（Asia/Shanghai）的当地日期',
    )
    assert.equal(byId.get('legacy-checked-out')?.checked_in_date, '2025-11-10')
    assert.equal(byId.get('legacy-reserved')?.checked_in_date, null, '没入住就没有实际入住日')

    // 重建后外键与索引都要还在
    assert.deepEqual(db.prepare('SELECT * FROM pragma_foreign_key_check').all(), [])
    const indexNames = (
      db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_reservations%'`)
        .all() as unknown as Array<{ name: string }>
    ).map((row) => row.name)
    for (const name of [
      'idx_reservations_type_dates',
      'idx_reservations_room',
      'idx_reservations_status_checkin',
      'idx_reservations_hotel',
      'idx_reservations_hotel_checkin',
    ]) {
      assert.ok(indexNames.includes(name), `缺少索引 ${name}`)
    }
  })

  test('重跑 007 幂等：行数与已回填的值都不变', async () => {
    const [{ runMigrations }, { getDb }] = await Promise.all([
      import('../src/db/migrate.ts'),
      import('../src/db/index.ts'),
    ])
    const db = getDb()
    const snapshot = () =>
      db
        .prepare('SELECT id, checked_in_date FROM reservations ORDER BY id')
        .all() as unknown as Array<{ id: string; checked_in_date: string | null }>
    const beforeRerun = snapshot()

    db.prepare('DELETE FROM _migrations WHERE name = ?').run(NEW_MIGRATION)
    assert.deepEqual(runMigrations(), [NEW_MIGRATION])

    assert.deepEqual(snapshot(), beforeRerun, '重复执行不应丢数据或改写已回填的值')
  })
})
