/*
 * 模块职责：迁移「数据修正」函数注册表 —— 需要用 JS 按业务规则重算历史数据的场合。
 *
 * 为什么需要它：SQLite 只能做字符串/日期算术，做不了 IANA 时区换算。
 * 而酒店业务里「实际入住日期 checked_in_date」必须是**门店当地日历日**，
 * 因为占用窗口（occupancyWindow）以它为起点判定房间是否可售；
 * 用 UTC 日期回填会让跨时区门店（如纽约店当地 12-10 傍晚入住）被算成 12-11，
 * 于是 12-10 那晚被当作可售再卖一次，客人到店办理入住时才报 409 冲突。
 *
 * 约定：迁移文件顶部用 `-- migrate:data-fix <name>` 声明，
 * 执行器在同一事务内跑完该文件 SQL 后调用这里注册的函数，再记 `_migrations`；
 * 任一环节抛错整体回滚，因此数据修正、结构变更、迁移记录三者始终同进同退。
 */

// 仅导入类型：声明修正函数接收 SQLite 连接
import type { DatabaseSync } from 'node:sqlite'

// 运行配置：提供部署级默认时区 HOTEL_TIME_ZONE，作为门店时区缺失时的回退口径
import { config } from '../config.ts'

/**
 * 迁移「数据修正」函数注册表。
 *
 * 有些迁移不只是改表结构，还要按**业务规则**重算既有数据，而 SQLite 做不到：
 * 它没有 IANA 时区换算（`datetime(..., 'localtime')` 只跟随进程时区），
 * 也读不到「按门店时区算出的当地日期」。这类修正只能由 JS 在迁移过程中完成。
 *
 * 约定：迁移文件顶端写 `-- migrate:data-fix <name>` 声明（与 `-- migrate:no-transaction` 同风格），
 * 执行器在**同一个事务**内执行完该文件的 SQL 后调用这里注册的函数，再记 `_migrations`，
 * 任一环节抛错整体回滚 —— 因此数据修正与结构变更、迁移记录始终同进同退。
 * 声明了未注册的名字由执行器抛错并指出文件名，不静默跳过。
 *
 * 返回值是本次**实际更新**的行数，供执行器打日志；无改动时返回 0。
 * 新增修正必须明确返回行数，保证日志能看出「这次迁移动了几行」。
 *
 * 入参是执行器传入的连接（不要自行建连，否则会脱离迁移事务）。
 */
export type DataFix = (db: DatabaseSync) => number

/** 格式化参数：只要年月日，且固定公历 + 拉丁数字，避免某些 locale 给出其它历法。 */
const DATE_FORMAT_OPTIONS: Intl.DateTimeFormatOptions = {
  // 固定公历：某些 locale 默认给出佛历/和历，会让日期字符串完全错位
  calendar: 'gregory',
  // 固定拉丁数字：避免出现本地数字字符，破坏 `YYYY-MM-DD` 的可比较性
  numberingSystem: 'latn',
  // 四位年份
  year: 'numeric',
  // 两位月份（01-12），保证字符串拼接后长度固定
  month: '2-digit',
  // 两位日期（01-31），保证字符串拼接后长度固定
  day: '2-digit',
}

/**
 * 补充说明：
 * @param timeZone 待校验的时区名（可能来自数据库的脏值，故允许 null/undefined）
 * @returns 可用时返回 true，同时作为类型收窄，使调用方能安全使用该字符串
 *
 * 用途：门店表里的 time_zone 是运营手填的，可能有脏值；
 * 用它判断是回退到部署时区，还是直接用门店时区换算日期。
 */
/** IANA 时区是否可用；空串与非字符串一律视为不可用。 */
export function isValidTimeZone(timeZone: string | null | undefined): timeZone is string {
  // 非字符串或纯空白：直接判为不可用（脏数据不该让整个迁移失败）
  if (typeof timeZone !== 'string' || timeZone.trim() === '') {
    // 交由调用方回退到部署配置的时区
    return false
  }
  // 交给 Intl 校验：非法时区名会抛 RangeError
  try {
    // 用一个固定时间戳做一次格式化，验证当前运行环境的 ICU 是否认识该时区
    new Intl.DateTimeFormat('en-CA', { timeZone }).format(0)
    // 未抛错说明可用
    return true
  } catch {
    // 非法时区名：视为不可用，由调用方回退
    return false
  }
}

