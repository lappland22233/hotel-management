import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  createClient,
  login,
  nextIdempotencyKey,
  prepareEnv,
  removeEnvDir,
  startServer,
} from './support.ts'
import type { Client } from './support.ts'

/**
 * 迁移 008：按**门店时区**回填实际入住日期。
 *
 * 缺陷：007 最早用 `substr(checked_in_at, 1, 10)` 回填 `checked_in_date`，取的是 UTC 日期。
 * 纽约门店当地 12 月 10 日 22:30 办理入住写下的 `checked_in_at = 2026-12-11T03:30Z`
 * 被回填成 12-11，`occupancyWindow` 的占用起点从 12-11 起算 —— 12-10 那一晚被放回可售、
 * 重新卖给下一位客人，真去办理入住时才 409。
 *
 * SQLite 无法做 IANA 时区换算，因此回填改成迁移执行器的「数据修正」：
 * 迁移文件声明 `-- migrate:data-fix checked-in-date-timezone`，执行器在同一个事务里
 * 执行完 SQL 后调用 `src/db/data-fixes.ts` 的 `backfillCheckedInDates`。
 *
 * 本文件覆盖：
 * 1. `Intl` 换算本身（同一 UTC 时刻在纽约与上海是不同的一天）；
 * 2. 指令解析（008 声明 data-fix、007 不再声明、008 不需要关闭外键）；
 * 3. 老库升级（只应用过 001~006）：按门店时区回填 → 12-10 当晚仍占用（下单 409）、
 *    看板 12-10 显示 occupied；提前入住（计划 12-12 到店、12-10 就住进来）也占住 12-10；
 * 4. 已经应用过 007、`checked_in_date` 已被按 UTC 写错的库 → 008 重算并纠正；
 * 5. 幂等：再跑一次返回空、数据不变；
 * 6. 未知 data-fix 名称 → 抛错并指出文件名；
 * 7. 无 `checked_in_at`、时区非法、时间戳无法解析的记录：跳过或回落全局时区，不写坏数据。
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
const CHECKED_IN_DATE_MIGRATION = '007_checked_in_date.sql'
const DATA_FIX_MIGRATION = '008_checked_in_date_timezone.sql'
const STAMP = '2025-12-01T00:00:00.000Z'

/** 纽约门店：当地 12-10 22:30 办入住 → UTC 已是 12-11 03:30。 */
const HOTEL_ID = 'hotel-ny'
const ROOM_TYPE_ID = 'ny-king'
/** 房间 1：计划 [12-10, 12-12)，当天办入住（实际入住日就是计划入住日）。 */
const ROOM_PLANNED = 'ny-201'
/** 房间 2：计划 [12-12, 12-14)，提前入住 —— 12-10 就住进来了（缺陷的关键形态）。 */
const ROOM_EARLY = 'ny-202'
const CHECKED_IN_AT = '2026-12-11T03:30:00.000Z'
const LOCAL_CHECK_IN_DATE = '2026-12-10'
const UTC_CHECK_IN_DATE = '2026-12-11'

interface ErrorBody {
  code: string
  message: string
}

interface RoomStatusItem {
  roomId: string
  status: string
}

interface Reservation {
  id: string
  status: string
}

interface ReservationRow {
  id: string
  checkin_date: string
  checked_in_at: string | null
  checked_in_date: string | null
}

