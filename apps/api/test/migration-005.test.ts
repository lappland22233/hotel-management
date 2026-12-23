/*
 * 迁移 005 测试：跨门店（多酒店）唯一约束的表重建。
 *
 * 测试目标：
 *   验证 `005_hotel_scoped_unique.sql` 把 room_types.name、rooms.room_number、
 *   staff.username 的「全局唯一」改为「门店内唯一」时，表重建过程是安全的。
 *
 * 核心风险点（为什么需要这个测试）：
 *   SQLite 不支持直接修改约束，只能「建新表 → 拷数据 → 删旧表 → 改名」。
 *   而 DROP TABLE 在 `PRAGMA foreign_keys=ON` 时会触发 ON DELETE CASCADE，
 *   把 sessions / password_resets 之类引用 staff 的行一并删掉。
 *   因此迁移必须在其内部显式关闭外键，执行器（migrate.ts）也要识别这种文件。
 *
 * 覆盖场景：
 *   1. 执行器 `needsForeignKeysOff` 能识别 005 需要关外键、004 不需要；
 *   2. 老库（只跑过 001~004 且已有业务数据）升级后：各表行数不变、外键无违规、
 *      索引被重建、外键约束仍生效（ON）；
 *   3. 重建后 rooms→room_types、reservations→rooms 的关联仍然可用；
 *   4. 新约束语义正确：跨店可同名/同号/同账号，同店重复被 UNIQUE 拦下；
 *   5. 重跑 005 幂等：数据量不变、约束与索引依然有效、迁移记录不重复。
 */
// 使用严格断言：assert.equal 会比较类型，避免 1 与 '1' 混过
import assert from 'node:assert/strict'
// 读取迁移 SQL 文件内容
import { readFileSync } from 'node:fs'
// 拼接迁移目录下的文件路径
import { join } from 'node:path'
// Node 内置 SQLite 驱动，用于直接对测试库执行 SQL 准备老数据/校验结果
import { DatabaseSync } from 'node:sqlite'
// node:test 的钩子与用例定义
import { after, before, describe, test } from 'node:test'
// 把 import.meta.url 转成文件系统路径，便于定位 migrations 目录
import { fileURLToPath } from 'node:url'

// 公共测试基础设施：临时库环境与清理
import { prepareEnv, removeEnvDir } from './support.ts'

/**
 * 005：跨门店唯一约束（表重建）。
 *
 * 重建 room_types / rooms / staff 时必须关闭外键约束，否则 DROP TABLE 会按
 * ON DELETE 规则连带清空 sessions 与 password_resets。这里用「只应用过 001~004
 * 且已有业务数据」的老库验证：行数不变、外键引用不丢、约束与索引按预期重建、
 * 重复执行幂等。
 */
// 迁移 SQL 所在目录（相对本测试文件为 ../migrations）
const migrationsDir = fileURLToPath(new URL('../migrations', import.meta.url))

// 按文件名读取迁移 SQL 文本；测试通过源码文本判断执行器行为，而非硬编码布尔值
function migrationSql(name: string): string {
  return readFileSync(join(migrationsDir, name), 'utf8')
}

// 老库基线：只应用这 4 个迁移，模拟"升级前"的生产库状态
const LEGACY_MIGRATIONS = ['001_init.sql', '002_indexes.sql', '003_audit.sql', '004_multi_hotel.sql']
// 本次被测的迁移：跨门店唯一约束重建
const NEW_MIGRATION = '005_hotel_scoped_unique.sql'
// 紧随其后的 006：幂等键按门店作用域。老库升级时会连带执行
const NEXT_MIGRATION = '006_idempotency_hotel.sql'
/** 005 之后还有 007（预订表加 checked_in_date），老库升级要连带跑掉。 */
// 说明：升级跑完 005 后不会停，会继续跑到最新版本，所以断言里要包含 006/007/008
const LAST_MIGRATION = '007_checked_in_date.sql'
/** 007 之后还有 008（按门店时区回填实际入住日的 data-fix），同样会连带执行。 */
// 008 是数据修复迁移，也会出现在 runMigrations 的返回列表中
const DATA_FIX_MIGRATION = '008_checked_in_date_timezone.sql'
/** 008 之后还有 009（限流计数持久化表），老库升级会一路跑到最新，同样连带执行。 */
// 009 是普通的建表加索引迁移，也会出现在 runMigrations 的返回列表中
const RATE_LIMIT_MIGRATION = '009_rate_limits.sql'
// 需要核对行数的表清单：既包含被重建的三张表，也包含依赖它们（可能被级联删除）的表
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

