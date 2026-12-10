import type { DatabaseSync } from 'node:sqlite'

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
 */
export type DataFix = (db: DatabaseSync) => number

/** 格式化参数：只要年月日，且固定公历 + 拉丁数字，避免某些 locale 给出其它历法。 */
const DATE_FORMAT_OPTIONS: Intl.DateTimeFormatOptions = {
  calendar: 'gregory',
  numberingSystem: 'latn',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}

/** IANA 时区是否可用；空串与非字符串一律视为不可用。 */
export function isValidTimeZone(timeZone: string | null | undefined): timeZone is string {
  if (typeof timeZone !== 'string' || timeZone.trim() === '') {
    return false
  }
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone }).format(0)
    return true
  } catch {
    return false
  }
}

/**
 * 把 ISO 时间戳换算成指定 IANA 时区的**当地日历日**（`YYYY-MM-DD`）。
 *
 * 时间戳无法解析或时区非法时返回 `null`，由调用方决定跳过还是回退，
 * 这样「脏时间戳」与「脏时区」两种情况的处理策略可以不同。
 */
export function localDateInTimeZone(timestamp: string, timeZone: string): string | null {
  const ms = Date.parse(timestamp)
  if (!Number.isFinite(ms)) {
    return null
  }
  let parts: Intl.DateTimeFormatPart[]
  try {
    parts = new Intl.DateTimeFormat('en-CA', { ...DATE_FORMAT_OPTIONS, timeZone }).formatToParts(
      new Date(ms),
    )
  } catch {
    return null
  }
  const year = parts.find((part) => part.type === 'year')?.value
  const month = parts.find((part) => part.type === 'month')?.value
  const day = parts.find((part) => part.type === 'day')?.value
  if (!year || !month || !day) {
    return null
  }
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
 */
export function resolveHotelTimeZone(hotelTimeZone: string | null | undefined): string {
  return isValidTimeZone(hotelTimeZone) ? hotelTimeZone : config.hotelTimeZone
}

interface CheckedInRow {
  id: string
  checked_in_at: string
  checked_in_date: string | null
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
 */
export function backfillCheckedInDates(db: DatabaseSync): number {
  const rows = db
    .prepare(
      `SELECT r.id, r.checked_in_at, r.checked_in_date, h.time_zone AS hotel_time_zone
         FROM reservations r
         LEFT JOIN hotels h ON h.id = r.hotel_id
        WHERE r.checked_in_at IS NOT NULL
          AND length(trim(r.checked_in_at)) >= 10`,
    )
    .all() as unknown as CheckedInRow[]

  const update = db.prepare('UPDATE reservations SET checked_in_date = ? WHERE id = ?')
  let updated = 0
  for (const row of rows) {
    const localDate = localDateInTimeZone(
      row.checked_in_at,
      resolveHotelTimeZone(row.hotel_time_zone),
    )
    if (localDate === null) {
      // 时间戳无法解析：跳过，不覆盖已有值
      continue
    }
    if (localDate === row.checked_in_date) {
      continue
    }
    update.run(localDate, row.id)
    updated += 1
  }
  return updated
}

/** 当前注册的全部数据修正，键为迁移文件里 `-- migrate:data-fix <name>` 的名字。 */
export const dataFixes: Record<string, DataFix> = {
  'checked-in-date-timezone': backfillCheckedInDates,
}

/** 数据修正是否已注册；执行器在开启事务前用它校验指令，避免白跑一遍 DDL。 */
export function hasDataFix(name: string): boolean {
  return Object.hasOwn(dataFixes, name)
}

/**
 * 执行一条数据修正。名称未注册时抛错并指出迁移文件名 —— 声明了却没实现属于
 * 迁移写错，静默跳过会让「本该修正的数据」永远错下去。
 */
export function runDataFix(db: DatabaseSync, name: string, migrationFile: string): number {
  if (!hasDataFix(name)) {
    throw new Error(`迁移 ${migrationFile} 声明了未知的数据修正：${name}`)
  }
  return dataFixes[name]!(db)
}
