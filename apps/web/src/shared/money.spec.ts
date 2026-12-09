/**
 * 金额换算与格式化测试。
 */
import { describe, expect, it } from 'vitest'

import { centsToYuan, formatCurrency, yuanToCents } from './money'

describe('centsToYuan / yuanToCents', () => {
  it('分与元互转保留两位精度', () => {
    expect(centsToYuan(68000)).toBe(680)
    expect(centsToYuan(5050)).toBe(50.5)
    expect(yuanToCents(680)).toBe(68000)
    expect(yuanToCents(50.5)).toBe(5050)
  })

  it('元转分四舍五入到整数分', () => {
    expect(yuanToCents(1.005)).toBe(101)
    expect(yuanToCents(0.004)).toBe(0)
    expect(Number.isInteger(yuanToCents(12.345))).toBe(true)
  })
})

describe('formatCurrency', () => {
  it('按币种格式化金额', () => {
    const cny = formatCurrency(68000, 'CNY')
    expect(cny).toContain('680')
    expect(cny).toContain('¥')
  })

  it('币种非法时回退到 CNY，不抛错', () => {
    expect(formatCurrency(100, 'cny')).toContain('1')
    expect(formatCurrency(100, '')).toContain('1')
  })
})
