import { config } from '../config.ts'

const MS_PER_DAY = 24 * 60 * 60 * 1000
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** 是否为合法的日历日字符串（YYYY-MM-DD）。 */
export function isValidLocalDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) {
    return false
  }
  const parsed = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/**
 * 指定 IANA 时区的今天（YYYY-MM-DD）。
 * 时区非法时由 `Intl.DateTimeFormat` 抛错，调用方自行决定回退。
 */
export function todayInTimeZone(timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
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
    throw new Error('无法解析酒店时区的当前日期')
  }
  return `${year}-${month}-${day}`
}

/**
 * 部署配置时区（`HOTEL_TIME_ZONE`）的今天。
 * 业务判断请优先用「门店时区」的 `hotelToday(hotelId)`（见 shared/availability.ts）：
 * 跨时区门店的今天可能与本函数的结果相差一天。
 */
export function todayInHotelTimeZone(): string {
  return todayInTimeZone(config.hotelTimeZone)
}

/** 在日历日上加减天数。 */
export function addDays(date: string, days: number): string {
  const midnight = Date.parse(`${date}T00:00:00Z`)
  return new Date(midnight + days * MS_PER_DAY).toISOString().slice(0, 10)
}

/** 房晚数：包含入住日、排除离店日。日期非法时返回 0。 */
export function countNights(checkinDate: string, checkoutDate: string): number {
  if (!isValidLocalDate(checkinDate) || !isValidLocalDate(checkoutDate)) {
    return 0
  }
  const start = Date.parse(`${checkinDate}T00:00:00Z`)
  const end = Date.parse(`${checkoutDate}T00:00:00Z`)
  return Math.max(0, (end - start) / MS_PER_DAY)
}

/** 区间内的每个房晚（以入住日表示）。 */
export function nightDates(checkinDate: string, checkoutDate: string): string[] {
  const nights = countNights(checkinDate, checkoutDate)
  const dates: string[] = []
  for (let index = 0; index < nights; index += 1) {
    dates.push(addDays(checkinDate, index))
  }
  return dates
}

/** 日期区间是否有效：两端合法且离店日晚于入住日。 */
export function isValidDateRange(checkinDate: string, checkoutDate: string): boolean {
  return countNights(checkinDate, checkoutDate) > 0
}

/** 当前时刻，带时区的 ISO 8601 字符串。 */
export function nowIso(): string {
  return new Date().toISOString()
}

/** 在给定时刻上加小时数，返回 ISO 8601。 */
export function addHoursIso(from: Date, hours: number): string {
  return new Date(from.getTime() + hours * 60 * 60 * 1000).toISOString()
}
