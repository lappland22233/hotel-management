/*
 * 【测试目标详述】门户日期交互工具（portal/date.ts）：
 * addDays 在「日历日字符串」上做加减天数（跨月、跨年、负数），
 * formatLocalDate 把日期选择器给的本地 Date 转成后端约定的 YYYY-MM-DD（月与日补零）。
 * 说明：日历日合法性校验、房晚计算与酒店「今天」由 src/shared/hotel-date 覆盖，此处只测门户侧交互工具。
 */
// 引入 vitest 原语
import { describe, expect, it } from 'vitest'

// 导入被测的两个日期工具：加减天数、本地日期格式化
import { addDays, formatLocalDate } from './date'

/**
 * 门户日期交互工具测试。
 * 日历日校验、房晚计算与酒店「今天」由 src/shared/hotel-date 覆盖。
 */

// 分组：addDays 日历日加减
describe('addDays', () => {
  // 用例：在日历日上增加天数，结果仍是 YYYY-MM-DD
  it('在日历日上增加天数', () => {
    // 加 1 天：12-09 → 12-10
    expect(addDays('2026-12-09', 1)).toBe('2026-12-10')
    // 加 3 天：12-09 → 12-12
    expect(addDays('2026-12-09', 3)).toBe('2026-12-12')
  })

  // 用例：跨月与跨年计算正确（不能简单在月份上加减）
  it('跨月与跨年计算正确', () => {
    // 跨年：12-31 + 1 天 → 次年 01-01
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    // 非闰年 2 月末：02-28 + 1 天 → 03-01
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01')
  })

  // 用例：支持负数天数，用于「前一天」这类快捷操作
  it('支持减少天数', () => {
    // 减 1 天：01-01 → 上一年 12-31
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31')
  })
})

// 分组：formatLocalDate 本地日期格式化
describe('formatLocalDate', () => {
  // 用例：把日期选择器的 Date 换算为 YYYY-MM-DD 字符串
  it('把日期选择器的日期换算为 YYYY-MM-DD', () => {
    // 注意这里用 new Date(年, 月, 日) 构造本地时间，避免 UTC 偏移导致日期错位
    expect(formatLocalDate(new Date(2026, 11, 9))).toBe('2026-12-09')
  })

  // 用例：月与日必须补零，保证与后端字符串比较和排序正确
  it('月与日补零', () => {
    // 一月五日应输出 2027-01-05（而不是 2027-1-5）
    expect(formatLocalDate(new Date(2027, 0, 5))).toBe('2027-01-05')
  })
})
