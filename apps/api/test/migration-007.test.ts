/*
 * 迁移 007 测试：预订表增加「实际入住日期」checked_in_date（表重建）。
 *
 * 测试目标：
 *   验证 `007_checked_in_date.sql` 给 reservations 增加 checked_in_date 列，
 *   并配合 `008_checked_in_date_timezone.sql` 把历史 checked_in_at 按**门店时区**
 *   换算后回填到该列。
 *
 * 业务背景：
 *   库存占用区间需要从「实际入住那一刻」开始算，而不是计划入住日；
 *   提前入住（early check-in）会让占用起点提前，若只存 UTC 时间戳，
 *   跨时区换算容易把日期算错一天，所以额外落一个本地日期列。
 *
 * 覆盖场景：
 *   1. 执行器识别 007 为表重建迁移（需临时关闭外键）；
 *   2. 老库升级后：列已存在；在住/已退房记录被回填实际入住日；待入住保持 NULL；
 *      外键一致性与 002/004 建立的索引全部保留；
 *   3. 重跑 007 幂等：行数与已回填的值都不变（不会被覆盖回 NULL）。
 */
// 严格断言
import assert from 'node:assert/strict'
// 读取迁移 SQL 文件
import { readFileSync } from 'node:fs'
// 路径拼接
import { join } from 'node:path'
// Node 内置 SQLite 驱动
import { DatabaseSync } from 'node:sqlite'
// 测试钩子与用例
import { after, before, describe, test } from 'node:test'
// 模块 URL → 文件路径
import { fileURLToPath } from 'node:url'

// 公共测试基础设施：临时库与环境变量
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
// migrations 目录绝对路径
const migrationsDir = fileURLToPath(new URL('../migrations', import.meta.url))

// 读取指定迁移文件的 SQL 文本
function migrationSql(name: string): string {
  return readFileSync(join(migrationsDir, name), 'utf8')
}

// 老库基线：已应用到 006，007 是本测试的被测迁移
const LEGACY_MIGRATIONS = [
  '001_init.sql',
  '002_indexes.sql',
  '003_audit.sql',
  '004_multi_hotel.sql',
  '005_hotel_scoped_unique.sql',
  '006_idempotency_hotel.sql',
]
// 被测迁移：给预订表加实际入住日期
const NEW_MIGRATION = '007_checked_in_date.sql'
/** 007 之后紧跟着 008：按门店时区回填实际入住日的数据修正。 */
// 回填逻辑在 008，因此升级断言里必须同时出现 008
const DATA_FIX_MIGRATION = '008_checked_in_date_timezone.sql'
/** 008 之后还有 009（限流计数持久化表），升级一路跑到最新同样会执行。 */
const RATE_LIMIT_MIGRATION = '009_rate_limits.sql'
// 固定时间戳：所有准备数据的 created_at/updated_at 都用它，保证断言可复现
const STAMP = '2025-12-01T00:00:00.000Z'

