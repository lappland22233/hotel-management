/*
 * 测试文件：apps/api/test/checked-in-date-timezone.test.ts
 * 测试目标：迁移 008 必须按【门店时区】回填 reservations.checked_in_date（实际入住日），而不是按 UTC 日期。
 * 缺陷背景：007 最早用 substr(checked_in_at, 1, 10) 回填 checked_in_date，取的是 UTC 日期。
 *          纽约门店当地 12-10 22:30 办理入住写下 checked_in_at = 2026-12-11T03:30Z，被回填成 12-11；
 *          于是 occupancyWindow 的占用起点从 12-11 起算 —— 12-10 那一晚被放回可售、重新卖给下一位客人，
 *          真去办理入住时才 409（超卖）。
 * 解决方案：SQLite 无法做 IANA 时区换算，因此回填改成迁移执行器的「数据修正」：
 *          迁移文件声明 `-- migrate:data-fix checked-in-date-timezone`，执行器在同一事务里执行完 SQL 后
 *          调用 src/db/data-fixes.ts 的 backfillCheckedInDates 完成按门店时区的换算。
 * 本文件覆盖：
 *   1) Intl 换算本身（同一 UTC 时刻在纽约与上海是不同的一天，非法输入返回 null）；
 *   2) 指令解析（008 声明 data-fix 且不需关闭外键；007 不再声明 data-fix 但仍需表重建关外键）；
 *   3) 老库升级（只应用过 001~006）：按门店时区回填 -> 12-10 当晚仍占用（下单 409）、看板 12-10 显示 occupied；
 *      提前入住（计划 12-12 到店、12-10 就住进来）同样占住 12-10；对照 12-12 之后库存恢复；
 *   4) 已经应用过 007、值被按 UTC 写错的库 -> 重跑 008 会纠正为 12-10；
 *   5) 幂等：再跑一次返回空数组、数据不变；
 *   6) 未知 data-fix 名称 -> 抛错并指出迁移文件名（不能静默跳过）；
 *   7) 无 checked_in_at、时区非法、时间戳无法解析的记录 -> 跳过或回落全局时区，绝不写坏数据；
 *   8) 种子数据（seed.ts）同样按门店时区换算，含跨时区门店的区分性验证。
 * 约定：本文件仅补充中文注释，未改动任何测试代码、断言值与用例名称。
 */
// 引入 Node 内置断言（strict 变体）
import assert from 'node:assert/strict'
// 从 node:fs 引入：mkdtempSync 建临时目录、readdirSync 列迁移文件、readFileSync 读 SQL、rmSync 递归清理
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
// tmpdir：系统临时目录的根（用于给种子测试造隔离数据库）
import { tmpdir } from 'node:os'
// join：拼接路径（跨平台安全）
import { join } from 'node:path'
// DatabaseSync：Node 内置的同步 SQLite 驱动，用于直接操作数据库与内存库
import { DatabaseSync } from 'node:sqlite'
// 引入 node:test 的生命周期钩子与用例声明
import { after, before, describe, test } from 'node:test'
// fileURLToPath：把 import.meta.url 转成文件路径，从而定位 migrations 目录
import { fileURLToPath } from 'node:url'

// 从测试支撑模块导入工具（多行 import，逐个说明）
import {
  // createClient：创建带独立 Cookie 罐的客户端（运维对账与下单都用它）
  createClient,
  // login：封装登录并保存会话与 CSRF 令牌
  login,
  // nextIdempotencyKey：为下单生成唯一幂等键
  nextIdempotencyKey,
  // prepareEnv：准备隔离的临时数据目录并注入 DATABASE_FILE 等环境变量
  prepareEnv,
  // removeEnvDir：结束后删除临时目录
  removeEnvDir,
  // startServer：启动真实 HTTP 服务，验证看板/下单等接口行为
  startServer,
} from './support.ts'
// 以 type-only 方式引入 Client 类型用于变量标注
import type { Client } from './support.ts'

// 文件级说明（原文保留）：缺陷成因、修复方案与 7 个覆盖点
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
// 计算 migrations 目录的绝对路径（基于本文件的 import.meta.url 相对定位，避免依赖 cwd）
const migrationsDir = fileURLToPath(new URL('../migrations', import.meta.url))

// 辅助函数 migrationSql：按文件名读取迁移 SQL 文本（用于判断指令、或在临时库中重放）
function migrationSql(name: string): string {
  // 以 UTF-8 读入并与 migrations 目录拼接
  return readFileSync(join(migrationsDir, name), 'utf8')
}

// 「老库」只应用过的迁移清单（001~006）：用来模拟升级前的数据库状态
const LEGACY_MIGRATIONS = [
  // 001 初始化：基础表结构
  '001_init.sql',
  // 002 索引
  '002_indexes.sql',
  // 003 审计表
  '003_audit.sql',
  // 004 多酒店改造（hotel_id 等）
  '004_multi_hotel.sql',
  // 005 门店范围内唯一约束
  '005_hotel_scoped_unique.sql',
  // 006 幂等键加门店作用域
  '006_idempotency_hotel.sql',
]
// 007：新增 checked_in_date 列（当时用 UTC 切片回填，是缺陷来源）
const CHECKED_IN_DATE_MIGRATION = '007_checked_in_date.sql'
// 008：按门店时区重算的实际入住日修正迁移（声明 data-fix 指令）
const DATA_FIX_MIGRATION = '008_checked_in_date_timezone.sql'
// 009：限流计数持久化表，升级一路跑到最新时同样会执行
const RATE_LIMIT_MIGRATION = '009_rate_limits.sql'
// 统一的迁移应用时间戳：固定值让断言可重复，不随运行时刻变化
const STAMP = '2025-12-01T00:00:00.000Z'

/** 纽约门店：当地 12-10 22:30 办入住 → UTC 已是 12-11 03:30。 */
// 纽约门店 id：当地 12-10 22:30 办入住 -> UTC 已是 12-11 03:30，正好跨日
const HOTEL_ID = 'hotel-ny'
// 该门店的房型 id
const ROOM_TYPE_ID = 'ny-king'
/** 房间 1：计划 [12-10, 12-12)，当天办入住（实际入住日就是计划入住日）。 */
// 房间 201：计划 [12-10, 12-12)，当天办入住（实际入住日就是计划入住日）
const ROOM_PLANNED = 'ny-201'
/** 房间 2：计划 [12-12, 12-14)，提前入住 —— 12-10 就住进来了（缺陷的关键形态）。 */
// 房间 202：计划 [12-12, 12-14)，但 12-10 就提前住进来（缺陷的关键形态）
const ROOM_EARLY = 'ny-202'
/**
 * 取纽约门店「今天」的日期（YYYY-MM-DD）。
 * 原用例把场景写死在 2026-12-10/11；一旦系统日期晚于后续对照日期，
 * 逾期未退会按 today+1 继续占用，导致「12-15 可售」的对照断言过期。
 * 改为以门店时区的今天为基准动态构造，场景语义（当地 22:30 入住 → UTC 次日 03:30）保持不变。
 */
