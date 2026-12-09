/**
 * CSV 工具：解析（导入预览）与下载（导出）。
 * 不引入第三方依赖：解析只覆盖契约用到的格式——逗号分隔、双引号包裹、
 * 引号内可含逗号/换行、`""` 表示一个引号；同时兼容 BOM 与 CRLF。
 */

/** 单次导入的行数上限（不含表头），与 `apps/api/API.md` 一致 */
export const CSV_MAX_IMPORT_ROWS = 500

export interface CsvParseResult {
  /** 解析出的行，每行是字段数组；表头不计入 `rows` 之外的额外处理 */
  rows: string[][]
  /** 解析失败原因，可读中文；无错误为 null */
  error: string | null
}

/** 去掉 UTF-8 BOM，避免首列表头取到 `\uFEFFid` */
export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/**
 * 解析 CSV 文本。
 * 逐字符扫描以正确处理引号内的逗号与换行；引号未闭合、字段数为 0 时返回错误。
 */
export function parseCsv(text: string): CsvParseResult {
  const source = stripBom(text)
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let fieldStarted = false

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index] as string

    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        field += char
      }
      continue
    }

    if (char === '"' && !fieldStarted) {
      quoted = true
      fieldStarted = true
      continue
    }
    if (char === ',') {
      row.push(field)
      field = ''
      fieldStarted = true
      continue
    }
    if (char === '\r') {
      continue
    }
    if (char === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
      fieldStarted = false
      continue
    }
    field += char
    fieldStarted = true
  }

  if (quoted) {
    return { rows, error: 'CSV 存在未闭合的双引号，请检查引号是否成对' }
  }

  if (fieldStarted || field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }

  const cleaned = rows.filter((item) => item.some((cell) => cell.trim().length > 0))
  if (cleaned.length === 0) {
    return { rows: [], error: 'CSV 内容为空' }
  }
  return { rows: cleaned, error: null }
}

/** 数据行数（不含表头），用于导入前的行数上限校验 */
export function countCsvDataRows(text: string): number {
  const { rows, error } = parseCsv(text)
  if (error) {
    return 0
  }
  return Math.max(0, rows.length - 1)
}

/** 导入前的本地校验：返回可读提示，通过时返回 null */
export function validateCsvImport(text: string): string | null {
  if (!text.trim()) {
    return '请粘贴 CSV 内容或选择本地文件'
  }
  const { rows, error } = parseCsv(text)
  if (error) {
    return error
  }
  if (rows.length < 2) {
    return 'CSV 只有表头，没有可导入的数据行'
  }
  const dataRows = rows.length - 1
  if (dataRows > CSV_MAX_IMPORT_ROWS) {
    return `单次最多导入 ${CSV_MAX_IMPORT_ROWS} 行，当前 ${dataRows} 行，请拆分后再导入`
  }
  return null
}

/** 读取表头列名（已去空白），用于导入前的结构性预检；解析失败时返回空数组 */
export function csvHeaderColumns(text: string): string[] {
  const { rows, error } = parseCsv(text)
  if (error) {
    return []
  }
  const header = rows[0] ?? []
  return header.map((cell) => cell.trim())
}

/**
 * 返回缺失的必需列（大小写不敏感比较），全部存在时返回空数组。
 * 只判断「表头是否齐」这一结构问题，字段取值是否合法一律交给服务端裁决。
 */
export function missingCsvColumns(
  header: readonly string[],
  required: readonly string[],
): string[] {
  const present = new Set(header.map((cell) => cell.trim().toLowerCase()))
  return required.filter((column) => !present.has(column.toLowerCase()))
}

/** 由 CSV 文本触发浏览器下载；不依赖任何第三方库 */
export function downloadCsv(filename: string, csv: string): void {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const urlApi = URL as typeof URL & {
    createObjectURL?: (blob: Blob) => string
    revokeObjectURL?: (url: string) => void
  }
  if (typeof urlApi.createObjectURL !== 'function') {
    // 非浏览器环境（例如单元测试）：不触发下载，避免抛错
    return
  }
  const href = urlApi.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = href
  link.download = filename
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
  urlApi.revokeObjectURL?.(href)
}

/** 组装导出文件名：`前缀-起-止.csv`，日期缺省时回落到当天 */
export function csvFileName(prefix: string, from: string, to: string, today: string): string {
  const start = from || today
  const end = to || today
  return `${prefix}-${start}-${end}.csv`
}
