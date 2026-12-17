/**
 * 门户日期交互工具。
 *
 * 日历日校验、房晚计算和酒店「今天」统一使用 `src/shared/hotel-date`，
 * 本模块只保留日期选择器交互所需的本地日期换算。
 */

/*
 * 模块补充说明（portal/date.ts）：
 * 1. formatLocalDate：把日期组件返回的 Date 转成 YYYY-MM-DD。这里刻意使用浏览器「本地」年月日，
 *    因为日期选择器展示给用户的就是本地日历；用户点哪一天，就应该提交哪一天；
 * 2. addDays：在日历日上做加减（如「住 2 晚」自动算离店日），按 UTC 零点计算以规避夏令时；
 * 3. 与 shared/hotel-date 的分工：那边负责「酒店时区」的口径（今天、房晚数、展示格式），
 *    这边只负责「选择器交互」的本地换算。
 */
// 引入门户日历日类型别名，使函数签名明确表达「这是 YYYY-MM-DD 而非时间戳」
import type { LocalDate } from './api/types'

// 一天的毫秒数：用于 addDays 的时间偏移计算，抽常量避免魔法数字
const MS_PER_DAY = 24 * 60 * 60 * 1000

/**
 * 把日期选择器选中的日期换算为 `YYYY-MM-DD`。
 * 使用浏览器本地年月日，与 `ElDatePicker` 的展示保持一致。
 */
// 入参：日期选择器给出的 Date；返回：YYYY-MM-DD 字符串
export function formatLocalDate(date: Date): LocalDate {
  // 取本地年份（四位数，无需补零）
  const year = date.getFullYear()
  // 取本地月份并 +1（getMonth 从 0 开始），再补零到两位
  const month = String(date.getMonth() + 1).padStart(2, '0')
  // 取本地日期并补零到两位，保证格式统一
  const day = String(date.getDate()).padStart(2, '0')
  // 拼接为标准日历日格式（不使用 toISOString，避免时区转换把日期推前/推后一天）
  return `${year}-${month}-${day}`
}

/** 在日历日上增加天数，跨月跨年按 UTC 日历日计算。 */
// 入参：起始日历日与天数（可为负）；返回：偏移后的日历日
export function addDays(date: LocalDate, days: number): LocalDate {
  // 按 UTC 零点解析，避免本地时区偏移影响日期边界
  const midnight = Date.parse(`${date}T00:00:00Z`)
  // 加上天数偏移后转回 ISO 字符串并截取日期部分，得到新的日历日
  return new Date(midnight + days * MS_PER_DAY).toISOString().slice(0, 10)
}
