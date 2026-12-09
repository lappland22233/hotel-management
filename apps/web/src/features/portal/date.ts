/**
 * 门户日期交互工具。
 *
 * 日历日校验、房晚计算和酒店「今天」统一使用 `src/shared/hotel-date`，
 * 本模块只保留日期选择器交互所需的本地日期换算。
 */
import type { LocalDate } from './api/types'

const MS_PER_DAY = 24 * 60 * 60 * 1000

/**
 * 把日期选择器选中的日期换算为 `YYYY-MM-DD`。
 * 使用浏览器本地年月日，与 `ElDatePicker` 的展示保持一致。
 */
export function formatLocalDate(date: Date): LocalDate {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** 在日历日上增加天数，跨月跨年按 UTC 日历日计算。 */
export function addDays(date: LocalDate, days: number): LocalDate {
  const midnight = Date.parse(`${date}T00:00:00Z`)
  return new Date(midnight + days * MS_PER_DAY).toISOString().slice(0, 10)
}
