/**
 * 酒店时区日期工具。
 * 后端配置 HOTEL_TIME_ZONE；门户的 VITE_HOTEL_TIME_ZONE 必须是所选门店的时区。
 * 日历日统一使用 `YYYY-MM-DD`，房晚区间含入住日、不含离店日。
 */

/*
 * 模块补充说明（shared/hotel-date.ts）：
 * 1. 所有「今天」与日期展示都以酒店时区为基准，而不是浏览器本地时区，避免跨时区用户看到错误日期；
 * 2. 日历日用 YYYY-MM-DD 字符串表示（无时区歧义的「墙上时间」），房晚区间左闭右开；
 * 3. 计算房晚数时把日期当作 UTC 零点解析，仅用于求天数差，规避夏令时导致的小时数不整问题；
 * 4. ISO 时间戳展示时统一按酒店时区格式化，空值与非法值给「—」占位。
 */
// 兜底时区：未配置环境变量时使用中国标准时间，与门店默认部署区域一致
const DEFAULT_HOTEL_TIME_ZONE = 'Asia/Shanghai'
// 一天的毫秒数：用于把时间戳差值换算为天数，避免魔法数字散落各处
const DAY_IN_MS = 24 * 60 * 60 * 1000

/** 环境变量中的门店时区：去除首尾空格，未配置时返回 undefined */
// 入参无；返回原始配置值或 undefined，交由上层决定是否兜底
export function configuredHotelTimeZone(): string | undefined {
  // 读取环境变量并去除首尾空白：.env 文件里常见的多余空格会让 Intl 抛 RangeError
  const value = import.meta.env.VITE_HOTEL_TIME_ZONE?.trim()
  // 空字符串视为未配置，返回 undefined 以便统一走默认时区
  return value ? value : undefined
}

/** 当前配置的酒店 IANA 时区 */
// 入参无；返回一定非空的时区字符串（未配置时用默认值兜底）
export function hotelTimeZone(): string {
  // 优先使用显式配置，缺失时回落到默认时区
  return configuredHotelTimeZone() ?? DEFAULT_HOTEL_TIME_ZONE
}

/** 酒店时区下的今天，返回 `YYYY-MM-DD` */
// 入参：可注入的当前时间（便于测试）与目标时区；返回酒店时区下的日历日字符串
export function hotelToday(now: Date = new Date(), timeZone: string = hotelTimeZone()): string {
  // 用 Intl 按指定时区拆解日期各部分，避免直接使用本地时区 API 带来的偏移问题
  const parts = new Intl.DateTimeFormat('en-US', {
    // 指定酒店时区（IANA 名称）
    timeZone,
    // 年份取完整数字
    year: 'numeric',
    // 月份固定两位，保证输出可拼接为 YYYY-MM-DD
    month: '2-digit',
    // 日期固定两位
    day: '2-digit',
  }).formatToParts(now)
  // 按部件类型取值的小工具：找不到时返回空字符串，保证拼接不出现 undefined
  const pick = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? ''
  // 拼接为标准日历日格式；2-digit 已补零，无需再 padStart
  return `${pick('year')}-${pick('month')}-${pick('day')}`
}

/** 是否为合法的 `YYYY-MM-DD` 日历日 */
// 入参：待校验字符串；返回是否为真实存在的日期（能排除 2024-02-31 这类不存在的日期）
export function isCalendarDate(value: string): boolean {
  // 先做格式校验，快速排除明显非法的输入（含时间部分、非补零等）
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    // 格式不符
    return false
  }
  // 按 UTC 零点解析，避免本地时区把日期推到前一天/后一天
  const timestamp = Date.parse(`${value}T00:00:00Z`)
  // 解析成功且回写为 ISO 后仍与原值一致，说明是真实存在的日期（如 2 月 31 日会被规范化）
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value
}

/** 房晚数：离店日必须晚于入住日，非法区间返回 0 */
// 入参：入住日、离店日（均为 YYYY-MM-DD）；返回房晚数（左闭右开区间的天数）
export function countNights(checkinDate: string, checkoutDate: string): number {
  // 任一日期非法时无法计算，返回 0 让调用方按「无有效区间」处理
  if (!isCalendarDate(checkinDate) || !isCalendarDate(checkoutDate)) {
    // 非法输入
    return 0
  }
  // 两个日期都按 UTC 零点解析后求差值，再除以一天毫秒数得到天数（round 消除时区/闰秒级别的细微误差）
  const nights = Math.round(
    (Date.parse(`${checkoutDate}T00:00:00Z`) - Date.parse(`${checkinDate}T00:00:00Z`)) / DAY_IN_MS,
  )
  // 同一天或离店早于入住属于非法区间，统一返回 0
  return nights > 0 ? nights : 0
}

/** 把 ISO 时间戳按酒店时区格式化为可读文案，空值返回「—」 */
// 入参：ISO 时间字符串（可为空）与目标时区；返回 zh-CN 可读时间文案
export function formatDateTime(
  value: string | null | undefined,
  timeZone: string = hotelTimeZone(),
): string {
  // 空值（未填写/未返回）用破折号占位，避免界面出现空白或 "Invalid Date"
  if (!value) {
    // 占位符
    return '—'
  }
  // 解析时间戳：后端可能返回非标准格式，解析失败会得到 NaN
  const timestamp = Date.parse(value)
  // 非法时间戳同样用占位符，避免把 NaN 传给 Intl 引发异常
  if (!Number.isFinite(timestamp)) {
    // 占位符
    return '—'
  }
  // 按酒店时区与中文习惯格式化：年月日 + 24 小时制时分，保证同一时刻在不同时区展示一致
  return new Intl.DateTimeFormat('zh-CN', {
    // 指定酒店时区，而非浏览器本地时区
    timeZone,
    // 四年份
    year: 'numeric',
    // 两位月份
    month: '2-digit',
    // 两位日期
    day: '2-digit',
    // 两位小时
    hour: '2-digit',
    // 两位分钟
    minute: '2-digit',
    // 使用 24 小时制，避免出现上午/下午后缀，便于表格对齐
    hour12: false,
  }).format(new Date(timestamp))
}
