/**
 * CSV 输出辅助（RFC 4180）。
 *
 * 契约要求导出为 `text/csv; charset=utf-8` 且带 BOM：Excel 与部分表格工具按 BOM
 * 判定 UTF-8，否则中文表头会乱码。行分隔符统一用 CRLF，字段内出现逗号、双引号、
 * 换行或首尾空白时加双引号并把内部引号翻倍。
 */

/** UTF-8 BOM；拼接在导出内容最前面。 */
export const CSV_BOM = '\uFEFF'

const NEEDS_QUOTE = /[",\r\n]/

/** 转义单个字段。 */
export function csvCell(value: string | number): string {
  const text = String(value)
  if (NEEDS_QUOTE.test(text) || text !== text.trim()) {
    return `"${text.replace(/"/g, '""')}"`
  }
  return text
}

/** 转义一行；空数组表示一个空行。 */
export function csvLine(cells: Array<string | number>): string {
  return cells.map(csvCell).join(',')
}

/** 拼装完整 CSV 文本（含 BOM 与结尾换行）；空数组元素输出为空行。 */
export function toCsvText(rows: Array<Array<string | number>>): string {
  return `${CSV_BOM}${rows.map(csvLine).join('\r\n')}\r\n`
}

/** 分（整数）→ 元，固定两位小数。 */
export function centsToYuan(cents: number): string {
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
export function parseCsv(text: string): string[][] {
  const input = text.startsWith(CSV_BOM) ? text.slice(1) : text
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let index = 0

  const endField = (): void => {
    row.push(field)
    field = ''
  }
  const endRow = (): void => {
    endField()
    rows.push(row)
    row = []
  }

  while (index < input.length) {
    const char = input[index]!
    if (inQuotes) {
      if (char === '"') {
        if (input[index + 1] === '"') {
          field += '"'
          index += 2
          continue
        }
        inQuotes = false
        index += 1
        continue
      }
      field += char
      index += 1
      continue
    }
    if (char === '"') {
      inQuotes = true
      index += 1
      continue
    }
    if (char === ',') {
      endField()
      index += 1
      continue
    }
    if (char === '\r') {
      index += input[index + 1] === '\n' ? 2 : 1
      endRow()
      continue
    }
    if (char === '\n') {
      index += 1
      endRow()
      continue
    }
    field += char
    index += 1
  }

  // 结尾没有换行时补上最后一行；以换行结尾时不会多出空行
  if (field !== '' || row.length > 0) {
    endRow()
  }
  return rows
}

/** 拆分 `a|b|c` 形式的列表列：去空白、丢弃空项。 */
export function splitListCell(value: string): string[] {
  return value
    .split('|')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
}

/** 列表列的反向写法：数组用 `|` 连接，供导出与解析往返一致。 */
export function joinListCell(values: readonly string[]): string {
  return values.join('|')
}
