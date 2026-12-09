import type { CurrencyCode, LocalDate } from './types'

const MS_PER_DAY = 24 * 60 * 60 * 1000
const hotelDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: import.meta.env.VITE_HOTEL_TIME_ZONE || 'Asia/Shanghai',
  calendar: 'gregory',
  numberingSystem: 'latn',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/** 读取日期选择器选中的日历日。 */
export function formatLocalDate(date: Date): LocalDate {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function today(): LocalDate {
  const parts = hotelDateFormatter.formatToParts(new Date())
  const year = parts.find((part) => part.type === 'year')?.value
  const month = parts.find((part) => part.type === 'month')?.value
  const day = parts.find((part) => part.type === 'day')?.value
  return `${year}-${month}-${day}`
}

export function addDays(date: LocalDate, days: number): LocalDate {
  const midnight = Date.parse(`${date}T00:00:00Z`)
  return new Date(midnight + days * MS_PER_DAY).toISOString().slice(0, 10)
}

export function isValidLocalDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false
  }
  const parsed = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/** 计算房晚数，包含入住日，排除离店日。 */
export function countNights(checkinDate: LocalDate, checkoutDate: LocalDate): number {
  if (!isValidLocalDate(checkinDate) || !isValidLocalDate(checkoutDate)) {
    return 0
  }
  const start = Date.parse(`${checkinDate}T00:00:00Z`)
  const end = Date.parse(`${checkoutDate}T00:00:00Z`)
  return Math.max(0, (end - start) / MS_PER_DAY)
}

export function formatAmount(amountCents: number, currency: CurrencyCode = 'CNY'): string {
  const symbol = currency === 'CNY' ? '¥' : `${currency} `
  const amount = amountCents / 100
  const formatted = Number.isInteger(amount)
    ? amount.toLocaleString('zh-CN')
    : amount.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `${symbol}${formatted}`
}
