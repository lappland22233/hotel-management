/**
 * 金额换算与格式化测试。
 */
import { describe, expect, it } from 'vitest'

import { centsToYuan, distributeCents, formatCurrency, yuanToCents } from './money'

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

/**
 * 最大余数法分配：跨币种折算后每组独立四舍五入会让合计差 1 分（150.02 → 150.03），
 * 这里把尾差按小数部分从大到小补齐，保证合计严格等于目标。
 */
describe('distributeCents', () => {
  it('按比例拆分并把尾差补齐，合计严格等于目标', () => {
    // 理想值：100×3/201 ≈ 1.4925、100×3/201 ≈ 1.4925、1×3/201 ≈ 0.0149
    const result = distributeCents([100, 100, 1], 3)

    expect(result.reduce((sum, value) => sum + value, 0)).toBe(3)
    // 小数部分最大的第 0 组分到唯一的那 1 分尾差；每组误差都不超过 1 分
    expect(result).toEqual([2, 1, 0])
  })

  it('小数部分相同时按索引升序分配，结果稳定', () => {
    // 三组小数部分都相同（0.5），余下的 1 分给索引最小的
    expect(distributeCents([5, 5], 1)).toEqual([1, 0])
    // 1/3 的理想值都是 0.3333，余下 2 分按索引顺序给前两组
    expect(distributeCents([1, 1, 1], 2)).toEqual([1, 1, 0])
    // 同一输入多次调用结果一致
    expect(distributeCents([1, 1, 1], 2)).toEqual(distributeCents([1, 1, 1], 2))
  })

  it('整除时每组都是精确值，不需要分配尾差', () => {
    expect(distributeCents([300, 700], 1000)).toEqual([300, 700])
    expect(distributeCents([5000, 5000], 15000)).toEqual([7500, 7500])
    expect(distributeCents([1, 1, 1], 100)).toEqual([34, 33, 33])
  })

  it('输入金额全为 0 时返回等长全 0，不出现除零', () => {
    const result = distributeCents([0, 0, 0], 15002)

    expect(result).toEqual([0, 0, 0])
    expect(result.every((value) => Number.isInteger(value) && value >= 0)).toBe(true)
  })

  it('目标合计为 0 或负数时返回等长全 0', () => {
    expect(distributeCents([100, 200], 0)).toEqual([0, 0])
    expect(distributeCents([100, 200], -5)).toEqual([0, 0])
    expect(distributeCents([0, 0], 0)).toEqual([0, 0])
  })

  it('结果长度与输入一致，元素为非负整数', () => {
    expect(distributeCents([], 100)).toEqual([])

    const result = distributeCents([3333, 3333, 3334], 15002)
    expect(result).toHaveLength(3)
    expect(result.every((value) => Number.isInteger(value) && value >= 0)).toBe(true)
    expect(result.reduce((sum, value) => sum + value, 0)).toBe(15002)
  })
})
