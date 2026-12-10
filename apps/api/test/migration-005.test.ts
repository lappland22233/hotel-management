import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { prepareEnv, removeEnvDir } from './support.ts'

/**
 * 005：跨门店唯一约束（表重建）。
 *
 * 重建 room_types / rooms / staff 时必须关闭外键约束，否则 DROP TABLE 会按
 * ON DELETE 规则连带清空 sessions 与 password_resets。这里用「只应用过 001~004
 * 且已有业务数据」的老库验证：行数不变、外键引用不丢、约束与索引按预期重建、
 * 重复执行幂等。
 */
const migrationsDir = fileURLToPath(new URL('../migrations', import.meta.url))

function migrationSql(name: string): string {
  return readFileSync(join(migrationsDir, name), 'utf8')
}

const LEGACY_MIGRATIONS = ['001_init.sql', '002_indexes.sql', '003_audit.sql', '004_multi_hotel.sql']
const NEW_MIGRATION = '005_hotel_scoped_unique.sql'
const NEXT_MIGRATION = '006_idempotency_hotel.sql'
/** 005 之后还有 007（预订表加 checked_in_date），老库升级要连带跑掉。 */
const LAST_MIGRATION = '007_checked_in_date.sql'
/** 007 之后还有 008（按门店时区回填实际入住日的 data-fix），同样会连带执行。 */
const DATA_FIX_MIGRATION = '008_checked_in_date_timezone.sql'
const COUNTED_TABLES = [
  'hotels',
  'room_types',
  'rooms',
  'staff',
  'sessions',
  'password_resets',
  'reservations',
  'audit_logs',
]

