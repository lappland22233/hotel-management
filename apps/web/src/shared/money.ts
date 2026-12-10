/**
 * 金额展示工具。
 * 契约中金额一律为非负整数「分」，币种为 ISO 4217 三字母大写代码。
 * 表单按「元」输入，提交前换算为分。
 */

/** 分 → 元（保留两位小数） */
export function centsToYuan(cents: number): number {
  return Math.round(cents) / 100
}

/** 元 → 分（四舍五入到整数分） */
export function yuanToCents(yuan: number): number {
  // 加极小值抵消二进制浮点误差，例如 1.005 * 100 = 100.49999999999999
  return Math.round((yuan + Number.EPSILON) * 100)
}

/** 按币种格式化金额，用于展示「每晚参考价」等 */
export function formatCurrency(cents: number, currency: string): string {
  const code = currency && /^[A-Z]{3}$/.test(currency) ? currency : 'CNY'
  try {
    return new Intl.NumberFormat('zh-CN', { style: 'currency', currency: code }).format(
      centsToYuan(cents),
    )
  } catch {
    return `${centsToYuan(cents).toFixed(2)} ${code}`
  }
}

/**
 * 最大余数法（Largest Remainder / Hare quota）把目标合计分摊到各组。
 *
 * 场景：图表要把本币分组合计折算成目标币种，若每组各自
 * `Math.round(amount / total * target)`，四舍五入的零头会累积：
 * 三组各自向上取整后合计就多出 1 分（150.02 → 150.03），与 KPI 对不上。
 *
 * 做法：全程用 `BigInt` 做整数运算，先按比例整除拿到整数部分与余数，再把差额逐分
 * 发给余数最大的组（余数相同按索引升序，保证同样的输入永远得到同样的结果），
 * 于是 `sum(result) === targetTotal` 严格成立。
 *
 * 之所以不走浮点：`amount * target / total` 在合法安全整数范围内也可能算出
 * 略大于真实值的商（例如接近 `Number.MAX_SAFE_INTEGER` 时），向下取整后各组初值
 * 之和反而**超过** `targetTotal`，此时只补正差额的写法就会让合计多 1 分。
 * 整除性质保证 `sum(q) <= targetTotal` 恒成立，从根上排除这种情形。
 *
 * @param amounts 原始本币金额（非负整数分）
 * @param targetTotal 目标币种合计（整数分）
 * @returns 与 `amounts` 等长的非负整数数组；输入全 0 或目标合计非正时全 0
 */
export function distributeCents(amounts: number[], targetTotal: number): number[] {
  // 负数、非整数、NaN/Infinity 一律按 0 处理：函数保持纯，永不抛错
  const sanitized = amounts.map((amount) => (Number.isInteger(amount) && amount > 0 ? amount : 0))
  // 目标合计同样收敛到 [0, MAX_SAFE_INTEGER] 的整数，避免 BigInt 转换与回填失真
  const safeTarget = Number.isFinite(targetTotal)
    ? Math.min(Math.floor(targetTotal), Number.MAX_SAFE_INTEGER)
    : 0
  // 目标合计非正：按「全 0」收口，避免除零
  if (safeTarget <= 0) {
    return sanitized.map(() => 0)
  }

  const totalAmount = sanitized.reduce((sum, amount) => sum + BigInt(amount), 0n)
  // 没有可分配的基数（全 0）：等长全 0
  if (totalAmount <= 0n) {
    return sanitized.map(() => 0)
  }
  const target = BigInt(safeTarget)

  // 整数版理想份额：whole 为向下取整的商，fraction 为余数（等价于「小数部分」排序键）
  const quotas = sanitized.map((amount) => {
    const scaled = BigInt(amount) * target
    return { whole: scaled / totalAmount, fraction: scaled % totalAmount }
  })
  const result = quotas.map((quota) => Number(quota.whole))
  // 整除性质保证 sum(whole) <= target，故差额 non-negative 且必然小于组数
  const assigned = quotas.reduce((sum, quota) => sum + quota.whole, 0n)
  let remainder = Number(target - assigned)

  const order = quotas
    .map((quota, index) => ({ index, fraction: quota.fraction }))
    .sort((left, right) => {
      if (left.fraction !== right.fraction) {
        return left.fraction > right.fraction ? -1 : 1
      }
      return left.index - right.index
    })

  for (let cursor = 0; cursor < order.length && remainder > 0; cursor += 1) {
    const slot = order[cursor]
    if (!slot) {
      break
    }
    result[slot.index] = (result[slot.index] ?? 0) + 1
    remainder -= 1
  }
  return result
}