/**
 * 把 ISO 时间戳换算成指定 IANA 时区的**当地日历日**（`YYYY-MM-DD`）。
 *
 * 时间戳无法解析或时区非法时返回 `null`，由调用方决定跳过还是回退，
 * 这样「脏时间戳」与「脏时区」两种情况的处理策略可以不同。
 *
 * @param timestamp 数据库中的 ISO 时间戳字符串（如 `2026-12-11T03:30Z`）
 * @param timeZone 目标 IANA 时区（应已通过 resolveHotelTimeZone 规范化）
 * @returns 当地日历日 `YYYY-MM-DD`；无法换算时返回 null
 *
 * 业务含义：酒店按「当地日历日」计夜，同一时间戳在上海与纽约可能属于不同营业日，
 * 因此必须用门店时区而不是进程时区来折算。
 */
export function localDateInTimeZone(timestamp: string, timeZone: string): string | null {
  // 解析为毫秒时间戳；无法解析时为 NaN
  const ms = Date.parse(timestamp)
  // NaN/Infinity 说明是脏时间戳：不猜、不写坏数据
  if (!Number.isFinite(ms)) {
    // 通知调用方跳过该行
    return null
  }
  // 声明拆分结果，供后续按 part.type 取年月日
  let parts: Intl.DateTimeFormatPart[]
  // 时区非法时 Intl 会抛 RangeError，这里兜住转成 null
  try {
    // 用 en-CA 的固定格式（YYYY-MM-DD 语义）按目标时区拆分时间点
    parts = new Intl.DateTimeFormat('en-CA', { ...DATE_FORMAT_OPTIONS, timeZone }).formatToParts(
      // 用解析出的真实时间点格式化
      new Date(ms),
    )
  } catch {
    // 时区非法：交由调用方决定回退策略
    return null
  }
  // 取年份片段（四位数字）
  const year = parts.find((part) => part.type === 'year')?.value
  // 取月份片段（两位）
  const month = parts.find((part) => part.type === 'month')?.value
  // 取日期片段（两位）
  const day = parts.find((part) => part.type === 'day')?.value
  // 任一缺失都说明格式化结果不可信，不能拼出半截日期
  if (!year || !month || !day) {
    // 视为换算失败
    return null
  }
  // 拼成可直接与数据库字符串比较的 `YYYY-MM-DD`
  return `${year}-${month}-${day}`
}

/**
 * 门店行的时区，无效（门店缺失、`time_zone` 为空或不是合法 IANA 时区）时回落到
 * 部署配置的 `HOTEL_TIME_ZONE`。
 *
 * 与 `hotelToday` 的回退口径一致：脏数据不该让迁移整体失败，
 * 但也不能因为脏数据就把日期算错 —— 部署时区是旧口径下办理入住所用的时区。
 *
 * 导出供 `db/seed.ts` 复用：演示数据写入 `checked_in_date` 与迁移回填必须同口径，
 * 否则「新库种出来的值」和「老库修出来的值」会不一致。
 *
 * @param hotelTimeZone 门店表中的 time_zone（LEFT JOIN 缺门店时为 null）
 * @returns 可安全用于 Intl 的 IANA 时区名
 */
export function resolveHotelTimeZone(hotelTimeZone: string | null | undefined): string {
  // 合法就用门店自己的时区，否则回退部署时区，保证返回值一定可用
  return isValidTimeZone(hotelTimeZone) ? hotelTimeZone : config.hotelTimeZone
}

/**
 * 回填查询的行结构：预订 id、入住时间戳、现有入住日期、所属门店时区。
 * 只声明本修正用得到的列，避免 SELECT * 造成后续表结构变化时的隐式耦合。
 */
interface CheckedInRow {
  // 预订单 id，作为 UPDATE 的定位条件
  id: string
  // 实际办理入住的时间戳（UTC ISO）
  checked_in_at: string
  // 当前记录的实际入住当地日期（可能是 NULL 或按 UTC 写错的值）
  checked_in_date: string | null
  // LEFT JOIN 门店表得到的门店时区（门店缺失时为 null）
  hotel_time_zone: string | null
}

/**
 * 按**门店时区**重算预订单的 `checked_in_date`（实际入住日期）。
 *
 * 背景：迁移 007 最早用 `substr(checked_in_at, 1, 10)` 回填，取的是 **UTC** 日期。
 * 纽约门店当地 12 月 10 日 22:30 办入住写下的 `checked_in_at = 2026-12-11T03:30Z`，
 * 被回填成 12-11，于是 `occupancyWindow` 的占用起点从 12-11 起算，
 * 12-10 那一晚被放回可售、被重新卖出去，客人到店办理入住才 409。
 *
 * 因此这里必须用 `Intl.DateTimeFormat` 按 `hotels.time_zone` 换算当地日历日：
 * SQLite 无法做 IANA 换算，只能在迁移过程中用 JS 修正。
 *
 * 修正范围与语义：
 * - 取所有 `checked_in_at` 非空且长度足够的预订（在住与已退房都修，历史对账口径一致）；
 * - 门店缺失或时区非法时回落 `config.hotelTimeZone`，不因脏数据让迁移失败；
 * - `checked_in_at` 无法解析的行跳过（不写坏数据，保持原值）；
 * - **与现有 `checked_in_date` 不同就更新** —— 这样不仅补 NULL，
 *   还能纠正 007 已经按 UTC 写错的历史值，这正是老库升级的关键路径；
 * - 值相同则不动，重复执行幂等（第二次运行更新行数为 0）。
 *
 * @param db 迁移执行器传入的连接（处于迁移事务内，失败会整体回滚）
 * @returns 实际更新的行数（0 表示历史数据本来就正确）
 * @throws 底层 SQL 错误（如列不存在）会向上抛，让迁移失败而不是静默跳过
 */