describe('迁移 005：跨门店唯一约束', () => {
  let dir = ''
  let before_: Record<string, number> = {}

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

      const stamp = '2025-12-01T00:00:00.000Z'
      legacy
        .prepare(
          `INSERT INTO hotels (id, name, address, time_zone, currency, enabled, created_at, updated_at)
           VALUES ('hotel-riverside', '河畔分店', '', 'Asia/Shanghai', 'CNY', 1, ?, ?)`,
        )
        .run(stamp, stamp)

      const insertRoomType = legacy.prepare(
        `INSERT INTO room_types (
           id, hotel_id, name, description, bed_type, capacity, amenities, image_urls,
           nightly_rate_cents, currency, enabled, created_at, updated_at
         ) VALUES (?, ?, ?, '', '1 张大床', 2, '[]', '[]', ?, 'CNY', 1, ?, ?)`,
      )
      insertRoomType.run('legacy-main-king', 'hotel-main', '老库大床房', 68_000, stamp, stamp)
      insertRoomType.run('legacy-main-twin', 'hotel-main', '老库双床房', 78_000, stamp, stamp)
      insertRoomType.run(
        'legacy-riverside-king',
        'hotel-riverside',
        '河畔大床房',
        58_000,
        stamp,
        stamp,
      )

      const insertRoom = legacy.prepare(
        `INSERT INTO rooms (
           id, hotel_id, room_number, room_type_id, floor, enabled, maintenance,
           cleaning_status, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 1, 0, 'clean', ?, ?)`,
      )
      insertRoom.run('legacy-room-201', 'hotel-main', '201', 'legacy-main-king', '2', stamp, stamp)
      insertRoom.run('legacy-room-205', 'hotel-main', '205', 'legacy-main-twin', '2', stamp, stamp)
      insertRoom.run(
        'legacy-room-501',
        'hotel-riverside',
        '501',
        'legacy-riverside-king',
        '5',
        stamp,
        stamp,
      )

      const insertStaff = legacy.prepare(
        `INSERT INTO staff (
           id, hotel_id, username, display_name, role, password_hash, enabled, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'scrypt$placeholder', 1, ?, ?)`,
      )
      insertStaff.run('legacy-staff-manager', 'hotel-main', 'legacy-manager', '老库经理', 'manager', stamp, stamp)
      insertStaff.run(
        'legacy-staff-riverside',
        'hotel-riverside',
        'legacy-riverside-front',
        '河畔前台',
        'front_desk',
        stamp,
        stamp,
      )

      legacy
        .prepare(
          `INSERT INTO sessions (id, staff_id, csrf_token, expires_at, created_at)
           VALUES ('legacy-session', 'legacy-staff-manager', 'csrf', '2030-01-01T00:00:00.000Z', ?)`,
        )
        .run(stamp)
      legacy
        .prepare(
          `INSERT INTO password_resets (id, staff_id, token_hash, expires_at, used_at, created_at)
           VALUES ('legacy-reset', 'legacy-staff-manager', 'hash', '2030-01-01T00:00:00.000Z', NULL, ?)`,
        )
        .run(stamp)
      legacy
        .prepare(
          `INSERT INTO reservations (
             id, hotel_id, room_type_id, room_id, checkin_date, checkout_date, guest_count,
             contact_name, contact_phone, status, checked_in_at, checked_in_by,
             checked_out_at, checked_out_by, created_at, updated_at
           ) VALUES ('legacy-reservation', 'hotel-main', 'legacy-main-king', 'legacy-room-201',
                     '2025-12-01', '2025-12-03', 2, '老住客', '13800000000', 'checked_out',
                     NULL, NULL, NULL, NULL, ?, ?)`,
        )
        .run(stamp, stamp)
      legacy
        .prepare(
          `INSERT INTO audit_logs (
             id, hotel_id, actor_id, actor_username, actor_role, action, resource_type,
             resource_id, method, path, status_code, detail, created_at
           ) VALUES ('legacy-audit', 'hotel-main', 'legacy-staff-manager', 'legacy-manager', 'manager',
                     'POST /admin/rooms', 'rooms', 'legacy-room-201', 'POST', '/admin/rooms', 201,
                     '{"roomNumber":"201"}', ?)`,
        )
        .run(stamp)

      before_ = countRows(legacy)
    } finally {
      legacy.close()
    }
  })

  after(async () => {
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  function countRows(db: DatabaseSync): Record<string, number> {
    const counts: Record<string, number> = {}
    for (const table of COUNTED_TABLES) {
      counts[table] = (
        db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }
      ).count
    }
    return counts
  }

  test('迁移文件声明了关闭外键约束的指令，执行器能识别', async () => {
    const { needsForeignKeysOff } = await import('../src/db/migrate.ts')
    assert.equal(needsForeignKeysOff(migrationSql(NEW_MIGRATION)), true)
    assert.equal(needsForeignKeysOff(migrationSql('004_multi_hotel.sql')), false)
  })

  test('老库升级后各表行数不变，外键引用完整且约束仍生效', async () => {
    const [{ runMigrations }, { getDb }] = await Promise.all([
      import('../src/db/migrate.ts'),
      import('../src/db/index.ts'),
    ])
    assert.deepEqual(runMigrations(), [
      NEW_MIGRATION,
      NEXT_MIGRATION,
      LAST_MIGRATION,
      DATA_FIX_MIGRATION,
    ])

    const db = getDb()
    assert.deepEqual(countRows(db), before_, '重建不应改变任何表的数据量')

    // 会话与找回密码令牌不是本次重建的目标，不能被 staff 的级联删除带走
    assert.equal(before_.sessions, 1)
    assert.equal(before_.password_resets, 1)

    const violations = db
      .prepare('SELECT * FROM pragma_foreign_key_check')
      .all() as unknown as unknown[]
    assert.deepEqual(violations, [], '重建后不应存在外键不一致')

    // 重建会删除表上的索引，必须按 002/004 补回
    const indexNames = (
      db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%'`)
        .all() as unknown as Array<{ name: string }>
    ).map((row) => row.name)
    for (const name of ['idx_room_types_hotel', 'idx_rooms_hotel', 'idx_rooms_type', 'idx_staff_hotel']) {
      assert.ok(indexNames.includes(name), `缺少索引 ${name}`)
    }

    // 外键约束仍在执行（PRAGMA foreign_keys 已恢复为 ON）
    assert.throws(
      () =>
        db
          .prepare(
            `INSERT INTO rooms (
               id, hotel_id, room_number, room_type_id, floor, enabled, maintenance,
               cleaning_status, created_at, updated_at
             ) VALUES ('bad-room', 'hotel-main', '999', 'missing-type', '9', 1, 0, 'clean', ?, ?)`,
          )
          .run('2025-12-01T00:00:00.000Z', '2025-12-01T00:00:00.000Z'),
      /FOREIGN KEY constraint failed/,
      'rooms.room_type_id 的外键约束应继续生效',
    )
    assert.throws(
      () =>
        db
          .prepare(
            `INSERT INTO sessions (id, staff_id, csrf_token, expires_at, created_at)
             VALUES ('bad-session', 'missing-staff', 'csrf', '2030-01-01T00:00:00.000Z', ?)`,
          )
          .run('2025-12-01T00:00:00.000Z'),
      /FOREIGN KEY constraint failed/,
      'sessions.staff_id 的外键约束应继续生效',
    )
  })

  test('rooms 仍能按 room_type_id 关联，reservations 仍引用原房间', async () => {
    const { getDb } = await import('../src/db/index.ts')
    const db = getDb()

    const room = db
      .prepare(
        `SELECT r.id, r.room_type_id, t.name AS type_name
           FROM rooms r JOIN room_types t ON t.id = r.room_type_id
          WHERE r.id = 'legacy-room-201'`,
      )
      .get() as { id: string; room_type_id: string; type_name: string } | undefined
    assert.ok(room, '房间应能按 room_type_id 关联到房型')
    assert.equal(room.room_type_id, 'legacy-main-king')
    assert.equal(room.type_name, '老库大床房')

    const reservation = db
      .prepare(
        `SELECT res.room_id, res.room_type_id, rm.room_number
           FROM reservations res
           JOIN rooms rm ON rm.id = res.room_id
          WHERE res.id = 'legacy-reservation'`,
      )
      .get() as { room_id: string; room_type_id: string; room_number: string } | undefined
    assert.ok(reservation, '预订应仍能关联到原房间')
    assert.equal(reservation.room_id, 'legacy-room-201')
    assert.equal(reservation.room_type_id, 'legacy-main-king')
    assert.equal(reservation.room_number, '201')

    const foreignKeys = db
      .prepare(`SELECT "table" AS table_name, "from" AS from_column FROM pragma_foreign_key_list('rooms')`)
      .all() as unknown as Array<{ table_name: string; from_column: string }>
    assert.ok(
      foreignKeys.some(
        (row) => row.table_name === 'room_types' && row.from_column === 'room_type_id',
      ),
      '重建后的 rooms 应保留对 room_types 的外键定义',
    )
  })

  test('跨店可以同名/同号/同账号，同店重复仍被唯一约束拦下', async () => {
    const { getDb } = await import('../src/db/index.ts')
    const db = getDb()
    const stamp = '2025-12-02T00:00:00.000Z'

    const insertRoomType = db.prepare(
      `INSERT INTO room_types (
         id, hotel_id, name, description, bed_type, capacity, amenities, image_urls,
         nightly_rate_cents, currency, enabled, created_at, updated_at
       ) VALUES (?, ?, ?, '', '1 张大床', 2, '[]', '[]', 50_000, 'CNY', 1, ?, ?)`,
    )
    insertRoomType.run('cross-type-main', 'hotel-main', '跨店同名房型', stamp, stamp)
    // 其它门店同名：允许
    insertRoomType.run('cross-type-riverside', 'hotel-riverside', '跨店同名房型', stamp, stamp)
    // 本店同名：拒绝
    assert.throws(
      () => insertRoomType.run('cross-type-main-2', 'hotel-main', '跨店同名房型', stamp, stamp),
      /UNIQUE constraint failed/,
    )

    const insertRoom = db.prepare(
      `INSERT INTO rooms (
         id, hotel_id, room_number, room_type_id, floor, enabled, maintenance,
         cleaning_status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, '7', 1, 0, 'clean', ?, ?)`,
    )
    insertRoom.run('cross-room-main', 'hotel-main', '777', 'legacy-main-king', stamp, stamp)
    insertRoom.run(
      'cross-room-riverside',
      'hotel-riverside',
      '777',
      'legacy-riverside-king',
      stamp,
      stamp,
    )
    assert.throws(
      () => insertRoom.run('cross-room-main-2', 'hotel-main', '777', 'legacy-main-king', stamp, stamp),
      /UNIQUE constraint failed/,
    )

    const insertStaff = db.prepare(
      `INSERT INTO staff (
         id, hotel_id, username, display_name, role, password_hash, enabled, created_at, updated_at
       ) VALUES (?, ?, ?, '共享账号', 'front_desk', 'scrypt$placeholder', 1, ?, ?)`,
    )
    insertStaff.run('cross-staff-main', 'hotel-main', 'shared-account', stamp, stamp)
    insertStaff.run('cross-staff-riverside', 'hotel-riverside', 'shared-account', stamp, stamp)
    assert.throws(
      () => insertStaff.run('cross-staff-main-2', 'hotel-main', 'shared-account', stamp, stamp),
      /UNIQUE constraint failed/,
    )
  })

  test('重跑 005 幂等：行数不变，约束与索引仍有效', async () => {
    const [{ runMigrations }, { getDb }] = await Promise.all([
      import('../src/db/migrate.ts'),
      import('../src/db/index.ts'),
    ])
    const db = getDb()
    const beforeRerun = countRows(db)

    db.prepare('DELETE FROM _migrations WHERE name = ?').run(NEW_MIGRATION)
    assert.deepEqual(runMigrations(), [NEW_MIGRATION])

    assert.deepEqual(countRows(db), beforeRerun, '重复执行不应改变数据量')
    assert.throws(
      () =>
        db
          .prepare(
            `INSERT INTO room_types (
               id, hotel_id, name, description, bed_type, capacity, amenities, image_urls,
               nightly_rate_cents, currency, enabled, created_at, updated_at
             ) VALUES ('dup-after-rerun', 'hotel-main', '跨店同名房型', '', '1 张大床', 2, '[]', '[]',
                       50_000, 'CNY', 1, ?, ?)`,
          )
          .run('2025-12-03T00:00:00.000Z', '2025-12-03T00:00:00.000Z'),
      /UNIQUE constraint failed/,
    )

    const applied = (
      db.prepare('SELECT name FROM _migrations ORDER BY name').all() as unknown as Array<{
        name: string
      }>
    ).map((row) => row.name)
    assert.deepEqual(applied, [
      ...LEGACY_MIGRATIONS,
      NEW_MIGRATION,
      NEXT_MIGRATION,
      LAST_MIGRATION,
      DATA_FIX_MIGRATION,
    ])
  })
})