// 007 迁移行为主测试组
describe('迁移 007：记录实际入住日期', () => {
  // 临时目录，用于收尾清理
  let dir = ''
  // 老库预订条数，升级后校验"未丢记录"
  let legacyRows = 0

  // 造老库：应用 001~006，并写入在住 / 已退房 / 待入住三条预订
  before(() => {
    // 准备隔离临时库与环境变量（须在 import 应用模块前完成）
    dir = prepareEnv()
    const databaseFile = process.env.DATABASE_FILE
    assert.ok(databaseFile, '测试库路径未设置')

    // 开启外键打开老库：模拟生产的 PRAGMA 状态
    const legacy = new DatabaseSync(databaseFile, { enableForeignKeyConstraints: true })
    try {
      // 迁移记录表，与执行器约定一致
      legacy.exec(`
        CREATE TABLE IF NOT EXISTS _migrations (
          name TEXT PRIMARY KEY,
          applied_at TEXT NOT NULL
        );
      `)
      // 依次应用 001~006 并登记，构造"升级前"状态
      for (const name of LEGACY_MIGRATIONS) {
        legacy.exec(migrationSql(name))
        legacy.prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)').run(name, STAMP)
      }

      // 一个房型：作为 rooms 与 reservations 的外键目标
      legacy
        .prepare(
          `INSERT INTO room_types (
             id, hotel_id, name, description, bed_type, capacity, amenities, image_urls,
             nightly_rate_cents, currency, enabled, created_at, updated_at
           ) VALUES ('legacy-type', 'hotel-main', '老库大床房', '', '1 张大床', 2, '[]', '[]',
                     50_000, 'CNY', 1, ?, ?)`,
        )
        .run(STAMP, STAMP)
      // 一间房：入住中的预订需要绑定具体房间
      legacy
        .prepare(
          `INSERT INTO rooms (
             id, hotel_id, room_number, room_type_id, floor, enabled, maintenance,
             cleaning_status, created_at, updated_at
           ) VALUES ('legacy-room-201', 'hotel-main', '201', 'legacy-type', '2', 1, 0, 'clean', ?, ?)`,
        )
        .run(STAMP, STAMP)

      // 预订插入语句：老结构没有 checked_in_date，正好用来验证"补列 + 回填"
      const insert = legacy.prepare(
        `INSERT INTO reservations (
           id, hotel_id, room_type_id, room_id, checkin_date, checkout_date, guest_count,
           contact_name, contact_phone, status, checked_in_at, checked_in_by,
           checked_out_at, checked_out_by, created_at, updated_at
         ) VALUES (?, 'hotel-main', 'legacy-type', ?, ?, ?, 1, ?, '13800000000',
                   ?, ?, ?, ?, ?, ?, ?)`,
      )
      // 在住：提前入住过（实际入住日早于计划入住日）
      // checked_in_at = 2025-11-18T06:30Z → Asia/Shanghai 为 11-18 14:30，当地日期 2025-11-18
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
      // 2025-11-10T07:00Z → 当地 11-10 15:00，故 checked_in_date 应为 2025-11-10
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
      // 同时 room_id 为 null，验证"未分配房间"的记录也能安全重建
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
      // 记录预期条数
      legacyRows = 3
    } finally {
      // 关闭原生连接
      legacy.close()
    }
  })

  // 收尾：关应用侧单例 + 删临时目录
  after(async () => {
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  // 用例 1：007 是表重建迁移，执行器必须识别出要临时关外键
  test('迁移文件沿用表重建指令，执行器能识别', async () => {
    const { needsForeignKeysOff } = await import('../src/db/migrate.ts')
    // false 会导致 DROP TABLE 级联删掉引用行，因此这里必须为 true
    assert.equal(needsForeignKeysOff(migrationSql(NEW_MIGRATION)), true)
  })

  // 用例 2：核心升级断言——补列、回填、NULL 语义、外键与索引
  test('老库升级：补列并由 008 回填实际入住日，未入住的记录保持 NULL', async () => {
    // 加载执行器与 db 单例
    const [{ runMigrations }, { getDb }] = await Promise.all([
      import('../src/db/migrate.ts'),
      import('../src/db/index.ts'),
    ])
    // 007 只建列，回填由 008 的 data-fix 完成，所以两个文件都会执行
    assert.deepEqual(runMigrations(), [NEW_MIGRATION, DATA_FIX_MIGRATION, RATE_LIMIT_MIGRATION])

    const db = getDb()
    // 结构断言：新列确实存在；否则后续回填断言会因读取不到列而报错
    const columns = (
      db.prepare('SELECT name FROM pragma_table_info(?)').all('reservations') as Array<{
        name: string
      }>
    ).map((row) => row.name)
    assert.ok(columns.includes('checked_in_date'), 'reservations 应有 checked_in_date 列')

    // 读取三条记录的时间戳与回填结果，按 id 排序保证顺序稳定
    const rows = db
      .prepare('SELECT id, checked_in_at, checked_in_date FROM reservations ORDER BY id')
      .all() as unknown as Array<{
      id: string
      checked_in_at: string | null
      checked_in_date: string | null
    }>
    // 重建是拷表，不能少行
    assert.equal(rows.length, legacyRows, '重建不应丢记录')

    // 建 id → 行 的索引，便于按业务语义逐条断言
    const byId = new Map(rows.map((row) => [row.id, row]))
    // 提前入住的记录：期望得到当地日期 2025-11-18，而不是计划入住日 2025-11-20
    // （若回填错误地用了 checkin_date，或用了 UTC 日期且跨时区，这里会失败）
    assert.equal(
      byId.get('legacy-checked-in')?.checked_in_date,
      '2025-11-18',
      '实际入住日取 checked_in_at 在门店时区（Asia/Shanghai）的当地日期',
    )
    // 已退房记录同样要回填（历史数据完整性，退房不影响入住日）
    assert.equal(byId.get('legacy-checked-out')?.checked_in_date, '2025-11-10')
    // 未入住记录：checked_in_at 为 NULL，回填必须保持 NULL，
    // 不能写成空串或默认日期（否则会被误判为"已入住某天"而占用库存）
    assert.equal(byId.get('legacy-reserved')?.checked_in_date, null, '没入住就没有实际入住日')

    // 重建后外键与索引都要还在
    // 外键一致性：空数组表示没有孤儿引用
    assert.deepEqual(db.prepare('SELECT * FROM pragma_foreign_key_check').all(), [])
    // 索引：DROP TABLE 会连带删索引，迁移必须重建，否则预订查询会全表扫描
    const indexNames = (
      db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_reservations%'`)
        .all() as unknown as Array<{ name: string }>
    ).map((row) => row.name)
    // 逐个核对预订相关索引是否被恢复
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

  // 用例 3：迁移幂等——重跑不覆盖已回填的数据
  test('重跑 007 幂等：行数与已回填的值都不变', async () => {
    // 加载执行器与 db 单例
    const [{ runMigrations }, { getDb }] = await Promise.all([
      import('../src/db/migrate.ts'),
      import('../src/db/index.ts'),
    ])
    const db = getDb()
    // 快照函数：只取 id 与回填列，重跑前后各拍一次做深度比对
    const snapshot = () =>
      db
        .prepare('SELECT id, checked_in_date FROM reservations ORDER BY id')
        .all() as unknown as Array<{ id: string; checked_in_date: string | null }>
    const beforeRerun = snapshot()

    // 删除 007 的迁移记录，模拟未应用状态以强制重跑
    db.prepare('DELETE FROM _migrations WHERE name = ?').run(NEW_MIGRATION)
    // 只重跑 007（008 已记录，不会重复回填）
    assert.deepEqual(runMigrations(), [NEW_MIGRATION])

    // 关键断言：若重建时用错列的默认值（如不用 CHECK 而写 NULL），
    // 已回填的 2025-11-18 / 2025-11-10 会被覆盖回 NULL，这里能立刻发现
    assert.deepEqual(snapshot(), beforeRerun, '重复执行不应丢数据或改写已回填的值')
  })
})