describe('迁移 008：按门店时区回填实际入住日', () => {
  let dir = ''
  let close: (() => Promise<void>) | undefined
  let ops: Client
  /** 老库升级时执行器依次跑了哪些迁移。 */
  let executed: string[] = []
  let legacyRows = 0

  before(async () => {
    dir = prepareEnv()
    const databaseFile = process.env.DATABASE_FILE
    assert.ok(databaseFile, '测试库路径未设置')

    // 1) 造一个「只应用过 001~006」的老库：一家纽约门店 + 两条已入住记录（其中一条提前入住）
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
          `INSERT INTO hotels (id, name, address, time_zone, currency, enabled, created_at, updated_at)
           VALUES (?, '纽约门店', '350 5th Ave', 'America/New_York', 'USD', 1, ?, ?)`,
        )
        .run(HOTEL_ID, STAMP, STAMP)

      legacy
        .prepare(
          `INSERT INTO room_types (
             id, hotel_id, name, description, bed_type, capacity, amenities, image_urls,
             nightly_rate_cents, currency, enabled, created_at, updated_at
           ) VALUES (?, ?, '纽约大床房', '', '1 张 1.8 米大床', 2, '[]', '[]',
                     50_000, 'USD', 1, ?, ?)`,
        )
        .run(ROOM_TYPE_ID, HOTEL_ID, STAMP, STAMP)

      const insertRoom = legacy.prepare(
        `INSERT INTO rooms (
           id, hotel_id, room_number, room_type_id, floor, enabled, maintenance,
           cleaning_status, created_at, updated_at
         ) VALUES (?, ?, ?, ?, '2', 1, 0, 'clean', ?, ?)`,
      )
      insertRoom.run(ROOM_PLANNED, HOTEL_ID, '201', ROOM_TYPE_ID, STAMP, STAMP)
      insertRoom.run(ROOM_EARLY, HOTEL_ID, '202', ROOM_TYPE_ID, STAMP, STAMP)

      const insertReservation = legacy.prepare(
        `INSERT INTO reservations (
           id, hotel_id, room_type_id, room_id, checkin_date, checkout_date, guest_count,
           contact_name, contact_phone, status, checked_in_at, checked_in_by,
           checked_out_at, checked_out_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, '2120000000', ?, ?, 'legacy-staff',
                   NULL, NULL, ?, ?)`,
      )
      // 当天到店、当天入住：计划 [12-10, 12-12)
      insertReservation.run(
        'legacy-checked-in',
        HOTEL_ID,
        ROOM_TYPE_ID,
        ROOM_PLANNED,
        LOCAL_CHECK_IN_DATE,
        '2026-12-12',
        '当天入住老客',
        'checked_in',
        CHECKED_IN_AT,
        STAMP,
        STAMP,
      )
      // 提前入住：计划 12-12 到店，12-10 当地晚上就办完入住 —— UTC 口径会把 12-10 漏掉
      insertReservation.run(
        'legacy-early-check-in',
        HOTEL_ID,
        ROOM_TYPE_ID,
        ROOM_EARLY,
        '2026-12-12',
        '2026-12-14',
        '提前入住老客',
        'checked_in',
        CHECKED_IN_AT,
        STAMP,
        STAMP,
      )
      // 待入住：没有 checked_in_at，必须保持 NULL
      insertReservation.run(
        'legacy-reserved',
        HOTEL_ID,
        ROOM_TYPE_ID,
        null,
        '2026-12-20',
        '2026-12-21',
        '待入住老客',
        'reserved',
        null,
        STAMP,
        STAMP,
      )
      legacyRows = 3
    } finally {
      legacy.close()
    }

    // 2) 跑迁移：007 建列、008 按门店时区回填
    const [{ runMigrations }, { seedDemoData }, { createApp }] = await Promise.all([
      import('../src/db/migrate.ts'),
      import('../src/db/seed.ts'),
      import('../src/app.ts'),
    ])
    executed = runMigrations()
    // 种子数据只为了拿到一个可登录的 ops_admin（演示预订因已有预订而跳过）
    seedDemoData()
    const server = await startServer(createApp())
    close = server.close
    ops = createClient(server.baseUrl)
    assert.equal((await login(ops, 'ops', 'OpsAdmin@2026')).status, 200)
  })

  after(async () => {
    if (close !== undefined) {
      await close()
    }
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('Intl 换算：同一 UTC 时刻在纽约是 12-10、在上海是 12-11', async () => {
    const { localDateInTimeZone } = await import('../src/db/data-fixes.ts')
    assert.equal(localDateInTimeZone(CHECKED_IN_AT, 'America/New_York'), '2026-12-10')
    assert.equal(localDateInTimeZone(CHECKED_IN_AT, 'Asia/Shanghai'), '2026-12-11')
    // UTC 日期（旧口径 substr）与纽约当地日期正好差一天，这正是缺陷来源
    assert.equal(CHECKED_IN_AT.slice(0, 10), '2026-12-11')
    // 无法解析的时间戳返回 null，由调用方决定跳过
    assert.equal(localDateInTimeZone('not-a-timestamp', 'America/New_York'), null)
    assert.equal(localDateInTimeZone(CHECKED_IN_AT, 'Not/AZone'), null)
  })

  test('008 声明 data-fix 指令且不需要关闭外键，007 不再声明', async () => {
    const { parseDataFixDirective, needsForeignKeysOff } = await import('../src/db/migrate.ts')
    assert.equal(parseDataFixDirective(migrationSql(DATA_FIX_MIGRATION)), 'checked-in-date-timezone')
    assert.equal(needsForeignKeysOff(migrationSql(DATA_FIX_MIGRATION)), false, '没有表重建')
    assert.equal(parseDataFixDirective(migrationSql(CHECKED_IN_DATE_MIGRATION)), undefined)
    // 007 仍然保留表重建指令（加列 + 拷贝 + 改名）
    assert.equal(needsForeignKeysOff(migrationSql(CHECKED_IN_DATE_MIGRATION)), true)
  })

  test('老库升级：按门店时区回填 → 12-10 当晚仍占用，12-11 下单 409，看板 occupied', async () => {
    assert.deepEqual(executed, [CHECKED_IN_DATE_MIGRATION, DATA_FIX_MIGRATION])

    const { getDb } = await import('../src/db/index.ts')
    const db = getDb()
    const rows = db
      .prepare(
        `SELECT id, checkin_date, checked_in_at, checked_in_date
           FROM reservations WHERE hotel_id = ? ORDER BY id`,
      )
      .all(HOTEL_ID) as unknown as ReservationRow[]
    assert.equal(rows.length, legacyRows, '迁移不应丢记录')
    const byId = new Map(rows.map((row) => [row.id, row]))

    assert.equal(
      byId.get('legacy-checked-in')?.checked_in_date,
      LOCAL_CHECK_IN_DATE,
      'UTC 03:30 在纽约仍是前一天：实际入住日必须是 12-10',
    )
    assert.equal(
      byId.get('legacy-early-check-in')?.checked_in_date,
      LOCAL_CHECK_IN_DATE,
      '提前入住同样按门店时区落在 12-10（UTC 口径会写成 12-11）',
    )
    assert.equal(byId.get('legacy-reserved')?.checked_in_date, null, '没入住就没有实际入住日')

    // 12-10 那晚：两条在住记录分别占住 201 / 202
    const board = await ops.request<{ items: RoomStatusItem[] }>('GET', '/admin/room-status', {
      query: `date=${LOCAL_CHECK_IN_DATE}&hotelId=${HOTEL_ID}&pageSize=100`,
    })
    assert.equal(board.status, 200, JSON.stringify(board.body))
    const statusOn1210 = new Map(board.body.items.map((item) => [item.roomId, item.status]))
    assert.equal(statusOn1210.get(ROOM_PLANNED), 'occupied', '当天入住的房间 12-10 显示入住中')
    assert.equal(
      statusOn1210.get(ROOM_EARLY),
      'occupied',
      '提前入住的房间 12-10 也必须显示入住中（UTC 回填会把它算成 12-11 才住进来）',
    )

    // 12-11 的订单：201 的计划区间覆盖该晚，202 的实际窗口也覆盖 → 房型无房
    const blocked = await ops.request<Partial<ErrorBody>>('POST', '/admin/reservations', {
      body: {
        hotelId: HOTEL_ID,
        roomTypeId: ROOM_TYPE_ID,
        checkinDate: '2026-12-11',
        checkoutDate: '2026-12-12',
        guestCount: 1,
        contactName: '次日到店',
        contactPhone: '2120000001',
      },
      idempotencyKey: nextIdempotencyKey('tz-1211'),
    })
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body))
    assert.equal(blocked.body.code, 'INVENTORY_CONFLICT')

    // 缺陷核心：12-10 那一晚两间房都住着人，不能被放出来重卖
    const released = await ops.request<Partial<ErrorBody>>('POST', '/admin/reservations', {
      body: {
        hotelId: HOTEL_ID,
        roomTypeId: ROOM_TYPE_ID,
        checkinDate: LOCAL_CHECK_IN_DATE,
        checkoutDate: '2026-12-11',
        guestCount: 1,
        contactName: '当晚到店',
        contactPhone: '2120000002',
      },
      idempotencyKey: nextIdempotencyKey('tz-1210'),
    })
    assert.equal(released.status, 409, `12-10 当晚不能重卖：${JSON.stringify(released.body)}`)
    assert.equal(released.body.code, 'INVENTORY_CONFLICT')

    // 对照：两条占用都不覆盖 12-12 之后，库存恢复
    const bookable = await ops.request<Reservation>('POST', '/admin/reservations', {
      body: {
        hotelId: HOTEL_ID,
        roomTypeId: ROOM_TYPE_ID,
        checkinDate: '2026-12-15',
        checkoutDate: '2026-12-16',
        guestCount: 1,
        contactName: '后续到店',
        contactPhone: '2120000003',
      },
      idempotencyKey: nextIdempotencyKey('tz-1215'),
    })
    assert.equal(bookable.status, 201, JSON.stringify(bookable.body))
    assert.equal(bookable.body.status, 'reserved')

    const laterBoard = await ops.request<{ items: RoomStatusItem[] }>('GET', '/admin/room-status', {
      query: `date=2026-12-15&hotelId=${HOTEL_ID}&pageSize=100`,
    })
    for (const item of laterBoard.body.items) {
      assert.equal(item.status, 'available', `${item.roomId} 在 12-15 应可用`)
    }
  })

  test('已被 007 按 UTC 写错的库：重跑 008 会把 12-11 纠正成 12-10', async () => {
    const [{ runMigrations }, { getDb }] = await Promise.all([
      import('../src/db/migrate.ts'),
      import('../src/db/index.ts'),
    ])
    const db = getDb()

    // 模拟「007 已应用、值被写成 UTC 日期」的老库：008 的记录被撤掉，值改成 12-11
    db.prepare(`UPDATE reservations SET checked_in_date = ? WHERE hotel_id = ? AND id <> ?`).run(
      UTC_CHECK_IN_DATE,
      HOTEL_ID,
      'legacy-reserved',
    )
    db.prepare('DELETE FROM _migrations WHERE name = ?').run(DATA_FIX_MIGRATION)

    // 007 已在记录里，不会再跑；只有 008 会执行并重算
    assert.deepEqual(runMigrations(), [DATA_FIX_MIGRATION])

    const rows = db
      .prepare(`SELECT id, checked_in_date FROM reservations WHERE hotel_id = ? ORDER BY id`)
      .all(HOTEL_ID) as unknown as Array<{ id: string; checked_in_date: string | null }>
    const byId = new Map(rows.map((row) => [row.id, row.checked_in_date]))
    assert.equal(byId.get('legacy-checked-in'), LOCAL_CHECK_IN_DATE)
    assert.equal(byId.get('legacy-early-check-in'), LOCAL_CHECK_IN_DATE)
    assert.equal(byId.get('legacy-reserved'), null, '没有 checked_in_at 的行不该被写成任何值')
  })

  test('幂等：再跑一次 runMigrations 返回空，数据不变', async () => {
    const [{ runMigrations }, { getDb }] = await Promise.all([
      import('../src/db/migrate.ts'),
      import('../src/db/index.ts'),
    ])
    const db = getDb()
    const snapshot = () =>
      db
        .prepare(
          `SELECT id, checked_in_at, checked_in_date FROM reservations
            WHERE hotel_id = ? ORDER BY id`,
        )
        .all(HOTEL_ID) as unknown as unknown[]
    const beforeRerun = snapshot()

    assert.deepEqual(runMigrations(), [])
    assert.deepEqual(snapshot(), beforeRerun, '重复执行不应改写已正确的值')
  })

  test('未知 data-fix 名称：抛错并指出迁移文件名', async () => {
    const { hasDataFix, runDataFix } = await import('../src/db/data-fixes.ts')
    assert.equal(hasDataFix('checked-in-date-timezone'), true)
    assert.equal(hasDataFix('no-such-fix'), false)

    const db = new DatabaseSync(':memory:')
    try {
      db.exec('CREATE TABLE reservations (id TEXT PRIMARY KEY, checked_in_at TEXT, checked_in_date TEXT)')
      assert.throws(
        () => runDataFix(db, 'no-such-fix', '099_unknown.sql'),
        /099_unknown\.sql.*no-such-fix/,
        '未注册的名字必须报错，不能静默跳过',
      )
    } finally {
      db.close()
    }
  })

  test('无 checked_in_at / 时区非法 / 时间戳无法解析：跳过或回落全局时区，不写坏数据', async () => {
    const { backfillCheckedInDates } = await import('../src/db/data-fixes.ts')
    const { config } = await import('../src/config.ts')
    const db = new DatabaseSync(':memory:')
    try {
      db.exec(`
        CREATE TABLE hotels (id TEXT PRIMARY KEY, time_zone TEXT NOT NULL);
        CREATE TABLE reservations (
          id TEXT PRIMARY KEY,
          hotel_id TEXT NOT NULL,
          checked_in_at TEXT,
          checked_in_date TEXT
        );
        INSERT INTO hotels (id, time_zone) VALUES ('hotel-bad-zone', 'Not/AZone');
      `)
      const insert = db.prepare(
        'INSERT INTO reservations (id, hotel_id, checked_in_at, checked_in_date) VALUES (?, ?, ?, ?)',
      )
      // 没有 checked_in_at：不参与修正
      insert.run('no-timestamp', 'hotel-bad-zone', null, null)
      // 长度不足 10：脏数据，SQL 层就过滤掉
      insert.run('too-short', 'hotel-bad-zone', '2026-12-1', null)
      // 门店时区非法：回落部署时区（测试环境 Asia/Shanghai）→ 12-11
      insert.run('bad-zone', 'hotel-bad-zone', CHECKED_IN_AT, null)
      // 门店行缺失（LEFT JOIN 得到 NULL time_zone）：同样回落部署时区
      insert.run('missing-hotel', 'hotel-ghost', CHECKED_IN_AT, null)
      // 时间戳无法解析：跳过，保留原值，绝不写坏
      insert.run('bad-timestamp', 'hotel-bad-zone', 'not-a-timestamp', '2026-01-01')
      // 已有错误值（旧口径写成的 12-10）：与换算结果不同则纠正，说明不是「只补 NULL」
      insert.run('stale-value', 'hotel-bad-zone', CHECKED_IN_AT, '2026-12-10')

      const updated = backfillCheckedInDates(db)

      const read = (id: string) =>
        (
          db.prepare('SELECT checked_in_date FROM reservations WHERE id = ?').get(id) as {
            checked_in_date: string | null
          }
        ).checked_in_date
      assert.equal(config.hotelTimeZone, 'Asia/Shanghai', '测试环境部署时区用于验证回落')
      assert.equal(read('no-timestamp'), null)
      assert.equal(read('too-short'), null, '长度不足的脏值不参与修正')
      assert.equal(read('bad-zone'), '2026-12-11', '时区非法时回落全局时区，仍然换算成功')
      assert.equal(read('missing-hotel'), '2026-12-11', '门店缺失时同样回落全局时区')
      assert.equal(read('bad-timestamp'), '2026-01-01', '无法解析的时间戳要跳过，不能写坏数据')
      assert.equal(read('stale-value'), '2026-12-11', '已有值与换算结果不同则被纠正（不止补 NULL）')
      assert.equal(updated, 3, '只有 bad-zone / missing-hotel / stale-value 三行进入 UPDATE')

      // 再跑一次：全部已一致，更新行数为 0（迁移可重复执行的基础）
      assert.equal(backfillCheckedInDates(db), 0)
    } finally {
      db.close()
    }
  })
})