export function backfillCheckedInDates(db: DatabaseSync): number {
  // 一次读出所有需要检查的预订，连同门店时区；避免逐行查询造成 N+1
  const rows = db
    .prepare(
      // LEFT JOIN：门店被删或数据异常时仍要处理这些预订，不能因内连接而漏修
      `SELECT r.id, r.checked_in_at, r.checked_in_date, h.time_zone AS hotel_time_zone
         FROM reservations r
         LEFT JOIN hotels h ON h.id = r.hotel_id
        WHERE r.checked_in_at IS NOT NULL
          AND length(trim(r.checked_in_at)) >= 10`,
    )
    // 结果按行结构断言，避免 any 污染后续逻辑
    .all() as unknown as CheckedInRow[]

  // 预编译更新语句：循环内重复使用，减少解析开销
  const update = db.prepare('UPDATE reservations SET checked_in_date = ? WHERE id = ?')
  // 统计实际更新行数，作为日志与幂等性验证依据
  let updated = 0
  // 逐条修正：只在值确实不同时才写库，避免无意义写放大
  for (const row of rows) {
    // 按该预订所属门店的时区换算出当地日历日（脏时区自动回退部署时区）
    const localDate = localDateInTimeZone(
      // 原始入住时间戳
      row.checked_in_at,
      // 门店时区（缺失/非法时回退到 HOTEL_TIME_ZONE）
      resolveHotelTimeZone(row.hotel_time_zone),
    )
    // 无法解析的时间戳：跳过
    if (localDate === null) {
      // 时间戳无法解析：跳过，不覆盖已有值
      continue
    }
    // 与现值相同说明无需修正（这是幂等的关键：第二次运行更新 0 行）
    if (localDate === row.checked_in_date) {
      // 数据已正确，保持不动
      continue
    }
    // 写入按门店时区算出的当地日期（同时纠正 007 按 UTC 写错的历史值）
    update.run(localDate, row.id)
    // 累计更新行数
    updated += 1
  }
  // 返回更新行数给执行器打日志
  return updated
}

/** 当前注册的全部数据修正，键为迁移文件里 `-- migrate:data-fix <name>` 的名字。 */
export const dataFixes: Record<string, DataFix> = {
  // 迁移 008 使用：按门店时区回填/纠正实际入住日期（checked_in_date）
  'checked-in-date-timezone': backfillCheckedInDates,
}

/**
 * 补充说明：
 * @param name 迁移文件声明的修正名
 * @returns 已注册返回 true
 *
 * 用 Object.hasOwn 而非 `name in obj`：后者会把原型链上的属性（如 toString）
 * 误判为已注册，导致执行到一半才发现没有实现。
 */
/** 数据修正是否已注册；执行器在开启事务前用它校验指令，避免白跑一遍 DDL。 */
export function hasDataFix(name: string): boolean {
  // 只认对象自身属性，杜绝原型链污染造成的误判
  return Object.hasOwn(dataFixes, name)
}

/**
 * 执行一条数据修正。名称未注册时抛错并指出迁移文件名 —— 声明了却没实现属于
 * 迁移写错，静默跳过会让「本该修正的数据」永远错下去。
 *
 * @param db 迁移事务内的连接
 * @param name 修正名
 * @param migrationFile 声明该修正的迁移文件名（仅用于错误信息）
 * @returns 该修正实际更新的行数
 * @throws 名称未注册时抛错（此时尚未执行任何 DDL，迁移可安全重跑）
 */
export function runDataFix(db: DatabaseSync, name: string, migrationFile: string): number {
  // 双保险：执行器已在事务前校验过，这里再查一次防止绕过校验的调用
  if (!hasDataFix(name)) {
    // 明确指出是哪个迁移文件写错了修正名
    throw new Error(`迁移 ${migrationFile} 声明了未知的数据修正：${name}`)
  }
  // 名字已校验存在，非空断言安全；返回值即实际更新行数
  return dataFixes[name]!(db)
}
