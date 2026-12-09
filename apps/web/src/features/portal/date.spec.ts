import { describe, expect, it } from 'vitest'

import { addDays, formatLocalDate } from './date'

/**
 * 门户日期交互工具测试。
 * 日历日校验、房晚计算与酒店「今天」由 src/shared/hotel-date 覆盖。
 */

describe('addDays', () => {
  it('在日历日上增加天数', () => {
    expect(addDays('2026-12-09', 1)).toBe('2026-12-10')
    expect(addDays('2026-12-09', 3)).toBe('2026-12-12')
  })

  it('跨月与跨年计算正确', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01')
  })

  it('支持减少天数', () => {
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31')
  })
})

describe('formatLocalDate', () => {
  it('把日期选择器的日期换算为 YYYY-MM-DD', () => {
    expect(formatLocalDate(new Date(2026, 11, 9))).toBe('2026-12-09')
  })

  it('月与日补零', () => {
    expect(formatLocalDate(new Date(2027, 0, 5))).toBe('2027-01-05')
  })
})