function todayInNewYork(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())
  const year = parts.find((part) => part.type === 'year')?.value
  const month = parts.find((part) => part.type === 'month')?.value
  const day = parts.find((part) => part.type === 'day')?.value
  if (!year || !month || !day) {
    throw new Error('无法计算纽约门店今天')
  }
  return `${year}-${month}-${day}`
}

/** 日历日加减（UTC 零点锚定，避免本地时区/夏令时漂移）。 */
function addTestDays(date: string, days: number): string {
  const midnight = Date.parse(`${date}T00:00:00Z`)
  return new Date(midnight + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

// 基准日 D：纽约门店的今天（断言中的 12-10 / 12-11 示例均以它为基准动态换算）
const LOCAL_CHECK_IN_DATE = todayInNewYork()
// 按 UTC 切片得到的次日日期（旧口径产物，也是检查入住时间戳的 UTC 日期）
const UTC_CHECK_IN_DATE = addTestDays(LOCAL_CHECK_IN_DATE, 1)
// 入住时刻：UTC 次日 03:30（纽约当地仍是 D 日 22:30 左右，正好跨日）
const CHECKED_IN_AT = `${UTC_CHECK_IN_DATE}T03:30:00.000Z`

// 统一错误响应体形状
interface ErrorBody {
  // code：错误码（如 INVENTORY_CONFLICT）
  code: string
  // message：提示文案
  message: string
}

// 房态看板的单条房间状态
interface RoomStatusItem {
  // roomId：房间 id
  roomId: string
  // status：该日期下房间状态（occupied / available）
  status: string
}

// 预订响应体形状（只用 id 与 status）
interface Reservation {
  // id：预订主键
  id: string
  // status：预订状态
  status: string
}

// 直接查库时的预订行形状（用于断言迁移写入的值）
interface ReservationRow {
  // id：预订主键
  id: string
  // checkin_date：计划入住日
  checkin_date: string
  // checked_in_at：实际入住时间戳（UTC）
  checked_in_at: string | null
  // checked_in_date：实际入住日（本次迁移要修正的字段）
  checked_in_date: string | null
}

// 主测试组：迁移 008 的换算、指令解析、老库升级、纠错、幂等与脏数据处理
describe('迁移 008：按门店时区回填实际入住日', () => {
  // dir：prepareEnv 生成的隔离环境目录
  let dir = ''
  // close：HTTP 服务关闭函数（可空，因为 before 中途失败时可能还没启动服务）
  let close: (() => Promise<void>) | undefined
  // ops：运维客户端（唯一可跨店查看看板与下单的角色）
  let ops: Client
  // 原文注释（保留）：executed 记录老库升级时执行器依次跑了哪些迁移，用于断言只跑了 007 与 008
  /** 老库升级时执行器依次跑了哪些迁移。 */
  // executed：老库升级时执行器实际依次跑了哪些迁移（用于断言只跑了 007 与 008）
  let executed: string[] = []
  // legacyRows：老库中真实存在的预订条数，用于断言迁移不丢记录
  let legacyRows = 0

  // before：先手工造一个「只应用过 001~006」的老库（含跨日入住数据），再用真实执行器升级
  before(async () => {
    // 创建隔离临时目录并注入 DATABASE_FILE 等环境变量
    dir = prepareEnv()
    // 取出数据库文件路径：后续手工建库也写同一个文件，从而实现「先老库后升级」
    const databaseFile = process.env.DATABASE_FILE
    // 断言路径存在，否则后续直接操作文件会失败且报错难懂
    assert.ok(databaseFile, '测试库路径未设置')

    // 1) 造一个「只应用过 001~006」的老库：一家纽约门店 + 两条已入住记录（其中一条提前入住）
    // 用同步 SQLite 打开该文件并开启外键约束（与生产一致）
    const legacy = new DatabaseSync(databaseFile, { enableForeignKeyConstraints: true })
    // try/finally 保证手工建库结束后关闭连接，避免文件锁影响后续迁移
    try {
      // 手工创建迁移记录表（执行器据此判断哪些迁移已应用）
      legacy.exec(`
        CREATE TABLE IF NOT EXISTS _migrations (
          name TEXT PRIMARY KEY,
          applied_at TEXT NOT NULL
        );
      `)
      // 依次重放 001~006 的 SQL 并写入迁移记录，构造出「只升级到 006」的老库
      for (const name of LEGACY_MIGRATIONS) {
        // 执行该迁移文件里的 SQL
        legacy.exec(migrationSql(name))
        // 记录该迁移已应用（时间用固定 STAMP，便于断言稳定）
        legacy.prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)').run(name, STAMP)
      }

      // 插入一家纽约门店：时区 America/New_York 是本次缺陷复现的关键
      legacy
        // 预编译 INSERT
        .prepare(
          // SQL：hotels 的必填列 + 固定时间戳
          `INSERT INTO hotels (id, name, address, time_zone, currency, enabled, created_at, updated_at)
           VALUES (?, '纽约门店', '350 5th Ave', 'America/New_York', 'USD', 1, ?, ?)`,
        )
        // 执行插入并绑定门店 id 与两个时间戳
        .run(HOTEL_ID, STAMP, STAMP)

      // 插入该门店的一个房型
      legacy
        // 预编译 INSERT
        .prepare(
          // SQL 列出 004 之后的列集合（含 hotel_id）
          `INSERT INTO room_types (
             id, hotel_id, name, description, bed_type, capacity, amenities, image_urls,
             nightly_rate_cents, currency, enabled, created_at, updated_at
           ) VALUES (?, ?, '纽约大床房', '', '1 张 1.8 米大床', 2, '[]', '[]',
                     50_000, 'USD', 1, ?, ?)`,
        )
        // 执行并绑定房型 id、门店 id 与时间戳
        .run(ROOM_TYPE_ID, HOTEL_ID, STAMP, STAMP)

      // 预编译「插入房间」语句，供下面两间房复用
      const insertRoom = legacy.prepare(
        // SQL：房间固定在第 2 层、启用、非维修、清洁状态 clean
        `INSERT INTO rooms (
           id, hotel_id, room_number, room_type_id, floor, enabled, maintenance,
           cleaning_status, created_at, updated_at
         ) VALUES (?, ?, ?, ?, '2', 1, 0, 'clean', ?, ?)`,
      )
      // 插入房间 201（当天入住的客人分配到的房）
      insertRoom.run(ROOM_PLANNED, HOTEL_ID, '201', ROOM_TYPE_ID, STAMP, STAMP)
      // 插入房间 202（提前入住客人分配到的房）
      insertRoom.run(ROOM_EARLY, HOTEL_ID, '202', ROOM_TYPE_ID, STAMP, STAMP)

      // 预编译「插入预订」语句，供三条预订复用（避免重复写长 SQL）
      const insertReservation = legacy.prepare(
        // SQL：字段顺序为 id、酒店、房型、房间、入住/离店、人数、联系人、电话、状态、入住时间/人、退房时间/人、时间戳
        `INSERT INTO reservations (
           id, hotel_id, room_type_id, room_id, checkin_date, checkout_date, guest_count,
           contact_name, contact_phone, status, checked_in_at, checked_in_by,
           checked_out_at, checked_out_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, '2120000000', ?, ?, 'legacy-staff',
                   NULL, NULL, ?, ?)`,
      )
      // 第 1 条：当天到店当天入住，计划区间 [12-10, 12-12)
      // 当天到店、当天入住：计划 [12-10, 12-12)
      // 执行插入
      insertReservation.run(
        // 预订 id（后续按 id 断言各字段）
        'legacy-checked-in',
        // 门店
        HOTEL_ID,
        // 房型
        ROOM_TYPE_ID,
        // 房间：201（已分房）
        ROOM_PLANNED,
        // 计划入住日 12-10（等于纽约当地的实际入住日）
        LOCAL_CHECK_IN_DATE,
        // 计划离店日 12-12
        addTestDays(LOCAL_CHECK_IN_DATE, 2),
        // 联系人
        '当天入住老客',
        // 状态：已入住
        'checked_in',
        // 入住时间戳（UTC 12-11 03:30，纽约当地 12-10 22:30）
        CHECKED_IN_AT,
        // 入住操作人（固定字符串，便于识别是老库数据）
        STAMP,
        // created_at
        STAMP,
      )
      // 第 2 条：提前入住 —— 计划 12-12 到店，但 12-10 当地晚上就办完入住（UTC 口径会漏掉 12-10）
      // 提前入住：计划 12-12 到店，12-10 当地晚上就办完入住 —— UTC 口径会把 12-10 漏掉
      // 执行插入
      insertReservation.run(
        // 预订 id
        'legacy-early-check-in',
        // 门店
        HOTEL_ID,
        // 房型
        ROOM_TYPE_ID,
        // 房间：202
        ROOM_EARLY,
        // 计划入住日 12-12（与实际入住日 12-10 相差两天，正是缺陷形态）
        addTestDays(LOCAL_CHECK_IN_DATE, 2),
        // 计划离店日 12-14
        addTestDays(LOCAL_CHECK_IN_DATE, 4),
        // 联系人
        '提前入住老客',
        // 状态：已入住
        'checked_in',
        // 与第 1 条相同的入住时间戳（同一批老数据）
        CHECKED_IN_AT,
        // 入住操作人
        STAMP,
        // created_at
        STAMP,
      )
      // 第 3 条：待入住（没有 checked_in_at），回填时必须保持 NULL
      // 待入住：没有 checked_in_at，必须保持 NULL
      // 执行插入
      insertReservation.run(
        // 预订 id
        'legacy-reserved',
        // 门店
        HOTEL_ID,
        // 房型
        ROOM_TYPE_ID,
        // 房间：NULL（未分房）
        null,
        // 入住日 12-20
        addTestDays(LOCAL_CHECK_IN_DATE, 10),
        // 离店日 12-21
        addTestDays(LOCAL_CHECK_IN_DATE, 11),
        // 联系人
        '待入住老客',
        // 状态：待入住
        'reserved',
        // checked_in_at 为 NULL：这条记录不该被写入实际入住日
        null,
        // created_at
        STAMP,
        STAMP,
      )
      // 记录老库的预订总条数（3 条），后续断言迁移不丢记录
      legacyRows = 3
    } finally {
      // 关闭手工连接（finally 保证一定执行）
      legacy.close()
    }

    // 现在用真实执行器升级：007 建列，008 触发按门店时区的数据修正
    // 2) 跑迁移：007 建列、008 按门店时区回填
    // 并行导入迁移执行器、种子脚本与应用工厂（须在环境变量就绪后）
    const [{ runMigrations }, { seedDemoData }, { createApp }] = await Promise.all([
      // runMigrations：迁移执行器（返回值是本次实际执行的迁移文件列表）
      import('../src/db/migrate.ts'),
      // seedDemoData：只为拿到一个可登录的 ops_admin
      import('../src/db/seed.ts'),
      // createApp：起服务以验证看板与下单行为
      import('../src/app.ts'),
    ])
    // 执行迁移，并记录本次实际执行了哪些迁移文件
    executed = runMigrations()
    // 迁移是同步重活，让出一次事件循环，避免 Windows 下 node --test stdout 消息错乱
    await yieldToLoop()
    // 种子数据只为了拿到一个可登录的 ops_admin（演示预订因已有预订而跳过）
    // 灌入种子数据（演示预订会因已存在预订而被跳过，不影响老库数据）
    seedDemoData()
    // 种子里的 scrypt 哈希同样是同步重活，写入后再次让出事件循环
    await yieldToLoop()
    // 启动真实 HTTP 服务
    const server = await startServer(createApp())
    // 记录关闭函数
    close = server.close
    // 运维客户端
    ops = createClient(server.baseUrl)
    // 登录运维并断言成功（后续看板与下单都需要权限）
    assert.equal((await login(ops, 'ops', 'OpsAdmin@2026')).status, 200)
  })

  // after：释放服务、数据库连接与临时目录
  after(async () => {
    // 只有服务真的启动过才关闭（before 中途失败时 close 为 undefined）
    if (close !== undefined) {
      // 调用关闭函数
      await close()
    }
    // 动态导入数据库模块以取得 closeDb
    const { closeDb } = await import('../src/db/index.ts')
    // 关闭 SQLite 连接句柄
    closeDb()
    // 删除临时目录
    removeEnvDir(dir)
  })

  // 用例 1：Intl 换算本身——同一 UTC 时刻在不同时区属于不同日期；非法输入返回 null
  test('Intl 换算：同一 UTC 时刻在纽约是 12-10、在上海是 12-11', async () => {
    // 动态导入被测函数 localDateInTimeZone
    const { localDateInTimeZone } = await import('../src/db/data-fixes.ts')
    // 断言在纽约时区下该时刻属于 12-10（当地 22:30）
    assert.equal(localDateInTimeZone(CHECKED_IN_AT, 'America/New_York'), LOCAL_CHECK_IN_DATE)
    // 断言在上海时区下同一时刻属于 12-11（当地 11:30），证明换算按时区生效
    assert.equal(localDateInTimeZone(CHECKED_IN_AT, 'Asia/Shanghai'), UTC_CHECK_IN_DATE)
    // UTC 日期（旧口径 substr）与纽约当地日期正好差一天，这正是缺陷来源
    // 断言旧口径（substr 取 UTC 日期）得到 12-11，与纽约当地日期差一天 —— 这正是缺陷来源
    assert.equal(CHECKED_IN_AT.slice(0, 10), UTC_CHECK_IN_DATE)
    // 无法解析的时间戳返回 null，由调用方决定跳过
    // 断言无法解析的时间戳返回 null：由调用方决定跳过，避免写入脏值
    assert.equal(localDateInTimeZone('not-a-timestamp', 'America/New_York'), null)
    // 断言未知时区同样返回 null：非法时区不能让整个回填崩溃
    assert.equal(localDateInTimeZone(CHECKED_IN_AT, 'Not/AZone'), null)
  })

  // 用例 2：迁移文件里的指令解析——008 声明 data-fix 且不需关外键；007 已移除 data-fix 但仍需表重建关外键
  test('008 声明 data-fix 指令且不需要关闭外键，007 不再声明', async () => {
    // 动态导入执行器里的两个解析函数
    const { parseDataFixDirective, needsForeignKeysOff } = await import('../src/db/migrate.ts')
    // 断言 008 声明了正确的 data-fix 名称：名称与 data-fixes.ts 的注册表必须一致
    assert.equal(parseDataFixDirective(migrationSql(DATA_FIX_MIGRATION)), 'checked-in-date-timezone')
    // 断言 008 不需要关闭外键（没有重建表，只是数据 UPDATE）
    assert.equal(needsForeignKeysOff(migrationSql(DATA_FIX_MIGRATION)), false, '没有表重建')
    // 断言 007 不再声明 data-fix：职责已移交 008，避免重复回填
    assert.equal(parseDataFixDirective(migrationSql(CHECKED_IN_DATE_MIGRATION)), undefined)
    // 007 仍然保留表重建指令（加列 + 拷贝 + 改名）
    // 断言 007 仍需要关闭外键：它做的是「加列 + 拷贝 + 改名」的表重建
    assert.equal(needsForeignKeysOff(migrationSql(CHECKED_IN_DATE_MIGRATION)), true)
  })

  // 用例 3（核心）：老库升级后按门店时区回填，12-10 当晚仍被占用，12-11 下单 409，看板显示 occupied
  test('老库升级：按门店时区回填 → 12-10 当晚仍占用，12-11 下单 409，看板 occupied', async () => {
    // 断言只执行了 007 与 008：001~006 已在记录里，不应被重复执行
    assert.deepEqual(executed, [CHECKED_IN_DATE_MIGRATION, DATA_FIX_MIGRATION, RATE_LIMIT_MIGRATION])

    // 动态导入数据库模块，直接读迁移写入后的值
    const { getDb } = await import('../src/db/index.ts')
    // 取同步连接
    const db = getDb()
    // 查询该门店的全部预订的关键字段
    const rows = db
      // 预编译 SELECT
      .prepare(
        // SQL：按 id 排序保证结果顺序稳定
        `SELECT id, checkin_date, checked_in_at, checked_in_date
           FROM reservations WHERE hotel_id = ? ORDER BY id`,
      // 执行并绑定门店 id
      )
      .all(HOTEL_ID) as unknown as ReservationRow[]
    // 断言记录条数与老库一致：迁移不能丢数据
    assert.equal(rows.length, legacyRows, '迁移不应丢记录')
    // 建 id -> 行 的映射，便于按预订 id 精确定位
    const byId = new Map(rows.map((row) => [row.id, row]))

    // 校验「当天入住」那条的实际入住日
    assert.equal(
      // 取出该行的 checked_in_date
      byId.get('legacy-checked-in')?.checked_in_date,
      // 期望值：纽约当地日期 12-10
      LOCAL_CHECK_IN_DATE,
      // 断言消息解释：UTC 03:30 在纽约仍是前一天
      'UTC 03:30 在纽约仍是前一天：实际入住日必须是 12-10',
    )
    // 校验「提前入住」那条的实际入住日
    assert.equal(
      // 取出该行的 checked_in_date
      byId.get('legacy-early-check-in')?.checked_in_date,
      // 期望值同样是 12-10（当地办入住那天）
      LOCAL_CHECK_IN_DATE,
      // 断言消息指出 UTC 口径会写成 12-11（即被修正的差异）
      '提前入住同样按门店时区落在 12-10（UTC 口径会写成 12-11）',
    )
    // 断言未入住的记录保持 NULL：没有 checked_in_at 就不该有实际入住日
    assert.equal(byId.get('legacy-reserved')?.checked_in_date, null, '没入住就没有实际入住日')

    // 12-10 那晚：两条在住记录分别占住 201 / 202
    // 读取 12-10 当天的房态看板（运维视角）
    const board = await ops.request<{ items: RoomStatusItem[] }>('GET', '/admin/room-status', {
      // 查询串：指定日期、门店与分页
      query: `date=${LOCAL_CHECK_IN_DATE}&hotelId=${HOTEL_ID}&pageSize=100`,
    })
    // 断言看板请求成功；失败消息带响应体
    assert.equal(board.status, 200, JSON.stringify(board.body))
    // 建 roomId -> status 映射
    const statusOn1210 = new Map(board.body.items.map((item) => [item.roomId, item.status]))
    // 断言 201 房在 12-10 显示占用
    assert.equal(statusOn1210.get(ROOM_PLANNED), 'occupied', '当天入住的房间 12-10 显示入住中')
    // 断言 202 房在 12-10 也显示占用
    assert.equal(
      // 取出 202 房的状态
      statusOn1210.get(ROOM_EARLY),
      // 期望值 occupied
      'occupied',
      // 断言消息指出 UTC 回填会把它算成 12-11 才住进来（即缺陷表现）
      '提前入住的房间 12-10 也必须显示入住中（UTC 回填会把它算成 12-11 才住进来）',
    )

    // 12-11 的订单：201 的计划区间覆盖该晚，202 的实际窗口也覆盖 → 房型无房
    // 用 12-11 的新订单验证库存已被占满：201 的计划区间 + 202 的实际窗口都覆盖该晚
    const blocked = await ops.request<Partial<ErrorBody>>('POST', '/admin/reservations', {
      // 请求体
      body: {
        // 门店
        hotelId: HOTEL_ID,
        // 房型
        roomTypeId: ROOM_TYPE_ID,
        // 入住日 12-11
        checkinDate: UTC_CHECK_IN_DATE,
        // 离店日 12-12
        checkoutDate: addTestDays(LOCAL_CHECK_IN_DATE, 2),
        // 1 位住客
        guestCount: 1,
        // 联系人
        contactName: '次日到店',
        // 电话
        contactPhone: '2120000001',
      },
      // 幂等键
      idempotencyKey: nextIdempotencyKey('tz-1211'),
    })
    // 断言 409：两间房都被占用，无法再卖
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body))
    // 断言错误码 INVENTORY_CONFLICT
    assert.equal(blocked.body.code, 'INVENTORY_CONFLICT')

    // 缺陷核心：12-10 那一晚两间房都住着人，不能被放出来重卖
    // 缺陷核心回归：12-10 那一晚两间房都住着人，不能被放出来重卖
    const released = await ops.request<Partial<ErrorBody>>('POST', '/admin/reservations', {
      // 请求体
      body: {
        // 门店
        hotelId: HOTEL_ID,
        // 房型
        roomTypeId: ROOM_TYPE_ID,
        // 入住日 12-10（被旧口径错误释放的那一晚）
        checkinDate: LOCAL_CHECK_IN_DATE,
        // 离店日 12-11
        checkoutDate: UTC_CHECK_IN_DATE,
        // 1 位住客
        guestCount: 1,
        // 联系人
        contactName: '当晚到店',
        // 电话
        contactPhone: '2120000002',
      },
      // 幂等键
      idempotencyKey: nextIdempotencyKey('tz-1210'),
    })
    // 断言 409：12-10 当晚不能重卖（按 UTC 回填就会出现「放出来重卖」的超卖缺陷）
    assert.equal(released.status, 409, `12-10 当晚不能重卖：${JSON.stringify(released.body)}`)
    // 断言错误码 INVENTORY_CONFLICT
    assert.equal(released.body.code, 'INVENTORY_CONFLICT')

    // 对照：两条占用都不覆盖 12-12 之后，库存恢复
    // 对照组：12-12 之后两条占用都不覆盖该晚，库存应恢复可售
    const bookable = await ops.request<Reservation>('POST', '/admin/reservations', {
      // 请求体
      body: {
        // 门店
        hotelId: HOTEL_ID,
        // 房型
        roomTypeId: ROOM_TYPE_ID,
        // 入住日 12-15
        checkinDate: addTestDays(LOCAL_CHECK_IN_DATE, 5),
        // 离店日 12-16
        checkoutDate: addTestDays(LOCAL_CHECK_IN_DATE, 6),
        // 1 位住客
        guestCount: 1,
        // 联系人
        contactName: '后续到店',
        // 电话
        contactPhone: '2120000003',
      },
      // 幂等键
      idempotencyKey: nextIdempotencyKey('tz-1215'),
    })
    // 断言 201：库存已恢复，可以正常下单（证明 409 不是「一律拒绝」）
    assert.equal(bookable.status, 201, JSON.stringify(bookable.body))
    // 断言状态为 reserved
    assert.equal(bookable.body.status, 'reserved')

    // 再读 12-15 的房态看板，确认房间显示可用
    const laterBoard = await ops.request<{ items: RoomStatusItem[] }>('GET', '/admin/room-status', {
      // 查询串：日期 12-15 + 门店 + 分页
      query: `date=${addTestDays(LOCAL_CHECK_IN_DATE, 5)}&hotelId=${HOTEL_ID}&pageSize=100`,
    })
    // 逐个房间检查状态
    for (const item of laterBoard.body.items) {
      // 断言该日期下所有房间都是 available（12-15 无占用）
      assert.equal(item.status, 'available', `${item.roomId} 在 12-15 应可用`)
    }
  })

  // 用例 4：已应用过 007 且值被按 UTC 写错的库，重跑 008 必须纠正为门店当地日期
  test('已被 007 按 UTC 写错的库：重跑 008 会把 12-11 纠正成 12-10', async () => {
    // 动态导入迁移执行器与数据库模块
    const [{ runMigrations }, { getDb }] = await Promise.all([
      // runMigrations：重跑以触发 008 的修正
      import('../src/db/migrate.ts'),
      // getDb：直接读库断言结果
      import('../src/db/index.ts'),
    ])
    // 取连接
    const db = getDb()

    // 模拟「007 已应用、值被写成 UTC 日期」的老库：008 的记录被撤掉，值改成 12-11
    // 模拟「007 已应用、值被写成 UTC 日期」：把所有已入住记录改成 12-11（错误的 UTC 值）
    db.prepare(`UPDATE reservations SET checked_in_date = ? WHERE hotel_id = ? AND id <> ?`).run(
      // 期望写入的错误值（UTC 口径）
      UTC_CHECK_IN_DATE,
      // 门店铺
      HOTEL_ID,
      // 排除待入住那条（它本来就没有实际入住日）
      'legacy-reserved',
    )
    // 删掉 008 的迁移记录，让执行器认为它还没跑过
    db.prepare('DELETE FROM _migrations WHERE name = ?').run(DATA_FIX_MIGRATION)

    // 007 已在记录里，不会再跑；只有 008 会执行并重算
    // 断言本次只执行了 008：007 已在记录里不会被重跑，008 会重算并纠正
    assert.deepEqual(runMigrations(), [DATA_FIX_MIGRATION])

    // 读回所有预订的 checked_in_date
    const rows = db
      .prepare(`SELECT id, checked_in_date FROM reservations WHERE hotel_id = ? ORDER BY id`)
      // 执行查询并断言为行数组
      .all(HOTEL_ID) as unknown as Array<{ id: string; checked_in_date: string | null }>
    // 建 id -> checked_in_date 映射
    const byId = new Map(rows.map((row) => [row.id, row.checked_in_date]))
    // 断言「当天入住」被纠正为 12-10
    assert.equal(byId.get('legacy-checked-in'), LOCAL_CHECK_IN_DATE)
    // 断言「提前入住」同样被纠正为 12-10
    assert.equal(byId.get('legacy-early-check-in'), LOCAL_CHECK_IN_DATE)
    // 断言没有 checked_in_at 的行仍为 NULL：修正逻辑不能凭空空写值
    assert.equal(byId.get('legacy-reserved'), null, '没有 checked_in_at 的行不该被写成任何值')
  })

  // 用例 5：幂等——008 已应用后再跑一次，执行器返回空数组且数据完全不变
  test('幂等：再跑一次 runMigrations 返回空，数据不变', async () => {
    // 动态导入迁移执行器与数据库模块
    const [{ runMigrations }, { getDb }] = await Promise.all([
      // runMigrations
      import('../src/db/migrate.ts'),
      // getDb
      import('../src/db/index.ts'),
    ])
    // 取连接
    const db = getDb()
    // 快照函数：读取三条预订的入住时间与实际入住日，用于前后对比
    const snapshot = () =>
      // 预编译 SELECT
      db
        // SQL：取 id、checked_in_at、checked_in_date
        .prepare(
          // 限定门店并按 id 排序
          `SELECT id, checked_in_at, checked_in_date FROM reservations
            WHERE hotel_id = ? ORDER BY id`,
        )
        // 执行并断言为数组类型
        .all(HOTEL_ID) as unknown as unknown[]
    // 记录重跑前的快照
    const beforeRerun = snapshot()

    // 断言重跑返回空数组：没有新迁移被执行（幂等的基础）
    assert.deepEqual(runMigrations(), [])
    // 断言数据完全一致：重复执行不得改写已正确的值
    assert.deepEqual(snapshot(), beforeRerun, '重复执行不应改写已正确的值')
  })

  // 用例 6：未知 data-fix 名称必须抛错并指出迁移文件名，不能静默跳过（否则脏数据会悄悄留着）
  test('未知 data-fix 名称：抛错并指出迁移文件名', async () => {
    // 动态导入 hasDataFix（注册表查询）与 runDataFix（执行入口）
    const { hasDataFix, runDataFix } = await import('../src/db/data-fixes.ts')
    // 断言已注册的修正名称可被识别
    assert.equal(hasDataFix('checked-in-date-timezone'), true)
    // 断言未注册的名称返回 false
    assert.equal(hasDataFix('no-such-fix'), false)

    // 建一个内存库（不落盘，速度快且隔离）
    const db = new DatabaseSync(':memory:')
    // try/finally 保证关闭内存库
    try {
      // 建最小表结构，使 runDataFix 能连上库（但名称仍是未注册的）
      db.exec('CREATE TABLE reservations (id TEXT PRIMARY KEY, checked_in_at TEXT, checked_in_date TEXT)')
      // 断言调用抛出异常（而不是静默返回）
      assert.throws(
        // 用未知修正名与迁移文件名调用
        () => runDataFix(db, 'no-such-fix', '099_unknown.sql'),
        // 错误消息需同时包含迁移文件名与修正名，便于开发者定位
        /099_unknown\.sql.*no-such-fix/,
        // 断言消息说明：未注册的名字必须报错，不能静默跳过
        '未注册的名字必须报错，不能静默跳过',
      )
    } finally {
      // 关闭内存库
      db.close()
    }
  })

  // 用例 7：脏数据兜底——无 checked_in_at 跳过、时区非法/门店缺失回落全局时区、时间戳无法解析则保留原值
  test('无 checked_in_at / 时区非法 / 时间戳无法解析：跳过或回落全局时区，不写坏数据', async () => {
    // 动态导入被测的 backfillCheckedInDates
    const { backfillCheckedInDates } = await import('../src/db/data-fixes.ts')
    // 动态导入配置，用于取部署时区验证回落行为
    const { config } = await import('../src/config.ts')
    // 建内存库，避免污染真实测试库
    const db = new DatabaseSync(':memory:')
    // try/finally 保证关闭
    try {
      // 建最小表结构：hotels（id + time_zone）与 reservations（含 checked_in_at/_date）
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
      // 预编译插入语句，供下面 6 条脏数据复用
      const insert = db.prepare(
        // SQL：四个字段，checked_in_date 初始可为 NULL 或已有值
        'INSERT INTO reservations (id, hotel_id, checked_in_at, checked_in_date) VALUES (?, ?, ?, ?)',
      )
      // 没有 checked_in_at：不参与修正
      // 场景 A：checked_in_at 为 NULL -> 不参与修正，结果应为 NULL
      insert.run('no-timestamp', 'hotel-bad-zone', null, null)
      // 长度不足 10：脏数据，SQL 层就过滤掉
      // 场景 B：时间戳长度不足 10（脏数据）-> 由 SQL 层过滤，不参与修正
      insert.run('too-short', 'hotel-bad-zone', '2026-12-1', null)
      // 门店时区非法：回落部署时区（测试环境 Asia/Shanghai）→ 12-11
      // 场景 C：门店时区非法（Not/AZone）-> 回落部署时区，仍能换算成功
      insert.run('bad-zone', 'hotel-bad-zone', CHECKED_IN_AT, null)
      // 门店行缺失（LEFT JOIN 得到 NULL time_zone）：同样回落部署时区
      // 场景 D：门店行缺失（LEFT JOIN 得到 NULL time_zone）-> 同样回落部署时区
      insert.run('missing-hotel', 'hotel-ghost', CHECKED_IN_AT, null)
      // 时间戳无法解析：跳过，保留原值，绝不写坏
      // 场景 E：时间戳无法解析 -> 跳过并保留原值，绝不写坏数据
      insert.run('bad-timestamp', 'hotel-bad-zone', 'not-a-timestamp', '2026-01-01')
      // 已有错误值（旧口径写成的 12-10）：与换算结果不同则纠正，说明不是「只补 NULL」
      // 场景 F：已有值与换算结果不同 -> 应被纠正（说明不是「只补 NULL」）
      insert.run('stale-value', 'hotel-bad-zone', CHECKED_IN_AT, LOCAL_CHECK_IN_DATE)

      // 执行回填，返回被 UPDATE 的行数
      const updated = backfillCheckedInDates(db)

      // 读取辅助函数：按 id 取 checked_in_date
      const read = (id: string) =>
        // 查询该行的 checked_in_date
        (
          // SELECT 语句
          db.prepare('SELECT checked_in_date FROM reservations WHERE id = ?').get(id) as {
            // get() 取单行并断言形状
            checked_in_date: string | null
          }
        ).checked_in_date
      // 断言部署时区为 Asia/Shanghai：这是「回落」的期望结果
      assert.equal(config.hotelTimeZone, 'Asia/Shanghai', '测试环境部署时区用于验证回落')
      // 场景 A：无时间戳 -> 保持 NULL
      assert.equal(read('no-timestamp'), null)
      // 场景 B：长度不足的脏值不参与修正 -> 保持 NULL
      assert.equal(read('too-short'), null, '长度不足的脏值不参与修正')
      // 场景 C：时区非法时回落全局时区，换算结果 12-11（上海时区）
      assert.equal(read('bad-zone'), UTC_CHECK_IN_DATE, '时区非法时回落全局时区，仍然换算成功')
      // 场景 D：门店缺失时同样回落全局时区
      assert.equal(read('missing-hotel'), UTC_CHECK_IN_DATE, '门店缺失时同样回落全局时区')
      // 场景 E：无法解析的时间戳必须跳过，保留原值 2026-01-01
      assert.equal(read('bad-timestamp'), '2026-01-01', '无法解析的时间戳要跳过，不能写坏数据')
      // 场景 F：已有错误值被纠正为正确值，证明修正不止补 NULL
      assert.equal(read('stale-value'), UTC_CHECK_IN_DATE, '已有值与换算结果不同则被纠正（不止补 NULL）')
      // 断言只有 C/D/F 三行进入 UPDATE：其余行都被正确跳过
      assert.equal(updated, 3, '只有 bad-zone / missing-hotel / stale-value 三行进入 UPDATE')

      // 再跑一次：全部已一致，更新行数为 0（迁移可重复执行的基础）
      // 再跑一次：所有值已一致，更新行数为 0（这是迁移可重复执行的基础）
      assert.equal(backfillCheckedInDates(db), 0)
    } finally {
      // 关闭内存库
      db.close()
    }
  })
})

