/**
 * 模块职责（lib/date.ts）：日期与时区工具。
 *
 * 全系统的日期约定：
 * - 业务日期（入住日 / 离店日）一律用 `YYYY-MM-DD` 字符串，不带时间、不带时区，
 *   表示「酒店当地的那一天」：可直接做字典序比较、SQL 范围查询与唯一索引片段；
 * - 时间点（会话过期、创建时间）一律用 ISO 8601（UTC）字符串，与数据库存法一致；
 * - 「今天」是业务敏感值：跨时区门店的今天可能不同，业务判断请优先使用门店时区的
 *   hotelToday(hotelId)（见 modules/shared/availability.ts）；本文件的 todayInHotelTimeZone
 *   只代表「部署配置时区」的今天，两者可能相差一天。
 * - 日历日加减一律以 UTC 零点为锚点做整数毫秒运算，避免本地时区与夏令时导致 ±1 天漂移。
 */
// 读取部署配置里的 HOTEL_TIME_ZONE（缺省时区），仅 todayInHotelTimeZone 使用。
import { config } from '../config.ts'

// 一天的毫秒数；房晚计算与日期加减都以它为步长。
const MS_PER_DAY = 24 * 60 * 60 * 1000
// YYYY-MM-DD 的形状预筛正则：只挡格式错误，真正的合法性由下面的回环校验完成。
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** 是否为合法的日历日字符串（YYYY-MM-DD）。 */
// 参数 value：待校验字符串。返回：是否为一个真实存在的日历日。
// 为什么还要回环校验：正则只能挡住形状，2025-02-30 这种形状合法但日期不存在的值会被 Date 自动纠正，
// 再把 UTC 日期格式化回来与原串比对，即可发现差异。
export function isValidLocalDate(value: string): boolean {
  // 先做格式预筛：形状不对就不必构造 Date。
  if (!DATE_PATTERN.test(value)) {
    // 形状不合法（带时间部分、位数不对、分隔符错误等）。
    return false
  }
  // 以 UTC 零点构造：显式带 Z 后缀，避免被本地时区解释成前一天或后一天。
  const parsed = new Date(`${value}T00:00:00Z`)
  // getTime() 为 NaN 说明完全无法解析；再比回字符串，可排除 02-30 这类被自动进位的非法日期。
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/**
 * 指定 IANA 时区的今天（YYYY-MM-DD）。
 * 时区非法时由 `Intl.DateTimeFormat` 抛错，调用方自行决定回退。
 */
// 参数 timeZone：IANA 时区名（如 Asia/Shanghai）。返回：该时区此刻的日期 YYYY-MM-DD。
// 异常：时区名非法时 Intl.DateTimeFormat 会抛 RangeError，由调用方决定回退策略。
// 用 en-CA + latn 的原因：该 locale 的数值日期格式天然是 YYYY-MM-DD，且不受宿主本地化影响。
export function todayInTimeZone(timeZone: string): string {
  // 构造格式化器：指定时区、公历与拉丁数字，避免宿主 locale（佛历、阿拉伯数字等）干扰输出。
  const parts = new Intl.DateTimeFormat('en-CA', {
    // 目标时区：决定「几点算今天」。
    timeZone,
    // 固定公历，排除佛历 / 民国纪年等日历系统。
    calendar: 'gregory',
    // 固定拉丁数字，排除本地数字字形。
    numberingSystem: 'latn',
    // 取年份（numeric：不截断，四位数正常输出）。
    year: 'numeric',
    // 月份补零到两位。
    month: '2-digit',
    // 日期补零到两位。
    day: '2-digit',
  // 拆成「部件」而不是直接取字符串：部件化结果与 locale 的排列顺序无关，更稳。
  }).formatToParts(new Date())
  // 取年部件。
  const year = parts.find((part) => part.type === 'year')?.value
  // 取月部件。
  const month = parts.find((part) => part.type === 'month')?.value
  // 取日部件。
  const day = parts.find((part) => part.type === 'day')?.value
  // 任一部件缺失说明格式化器行为异常（极少见）。
  if (!year || !month || !day) {
    // 抛错而不是返回错误值：日期错一天会直接影响房态与账务，必须显式暴露。
    throw new Error('无法解析酒店时区的当前日期')
  }
  // 拼成 YYYY-MM-DD。
  return `${year}-${month}-${day}`
}

/**
 * 部署配置时区（`HOTEL_TIME_ZONE`）的今天。
 * 业务判断请优先用「门店时区」的 `hotelToday(hotelId)`（见 shared/availability.ts）：
 * 跨时区门店的今天可能与本函数的结果相差一天。
 */
// 返回：部署配置时区的今天。注意它不等于「门店时区」——跨时区部署时两者可能相差一天。
// 适用场景：日志、审计等与门店无关的用途；业务判断请用 hotelToday(hotelId)。
export function todayInHotelTimeZone(): string {
  // 把配置时区透传给通用实现。
  return todayInTimeZone(config.hotelTimeZone)
}

/** 在日历日上加减天数。 */
// 参数 date：基准日 YYYY-MM-DD；days：偏移天数（可为负）。返回：偏移后的 YYYY-MM-DD。
// 实现要点：转成 UTC 零点时间戳后加减整数毫秒，再格式化回日期串，
// 这样跨月、跨年、闰年都由 Date 处理，且不受本地时区与夏令时影响。
export function addDays(date: string, days: number): string {
  // 解析为 UTC 零点的毫秒时间戳。
  const midnight = Date.parse(`${date}T00:00:00Z`)
  // 加减天数后转回 ISO 并截取日期部分（toISOString 固定按 UTC 输出，不会漂移）。
  return new Date(midnight + days * MS_PER_DAY).toISOString().slice(0, 10)
}

/** 房晚数：包含入住日、排除离店日。日期非法时返回 0。 */
// 参数：入住日与离店日（YYYY-MM-DD）。返回：房晚数。
// 口径：含入住日、不含离店日——例如 1/1 入住、1/3 离店 = 2 晚。
// 日期非法或区间倒挂时返回 0，调用方据此判定区间无效（见 isValidDateRange）。
export function countNights(checkinDate: string, checkoutDate: string): number {
  // 任一端不是合法日历日：视为无效区间。
  if (!isValidLocalDate(checkinDate) || !isValidLocalDate(checkoutDate)) {
    // 返回 0 而不是抛错，让调用方用返回值统一判有效性。
    return 0
  }
  // 起点：入住日的 UTC 零点。
  const start = Date.parse(`${checkinDate}T00:00:00Z`)
  // 终点：离店日的 UTC 零点。
  const end = Date.parse(`${checkoutDate}T00:00:00Z`)
  // 差值除以一天毫秒数即房晚数；Math.max(0, ...) 挡住宿间倒挂（离店早于入住）产生的负数。
  return Math.max(0, (end - start) / MS_PER_DAY)
}

/** 区间内的每个房晚（以入住日表示）。 */
// 参数同上。返回：区间内每个房晚的日期（用「当晚的入住日」表示）。
// 例：1/1 → 1/3 得到 ['2025-01-01', '2025-01-02']（两晚，离店日不计）。
// 用途：按房晚逐一生成 / 校验库存行（inventory 每行对应 hotel_id + 房型 + 日期）。
export function nightDates(checkinDate: string, checkoutDate: string): string[] {
  // 先算房晚数（这一步同时完成了区间合法性判断）。
  const nights = countNights(checkinDate, checkoutDate)
  // 结果数组。
  const dates: string[] = []
  // 从入住日起逐日推进，共 nights 次（下标 0 即入住当晚）。
  for (let index = 0; index < nights; index += 1) {
    // 第 index 晚的日期 = 入住日 + index 天。
    dates.push(addDays(checkinDate, index))
  }
  return dates
}

/** 日期区间是否有效：两端合法且离店日晚于入住日。 */
// 参数：入住日 / 离店日。返回：两端都合法且离店日晚于入住日（至少 1 晚）。复用 countNights，避免规则重复。
export function isValidDateRange(checkinDate: string, checkoutDate: string): boolean {
  // 房晚数 > 0 即区间有效（同时覆盖了「日期非法返回 0」的情况）。
  return countNights(checkinDate, checkoutDate) > 0
}

/** 当前时刻，带时区的 ISO 8601 字符串。 */
// 返回：当前时刻的 ISO 8601 UTC 字符串（如 2025-01-01T08:00:00.000Z）。
// 全系统的「当前时间」都从这里取，保证写库格式统一，并可直接做字符串比较与排序。
export function nowIso(): string {
  // toISOString 固定输出 UTC + 毫秒，与 SQLite 中以 TEXT 存储的格式一致。
  return new Date().toISOString()
}

/** 在给定时刻上加小时数，返回 ISO 8601。 */
// 参数 from：基准时刻；hours：小时偏移（可为负）。返回：偏移后的 ISO 8601 字符串。
// 用途：会话过期时间、令牌有效期等「相对当前时刻若干小时」的计算。
export function addHoursIso(from: Date, hours: number): string {
  // 毫秒运算后再 toISOString：跨天 / 跨月由 Date 处理，无需手工进位。
  return new Date(from.getTime() + hours * 60 * 60 * 1000).toISOString()
}
