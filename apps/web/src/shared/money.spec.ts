/*
 * 【测试目标详述】金额工具（shared/money.ts）的换算、格式化与「最大余数法」分摊：
 * 1) centsToYuan / yuanToCents：分与元互转，元转分四舍五入到整数分；
 * 2) formatCurrency：按币种格式化，非法币种回退 CNY 且不抛错；
 * 3) distributeCents：按比例把一笔总额拆到多个子项，要求合计严格等于目标，
 *    因此用整数运算 + 尾差按小数剩余从大到小（相同则索引升序）补齐，
 *    并覆盖除零、负数、非整数、非有限值、超出安全整数等极端输入。
 * 这是账务正确性的底线测试：任何 1 分误差都会被财务对账放大。
 */
/**
 * 金额换算与格式化测试。
 */
// 引入 vitest 原语
import { describe, expect, it } from 'vitest'

// 导入被测的四个金额工具函数
import { centsToYuan, distributeCents, formatCurrency, yuanToCents } from './money'

// 分组：分与元的双向换算
describe('centsToYuan / yuanToCents', () => {
  // 用例：正常金额在两个单位之间转换时保持两位精度
  it('分与元互转保留两位精度', () => {
    // 68000 分 = 680 元，验证整元不出现多余小数
    expect(centsToYuan(68000)).toBe(680)
    // 5050 分 = 50.5 元，验证带角分的金额精确表达
    expect(centsToYuan(5050)).toBe(50.5)
    // 680 元 = 68000 分
    expect(yuanToCents(680)).toBe(68000)
    // 50.5 元 = 5050 分，双向一致
    expect(yuanToCents(50.5)).toBe(5050)
  })

  // 用例：元转分必须落到整数分，采用四舍五入避免累计误差
  it('元转分四舍五入到整数分', () => {
    // 1.005 元按四舍五入应为 101 分（经典浮点误差用例）
    expect(yuanToCents(1.005)).toBe(101)
    // 0.004 元不足半分，舍入为 0 分
    expect(yuanToCents(0.004)).toBe(0)
    // 断言：结果始终是整数，保证数据库里的金额字段是整数分
    expect(Number.isInteger(yuanToCents(12.345))).toBe(true)
  })
})

// 分组：formatCurrency —— 面向展示的币种格式化
describe('formatCurrency', () => {
  // 用例：按币种输出货币符号与数值
  it('按币种格式化金额', () => {
    // 格式化 68000 分（¥680.00）为 CNY 文本
    const cny = formatCurrency(68000, 'CNY')
    // 断言：文本包含数值 680（不同 locale 的小数位与分隔符可能不同，故用包含断言）
    expect(cny).toContain('680')
    // 断言：文本包含人民币符号 ¥，说明币种被正确应用
    expect(cny).toContain('¥')
  })

  // 用例：币种参数非法时应降级为 CNY 而不是抛错，避免渲染层崩溃
  it('币种非法时回退到 CNY，不抛错', () => {
    // 小写 cny 不是合法币种码，但必须仍能格式化出金额
    expect(formatCurrency(100, 'cny')).toContain('1')
    // 空币种串同样降级处理，不允许出现 Invalid 文本
    expect(formatCurrency(100, '')).toContain('1')
  })
})

/**
 * 最大余数法分配：跨币种折算后每组独立四舍五入会让合计差 1 分（150.02 → 150.03），
 * 这里把尾差按小数部分从大到小补齐，保证合计严格等于目标。
 */