/**
 * 种子数据的同一个缺陷：`src/db/seed.ts` 原先也用 `substr(checked_in_at, 1, 10)`
 * 给演示预订补 `checked_in_date`，取的是 UTC 日期。演示数据都落在 `Asia/Shanghai`
 * 且时间戳在当地的同一天，所以一直看不出问题；换成跨时区门店就会重现偏差。
 *
 * 这里跑**真实的种子逻辑**（`seedInto`，与 `seedDemoData` 同一份代码），
 * 只是把连接换成一个隔离的临时库：`config` 在模块加载时固化库路径，进程内换库做不到，
 * 因此由 seed 暴露注入连接的入口（另一种办法是起子进程跑 `node src/db/seed.ts`，
 * 但子进程的输出会串进测试运行器的 stdout 消息流）。迁移用执行器同一套
 * `applyMigrationSql` 应用，与真实建库口径一致。
 */
const seedTempDirs: string[] = []

/**
 * 让出一次事件循环。
 * 迁移建库与种子写入都是同步重活（SQLite、scrypt 都是同步 API），连着几百毫秒占住
 * 事件循环时，`node --test` 子进程的 stdout 消息在 Windows 上会偶发错乱
 * （`Unable to deserialize cloned data`）。每个重活之间让出一次即可稳定。
 */
function yieldToLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

interface SeedFixture {
  db: DatabaseSync
  /** 跑一遍种子（第二次调用用来验证幂等）。 */
  applySeed: () => void
}

/** 新建「已迁移完成、还没有业务数据」的临时库。 */
async function freshMigratedDatabase(): Promise<SeedFixture> {
  const [{ applyMigrationSql, needsForeignKeysOff }, { seedInto }] = await Promise.all([
    import('../src/db/migrate.ts'),
    import('../src/db/seed.ts'),
  ])
  const dir = mkdtempSync(join(tmpdir(), 'hotel-api-seed-'))
  seedTempDirs.push(dir)
  const db = new DatabaseSync(join(dir, 'hotel-seed.sqlite'), {
    enableForeignKeyConstraints: true,
  })
  const files = readdirSync(migrationsDir)
    .filter((name) => name.endsWith('.sql'))
    .sort((left, right) => left.localeCompare(right))
  for (const name of files) {
    const sql = migrationSql(name)
    // 007 这类表重建迁移必须关外键（与执行器的 -- migrate:no-transaction 同口径）
    if (needsForeignKeysOff(sql)) {
      db.exec('PRAGMA foreign_keys = OFF')
    }
    try {
      applyMigrationSql(db, sql)
    } finally {
      db.exec('PRAGMA foreign_keys = ON')
    }
  }
  await yieldToLoop()
  return { db, applySeed: () => void seedInto(db) }
}

