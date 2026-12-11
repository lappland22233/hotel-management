/**
 * 日期工具测试：酒店时区今天、房晚计算、日期格式化。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  countNights,
  formatDateTime,
  hotelToday,
  hotelTimeZone,
  isCalendarDate,
} from './hotel-date'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('hotelToday', () => {
  it('按酒店时区给出当天日历日', () => {
    // 2027-01-07T16:30:00Z 在东八区已是 1 月 8 日
    const now = new Date('2027-01-07T16:30:00Z')
    expect(hotelToday(now, 'Asia/Shanghai')).toBe('2027-01-08')
    // 同一时刻在 UTC 仍是 1 月 7 日
    expect(hotelToday(now, 'UTC')).toBe('2027-01-07')
  })

  it('跨月与跨年边界正确', () => {
    expect(hotelToday(new Date('2026-12-31T20:00:00Z'), 'Asia/Shanghai')).toBe('2027-01-01')
    expect(hotelToday(new Date('2027-02-28T15:59:00Z'), 'Asia/Shanghai')).toBe('2027-02-28')
    expect(hotelToday(new Date('2027-02-28T16:01:00Z'), 'Asia/Shanghai')).toBe('2027-03-01')
  })

  it('默认时区回退到 Asia/Shanghai', () => {
    expect(hotelTimeZone()).toBe('Asia/Shanghai')
  })

  it('去除时区配置的首尾空格后再计算日期', () => {
    vi.stubEnv('VITE_HOTEL_TIME_ZONE', ' America/Los_Angeles ')
    expect(hotelTimeZone()).toBe('America/Los_Angeles')
    // 同一时刻在洛杉矶仍是 7 月 20 日
    expect(hotelToday(new Date('2027-07-20T20:00:00Z'))).toBe('2027-07-20')
  })

  it('纯空白的时区配置按未配置处理', () => {
    vi.stubEnv('VITE_HOTEL_TIME_ZONE', '   ')
    expect(hotelTimeZone()).toBe('Asia/Shanghai')
  })
})

describe('isCalendarDate', () => {
  it('接受合法日历日，拒绝其他格式与非法日期', () => {
    expect(isCalendarDate('2027-01-08')).toBe(true)
    expect(isCalendarDate('2027-02-29')).toBe(false)
    expect(isCalendarDate('2027-1-8')).toBe(false)
    expect(isCalendarDate('2027-01-08T00:00:00Z')).toBe(false)
    expect(isCalendarDate('')).toBe(false)
  })
})

describe('countNights', () => {
  it('房晚区间含入住日、不含离店日', () => {
    expect(countNights('2027-01-08', '2027-01-10')).toBe(2)
    expect(countNights('2027-01-08', '2027-01-09')).toBe(1)
  })

  it('跨月与跨年计算正确', () => {
    expect(countNights('2027-01-31', '2027-02-02')).toBe(2)
    expect(countNights('2026-12-31', '2027-01-01')).toBe(1)
  })

  it('非法区间返回 0', () => {
    expect(countNights('2027-01-10', '2027-01-10')).toBe(0)
    expect(countNights('2027-01-10', '2027-01-08')).toBe(0)
    expect(countNights('bad', '2027-01-08')).toBe(0)
  })
})

describe('formatDateTime', () => {
  it('按酒店时区格式化 ISO 时间戳', () => {
    const formatted = formatDateTime('2027-01-07T16:30:00Z', 'Asia/Shanghai')
    expect(formatted).toContain('2027')
    expect(formatted).toContain('01')
    // 东八区应为次日 00:30
    expect(formatted).toContain('08')
  })

  it('空值与非法值返回占位符', () => {
    expect(formatDateTime(null)).toBe('—')
    expect(formatDateTime(undefined)).toBe('—')
    expect(formatDateTime('not-a-date')).toBe('—')
  })
})
