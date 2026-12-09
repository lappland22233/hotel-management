import { describe, expect, it, vi } from 'vitest'

import { addDays, countNights, formatAmount, isValidLocalDate, today } from '../api/date-price'

describe('countNights', () => {
  it('按入住日包含、离店日不包含计算房晚', () => {
    expect(countNights('2026-12-09', '2026-12-10')).toBe(1)
    expect(countNights('2026-12-09', '2026-12-12')).toBe(3)
  })

  it('跨月与跨年计算正确', () => {
    expect(countNights('2026-12-31', '2027-01-02')).toBe(2)
    expect(countNights('2026-02-28', '2026-03-01')).toBe(1)
  })

  it('离店日不晚于入住日时返回 0', () => {
    expect(countNights('2026-12-09', '2026-12-09')).toBe(0)
    expect(countNights('2026-12-10', '2026-12-09')).toBe(0)
  })

  it('非法日期返回 0', () => {
    expect(countNights('2026-13-01', '2026-12-10')).toBe(0)
    expect(countNights('not-a-date', '2026-12-10')).toBe(0)
  })
})

describe('isValidLocalDate', () => {
  it('接受 YYYY-MM-DD', () => {
    expect(isValidLocalDate('2026-12-09')).toBe(true)
  })

  it('拒绝不存在的日期与错误格式', () => {
    expect(isValidLocalDate('2026-02-30')).toBe(false)
    expect(isValidLocalDate('2026/12/09')).toBe(false)
    expect(isValidLocalDate('2026-12-9')).toBe(false)
  })
})

describe('addDays', () => {
  it('在日期上增加天数', () => {
    expect(addDays('2026-12-09', 1)).toBe('2026-12-10')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
  })
})

describe('formatAmount', () => {
  it('把整数分格式化为带币种符号的金额', () => {
    expect(formatAmount(68000)).toBe('¥680')
    expect(formatAmount(138000)).toBe('¥1,380')
    expect(formatAmount(0)).toBe('¥0')
  })

  it('保留两位小数', () => {
    expect(formatAmount(68050)).toBe('¥680.50')
  })
})

describe('today', () => {
  it('返回 YYYY-MM-DD 格式', () => {
    expect(today()).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('使用酒店的跨日时间', async () => {
    vi.stubEnv('VITE_HOTEL_TIME_ZONE', 'Asia/Shanghai')
    vi.resetModules()
    const { today: hotelToday } = await import('../api/date-price')
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2027-01-08T18:30:00Z'))
      expect(hotelToday()).toBe('2027-01-09')
    } finally {
      vi.useRealTimers()
      vi.unstubAllEnvs()
    }
  })
})