// 第二个 describe 的文件级说明（原文保留）：种子数据里同样的 UTC 切片缺陷与测试策略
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
// 记录本次运行创建的临时目录，便于在 after 中统一清理
const seedTempDirs: string[] = []

// 辅助函数说明（原文保留）：为什么要让出事件循环（Windows 上 stdout 消息偶发错乱）
/**
 * 让出一次事件循环。
 * 迁移建库与种子写入都是同步重活（SQLite、scrypt 都是同步 API），连着几百毫秒占住
 * 事件循环时，`node --test` 子进程的 stdout 消息在 Windows 上会偶发错乱
 * （`Unable to deserialize cloned data`）。每个重活之间让出一次即可稳定。
 */
// 辅助函数 yieldToLoop：用一个 setTimeout(0) 让出一次事件循环
function yieldToLoop(): Promise<void> {
  // 返回 Promise，使调用方可以 await
  return new Promise((resolve) => setTimeout(resolve, 0))
}

// 种子夹具：一个已迁移完成的临时库 + 可重复调用的 seed 函数
interface SeedFixture {
  // db：同步 SQLite 连接
  db: DatabaseSync
  // applySeed：跑一遍种子（第二次调用用于验证幂等）
  /** 跑一遍种子（第二次调用用来验证幂等）。 */
  applySeed: () => void
}

