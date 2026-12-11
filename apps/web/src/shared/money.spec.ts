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

  it('接近 Number.MAX_SAFE_INTEGER 的金额也不会多出 1 分', () => {
    const max = Number.MAX_SAFE_INTEGER
    const result = distributeCents([max, max], max)

    // 浮点实现下 2 份初值之和可能超过目标，这里要求严格相等且没有负数
    expect(result.reduce((sum, value) => sum + value, 0)).toBe(max)
    expect(result).toHaveLength(2)
    expect(result.every((value) => Number.isInteger(value) && value >= 0)).toBe(true)
  })

  it('大额且总和超出安全整数的输入，合计仍严格等于目标', () => {
    const result = distributeCents([9007199254740001, 9007199254740002, 1], 9007199254740000)

    expect(result).toHaveLength(3)
    expect(result.every((value) => Number.isInteger(value) && value >= 0)).toBe(true)
    expect(result.reduce((sum, value) => sum + value, 0)).toBe(9007199254740000)
  })

  it('浮点误差敏感的三分法合计不会多出 1 分（回归）', () => {
    const result = distributeCents([3333, 3333, 3334], 15002)

    expect(result.reduce((sum, value) => sum + value, 0)).toBe(15002)
    // 理想值 5000.1666 / 5000.1666 / 5001.6668，向下取整后余 1 分给余数最大的第 3 组
    expect(result).toEqual([5000, 5000, 5002])
  })

  it('边界：空数组、全 0、目标合计为 0 都返回等长全 0', () => {
    expect(distributeCents([], 0)).toEqual([])
    expect(distributeCents([], 15002)).toEqual([])
    expect(distributeCents([0, 0], 0)).toEqual([0, 0])
    expect(distributeCents([0, 0, 0], 15002)).toEqual([0, 0, 0])
    expect(distributeCents([100, 200], 0)).toEqual([0, 0])
  })

  it('负数、非整数、非有限金额按 0 处理，不抛错', () => {
    expect(distributeCents([100, -50, 12.5], 100)).toEqual([100, 0, 0])
    expect(distributeCents([Number.NaN, Number.POSITIVE_INFINITY, 30], 60)).toEqual([0, 0, 60])
    expect(distributeCents([-1, -2], 10)).toEqual([0, 0])
  })

  it('旧浮点实现会多出 1 分的真实输入（回归）', () => {
    // 该输入下 `amount * target / total` 的浮点商被向下取整后之和已超过目标，
    // 只补正差额的写法会得到 9007199093684239；整数运算必须严格等于目标
    const result = distributeCents(
      [9007199093776169, 9007199093675244, 9007199093294262],
      9007199093684238,
    )

    expect(result.every((value) => Number.isInteger(value) && value >= 0)).toBe(true)
    expect(result.reduce((sum, value) => sum + value, 0)).toBe(9007199093684238)
  })
})
