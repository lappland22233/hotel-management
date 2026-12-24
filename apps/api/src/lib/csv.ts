/**
 * 模块职责（lib/csv.ts）：CSV 的导出与导入工具集。
 *
 * 导出侧（csvCell / csvLine / toCsvText / centsToYuan）：
 * 保证生成的文件能被 Excel 正确识别——带 UTF-8 BOM、CRLF 换行、按需加双引号；
 * 以 `=`、`+`、`-`、`@`、制表符或回车开头的单元格加前导单引号，防止公式注入。
 * 导入侧（parseCsv / splitListCell）：保证宽容解析，个别工具的不规范写法不至于让整份文件失败。
 * 金额约定：库内以「分」为单位存整数（规避浮点误差），导出时统一转成两位小数的「元」字符串。
 * 列表列约定：多值字段用 `|` 分隔（因为 `,` 是 CSV 分隔符，`|` 不冲突）。
 */
/**
 * CSV 输出辅助（RFC 4180）。
 *
 * 契约要求导出为 `text/csv; charset=utf-8` 且带 BOM：Excel 与部分表格工具按 BOM
 * 判定 UTF-8，否则中文表头会乱码。行分隔符统一用 CRLF，字段内出现逗号、双引号、
 * 换行或首尾空白时加双引号并把内部引号翻倍。
 */

/** UTF-8 BOM；拼接在导出内容最前面。 */
// 用转义写法 '\uFEFF' 而不是直接粘一个不可见字符：源码可读，也不会被编辑器当成文件头吞掉。
export const CSV_BOM = '\uFEFF'