// 整个 005 迁移行为的主测试组
describe('迁移 005：跨门店唯一约束', () => {
  // 临时目录路径，after 钩子里用于清理
  let dir = ''
  // 升级前的各表行数快照，升级后逐表比对，确保重建没有丢数据
  let before_: Record<string, number> = {}

  // 在所有用例前：造一个"只跑过 001~004 且已有业务数据"的老库
  before(() => {
    // 准备独立临时库并注入 SEED_* 等环境变量（必须在动态 import 应用模块之前）
    dir = prepareEnv()
    // 取回临时库文件路径，后续用原生 DatabaseSync 直连
    const databaseFile = process.env.DATABASE_FILE
    // 断言路径存在，否则后续 new DatabaseSync 会打开到错误位置
    assert.ok(databaseFile, '测试库路径未设置')

    // 开启外键约束连接老库：模拟真实生产库的 PRAGMA 状态，使"级联删除"风险可复现
    const legacy = new DatabaseSync(databaseFile, { enableForeignKeyConstraints: true })
    try {
      // 手工创建迁移记录表，与应用执行器使用的结构保持一致，
      // 这样后续 runMigrations 才能识别"001~004 已应用、005 之后待应用"
      legacy.exec(`
        CREATE TABLE IF NOT EXISTS _migrations (
          name TEXT PRIMARY KEY,
          applied_at TEXT NOT NULL
        );
      `)
      // 依次执行 001~004 的 SQL 并登记，构建升级前基线
      for (const name of LEGACY_MIGRATIONS) {
        legacy.exec(migrationSql(name))
        // 写入迁移记录，applied_at 用固定时间戳保证可复现
        legacy
          .prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)')
          .run(name, '2025-12-01T00:00:00.000Z')
      }

      // 统一时间戳：所有准备数据用同一时刻，避免时间字段影响断言
      const stamp = '2025-12-01T00:00:00.000Z'
      // 插入第二家门店，用于验证"跨门店唯一"的新语义
      legacy
        .prepare(
          `INSERT INTO hotels (id, name, address, time_zone, currency, enabled, created_at, updated_at)
           VALUES ('hotel-riverside', '河畔分店', '', 'Asia/Shanghai', 'CNY', 1, ?, ?)`,
        )
        .run(stamp, stamp)

      // 房型插入语句：准备"不同门店同名房型"的数据，
      // 老约束（全局唯一）下若不这样做就无法验证新约束的放开效果
      const insertRoomType = legacy.prepare(
        `INSERT INTO room_types (
           id, hotel_id, name, description, bed_type, capacity, amenities, image_urls,
           nightly_rate_cents, currency, enabled, created_at, updated_at
         ) VALUES (?, ?, ?, '', '1 张大床', 2, '[]', '[]', ?, 'CNY', 1, ?, ?)`,
      )
      // 主店两个房型：老库大床房 / 老库双床房（供 rooms 外键引用）
      insertRoomType.run('legacy-main-king', 'hotel-main', '老库大床房', 68_000, stamp, stamp)
      insertRoomType.run('legacy-main-twin', 'hotel-main', '老库双床房', 78_000, stamp, stamp)
      // 河畔分店一个房型：验证跨店数据在重建中都被完整保留
      insertRoomType.run(
        'legacy-riverside-king',
        'hotel-riverside',
        '河畔大床房',
        58_000,
        stamp,
        stamp,
      )

      // 房间插入语句：room_type_id 是外键，重建 room_types 时最容易被级联破坏
      const insertRoom = legacy.prepare(
        `INSERT INTO rooms (
           id, hotel_id, room_number, room_type_id, floor, enabled, maintenance,
           cleaning_status, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 1, 0, 'clean', ?, ?)`,
      )
      // 主店两间房（分别指向不同房型），用于验证 rooms.room_type_id 引用仍然有效
      insertRoom.run('legacy-room-201', 'hotel-main', '201', 'legacy-main-king', '2', stamp, stamp)
      insertRoom.run('legacy-room-205', 'hotel-main', '205', 'legacy-main-twin', '2', stamp, stamp)
      // 河畔分店房间号 501（与主店不冲突），重建后应原样保留
      insertRoom.run(
        'legacy-room-501',
        'hotel-riverside',
        '501',
        'legacy-riverside-king',
        '5',
        stamp,
        stamp,
      )

      // 员工插入语句：staff 被 sessions / password_resets / audit_logs 引用，
      // 重建 staff 若误开外键级联，会话与重置令牌会被清空（本测试的核心陷阱）
      const insertStaff = legacy.prepare(
        `INSERT INTO staff (
           id, hotel_id, username, display_name, role, password_hash, enabled, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'scrypt$placeholder', 1, ?, ?)`,
      )
      // 主店经理：被 session / password_reset / audit_log 引用
      insertStaff.run('legacy-staff-manager', 'hotel-main', 'legacy-manager', '老库经理', 'manager', stamp, stamp)
      // 河畔分店前台：验证多门店员工数据同样被保留
      insertStaff.run(
        'legacy-staff-riverside',
        'hotel-riverside',
        'legacy-riverside-front',
        '河畔前台',
        'front_desk',
        stamp,
        stamp,
      )

      // 一条有效会话：staff 重建若触发级联删除，这里会变成 0 行
      legacy
        .prepare(
          `INSERT INTO sessions (id, staff_id, csrf_token, expires_at, created_at)
           VALUES ('legacy-session', 'legacy-staff-manager', 'csrf', '2030-01-01T00:00:00.000Z', ?)`,
        )
        .run(stamp)
      // 一条找回密码令牌：同样用于检测 staff 重建是否误删引用行
      legacy
        .prepare(
          `INSERT INTO password_resets (id, staff_id, token_hash, expires_at, used_at, created_at)
           VALUES ('legacy-reset', 'legacy-staff-manager', 'hash', '2030-01-01T00:00:00.000Z', NULL, ?)`,
        )
        .run(stamp)
      // 一条已退房预订：引用 rooms 与 room_types，用于验证重建后关联链完整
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
      // 一条审计日志：引用 staff 与 rooms，验证历史审计记录不因重建丢失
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

      // 记录升级前各表行数，升级后逐表比对
      before_ = countRows(legacy)
    } finally {
      // 无论准备是否成功都要关闭原生连接，避免 Windows 上文件被占用导致后续无法打开
      legacy.close()
    }
  })

  // 全部用例结束后：关闭应用侧数据库单例并删除临时目录，防止句柄泄漏与磁盘堆积
  after(async () => {
    // 动态 import 应用 db 模块，拿到其单例并提供 closeDb（不 import 就不会初始化）
    const { closeDb } = await import('../src/db/index.ts')
    // 先关连接再删文件，Windows 上文件被占用时 rmSync 会失败
    closeDb()
    removeEnvDir(dir)
  })

  // 统计 COUNTED_TABLES 中每张表的行数；关闭外键后 SQLite 仍可正常计数
  function countRows(db: DatabaseSync): Record<string, number> {
    const counts: Record<string, number> = {}
    // 逐表 SELECT COUNT(*)：用表名拼接 SQL（表名来自常量，无注入风险）
    for (const table of COUNTED_TABLES) {
      counts[table] = (
        db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }
      ).count
    }
    return counts
  }

  // 用例 1：执行器必须能识别"这个迁移需要临时关闭外键"
  test('迁移文件声明了关闭外键约束的指令，执行器能识别', async () => {
    // 动态 import 执行器，取其特征检测函数
    const { needsForeignKeysOff } = await import('../src/db/migrate.ts')
    // 005 含表重建，必须返回 true，否则执行期间 DROP TABLE 会级联删数据
    assert.equal(needsForeignKeysOff(migrationSql(NEW_MIGRATION)), true)
    // 004 只是加列/加表，不涉及重建，应返回 false（避免不必要的全局关外键）
    assert.equal(needsForeignKeysOff(migrationSql('004_multi_hotel.sql')), false)
  })

  // 用例 2：老库升级的核心安全断言——数据不丢、外键不坏、索引与约束恢复
  test('老库升级后各表行数不变，外键引用完整且约束仍生效', async () => {
    // 并行加载执行器与 db 单例，减少串行等待
    const [{ runMigrations }, { getDb }] = await Promise.all([
      import('../src/db/migrate.ts'),
      import('../src/db/index.ts'),
    ])
    // 升级应只补跑 005~009（001~004 已记录），顺序必须严格递增
    assert.deepEqual(runMigrations(), [
      NEW_MIGRATION,
      NEXT_MIGRATION,
      LAST_MIGRATION,
      DATA_FIX_MIGRATION,
      RATE_LIMIT_MIGRATION,
    ])

    // 通过应用侧连接读取升级后的库，确保断言的是应用真实看到的状态
    const db = getDb()
    // 逐表行数完全一致：证明表重建没有丢行，也没有因级联删除而少行
    assert.deepEqual(countRows(db), before_, '重建不应改变任何表的数据量')

    // 会话与找回密码令牌不是本次重建的目标，不能被 staff 的级联删除带走
    // 这两条断言把"预期数量"写死为 1，使失败信息更直观（0 行即代表被级联删除）
    assert.equal(before_.sessions, 1)
    assert.equal(before_.password_resets, 1)

    // PRAGMA foreign_key_check 返回所有外键不一致行；空数组表示引用全部完好
    const violations = db
      .prepare('SELECT * FROM pragma_foreign_key_check')
      .all() as unknown as unknown[]
    assert.deepEqual(violations, [], '重建后不应存在外键不一致')

    // 重建会删除表上的索引，必须按 002/004 补回
    // DROP TABLE 会连带删除其索引，因此迁移必须重建这些索引，否则查询性能退化
    const indexNames = (
      db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%'`)
        .all() as unknown as Array<{ name: string }>
    ).map((row) => row.name)
    // 逐个断言关键索引存在：门店过滤与房型关联查询都依赖它们
    for (const name of ['idx_room_types_hotel', 'idx_rooms_hotel', 'idx_rooms_type', 'idx_staff_hotel']) {
      assert.ok(indexNames.includes(name), `缺少索引 ${name}`)
    }

    // 外键约束仍在执行（PRAGMA foreign_keys 已恢复为 ON）
    // 插入引用不存在房型的房间：应被外键拒绝，证明迁移后 PRAGMA 已恢复为 ON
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
    // 插入引用不存在员工的会话：同样应被拒绝，说明重建后的表结构保留了外键定义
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

  // 用例 3：重建后的表仍能正确 JOIN，且外键定义被保留（不只是数据碰巧对上）
  test('rooms 仍能按 room_type_id 关联，reservations 仍引用原房间', async () => {
    // 复用应用侧连接
    const { getDb } = await import('../src/db/index.ts')
    const db = getDb()

    // 按 room_type_id JOIN 房型：能取到房型名才说明引用关系真实有效
    const room = db
      .prepare(
        `SELECT r.id, r.room_type_id, t.name AS type_name
           FROM rooms r JOIN room_types t ON t.id = r.room_type_id
          WHERE r.id = 'legacy-room-201'`,
      )
      .get() as { id: string; room_type_id: string; type_name: string } | undefined
    // 存在性断言：JOIN 无结果说明 room_type_id 指向了不存在的房型
    assert.ok(room, '房间应能按 room_type_id 关联到房型')
    // 外键值保持不变（重建拷贝数据时未被改写）
    assert.equal(room.room_type_id, 'legacy-main-king')
    // 关联到的房型名正确，证明指向的是同一行而非被重建出的"新"行
    assert.equal(room.type_name, '老库大床房')

    // 预订 → 房间 JOIN：验证历史预订仍指向原房间与原房型
    const reservation = db
      .prepare(
        `SELECT res.room_id, res.room_type_id, rm.room_number
           FROM reservations res
           JOIN rooms rm ON rm.id = res.room_id
          WHERE res.id = 'legacy-reservation'`,
      )
      .get() as { room_id: string; room_type_id: string; room_number: string } | undefined
    assert.ok(reservation, '预订应仍能关联到原房间')
    // 预订记录里的 room_id 未被迁移改写
    assert.equal(reservation.room_id, 'legacy-room-201')
    // 预订记录里的 room_type_id 未被迁移改写
    assert.equal(reservation.room_type_id, 'legacy-main-king')
    // JOIN 出的房间号正确，说明关联到的是真实存在的同一行
    assert.equal(reservation.room_number, '201')

    // 直接读取 rooms 的外键定义（SQL 层结构，而非数据层），
    // 因为"数据恰好能 JOIN 上"并不能证明约束声明还在
    const foreignKeys = db
      .prepare(`SELECT "table" AS table_name, "from" AS from_column FROM pragma_foreign_key_list('rooms')`)
      .all() as unknown as Array<{ table_name: string; from_column: string }>
    // 重建时漏写 REFERENCES 会导致该列表为空，故必须显式断言存在 room_type_id → room_types
    assert.ok(
      foreignKeys.some(
        (row) => row.table_name === 'room_types' && row.from_column === 'room_type_id',
      ),
      '重建后的 rooms 应保留对 room_types 的外键定义',
    )
  })

  // 用例 4：验证新约束的语义——唯一性作用域从"全局"收窄为"门店内"
  test('跨店可以同名/同号/同账号，同店重复仍被唯一约束拦下', async () => {
    // 应用侧连接（此时外键为 ON、唯一约束为重建后的门店级版本）
    const { getDb } = await import('../src/db/index.ts')
    const db = getDb()
    // 本轮插入使用新的时间戳，避免与 before 阶段的数据混淆
    const stamp = '2025-12-02T00:00:00.000Z'

    // 房型插入：同一 name 在不同 hotel_id 下应可共存
    const insertRoomType = db.prepare(
      `INSERT INTO room_types (
         id, hotel_id, name, description, bed_type, capacity, amenities, image_urls,
         nightly_rate_cents, currency, enabled, created_at, updated_at
       ) VALUES (?, ?, ?, '', '1 张大床', 2, '[]', '[]', 50_000, 'CNY', 1, ?, ?)`,
    )
    // 主店插入"跨店同名房型"作为基准行
    insertRoomType.run('cross-type-main', 'hotel-main', '跨店同名房型', stamp, stamp)
    // 其它门店同名：允许
    // 这是 005 的核心诉求：多门店可各自拥有"大床房"等常见名字
    insertRoomType.run('cross-type-riverside', 'hotel-riverside', '跨店同名房型', stamp, stamp)
    // 本店同名：拒绝
    // 若唯一约束错误地变成 (name) 而丢掉 hotel_id，这里就不会抛错，测试即暴露回归
    assert.throws(
      () => insertRoomType.run('cross-type-main-2', 'hotel-main', '跨店同名房型', stamp, stamp),
      /UNIQUE constraint failed/,
    )

    // 房间插入：验证房间号唯一性同样按门店作用域
    const insertRoom = db.prepare(
      `INSERT INTO rooms (
         id, hotel_id, room_number, room_type_id, floor, enabled, maintenance,
         cleaning_status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, '7', 1, 0, 'clean', ?, ?)`,
    )
    // 主店 777 号房
    insertRoom.run('cross-room-main', 'hotel-main', '777', 'legacy-main-king', stamp, stamp)
    // 河畔分店同样可以叫 777（不同门店的房间号体系相互独立）
    insertRoom.run(
      'cross-room-riverside',
      'hotel-riverside',
      '777',
      'legacy-riverside-king',
      stamp,
      stamp,
    )
    // 同店再来一个 777：必须被拒绝，否则会出现"同店两间 777"的脏数据
    assert.throws(
      () => insertRoom.run('cross-room-main-2', 'hotel-main', '777', 'legacy-main-king', stamp, stamp),
      /UNIQUE constraint failed/,
    )

    // 员工账号：登录用户名按门店隔离，允许多门店复用同一用户名
    const insertStaff = db.prepare(
      `INSERT INTO staff (
         id, hotel_id, username, display_name, role, password_hash, enabled, created_at, updated_at
       ) VALUES (?, ?, ?, '共享账号', 'front_desk', 'scrypt$placeholder', 1, ?, ?)`,
    )
    // 两家门店各建一个 shared-account，模拟连锁酒店统一账号命名
    insertStaff.run('cross-staff-main', 'hotel-main', 'shared-account', stamp, stamp)
    insertStaff.run('cross-staff-riverside', 'hotel-riverside', 'shared-account', stamp, stamp)
    // 同店重复用户名必须失败：登录时需要靠 (hotel_id, username) 唯一定位员工
    assert.throws(
      () => insertStaff.run('cross-staff-main-2', 'hotel-main', 'shared-account', stamp, stamp),
      /UNIQUE constraint failed/,
    )
  })

  // 用例 5：迁移幂等——生产环境可能因中断而重跑，不能产生副作用
  test('重跑 005 幂等：行数不变，约束与索引仍有效', async () => {
    // 加载执行器与 db 单例
    const [{ runMigrations }, { getDb }] = await Promise.all([
      import('../src/db/migrate.ts'),
      import('../src/db/index.ts'),
    ])
    const db = getDb()
    // 重跑前快照：重跑后必须逐表一致
    const beforeRerun = countRows(db)

    // 删除 005 的迁移记录，模拟"该迁移未应用"的状态，从而强制执行器重跑它
    db.prepare('DELETE FROM _migrations WHERE name = ?').run(NEW_MIGRATION)
    // 只有 005 被重跑（006~008 记录仍在），返回列表应只含 005
    assert.deepEqual(runMigrations(), [NEW_MIGRATION])

    // 幂等的关键：重建表不会丢数据（重复拷表若不清理旧表就会翻倍，这里能发现）
    assert.deepEqual(countRows(db), beforeRerun, '重复执行不应改变数据量')
    // 重跑后唯一约束依旧生效：尝试插入与用例 4 中同店同名的房型必须失败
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

    // 迁移记录表最终内容：老基线 + 005~009 各一条，顺序按名称排序
    // 若执行器重复登记，这里会出现重复项而失败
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
      RATE_LIMIT_MIGRATION,
    ])
  })
})