// 分组：distributeCents —— 分摊算法（账务核心）
describe('distributeCents', () => {
  // 用例：按比例拆分并把尾差补齐，合计严格等于目标
  it('按比例拆分并把尾差补齐，合计严格等于目标', () => {
    // 理想值：100×3/201 ≈ 1.4925、100×3/201 ≈ 1.4925、1×3/201 ≈ 0.0149
    // 理想值：100×3/201 ≈ 1.4925、100×3/201 ≈ 1.4925、1×3/201 ≈ 0.0149
    // 按权重 [100, 100, 1] 把 3 分拆成三份，模拟极不均匀的权重
    const result = distributeCents([100, 100, 1], 3)

    // 断言：三份之和恰好为 3，不允许出现「少一分 / 多一分」
    expect(result.reduce((sum, value) => sum + value, 0)).toBe(3)
    // 小数部分最大的第 0 组分到唯一的那 1 分尾差；每组误差都不超过 1 分
    // 小数部分最大的第 0 组分到唯一的那 1 分尾差；每组误差都不超过 1 分
    // 断言：具体分配为 [2, 1, 0]，兼顾合计正确与按权重排序的公平性
    expect(result).toEqual([2, 1, 0])
  })

  // 用例：小数剩余相同时按索引升序分配，保证结果稳定可复现
  it('小数部分相同时按索引升序分配，结果稳定', () => {
    // 三组小数部分都相同（0.5），余下的 1 分给索引最小的
    // 三组小数部分都相同（0.5），余下的 1 分给索引最小的
    // 断言：权重相同（[5,5]）时余下的 1 分给索引 0，避免结果随机抖动
    expect(distributeCents([5, 5], 1)).toEqual([1, 0])
    // 1/3 的理想值都是 0.3333，余下 2 分按索引顺序给前两组
    // 1/3 的理想值都是 0.3333，余下 2 分按索引顺序给前两组
    // 断言：余下 2 分依次给索引 0、1，顺序稳定
    expect(distributeCents([1, 1, 1], 2)).toEqual([1, 1, 0])
    // 同一输入多次调用结果一致
    // 同一输入多次调用结果一致
    // 断言：两次调用结果完全相等，说明算法无随机性与状态残留
    expect(distributeCents([1, 1, 1], 2)).toEqual(distributeCents([1, 1, 1], 2))
  })

  // 用例：能被整除时每组都是精确值，不需要分配尾差
  it('整除时每组都是精确值，不需要分配尾差', () => {
    // 300:700 分 1000 恰好整除
    expect(distributeCents([300, 700], 1000)).toEqual([300, 700])
    // 5000:5000 分 15000 整除，每组 7500
    expect(distributeCents([5000, 5000], 15000)).toEqual([7500, 7500])
    // 1:1:1 分 100 分不整除，前一组多拿 1 分，合计仍为 100
    expect(distributeCents([1, 1, 1], 100)).toEqual([34, 33, 33])
  })

  // 用例：输入金额全为 0 时不能出现除零，应返回等长全 0
  it('输入金额全为 0 时返回等长全 0，不出现除零', () => {
    // 权重全 0，目标是 15002 分，总和为 0 属于退化输入
    const result = distributeCents([0, 0, 0], 15002)

    // 断言：返回等长全 0，说明除零被显式处理
    expect(result).toEqual([0, 0, 0])
    // 断言：元素都是非负整数，保证结果可直接入库
    expect(result.every((value) => Number.isInteger(value) && value >= 0)).toBe(true)
  })

  // 用例：目标合计为 0 或负数时全部返回 0，不允许出现负金额分摊
  it('目标合计为 0 或负数时返回等长全 0', () => {
    // 目标 0：没有任何金额可分
    expect(distributeCents([100, 200], 0)).toEqual([0, 0])
    // 目标为负：视为非法输入，全部归零而不是产生负数
    expect(distributeCents([100, 200], -5)).toEqual([0, 0])
    // 权重与目标都为 0 的组合也安全返回
    expect(distributeCents([0, 0], 0)).toEqual([0, 0])
  })

  // 用例：输出长度必须与输入一致，元素为非负整数
  it('结果长度与输入一致，元素为非负整数', () => {
    // 空权重数组：返回空数组而不是抛错或返回 [0]
    expect(distributeCents([], 100)).toEqual([])

    // 三组不规则权重，目标 15002 分，模拟报表按房间分摊
    const result = distributeCents([3333, 3333, 3334], 15002)
    // 断言：长度与输入一致，调用方按下标取值不会越界
    expect(result).toHaveLength(3)
    // 断言：元素为非负整数
    expect(result.every((value) => Number.isInteger(value) && value >= 0)).toBe(true)
    // 断言：合计严格等于 15002
    expect(result.reduce((sum, value) => sum + value, 0)).toBe(15002)
  })

  // 用例：靠近 Number.MAX_SAFE_INTEGER 的金额也不能多出 1 分（浮点精度陷阱）
  it('接近 Number.MAX_SAFE_INTEGER 的金额也不会多出 1 分', () => {
    // 取 JS 安全整数上限作为权重基值
    const max = Number.MAX_SAFE_INTEGER
    // 两份权重都是上限，目标是上限本身，浮点实现极易算成 2×目标
    const result = distributeCents([max, max], max)

    // 浮点实现下 2 份初值之和可能超过目标，这里要求严格相等且没有负数
    // 浮点实现下 2 份初值之和可能超过目标，这里要求严格相等且没有负数
    // 断言：合计严格等于 MAX_SAFE_INTEGER，不允许因浮点舍入溢出 1 分
    expect(result.reduce((sum, value) => sum + value, 0)).toBe(max)
    // 断言：长度仍为 2
    expect(result).toHaveLength(2)
    // 断言：元素为安全范围内的非负整数
    expect(result.every((value) => Number.isInteger(value) && value >= 0)).toBe(true)
  })

  // 用例：总和超出安全整数的输入，合计仍必须严格等于目标
  it('大额且总和超出安全整数的输入，合计仍严格等于目标', () => {
    // 三份权重之和略大于目标，制造「总和 > 目标」的极端场景
    const result = distributeCents([9007199254740001, 9007199254740002, 1], 9007199254740000)

    // 断言：长度与输入一致
    expect(result).toHaveLength(3)
    // 断言：元素为非负整数
    expect(result.every((value) => Number.isInteger(value) && value >= 0)).toBe(true)
    // 断言：合计严格等于目标 9007199254740000，说明实现用整数运算规避了浮点误差
    expect(result.reduce((sum, value) => sum + value, 0)).toBe(9007199254740000)
  })

  // 用例：浮点误差敏感的三分法（回归用例，防止算法被改回浮点实现）
  it('浮点误差敏感的三分法合计不会多出 1 分（回归）', () => {
    // 三组接近但不等的权重，目标 15002 分
    const result = distributeCents([3333, 3333, 3334], 15002)

    // 断言：合计严格为 15002，先守住账务底线
    expect(result.reduce((sum, value) => sum + value, 0)).toBe(15002)
    // 理想值 5000.1666 / 5000.1666 / 5001.6668，向下取整后余 1 分给余数最大的第 3 组
    // 理想值 5000.1666 / 5000.1666 / 5001.6668，向下取整后余 1 分给余数最大的第 3 组
    // 断言：具体分配为 [5000, 5000, 5002]，锁定「余数最大者得尾差」的实现细节
    expect(result).toEqual([5000, 5000, 5002])
  })

  // 用例：边界组合（空数组、全 0、目标为 0）都返回等长全 0
  it('边界：空数组、全 0、目标合计为 0 都返回等长全 0', () => {
    // 空数组 + 目标 0
    expect(distributeCents([], 0)).toEqual([])
    // 空数组 + 非零目标，仍返回空数组
    expect(distributeCents([], 15002)).toEqual([])
    // 两组全 0 权重 + 目标 0
    expect(distributeCents([0, 0], 0)).toEqual([0, 0])
    // 三组全 0 权重 + 非零目标
    expect(distributeCents([0, 0, 0], 15002)).toEqual([0, 0, 0])
    // 非零权重但目标为 0
    expect(distributeCents([100, 200], 0)).toEqual([0, 0])
  })

  // 用例：负数、非整数、非有限金额一律按 0 处理，不抛错
  it('负数、非整数、非有限金额按 0 处理，不抛错', () => {
    // [100, -50, 12.5] 中只有 100 视为有效权重，因此整笔 100 分都给第 0 组
    expect(distributeCents([100, -50, 12.5], 100)).toEqual([100, 0, 0])
    // NaN 与 Infinity 都被视为 0，唯一有效权重 30 拿走全部 60 分
    expect(distributeCents([Number.NaN, Number.POSITIVE_INFINITY, 30], 60)).toEqual([0, 0, 60])
    // 全为负数时没有有效权重，结果为全 0
    expect(distributeCents([-1, -2], 10)).toEqual([0, 0])
  })

  // 用例：曾被旧浮点实现算错 1 分的真实输入（回归用例）
  it('旧浮点实现会多出 1 分的真实输入（回归）', () => {
    // 该输入下 `amount * target / total` 的浮点商被向下取整后之和已超过目标，
    // 该输入下 `amount * target / total` 的浮点商被向下取整后之和已超过目标，
    // 只补正差额的写法会得到 9007199093684239；整数运算必须严格等于目标
    // 只补正差额的写法会得到 9007199093684239；整数运算必须严格等于目标
    // 用三组超大权重与目标调用分摊
    const result = distributeCents(
      // 权重接近 9e15，浮点精度已无法区分 1 分差异
      [9007199093776169, 9007199093675244, 9007199093294262],
      // 目标比权重和略小，制造向下取整后超额的场景
      9007199093684238,
      // 结束调用参数
    )

    // 断言：结果元素为非负整数
    expect(result.every((value) => Number.isInteger(value) && value >= 0)).toBe(true)
    // 断言：合计严格等于目标 9007199093684238，回归守住「不多也不少一分」
    expect(result.reduce((sum, value) => sum + value, 0)).toBe(9007199093684238)
  })
})