// 需要加引号的字符集合：逗号（分隔符）、双引号（需转义）、CR / LF（会破坏行结构）。
// 提前编译成常量正则，供 csvCell 反复使用，避免每个单元格都新建一次 RegExp。
const NEEDS_QUOTE = /[",\r\n]/

// 公式注入触发字符：=、+、-、@ 以及制表符 / 回车。
// Excel 等表格工具会把以这些字符开头的单元格当作公式解析，可能执行恶意表达式（CSV Injection）。
const FORMULA_TRIGGER = /^[=+\-@\t\r]/

/**
 * 还原导出时为公式注入防护加上的前导单引号。
 * 只在「单引号后面紧跟公式触发字符」时去掉这一位，用户原文里后面不是触发字符的单引号保持不动。
 */
export function restoreCsvFormulaPrefix(value: string): string {
  if (value.startsWith("'") && FORMULA_TRIGGER.test(value.slice(1))) {
    return value.slice(1)
  }
  return value
}

/** 转义单个字段。 */
// 参数 value：单元格原始值（数字按字符串处理）。返回：可安全放进 CSV 行的文本。
// 规则：含逗号 / 引号 / 换行，或首尾带空白时，用双引号包裹并把内部引号翻倍（RFC 4180）；
// 首尾空白也要加引号，否则部分解析器会 trim 掉，导致「导出再导入」结果不一致。
// 公式注入防护：原始值以 = + - @ / 制表符 / 回车开头时，先加前导单引号再走上述引号规则，
// 使表格工具按纯文本展示而不执行公式；普通值仍保持原有 RFC 4180 转义不变。
export function csvCell(value: string | number): string {
  // 统一转字符串：数字走 JS 默认格式化（金额调用方已用 centsToYuan 转成定点小数）。
  const raw = String(value)
  // 命中公式触发字符：加前导单引号，强制表格工具按文本处理
  const text = FORMULA_TRIGGER.test(raw) ? `'${raw}` : raw
  // 命中特殊字符，或首尾存在空白（trim 后与原串不相等）。
  if (NEEDS_QUOTE.test(text) || text !== text.trim()) {
    // 包裹双引号，并把内部每个 " 替换成 ""（CSV 的双引号转义方式）。
    return `"${text.replace(/"/g, '""')}"`
  }
  // 普通值：原样输出，不加引号以减小文件体积。
  return text
}

/** 转义一行；空数组表示一个空行。 */
// 参数 cells：一行中的各列。返回：逗号连接的 CSV 行文本（不含行尾换行符）。
export function csvLine(cells: Array<string | number>): string {
  // 逐单元格转义后用逗号拼接；空数组得到空字符串，即一个空行。
  return cells.map(csvCell).join(',')
}

/** 拼装完整 CSV 文本（含 BOM 与结尾换行）；空数组元素输出为空行。 */
// 参数 rows：二维数据（第一行通常是表头）。返回：可直接作为响应体输出的完整 CSV 文本。
// 细节：BOM 放最前（Excel 据此判定 UTF-8，否则中文表头乱码）；行间用 CRLF；结尾也补一个 CRLF。
export function toCsvText(rows: Array<Array<string | number>>): string {
  // 模板拼接：BOM + 各行（CRLF 连接）+ 结尾 CRLF（部分表格工具要求最后一行也有换行）。
  return `${CSV_BOM}${rows.map(csvLine).join('\r\n')}\r\n`
}

/** 分（整数）→ 元，固定两位小数。 */
// 参数 cents：以「分」为单位的整数金额（库内存储方式）。返回：两位小数的「元」字符串，可直接进 CSV。
export function centsToYuan(cents: number): string {
  // 先除以 100 再 toFixed(2)：toFixed 返回字符串，可保证 1.5 输出为 "1.50"。
  return (cents / 100).toFixed(2)
}

/**
 * 解析 CSV（RFC 4180）：返回「行 → 单元格」的二维数组。
 *
 * 支持：
 * - 双引号包裹的字段，字段内可含逗号与换行；
 * - 引号内的 `""` 表示一个字面双引号；
 * - CRLF / LF / 单独的 CR 三种行分隔；
 * - 开头的 UTF-8 BOM 自动丢弃（Excel 保存的文件常带 BOM）。
 *
 * 实现为单次线性扫描的有限状态机，不依赖正则，因此内嵌换行不会把一行拆成两行。
 * 结尾换行不产生多余空行；引号外出现的引号、闭合引号后到分隔符之间的字符都按字面
 * 内容保留，宁可宽容解析，也不因为个别工具的写法差异直接拒绝整个文件。
 */
// 参数 text：完整 CSV 文本（可带 BOM，行分隔符可为 CRLF / LF / 单独的 CR）。返回：二维字符串数组（行 → 单元格）。
// 异常：不抛错——宁可宽容解析，遇到不规范写法按字面内容保留，具体合法性交给上层做字段级校验。
export function parseCsv(text: string): string[][] {
  // 去掉开头的 BOM（Excel 保存的 UTF-8 CSV 常带），否则第一列表头会挟带不可见字符。
  const input = text.startsWith(CSV_BOM) ? text.slice(1) : text
  // 结果集：每个元素是一行（字符串数组）。
  const rows: string[][] = []
  // 当前正在累积的一行。
  let row: string[] = []
  // 当前正在累积的字段内容。
  let field = ''
  // 是否处于双引号包裹的字段内部：决定逗号 / 换行是分隔符还是普通字符。
  let inQuotes = false
  // 线性扫描的下标。
  let index = 0

  // 收尾当前字段：把累积内容推入当前行并重置缓冲。用闭包避免重复代码。
  const endField = (): void => {
    // 压入字段：即使是空字符串也要压，否则空列会丢失，导致列数与表头对不上。
    row.push(field)
    // 重置缓冲，准备下一个字段。
    field = ''
  }
  // 收尾当前行：先收尾最后一个字段，再把行推入结果集并重置行缓冲。
  const endRow = (): void => {
    // 收尾最后一个字段。
    endField()
    // 推入结果集。
    rows.push(row)
    // 重置行缓冲。
    row = []
  }

  // 单次线性扫描的有限状态机：只有「引号内 / 引号外」两个状态。
  // 不用正则或 split 的原因：字段内可以合法地包含换行，正则很难正确处理这种边界。
  // 每个分支都显式推进下标，保证循环一定能结束。
  while (index < input.length) {
    // 取当前字符；`!` 断言下标合法（由 while 条件保证）。
    const char = input[index]!
    // 状态一：引号内——除引号外的所有字符（含逗号、换行）都算字段内容。
    if (inQuotes) {
      // 遇到引号：可能是转义的双引号，也可能是字段的结束引号。
      if (char === '"') {
        // 下一个字符也是引号：这是转义写法 ""，代表一个字面双引号。
        if (input[index + 1] === '"') {
          // 向字段追加一个双引号。
          field += '"'
          // 一次跳过两个字符。
          index += 2
          // 继续扫描。
          continue
        }
        // 单个引号：字段结束，退出引号态。
        inQuotes = false
        // 只前进一个字符（闭合引号本身不属于内容）。
        index += 1
        // 继续扫描。
        continue
      }
      // 普通字符（含逗号、\r、\n）：原样计入字段内容。
      field += char
      // 前进一个字符。
      index += 1
      // 继续扫描。
      continue
    }
    // 状态二：引号外——遇到引号说明一个带引号的字段开始。
    if (char === '"') {
      // 进入引号态（引号本身不计入内容）。
      inQuotes = true
      // 越过引号。
      index += 1
      // 继续扫描。
      continue
    }
    // 逗号：字段分隔符（只有引号外才会走到这里）。
    if (char === ',') {
      // 收尾当前字段。
      endField()
      // 越过逗号。
      index += 1
      // 继续扫描。
      continue
    }
    // CR：可能是 CRLF 的行尾，也可能是老式 Mac 的单独 CR。
    if (char === '\r') {
      // 下一个字符是 LF 就一并跳过（CRLF 只算一次换行），否则只跳 CR。
      index += input[index + 1] === '\n' ? 2 : 1
      // 收尾整行。
      endRow()
      // 继续扫描。
      continue
    }
    // LF：Unix 风格的行尾。
    if (char === '\n') {
      // 越过 LF。
      index += 1
      // 收尾整行。
      endRow()
      // 继续扫描。
      continue
    }
    // 普通字符：计入当前字段（引号外也可能出现无引号字段，如纯数字列）。
    field += char
    // 前进一个字符。
    index += 1
  }

  // 结尾没有换行时补上最后一行；以换行结尾时不会多出空行
  // 只有缓冲区里还有内容时才补最后一行：这样「以换行结尾」的文本不会多出一个空行。
  if (field !== '' || row.length > 0) {
    // 收尾最后一行。
    endRow()
  }
  // 返回解析结果。
  return rows
}

/** 拆分 `a|b|c` 形式的列表列：去空白、丢弃空项。 */
// 参数 value：形如 "大床|双床|套房" 的列表列。返回：去空白、去空项后的数组。
// 用途：CSV 单元格里表达多值（配套设施、标签等），用 | 分隔以避开 CSV 的逗号。
export function splitListCell(value: string): string[] {
  // 按竖线拆分。
  return value
    // 去掉每项首尾空白（Excel 手工编辑常带入空格）。
    .split('|')
    // 丢弃空项：尾部多余分隔符、连续分隔符都不会产生空字符串元素。
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
}

/** 列表列的反向写法：数组用 `|` 连接，供导出与解析往返一致。 */
// 参数 values：字符串数组（readonly 表示只读遍历，不修改入参）。返回：`|` 连接的列表列文本。
export function joinListCell(values: readonly string[]): string {
  // 与 splitListCell 互逆，保证导出的 CSV 能被自身解析回来（往返一致）。
  return values.join('|')
}
