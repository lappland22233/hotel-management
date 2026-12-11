/**
 * 酒店时区日期工具。
 * 后端配置 HOTEL_TIME_ZONE；门户的 VITE_HOTEL_TIME_ZONE 必须是所选门店的时区。
 * 日历日统一使用 `YYYY-MM-DD`，房晚区间含入住日、不含离店日。
 */

const DEFAULT_HOTEL_TIME_ZONE = 'Asia/Shanghai'
const DAY_IN_MS = 24 * 60 * 60 * 1000

/** 环境变量中的门店时区：去除首尾空格，未配置时返回 undefined */
export function configuredHotelTimeZone(): string | undefined {
  const value = import.meta.env.VITE_HOTEL_TIME_ZONE?.trim()
  return value ? value : undefined
}

/** 当前配置的酒店 IANA 时区 */
export function hotelTimeZone(): string {
  return configuredHotelTimeZone() ?? DEFAULT_HOTEL_TIME_ZONE
}

/** 酒店时区下的今天，返回 `YYYY-MM-DD` */
export function hotelToday(now: Date = new Date(), timeZone: string = hotelTimeZone()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const pick = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? ''
  return `${pick('year')}-${pick('month')}-${pick('day')}`
}

/** 是否为合法的 `YYYY-MM-DD` 日历日 */
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false
  }
  const timestamp = Date.parse(`${value}T00:00:00Z`)
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value
}

/** 房晚数：离店日必须晚于入住日，非法区间返回 0 */
export function countNights(checkinDate: string, checkoutDate: string): number {
  if (!isCalendarDate(checkinDate) || !isCalendarDate(checkoutDate)) {
    return 0
  }
  const nights = Math.round(
    (Date.parse(`${checkoutDate}T00:00:00Z`) - Date.parse(`${checkinDate}T00:00:00Z`)) / DAY_IN_MS,
  )
  return nights > 0 ? nights : 0
}

/** 把 ISO 时间戳按酒店时区格式化为可读文案，空值返回「—」 */
export function formatDateTime(
  value: string | null | undefined,
  timeZone: string = hotelTimeZone(),
): string {
  if (!value) {
    return '—'
  }
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) {
    return '—'
  }
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(timestamp))
}