interface SeedReservationRow {
  id: string
  status: string
  checked_in_at: string | null
  checked_in_date: string | null
  hotel_time_zone: string
}

function readSeedReservations(db: DatabaseSync): SeedReservationRow[] {
  return db
    .prepare(
      `SELECT r.id, r.status, r.checked_in_at, r.checked_in_date,
              h.time_zone AS hotel_time_zone
         FROM reservations r
         JOIN hotels h ON h.id = r.hotel_id
        ORDER BY r.id`,
    )
    .all() as unknown as SeedReservationRow[]
}

describe('种子数据：checked_in_date 按门店时区换算', () => {
  after(() => {
    for (const dir of seedTempDirs) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('执行 seed 后：实际入住日等于按门店时区换算 checked_in_at 的结果（Asia/Shanghai）', async () => {
    const { localDateInTimeZone } = await import('../src/db/data-fixes.ts')
    const fixture = await freshMigratedDatabase()
    try {
      fixture.applySeed()
      await yieldToLoop()
      const rows = readSeedReservations(fixture.db)
      const checkedIn = rows.filter((row) => row.checked_in_at !== null)
      assert.equal(checkedIn.length, 2, 'seed 应种出 2 条已入住（含已退房）的演示预订')
      for (const row of checkedIn) {
        assert.equal(row.hotel_time_zone, 'Asia/Shanghai', '演示门店都在 Asia/Shanghai')
        assert.equal(
          row.checked_in_date,
          localDateInTimeZone(row.checked_in_at!, row.hotel_time_zone),
          `${row.id} 的实际入住日必须由 checked_in_at 按门店时区换算得到`,
        )
      }

      // 没办入住的记录不该凭空多出实际入住日
      for (const row of rows.filter((item) => item.checked_in_at === null)) {
        assert.equal(row.checked_in_date, null, `${row.id} 没有 checked_in_at，不该写入实际入住日`)
      }

      // 幂等：再种一次不该改写任何已写入的值
      const beforeRerun = readSeedReservations(fixture.db)
      fixture.applySeed()
      assert.deepEqual(readSeedReservations(fixture.db), beforeRerun, '重复执行种子必须无副作用')
    } finally {
      fixture.db.close()
    }
  })

  test('跨时区门店（另造）：写入的是门店当地日期，而不是 checked_in_at 的 UTC 切片', async () => {
    const [{ localDateInTimeZone }, { addDays }] = await Promise.all([
      import('../src/db/data-fixes.ts'),
      import('../src/lib/date.ts'),
    ])
    const fixture = await freshMigratedDatabase()
    try {
      // 迁移 004 已插入默认门店 hotel-main（Asia/Shanghai），改成洛杉矶：
      // 种子的 hotels 插入是 ON CONFLICT DO NOTHING，不会覆盖既有门店行 ——
      // 于是演示预订属于跨时区门店，06:30Z 在当地还是前一天 22:30，
      // 「按门店时区换算」与「切 UTC 字符串」必然差一天，新旧实现可区分。
      const updated = fixture.db
        .prepare(`UPDATE hotels SET time_zone = 'America/Los_Angeles' WHERE id = 'hotel-main'`)
        .run()
      assert.equal(Number(updated.changes), 1, '迁移应已插入默认门店 hotel-main')

      fixture.applySeed()
      await yieldToLoop()

      const rows = readSeedReservations(fixture.db)
      const checkedIn = rows.filter((row) => row.checked_in_at !== null)
      assert.equal(checkedIn.length, 2, '演示预订照常种出，只是门店换成了跨时区门店')
      for (const row of checkedIn) {
        assert.equal(row.hotel_time_zone, 'America/Los_Angeles')
        assert.equal(
          row.checked_in_date,
          localDateInTimeZone(row.checked_in_at!, row.hotel_time_zone),
          `${row.id} 必须写入门店当地日期，而不是 checked_in_at 的 UTC 切片`,
        )
      }

      // 关键对照：在住记录 06:30Z 在洛杉矶还是前一天傍晚，
      // 旧实现（`substr(checked_in_at, 1, 10)`）会写成次日 —— 本断言能区分两种实现。
      const checkedInRow = rows.find((row) => row.id === 'reservation-checked-in')
      assert.ok(checkedInRow?.checked_in_at, '在住演示预订应带 checked_in_at')
      const utcDate = checkedInRow.checked_in_at.slice(0, 10)
      assert.ok(
        checkedInRow.checked_in_at.endsWith('T06:30:00.000Z'),
        '演示的在住记录仍是当地傍晚办入住（06:30Z），这正是会跨日的时间戳',
      )
      assert.notEqual(
        localDateInTimeZone(checkedInRow.checked_in_at, checkedInRow.hotel_time_zone),
        utcDate,
        '本场景的换算结果必须与 UTC 切片不同，否则区分不出新旧实现',
      )
      assert.equal(checkedInRow.checked_in_date, addDays(utcDate, -1), '必须落在 UTC 切片的前一天')
    } finally {
      fixture.db.close()
    }
  })
})
