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