// 辅助函数说明（原文保留）：新建「已迁移完成、还没有业务数据」的临时库
/** 新建「已迁移完成、还没有业务数据」的临时库。 */
// 辅助函数 freshMigratedDatabase：建临时库并按顺序应用全部迁移 SQL，返回夹具
async function freshMigratedDatabase(): Promise<SeedFixture> {
  // 动态导入迁移工具的 applyMigrationSql / needsForeignKeysOff 与种子的 seedInto
  const [{ applyMigrationSql, needsForeignKeysOff }, { seedInto }] = await Promise.all([
    // applyMigrationSql：把单个迁移 SQL 应用到给定连接（与执行器同口径）
    import('../src/db/migrate.ts'),
    // seedInto：把种子数据写进给定连接（与 seedDemoData 同一份代码）
    import('../src/db/seed.ts'),
  ])
  // 建唯一临时目录（前缀 hotel-api-seed-），避免与其它测试冲突
  const dir = mkdtempSync(join(tmpdir(), 'hotel-api-seed-'))
  // 记录该目录，供 after 统一删除
  seedTempDirs.push(dir)
  // 在临时目录里新建数据库文件并开启外键约束
  const db = new DatabaseSync(join(dir, 'hotel-seed.sqlite'), {
    // 选项：开启外键，与真实运行一致
    enableForeignKeyConstraints: true,
  })
  // 列出 migrations 目录下所有 .sql 文件
  const files = readdirSync(migrationsDir)
    // 只保留 .sql（过滤目录/其它文件）
    .filter((name) => name.endsWith('.sql'))
    // 按文件名排序，保证迁移顺序（001 -> 008）
    .sort((left, right) => left.localeCompare(right))
  // 逐个应用迁移
  for (const name of files) {
    // 读取该迁移的 SQL 文本
    const sql = migrationSql(name)
    // 007 这类表重建迁移必须关外键（与执行器的 -- migrate:no-transaction 同口径）
    // 007 这类表重建迁移必须关闭外键（与执行器的口径一致），否则 DROP/RENAME 会被外键约束阻断
    if (needsForeignKeysOff(sql)) {
      // 关闭外键检查
      db.exec('PRAGMA foreign_keys = OFF')
    }
    // try/finally 保证无论成功失败都恢复外键状态
    try {
      // 应用该迁移
      applyMigrationSql(db, sql)
    } finally {
      // 恢复外键检查
      db.exec('PRAGMA foreign_keys = ON')
    }
  }
  // 迁移是大批量同步写，让出一次事件循环避免测试运行器 stdout 错乱
  await yieldToLoop()
  // 返回夹具：db 连接 + 可重复调用的 seed 函数
  return { db, applySeed: () => void seedInto(db) }
}

