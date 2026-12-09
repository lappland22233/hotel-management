/**
 * 门户日期与金额工具。
 * 入住日、离店日按酒店当地日期使用 YYYY-MM-DD。
 * 房晚按入住日包含、离店日不包含计算。
 * 金额使用整数分和明确币种。
 */

import type { CurrencyCode, LocalDate, RoomTypePrice } from './types'

const MS_PER_DAY = 24 * 60 * 60 * 1000

/** 把 Date 格式化为酒店当地日期 YYYY-MM-DD */
export function formatLocalDate(date: Date): LocalDate {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** 今天（酒店当地日期） */
export function today(): LocalDate {
  return formatLocalDate(new Date())
}

/** 在指定日期上增加天数 */
export function addDays(date: LocalDate, days: number): LocalDate {
  const [year, month, day] = date.split('-').map(Number)
  const next = new Date(year ?? 1970, (month ?? 1) - 1, (day ?? 1) + days)
  return formatLocalDate(next)
}

/** 校验是否为合法 YYYY-MM-DD */
export function isValidLocalDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false
  }
  const [year, month, day] = value.split('-').map(Number)
  const parsed = new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1)
  return formatLocalDate(parsed) === value
}

/**
 * 计算房晚数：入住日包含、离店日不包含。
 * 非法日期或离店日不晚于入住日时返回 0。
 */
export function countNights(checkInDate: LocalDate, checkOutDate: LocalDate): number {
  if (!isValidLocalDate(checkInDate) || !isValidLocalDate(checkOutDate)) {
    return 0
  }
  const [inYear, inMonth, inDay] = checkInDate.split('-').map(Number)
  const [outYear, outMonth, outDay] = checkOutDate.split('-').map(Number)
  const start = Date.UTC(inYear ?? 1970, (inMonth ?? 1) - 1, inDay ?? 1)
  const end = Date.UTC(outYear ?? 1970, (outMonth ?? 1) - 1, outDay ?? 1)
  const nights = Math.round((end - start) / MS_PER_DAY)
  return nights > 0 ? nights : 0
}

/** 把整数分格式化为带币种符号的金额，如 ¥1,280 */
export function formatAmount(amountCents: number, currency: CurrencyCode = 'CNY'): string {
  const symbol = currency === 'CNY' ? '¥' : currency
  const yuan = amountCents / 100
  const formatted = Number.isInteger(yuan)
    ? yuan.toLocaleString('zh-CN')
    : yuan.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `${symbol}${formatted}`
}

/** 计价周期文案 */
export function formatPriceUnit(unit: RoomTypePrice['unit']): string {
  return unit === 'night' ? '每晚' : unit
}

/** 价格适用日期文案 */
export function formatValidRange(price: RoomTypePrice): string {
  return `${price.validFrom} 至 ${price.validTo}`
}
