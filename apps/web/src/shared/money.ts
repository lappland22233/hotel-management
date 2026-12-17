/**
 * 金额展示工具。
 * 契约中金额一律为非负整数「分」，币种为 ISO 4217 三字母大写代码。
 * 表单按「元」输入，提交前换算为分。
 */

/*
 * 模块补充说明（shared/money.ts）：
 * 1. 分/元互转：内部计算与存储一律用整数分，只有展示与表单输入才涉及元，规避浮点误差累积；
 * 2. 金额格式化：按币种输出本地化货币文案，非法币种回落到 CNY，保证 UI 不出现空白金额；
 * 3. 分组合计分摊：图表把「本币合计」折算成「目标币种合计」后需要把差额精确分摊到各组，
 *    用最大余数法 + BigInt 整数运算保证各组之和严格等于目标合计（详见函数注释）。
 */

/** 分 → 元（保留两位小数） */
// 入参：整数分；返回以元为单位的数值（可能含两位小数），用于展示或回填表单
export function centsToYuan(cents: number): number {
  // 先取整到分（防止传入小数分）再除以 100，除以 100 在两位小数范围内是精确的十进制等价运算
  return Math.round(cents) / 100
}

/** 元 → 分（四舍五入到整数分） */
// 入参：用户输入的元金额（可能带多位小数）；返回整数分，作为提交给后端的唯一形态
export function yuanToCents(yuan: number): number {
  // 加极小值抵消二进制浮点误差，例如 1.005 * 100 = 100.49999999999999
  // 再用 Math.round 完成四舍五入到整分，避免 12.34 被截断成 1233 分
  return Math.round((yuan + Number.EPSILON) * 100)
}

/** 按币种格式化金额，用于展示「每晚参考价」等 */
// 入参：金额（整数分）与币种代码；返回带货币符号/代码的本地化文案
export function formatCurrency(cents: number, currency: string): string {
  // 校验币种：必须是三位大写字母的 ISO 4217 代码，否则回落 CNY，防止 Intl 抛错或展示乱码
  const code = currency && /^[A-Z]{3}$/.test(currency) ? currency : 'CNY'
  // 优先使用 Intl 做本地化格式化（自动处理符号位置、千分位、小数位）
  try {
    // 先转元再格式化，保证金额精度与展示一致（zh-CN 输出如 ¥1,234.00）
    return new Intl.NumberFormat('zh-CN', { style: 'currency', currency: code }).format(
      centsToYuan(cents),
    )
  } catch {
    // 运行环境不支持该币种时不抛错，退化为「数字 + 代码」的朴素展示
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
// 纯函数：不修改入参、不抛异常、结果稳定，便于图表与测试直接调用
export function distributeCents(amounts: number[], targetTotal: number): number[] {
  // 负数、非整数、NaN/Infinity 一律按 0 处理：函数保持纯，永不抛错
  // 说明：脏数据（如 -1 或 1.5）会让后续按比例分摊出现负数份额或非整数分，因此在入口就收敛
  const sanitized = amounts.map((amount) => (Number.isInteger(amount) && amount > 0 ? amount : 0))
  // 目标合计同样收敛到 [0, MAX_SAFE_INTEGER] 的整数，避免 BigInt 转换与回填失真
  const safeTarget = Number.isFinite(targetTotal)
    ? Math.min(Math.floor(targetTotal), Number.MAX_SAFE_INTEGER)
    : 0
  // 目标合计非正：按「全 0」收口，避免除零
  if (safeTarget <= 0) {
    // 与入参等长的全 0 结果，保持调用方按索引取值的正确性
    return sanitized.map(() => 0)
  }

  // 所有组的本币合计（BigInt 整数运算，避免大额累加越界或精度丢失）
  const totalAmount = sanitized.reduce((sum, amount) => sum + BigInt(amount), 0n)
  // 没有可分配的基数（全 0）：等长全 0
  if (totalAmount <= 0n) {
    // 全 0 结果：无金额可分，直接返回，避免除以 0
    return sanitized.map(() => 0)
  }
  // 目标合计转为 BigInt，供后续整除运算使用
  const target = BigInt(safeTarget)

  // 整数版理想份额：whole 为向下取整的商，fraction 为余数（等价于「小数部分」排序键）
  const quotas = sanitized.map((amount) => {
    // 交叉相乘 amount * target 后再除以总额，避免先做除法产生小数
    const scaled = BigInt(amount) * target
    // whole：该组应得的整数分；fraction：被舍掉的余数，用于后续补差排序
    return { whole: scaled / totalAmount, fraction: scaled % totalAmount }
  })
  // 先按整数份额初始化结果（此时各组之和 <= 目标合计）
  const result = quotas.map((quota) => Number(quota.whole))
  // 整除性质保证 sum(whole) <= target，故差额 non-negative 且必然小于组数
  const assigned = quotas.reduce((sum, quota) => sum + quota.whole, 0n)
  // 待分配的差额（分）：等于目标合计减去已分配的整数份额总和
  let remainder = Number(target - assigned)

  // 排序键：按余数从大到小（余数越大说明被舍掉的部分越多，应优先补 1 分）
  const order = quotas
    // 带上原始索引，排序后仍能定位回结果数组的位置
    .map((quota, index) => ({ index, fraction: quota.fraction }))
    // 比较函数：余数大者在前；余数相同则按索引升序，保证结果确定可复现
    .sort((left, right) => {
      // 余数不同：降序排列
      if (left.fraction !== right.fraction) {
        // BigInt 不支持直接用减法返回 number，因此显式返回 -1 / 1
        return left.fraction > right.fraction ? -1 : 1
      }
      // 余数相同：按原始索引升序，确保「相同输入永远相同输出」
      return left.index - right.index
    })

  // 逐分补差：每次给当前余数最大的组加 1 分，直到差额分配完毕
  for (let cursor = 0; cursor < order.length && remainder > 0; cursor += 1) {
    // 取出当前待补的组（含原始索引）
    const slot = order[cursor]
    // 防御式判空：满足类型安全，同时避免越界访问
    if (!slot) {
      // 无可用槽位则终止循环，防止死循环
      break
    }
    // 给该组补 1 分（原值理论上存在，?? 0 只是类型兜底）
    result[slot.index] = (result[slot.index] ?? 0) + 1
    // 差额减 1，循环条件据此结束
    remainder -= 1
  }
  // 返回各组金额，保证 sum(result) === safeTarget
  return result
}
