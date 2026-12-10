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
 * 做法：先按比例向下取整拿到整数部分，再把差额逐分发给小数部分最大的组
 * （小数部分相同按索引升序，保证同样的输入永远得到同样的结果），
 * 于是 `sum(result) === targetTotal` 严格成立。
 *
 * @param amounts 原始本币金额（非负整数分）
 * @param targetTotal 目标币种合计（整数分）
 * @returns 与 `amounts` 等长的非负整数数组；输入全 0 或目标合计非正时全 0
 */
export function distributeCents(amounts: number[], targetTotal: number): number[] {
  const sanitized = amounts.map((amount) =>
    Number.isFinite(amount) && amount > 0 ? Math.round(amount) : 0,
  )
  const totalAmount = sanitized.reduce((sum, amount) => sum + amount, 0)
  // 没有可分配的基数，或目标合计非正：按「全 0」收口，避免除零得到 NaN
  if (totalAmount <= 0 || !Number.isFinite(targetTotal) || targetTotal <= 0) {
    return sanitized.map(() => 0)
  }

  // 理想份额：先取整数部分，余下的「单位数」按小数部分大小补
  const shares = sanitized.map((amount) => (amount * targetTotal) / totalAmount)
  const result = shares.map((share) => Math.floor(share))
  let remainder = targetTotal - result.reduce((sum, value) => sum + value, 0)

  const order = shares
    .map((share, index) => ({ index, fraction: share - Math.floor(share) }))
    .sort((left, right) => right.fraction - left.fraction || left.index - right.index)

  for (let cursor = 0; cursor < order.length && remainder > 0; cursor += 1) {
    const slot = order[cursor]
    if (!slot) {
      break
    }
    result[slot.index] = (result[slot.index] ?? 0) + 1
    remainder -= 1
  }
  // 浮点误差的极端情形（余数超过组数）：全部落在小数部分最大的组上，
  // 宁可让这一组分得多 1 分以上，也绝不让合计与目标差 1 分
  if (remainder > 0) {
    const slot = order[0]
    if (slot) {
      result[slot.index] = (result[slot.index] ?? 0) + remainder
    }
  }
  return result
}
