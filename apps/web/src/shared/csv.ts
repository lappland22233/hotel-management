/**
 * CSV 工具：解析（导入预览）与下载（导出）。
 * 不引入第三方依赖：解析只覆盖契约用到的格式——逗号分隔、双引号包裹、
 * 引号内可含逗号/换行、`""` 表示一个引号；同时兼容 BOM 与 CRLF。
 */

/*
 * 模块补充说明（shared/csv.ts）：
 * 1. parseCsv 为逐字符状态机，正确处理引号包裹字段、引号内逗号/换行、转义引号与 CRLF；
 * 2. 提供导入前的本地校验链：内容是否为空、是否只有表头、是否超过单次行数上限、表头必需列是否齐全；
 * 3. downloadCsv 通过 Blob + 临时 <a> 触发浏览器下载，并在非浏览器环境（单元测试）安全返回；
 * 4. csvFileName 统一导出文件命名，日期缺省时回落到当天，避免出现 `--.csv` 这类怪文件名。
 * 说明：本地只做「结构性问题」预检，字段取值是否合法一律交给服务端裁决。
 */

/** 单次导入的行数上限（不含表头），与 `apps/api/API.md` 一致 */
// 限制批量导入规模，避免超大文件导致解析与后端事务过慢、失败后难以回滚
export const CSV_MAX_IMPORT_ROWS = 500

// 解析结果：成功时 rows 有值且 error 为 null，失败时 error 为可读中文原因
export interface CsvParseResult {
  /** 解析出的行，每行是字段数组；表头不计入 `rows` 之外的额外处理 */
  // rows[0] 视为表头，其余为数据行；导入时由调用方按契约列序取值
  rows: string[][]
  /** 解析失败原因，可读中文；无错误为 null */
  // 用「结果 + 错误」而非抛异常，便于导入弹窗直接把提示展示在界面上
  error: string | null
}