// 种子预订行（带门店时区，便于直接按门店时区校验换算结果）
interface SeedReservationRow {
  // id：预订主键
  id: string
  // status：预订状态
  status: string
  // checked_in_at：入住时间戳（UTC）
  checked_in_at: string | null
  // checked_in_date：实际入住日（种子写入的值）
  checked_in_date: string | null
  // hotel_time_zone：该预订所属门店的时区（JOIN hotels 取得）
  hotel_time_zone: string
}

// 辅助函数 readSeedReservations：JOIN 门店表读出预订行（含门店时区）
function readSeedReservations(db: DatabaseSync): SeedReservationRow[] {
  // 预编译 SELECT
  return db
    // SQL：预订四列 + 门店时区
    .prepare(
      // 选取的列
      `SELECT r.id, r.status, r.checked_in_at, r.checked_in_date,
              h.time_zone AS hotel_time_zone
         FROM reservations r
         JOIN hotels h ON h.id = r.hotel_id
        ORDER BY r.id`,
    )
    .all() as unknown as SeedReservationRow[]
}

// 种子数据测试组：验证 seed.ts 也按门店时区换算 checked_in_date
describe('种子数据：checked_in_date 按门店时区换算', () => {
  // after：删除本组创建的所有临时目录（递归强制删除）
  after(() => {
    // 逐个清理
    for (const dir of seedTempDirs) {
      // rmSync 递归删除，force 让不存在时不报错
      rmSync(dir, { recursive: true, force: true })
    }
  })

  // 用例 8：种子写出的实际入住日必须等于「checked_in_at 按门店时区换算」的结果（演示门店均在 Asia/Shanghai）
  test('执行 seed 后：实际入住日等于按门店时区换算 checked_in_at 的结果（Asia/Shanghai）', async () => {
    // 动态导入被测的换算函数，作为期望值的计算依据（避免把期望值写死）
    const { localDateInTimeZone } = await import('../src/db/data-fixes.ts')
    // 建全新临时库夹具
    const fixture = await freshMigratedDatabase()
    // try/finally 保证关闭连接
    try {
      // 执行种子写入
      fixture.applySeed()
      // 让出事件循环（scrypt/SQLite 是同步重活）
      await yieldToLoop()
      // 读出所有预订行
      const rows = readSeedReservations(fixture.db)
      // 只挑出「办过入住」的记录（checked_in_at 非空）
      const checkedIn = rows.filter((row) => row.checked_in_at !== null)
      // 断言恰好 2 条已入住演示预订（含已退房的那条）：种子内容变化时这里的断言会提醒更新
      assert.equal(checkedIn.length, 2, 'seed 应种出 2 条已入住（含已退房）的演示预订')
      // 逐条校验换算关系
      for (const row of checkedIn) {
        // 断言演示门店时区为 Asia/Shanghai（本用例的前提）
        assert.equal(row.hotel_time_zone, 'Asia/Shanghai', '演示门店都在 Asia/Shanghai')
        // 比较种子写入值与按门店时区换算的结果
        assert.equal(
          // 实际写入的 checked_in_date
          row.checked_in_date,
          // 期望：checked_in_at 按门店时区换算（用非空断言取时间戳）
          localDateInTimeZone(row.checked_in_at!, row.hotel_time_zone),
          // 断言消息指出这是「由 checked_in_at 按门店时区换算得到」
          `${row.id} 的实际入住日必须由 checked_in_at 按门店时区换算得到`,
        )
      }

      // 没办入住的记录不该凭空多出实际入住日
      // 再检查没办入住的记录：不该凭空多出实际入住日
      for (const row of rows.filter((item) => item.checked_in_at === null)) {
        // 断言 checked_in_date 为 null
        assert.equal(row.checked_in_date, null, `${row.id} 没有 checked_in_at，不该写入实际入住日`)
      }

      // 幂等：再种一次不该改写任何已写入的值
      // 记录重跑前的快照（验证种子幂等）
      const beforeRerun = readSeedReservations(fixture.db)
      // 再执行一次种子（第二次调用）
      fixture.applySeed()
      // 断言快照完全一致：重复执行种子必须无副作用
      assert.deepEqual(readSeedReservations(fixture.db), beforeRerun, '重复执行种子必须无副作用')
    } finally {
      // 关闭临时库连接
      fixture.db.close()
    }
  })

  // 用例 9：把演示门店改成跨时区（洛杉矶）后，种子必须写入门店当地日期，而不是 UTC 切片
  test('跨时区门店（另造）：写入的是门店当地日期，而不是 checked_in_at 的 UTC 切片', async () => {
    // 动态导入换算函数与 addDays（用于构造期望值）
    const [{ localDateInTimeZone }, { addDays }] = await Promise.all([
      // localDateInTimeZone：按门店时区换算
      import('../src/db/data-fixes.ts'),
      // addDays：对 UTC 切片做 -1 天得到期望值
      import('../src/lib/date.ts'),
    ])
    // 建全新临时库夹具
    const fixture = await freshMigratedDatabase()
    // try/finally 保证关闭连接
    try {
      // 迁移 004 已插入默认门店 hotel-main（Asia/Shanghai），改成洛杉矶：
      // 种子的 hotels 插入是 ON CONFLICT DO NOTHING，不会覆盖既有门店行 ——
      // 于是演示预订属于跨时区门店，06:30Z 在当地还是前一天 22:30，
      // 「按门店时区换算」与「切 UTC 字符串」必然差一天，新旧实现可区分。
      // 把默认门店的时区改成洛杉矶：种子插入 hotels 用的是 ON CONFLICT DO NOTHING，不会覆盖这行
      const updated = fixture.db
        // UPDATE 语句：只改时区
        .prepare(`UPDATE hotels SET time_zone = 'America/Los_Angeles' WHERE id = 'hotel-main'`)
        // 执行
        .run()
      // 断言确实改到了 1 行：证明迁移 004 已插入默认门店 hotel-main（前提成立）
      assert.equal(Number(updated.changes), 1, '迁移应已插入默认门店 hotel-main')

      // 执行种子写入（此时演示预订属于跨时区门店）
      fixture.applySeed()
      // 让出事件循环
      await yieldToLoop()

      // 读出所有预订行
      const rows = readSeedReservations(fixture.db)
      // 只挑出办过入住的记录
      const checkedIn = rows.filter((row) => row.checked_in_at !== null)
      // 断言仍是 2 条：换成跨时区门店不影响种子条数
      assert.equal(checkedIn.length, 2, '演示预订照常种出，只是门店换成了跨时区门店')
      // 逐条校验
      for (const row of checkedIn) {
        // 断言门店时区确实为洛杉矶
        assert.equal(row.hotel_time_zone, 'America/Los_Angeles')
        // 比较写入值与按门店时区换算的结果
        assert.equal(
          // 实际值
          row.checked_in_date,
          // 期望值：按洛杉矶时区换算
          localDateInTimeZone(row.checked_in_at!, row.hotel_time_zone),
          // 断言消息指出必须写门店当地日期而不是 UTC 切片
          `${row.id} 必须写入门店当地日期，而不是 checked_in_at 的 UTC 切片`,
        )
      }

      // 关键对照：在住记录 06:30Z 在洛杉矶还是前一天傍晚，
      // 旧实现（`substr(checked_in_at, 1, 10)`）会写成次日 —— 本断言能区分两种实现。
      // 取在住演示预订那一条，用于区分新旧实现
      const checkedInRow = rows.find((row) => row.id === 'reservation-checked-in')
      // 断言该行带 checked_in_at（否则下面无法比较）
      assert.ok(checkedInRow?.checked_in_at, '在住演示预订应带 checked_in_at')
      // 计算旧口径的结果：直接切 UTC 字符串前 10 位
      const utcDate = checkedInRow.checked_in_at.slice(0, 10)
      // 断言该时间戳确实落在 06:30Z（洛杉矶当地傍晚），这是会跨日的关键时刻
      assert.ok(
        // 检查时间戳以 T06:30:00.000Z 结尾
        checkedInRow.checked_in_at.endsWith('T06:30:00.000Z'),
        // 断言消息解释：这正是会跨日的时间戳
        '演示的在住记录仍是当地傍晚办入住（06:30Z），这正是会跨日的时间戳',
      )
      // 断言换算结果与 UTC 切片不同：否则本用例区分不出新旧实现（就失去意义）
      assert.notEqual(
        // 换算结果
        localDateInTimeZone(checkedInRow.checked_in_at, checkedInRow.hotel_time_zone),
        // UTC 切片结果
        utcDate,
        // 断言消息解释这条断言的作用
        '本场景的换算结果必须与 UTC 切片不同，否则区分不出新旧实现',
      )
      // 断言种子写入值恰好等于 UTC 切片前一天：洛杉矶 22:30 属于前一天
      assert.equal(checkedInRow.checked_in_date, addDays(utcDate, -1), '必须落在 UTC 切片的前一天')
    } finally {
      // 关闭临时库连接
      fixture.db.close()
    }
  })
})