/** 去掉 UTF-8 BOM，避免首列表头取到 `\uFEFFid` */
// Excel 导出的 CSV 常带 BOM，若不去掉会导致首列列名匹配失败，因此解析前必须先清洗
export function stripBom(text: string): string {
  // 首字符码位为 0xFEFF 时截掉第一个字符，否则原样返回
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/**
 * 解析 CSV 文本。
 * 逐字符扫描以正确处理引号内的逗号与换行；引号未闭合、字段数为 0 时返回错误。
 */
// 入参为原始 CSV 文本（可能带 BOM、CRLF）；返回行数组与可读错误
export function parseCsv(text: string): CsvParseResult {
  // 先去除 BOM，后续索引与内容才干净
  const source = stripBom(text)
  // 已完成的行集合
  const rows: string[][] = []
  // 正在累积的当前行（字段数组）
  let row: string[] = []
  // 正在累积的当前字段文本
  let field = ''
  // 是否处于「引号包裹」状态：此状态下逗号与换行都属于字段内容
  let quoted = false
  // 当前字段是否已开始（含空字符串字段的情况），用于收尾时判断是否需要补一个空字段
  let fieldStarted = false

  // 逐字符扫描，index 可能因处理转义引号而额外自增
  for (let index = 0; index < source.length; index += 1) {
    // 取出当前字符；noUncheckedIndexedAccess 下类型为 string | undefined，故断言为 string
    const char = source[index] as string

    // 引号内分支：只有双引号有特殊含义，其余字符（含逗号、换行）都是字段内容
    if (quoted) {
      // 当前字符是双引号时，需要区分「转义引号」与「结束引号」
      if (char === '"') {
        // 连续两个双引号表示一个字面量引号（CSV 转义规则）
        if (source[index + 1] === '"') {
          // 追加一个引号字符到字段
          field += '"'
          // 跳过紧随的第二个引号，避免被再次解析
          index += 1
        } else {
          // 单个引号表示引号包裹结束，后续字符恢复普通解析
          quoted = false
        }
      } else {
        // 普通字符（包括换行与逗号）直接计入字段，实现「引号内可含换行/逗号」
        field += char
      }
      // 引号内分支处理完毕，进入下一个字符
      continue
    }

    // 非引号状态下遇到双引号且当前字段尚未开始：说明该字段由引号包裹
    if (char === '"' && !fieldStarted) {
      // 进入引号状态
      quoted = true
      // 标记字段已开始，防止后续空内容被判为未开始
      fieldStarted = true
      // 引号本身不属于字段内容，跳过
      continue
    }
    // 逗号表示字段分隔：把已累积内容压入当前行
    if (char === ',') {
      // 收下当前字段（可能是空字符串，如 a,,b 的中间字段）
      row.push(field)
      // 重置字段缓冲
      field = ''
      // 新字段已开始（用空值继续累积）
      fieldStarted = true
      // 继续下一个字符
      continue
    }
    // 回车符直接忽略：这样 CRLF 与 LF 都能被正确处理，字段内不会残留 \r
    if (char === '\r') {
      // 跳过 \r，等待后续 \n 完成换行
      continue
    }
    // 换行符表示一行结束
    if (char === '\n') {
      // 收下本行最后一个字段
      row.push(field)
      // 整行压入结果集
      rows.push(row)
      // 重置行缓冲，开始下一行
      row = []
      // 重置字段缓冲
      field = ''
      // 新行的字段尚未开始，保证行首引号能被识别为包裹
      fieldStarted = false
      // 继续下一个字符
      continue
    }
    // 其余普通字符累加到当前字段
    field += char
    // 记录字段已开始，用于末尾判断是否需要补录最后一行
    fieldStarted = true
  }

  // 扫描结束仍处于引号状态：说明引号未成对，属结构性错误
  if (quoted) {
    // 返回已解析内容并给出明确修复提示
    return { rows, error: 'CSV 存在未闭合的双引号，请检查引号是否成对' }
  }

  // 文本末尾没有换行时，最后一个字段/行尚未被压入，需要在此补齐
  if (fieldStarted || field.length > 0 || row.length > 0) {
    // 收下最后一个字段
    row.push(field)
    // 把最后一行加入结果
    rows.push(row)
  }

  // 过滤全空白行：粘贴内容常带多余空行，保留会导致「空数据行」被当成有效数据提交
  const cleaned = rows.filter((item) => item.some((cell) => cell.trim().length > 0))
  // 清洗后无任何行：视为空内容，给出可读提示而非返回空数组让调用方自己猜
  if (cleaned.length === 0) {
    // 返回空内容错误
    return { rows: [], error: 'CSV 内容为空' }
  }
  // 正常返回清洗后的行
  return { rows: cleaned, error: null }
}

/** 数据行数（不含表头），用于导入前的行数上限校验 */
// 入参：CSV 原文；返回数据行数（解析失败时返回 0，由 validateCsvImport 另行给出错误原因）
export function countCsvDataRows(text: string): number {
  // 复用解析逻辑，保持与真实导入一致的行判定规则
  const { rows, error } = parseCsv(text)
  // 解析失败时无法确定行数，按 0 处理，避免把错误内容当成可导入数据
  if (error) {
    // 返回 0
    return 0
  }
  // 减去表头一行，并防止出现负数（只有表头的边界情况由 validateCsvImport 给出专门提示）
  return Math.max(0, rows.length - 1)
}

/** 导入前的本地校验：返回可读提示，通过时返回 null */
// 入参：CSV 原文；返回错误文案或 null（null 表示通过本地校验，可提交后端）
export function validateCsvImport(text: string): string | null {
  // 空白内容（未粘贴/未选择文件）直接提示，避免发起无意义请求
  if (!text.trim()) {
    // 提示用户提供内容
    return '请粘贴 CSV 内容或选择本地文件'
  }
  // 解析文本，拿到结构化行与可能的解析错误
  const { rows, error } = parseCsv(text)
  // 结构性错误（引号未闭合等）优先返回，此时行数据不可信
  if (error) {
    // 直接返回解析错误文案
    return error
  }
  // 只有表头没有数据行：属于「看起来有内容但无可导入数据」的常见误操作
  if (rows.length < 2) {
    // 给出针对性提示，而不是让用户提交后才收到后端报错
    return 'CSV 只有表头，没有可导入的数据行'
  }
  // 计算数据行数（排除表头）
  const dataRows = rows.length - 1
  // 超出单次上限时提示拆分，避免整批失败或长时间等待
  if (dataRows > CSV_MAX_IMPORT_ROWS) {
    // 提示中带上上限与当前行数，方便用户直接拆分
    return `单次最多导入 ${CSV_MAX_IMPORT_ROWS} 行，当前 ${dataRows} 行，请拆分后再导入`
  }
  // 全部通过
  return null
}

/** 读取表头列名（已去空白），用于导入前的结构性预检；解析失败时返回空数组 */
// 入参：CSV 原文；返回去空白后的表头列名数组
export function csvHeaderColumns(text: string): string[] {
  // 解析文本以取得第一行
  const { rows, error } = parseCsv(text)
  // 解析失败时无可用表头，返回空数组让后续「缺失列」校验给出提示
  if (error) {
    // 返回空表头
    return []
  }
  // 取第一行作为表头；空数据时用空数组兜底，避免访问 undefined
  const header = rows[0] ?? []
  // 去掉每个列名的首尾空白：手写/粘贴的表头常带空格，不裁剪会导致列名匹配失败
  return header.map((cell) => cell.trim())
}

/**
 * 返回缺失的必需列（大小写不敏感比较），全部存在时返回空数组。
 * 只判断「表头是否齐」这一结构问题，字段取值是否合法一律交给服务端裁决。
 */
// 入参：实际表头与契约要求的必需列；返回缺失的列名（按 required 顺序）
export function missingCsvColumns(
  header: readonly string[],
  required: readonly string[],
): string[] {
  // 先规范化实际表头：去空白 + 转小写，避免 "RoomNo" 与 "roomno" 被误判为不同列
  const present = new Set(header.map((cell) => cell.trim().toLowerCase()))
  // 逐个检查必需列是否存在于集合中，不存在的收集起来
  return required.filter((column) => !present.has(column.toLowerCase()))
}

/** 由 CSV 文本触发浏览器下载；不依赖任何第三方库 */
// 入参：下载文件名与 CSV 内容；无返回值（副作用是触发浏览器下载）
export function downloadCsv(filename: string, csv: string): void {
  // 构造 Blob 并声明 UTF-8，保证中文列名/内容在 Excel 中不乱码
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  // 以可选方式取 URL 的创建/释放方法：单元测试的 jsdom 环境可能未实现
  const urlApi = URL as typeof URL & {
    // 可选：把 Blob 转成临时对象 URL
    createObjectURL?: (blob: Blob) => string
    // 可选：释放临时对象 URL，避免内存泄漏
    revokeObjectURL?: (url: string) => void
  }
  // 能力探测：不支持 createObjectURL 时无法触发下载，直接返回
  if (typeof urlApi.createObjectURL !== 'function') {
    // 非浏览器环境（例如单元测试）：不触发下载，避免抛错
    return
  }
  // 生成临时对象 URL
  const href = urlApi.createObjectURL(blob)
  // 创建隐藏的 a 标签作为下载触发器
  const link = document.createElement('a')
  // 指向临时 URL
  link.href = href
  // 指定下载文件名，浏览器会以此命名保存
  link.download = filename
  // 加 rel=noopener 避免新窗口场景下的反向引用风险（同时符合安全审计要求）
  link.rel = 'noopener'
  // 必须挂到文档中，部分浏览器才能触发 click 的下载行为
  document.body.appendChild(link)
  // 模拟点击触发下载
  link.click()
  // 立即移除节点，保持 DOM 干净
  link.remove()
  // 释放对象 URL，避免 Blob 常驻内存
  urlApi.revokeObjectURL?.(href)
}

/** 组装导出文件名：`前缀-起-止.csv`，日期缺省时回落到当天 */
// 入参：文件前缀（如 rooms）、起始日期、结束日期、当天日期（由调用方按酒店时区计算，避免时区漂移）
export function csvFileName(prefix: string, from: string, to: string, today: string): string {
  // 起始日期为空（如「全部时间」导出）时用当天兜底
  const start = from || today
  // 结束日期同样兜底，保证文件名始终含两段日期
  const end = to || today
  // 按「前缀-起-止.csv」形式拼接，便于按时间维度归档与排序
  return `${prefix}-${start}-${end}.csv`
}
