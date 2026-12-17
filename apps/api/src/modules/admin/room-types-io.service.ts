/**
 * 房型 CSV 导入导出的业务实现（路由层 room-types.routes.ts 调用）。
 *
 * 使用场景：酒店上线时批量录入房型、或运营在 Excel 里批量改房价 / 停用 / 调整描述。
 *
 * 三个关键设计：
 * 1. **列集合固定、顺序无关**：导出用固定列顺序；导入按列名映射，因此运营可以调整列顺序，
 *    但缺列 / 未知列 / 重复列都会被拒绝，避免「静默丢字段」。
 * 2. **逐行容错**：非法行只跳过自身并记入 errors（带行号），其余行照常导入 ——
 *    500 行里错 3 行不该让整批重来。
 * 3. **dryRun 用真实事务 + 回滚实现**：预检与正式导入走完全相同的代码路径，
 *    因此统计数字（created / updated / skipped / errors）与真正导入时一字不差。
 */
// randomUUID：新建房型时生成主键（CSV 里的 id 只用于「匹配已有房型」，不会被采用）。
import { randomUUID } from 'node:crypto'
// DatabaseSync：node:sqlite 的连接类型，仅用于给事务内的工作函数标注参数类型。
import type { DatabaseSync } from 'node:sqlite'

// getDb：取连接（dryRun 分支需要手动控制 BEGIN / ROLLBACK）；withTransaction：正式导入的事务包装。
import { getDb, withTransaction } from '../../db/index.ts'
// errors：构造 400 校验错误。
import { errors } from '../../http/errors.ts'
// CSV 工具：joinListCell 把列表拼成一格、parseCsv 解析文本、splitListCell 拆分列表格、toCsvText 序列化。
import { joinListCell, parseCsv, splitListCell, toCsvText } from '../../lib/csv.ts'
// nowIso：创建 / 更新时间戳。
import { nowIso } from '../../lib/date.ts'
// toStringArray：把数据库里存成 JSON 文本的列表字段还原成字符串数组。
import { toStringArray } from '../shared/mappers.ts'
// RoomTypeRow：房型表行类型（仅类型导入）。
import type { RoomTypeRow } from '../shared/mappers.ts'

/**
 * 房型 CSV 导入导出（契约见 API.md「房型数据导入导出」）。
 *
 * 列的固定顺序即导出顺序；导入按列名映射，因此列顺序可以不同。匹配规则：
 * 先按 `id` 在本门店内查找，找不到（含提供了不存在的 id）再按 `name` 在本门店内查找；
 * 都没有就新建，`id` 一律由服务端生成。逐行校验、非法行只跳过自身，
 * 正式导入在一个事务内完成，`dryRun` 用回滚实现（统计口径与正式导入完全一致）。
 */

/** 导出列，顺序固定；导入时按列名映射，不要求顺序一致。 */
// as const 让列名收敛成字面量联合类型，从而为「列名 → 索引」的映射表提供类型约束。
export const ROOM_TYPE_CSV_COLUMNS = [
  // 房型 id：导出用于回流编辑；导入时只作为「匹配已有房型」的线索。
  'id',
  // 房型名称：门店内唯一（UNIQUE (hotel_id, name)），也是导入时的第二匹配键。
  'name',
  // 床型（如「大床」「双床」）：纯展示字段。
  'bedType',
  // 可住人数上限：下单时校验人数不得超过它。
  'capacity',
  // 房型币种：房价的计价币种，报表按它折算到门店本币。
  'currency',
  // 房价（整数分/晚）：导出为整数分，避免小数误差。
  'nightlyRateCents',
  // 启用状态：导出 true/false，导入额外兼容 1/0。
  'enabled',
  // 描述：长文本，上限 1000 字符。
  'description',
  // 设施列表：单元格内用 `|` 分隔。
  'amenities',
  // 图片地址列表：单元格内用 `|` 分隔。
  'imageUrls',
] as const

// 列名类型：等价于上面数组元素的联合类型，供 Map 的键使用。
type RoomTypeCsvColumn = (typeof ROOM_TYPE_CSV_COLUMNS)[number]

/** 单次导入的数据行上限（不含表头）。 */
// 上限的作用：保证一次请求的处理时间与内存占用可预测，也避免单事务过大。
export const MAX_IMPORT_ROWS = 500

/**
 * 一条行级错误。
 * line 是**文件中的真实行号**（表头为第 1 行），便于运营直接在 Excel 里定位。
 */
export interface ImportRowError {
  // 文件行号（1 基）。
  line: number
  // 人类可读的失败原因（中文）。
  message: string
}

/**
 * 导入统计结果。
 * created + updated + skipped 恒等于参与处理的数据行数（空行不计入）。
 * errors 只包含 skipped 的行，与 skipped 数量一致。
 */
export interface ImportResult {
  // 新建的房型数量。
  created: number
  // 更新的房型数量。
  updated: number
  // 被跳过的非法行数量。
  skipped: number
  // 每一行被跳过的具体原因。
  errors: ImportRowError[]
}

/** 导出行：`id` 为空表示新建，`enabled` 输出 true/false，金额输出整数分。 */
// 导出的列顺序与 ROOM_TYPE_CSV_COLUMNS 严格一致；运营改完可直接再导入。
export function roomTypesCsv(rows: readonly RoomTypeRow[]): string {
  // 交给 toCsvText 统一转义并加 BOM（Excel 打开中文不乱码）。
  return toCsvText([
    // 表头：直接从列定义生成，保证表头与数据列永远同源。
    [...ROOM_TYPE_CSV_COLUMNS],
    // 数据行：逐行按列定义顺序映射。
    ...rows.map((row) => [
      // 主键：导入时用于匹配同一行记录。
      row.id,
      // 名称。
      row.name,
      // 床型。
      row.bed_type,
      // 容量。
      row.capacity,
      // 币种。
      row.currency,
      // 房价：整数分，不做元换算，避免导入时二次取整。
      row.nightly_rate_cents,
      // 启用状态：转成 true/false 更贴近 Excel 的布尔语义。
      row.enabled === 1 ? 'true' : 'false',
      // 描述。
      row.description,
      // 设施列表：JSON 文本 → 数组 → `|` 连接的单格文本。
      joinListCell(toStringArray(row.amenities)),
      // 图片地址列表：同上。
      joinListCell(toStringArray(row.image_urls)),
    ]),
  ])
}

/** 内容级错误统一挂在 `fieldErrors.content` 上，便于前端定位到上传控件。 */
// 内容问题（表头不对、行数超限）不是某个字段的问题，因此统一挂到 content 字段。
function contentError(message: string): ReturnType<typeof errors.validation> {
  // 内容级错误：字段定位统一指向 content（上传控件）
  return errors.validation(message, { content: message })
}

/** 一行数据：`line` 为文件中的行号，表头是第 1 行，首个数据行是第 2 行。 */
export interface ImportRow {
  // 文件行号（1 基，含表头偏移），用于错误定位。
  line: number
  // 该行的原始单元格（未 trim，校验时按字段需要再处理）。
  cells: string[]
}

/** 解析结果：列名到索引的映射 + 数据行。 */
export interface ParsedRoomTypeCsv {
  // 列名 → 在 cells 中的下标；导入时按名字取值，因此列顺序可以任意。
  columns: Map<RoomTypeCsvColumn, number>
  // 数据行（已剔除空白行，line 为真实文件行号）。
  rows: ImportRow[]
}

/** 空白行（所有单元格都是空白）不算数据行，也不计入行数上限。 */
// Excel 常在末尾留下只有逗号的行，这类行不应被判为「非法数据」。
function isBlankRow(cells: readonly string[]): boolean {
  // 所有单元格 trim 后都为空即视为空白行。
  return cells.every((cell) => cell.trim() === '')
}

// 类型守卫：判断表头里的字符串是否是受支持的列名，便于把 string 收窄成 RoomTypeCsvColumn。
function isKnownColumn(value: string): value is RoomTypeCsvColumn {
  // 用 includes 在列定义数组里查找，列定义是唯一事实来源。
  return (ROOM_TYPE_CSV_COLUMNS as readonly string[]).includes(value)
}

/**
 * 解析并校验表头，返回列映射与数据行。
 * 表头必须与导出一致的列集合（顺序可不同）；缺列、未知列、重复列都按 400 处理。
 */
// 这一层只做「结构」校验：行内容是否正确留给 parseRow 逐行处理。
export function parseRoomTypeCsv(content: string): ParsedRoomTypeCsv {
  // 解析整份 CSV 文本成二维数组（含表头行）。
  const table = parseCsv(content)
  // 取表头行并 trim 每个单元格：容忍 Excel 导出时附带的多余空格。
  const header = table[0]?.map((cell) => cell.trim()) ?? []
  // 空文件 / 只有空白表头：直接拒绝并提示使用导出模板。
  if (header.length === 0 || isBlankRow(header)) {
    // 空文件 / 只有空白表头：直接拒绝
    throw contentError('文件内容为空，请使用导出的 CSV 模板')
  }

  // 缺列检查：导出模板的每一列都必须存在，否则会静默丢字段。
  const missing = ROOM_TYPE_CSV_COLUMNS.filter((column) => !header.includes(column))
  // 有缺列：把所有缺失的列名一次列全，减少往返沟通成本。
  if (missing.length > 0) {
    // 缺列：一次列全，减少往返沟通成本
    throw contentError(`缺少必需的列：${missing.join('、')}`)
  }
  // 未知列检查：多出的列可能是拼写错误或旧模板，静默忽略会让运营误以为已生效。
  const unknown = header.filter((column) => !isKnownColumn(column))
  // 有未知列：明确拒绝并列出列名。
  if (unknown.length > 0) {
    // 未知列：拒绝而不是静默忽略，避免运营误以为已生效
    throw contentError(`存在不支持的列：${unknown.join('、')}`)
  }
  // 重复列检查：同名列会让「按列名取值」产生歧义（取到哪一列不确定）。
  if (new Set(header).size !== header.length) {
    // 重复列：会让「按列名取值」产生歧义
    throw contentError('表头存在重复的列名')
  }

  // 建立列名 → 下标的映射，供逐行按列名取值。
  const columns = new Map<RoomTypeCsvColumn, number>()
  // 遍历表头：只登记已知列（此时已确认全部合法，isKnownColumn 主要用于类型收窄）。
  header.forEach((name, index) => {
    // 类型守卫通过后登记下标。
    if (isKnownColumn(name)) {
      // 登记列名下标，供逐行按列名取值
      columns.set(name, index)
    }
  })

  // 收集数据行（跳过表头与空白行）。
  const rows: ImportRow[] = []
  // 从下标 1 开始：下标 0 是表头。
  for (let index = 1; index < table.length; index += 1) {
    // 取当前行；解析器理论上不会给出空洞，?? [] 只是防御。
    const cells = table[index] ?? []
    // 空白行静默跳过：既不算数据行，也不会产生错误提示。
    if (isBlankRow(cells)) {
      // 空白行：跳过，既不计入数据行也不报错
      continue
    }
    // 登记数据行；line = index + 1 是因为数组下标 0 对应文件第 1 行。
    rows.push({ line: index + 1, cells })
  }

  // 行数上限：超过上限直接整单拒绝（这不是逐行错误，而是文件规模问题）。
  if (rows.length > MAX_IMPORT_ROWS) {
    // 行数超限：整单拒绝（文件规模问题，不是行内容问题）
    throw contentError(`单次最多导入 ${MAX_IMPORT_ROWS} 行数据，本次 ${rows.length} 行`)
  }
  // 返回列映射与数据行。
  return { columns, rows }
}

/** 校验通过后的一行字段，已转成数据库列所需的类型。 */
// 这是「已确认能安全落库」的中间形态：布尔已转 boolean、整数已转 number、列表已拆分。
interface RoomTypeImportValues {
  // CSV 中提供的 id（可能为空串，表示不按 id 匹配）。
  id: string
  // 房型名称（已 trim）。
  name: string
  // 床型（已 trim）。
  bedType: string
  // 容量（1~20 的整数）。
  capacity: number
  // 币种（三位大写）。
  currency: string
  // 房价（非负整数分）。
  nightlyRateCents: number
  // 启用状态（true/false 已归一）。
  enabled: boolean
  // 描述（原始文本，保留换行）。
  description: string
  // 设施列表（按 `|` 拆分，已去除空白项）。
  amenities: string[]
  // 图片地址列表（同上）。
  imageUrls: string[]
}

/**
 * 单行校验的判别联合结果。
 * 用 ok 字段区分成功 / 失败，失败时只带一条消息 —— 逐行只报第一个错，避免提示过载。
 */
type RowParseResult =
  // 成功：带已归一化的字段值。
  | { ok: true; values: RoomTypeImportValues }
  // 失败：带人类可读的原因（会进 errors[].message）。
  | { ok: false; message: string }

// 正整数模式：只接受十进制数字串（不接受负号、小数点、正负号与空白）。
const INTEGER_PATTERN = /^\d+$/
// 币种模式：三位大写字母（与接口层的 currencySchema 保持一致）。
const CURRENCY_PATTERN = /^[A-Z]{3}$/

/**
 * 把单元格解析成非负整数。
 * 用正则先排除小数 / 负号 / 科学计数法，再用 isSafeInteger 保证不超出 JS 安全整数范围
 * （房价以「分」为单位，超出安全整数会静默丢精度）。
 */
function parseInteger(raw: string): number | null {
  // 去掉首尾空白后判断：Excel 常把数字存成带空格的文本。
  const text = raw.trim()
  // 形态不符（含小数点、负号、空串）直接返回 null。
  if (!INTEGER_PATTERN.test(text)) {
    // 形态不符（含小数点 / 负号 / 空串）：返回 null
    return null
  }
  // 转成数字。
  const value = Number(text)
  // 超出安全整数范围则视为非法，避免精度丢失后金额错乱。
  return Number.isSafeInteger(value) ? value : null
}

/**
 * 逐字段校验一行。
 * 只做「能否安全写入」的必要校验：名称与床型非空、容量 1~20、币种三字母大写、
 * 金额非负整数分、`enabled` 只接受 true/false/1/0。
 * 列表列按 `|` 拆分，空白项直接丢弃。
 */
// 校验顺序：先名称（业务主键）再到数值，报错文案按前台填写顺序给出。
function parseRow(row: ImportRow, columns: Map<RoomTypeCsvColumn, number>): RowParseResult {
  // 小工具：按列名取单元格值，列不存在或单元格缺失时返回空串。
  const cell = (column: RoomTypeCsvColumn): string => {
    // 取列下标；未登记（理论上不会发生，因为表头已校验）时按空串处理。
    const index = columns.get(column)
    // 下标存在则取值，否则空串；?? '' 兜住「行比表头短」的情况。
    return index === undefined ? '' : (row.cells[index] ?? '')
  }

  // 名称：必填，且作为门店内唯一键，长度限制与接口层一致（200）。
  const name = cell('name').trim()
  // 空名称无法作为业务标识，直接判该行非法。
  if (name === '') {
    // 名称为空：无法作为业务标识
    return { ok: false, message: 'name 不能为空' }
  }
  // 名称过长会与数据库字段长度 / 唯一索引约束冲突，提前拦下。
  if (name.length > 200) {
    // 名称过长：会与唯一索引 / 字段长度冲突
    return { ok: false, message: 'name 不能超过 200 个字符' }
  }

  // 床型：必填的展示字段。
  const bedType = cell('bedType').trim()
  // 空床型没有业务意义，按非法行处理。
  if (bedType === '') {
    // 床型为空：必填的展示字段
    return { ok: false, message: 'bedType 不能为空' }
  }

  // 容量：必须是 1~20 的整数（与接口层 createRoomTypeSchema 的上限一致）。
  const capacity = parseInteger(cell('capacity'))
  // 解析失败或越界：该行跳过。
  if (capacity === null || capacity < 1 || capacity > 20) {
    // 容量越界（非 1~20 整数）
    return { ok: false, message: 'capacity 必须是 1 到 20 之间的整数' }
  }

  // 币种：三位大写字母；导入不做大写自动转换，避免「usd」被悄悄改成「USD」后难以追溯。
  const currency = cell('currency').trim()
  // 形态不符则跳过。
  if (!CURRENCY_PATTERN.test(currency)) {
    // 币种形态不符（必须是三位大写字母）
    return { ok: false, message: 'currency 必须是三位大写字母' }
  }

  // 房价：非负整数分（parseInteger 已保证非负与安全整数）。
  const nightlyRateCents = parseInteger(cell('nightlyRateCents'))
  // 解析失败（含小数 / 负号 / 空值）则跳过。
  if (nightlyRateCents === null) {
    // 房价非法（小数 / 负数 / 空值）
    return { ok: false, message: 'nightlyRateCents 必须是非负整数分' }
  }

  // 启用状态：只接受四种写法，避免「是 / 否 / Y / N」这类多义输入被误解析。
  const enabledCell = cell('enabled').trim()
  // 四种写法之外一律判非法（含空值）。
  if (enabledCell !== 'true' && enabledCell !== 'false' && enabledCell !== '1' && enabledCell !== '0') {
    // enabled 不是四种受支持写法之一
    return { ok: false, message: 'enabled 只接受 true/false/1/0' }
  }

  // 描述：允许任意文本（含换行），只限制长度。
  const description = cell('description')
  // 与接口层的 1000 字符上限保持一致。
  if (description.length > 1000) {
    // 描述超长（超过 1000 字符）
    return { ok: false, message: 'description 不能超过 1000 个字符' }
  }

  // 全部字段合法：返回归一化后的值。
  return {
    // 全部字段校验通过
    ok: true,
    // 返回归一化后的字段值
    values: {
      // id 只用于匹配已有房型，因此只 trim 不做格式校验。
      id: cell('id').trim(),
      // 已 trim 的名称。
      name,
      // 已校验的床型。
      bedType,
      // 已校验的容量。
      capacity,
      // 已校验的币种。
      currency,
      // 已校验的房价（分）。
      nightlyRateCents,
      // 四种写法归一成布尔。
      enabled: enabledCell === 'true' || enabledCell === '1',
      // 描述保留原文（前后空白属于作者的排版意图）。
      description,
      // 设施：按 `|` 拆分并丢弃空白项。
      amenities: splitListCell(cell('amenities')),
      // 图片地址：同上。
      imageUrls: splitListCell(cell('imageUrls')),
    },
  }
}

/**
 * 匹配已有房型时只需 id 与 enabled。
 * enabled 用于判断本次是否是「从启用改为停用」，从而决定要不要做订单校验。
 */
interface RoomTypeKeyRow {
  // 房型 id。
  id: string
  // 当前启用状态（0/1）。
  enabled: number
}

/**
 * 该房型是否还有 `reserved` / `checked_in` 的预订。
 * 与 `PATCH /admin/room-types/:id` 的停用校验同一口径：有未完成的预订或入住时不能停用。
 */
// 用 EXISTS 而不是 COUNT：只关心「有没有」，命中一条即可短路。
function hasActiveReservations(db: DatabaseSync, roomTypeId: string): boolean {
  // 复用事务内的连接（db），保证读到的是本事务视角的数据。
  const row = db
    .prepare(
      `SELECT EXISTS (
         SELECT 1 FROM reservations
          WHERE room_type_id = ? AND status IN ('reserved', 'checked_in')
       ) AS found`,
    )
    // 取 found 列（1 表示仍有在途预订）
    .get(roomTypeId) as { found: number }
  // sqlite 用 1/0 表示布尔，这里显式比较以保持类型清晰。
  return row.found === 1
}

/**
 * 在一个连接（事务）内应用全部行，返回统计结果。
 * 逐行独立处理：非法行写入 errors 并计入 skipped，其余行照常导入。
 *
 * 名称在门店内唯一（UNIQUE (hotel_id, name)），所以改名撞到同店另一房型时
 * 该行按非法处理并跳过，避免整批导入因为一条冲突而回滚。
 *
 * 停用校验与编辑接口一致：某行把 `enabled` 从 true 改成 false，而该房型还有
 * `reserved` / `checked_in` 的预订时，整行跳过（`skipped` +1、记入 `errors`），
 * 其余字段也不做部分写入，避免出现「名字改了但没停用」的半截状态。
 */
// db 由调用方传入：正式导入用事务连接，dryRun 用同一条连接但要回滚。
function applyRows(
  // 事务内的 sqlite 连接。
  db: DatabaseSync,
  // 门店作用域：所有查询与写入都限制在本店，跨店同名房型互不影响。
  hotelId: string,
  // 列名 → 下标映射，用于按列名取值。
  columns: Map<RoomTypeCsvColumn, number>,
  // 待处理的数据行。
  rows: readonly ImportRow[],
): ImportResult {
  // 统计结果：三个计数 + 行级错误列表。
  const result: ImportResult = { created: 0, updated: 0, skipped: 0, errors: [] }

  // 预编译三条语句：循环内复用，避免每行都重新解析 SQL。
  // 按 id 在本门店内查找（不跨店）。
  const findById = db.prepare('SELECT id, enabled FROM room_types WHERE hotel_id = ? AND id = ?')
  // 按名称在本门店内查找（名称是门店内唯一键，也是第二匹配依据）。
  const findByName = db.prepare('SELECT id, enabled FROM room_types WHERE hotel_id = ? AND name = ?')
  // 新建：id 由服务端生成，enabled 以 0/1 存储。
  const insert = db.prepare(
    `INSERT INTO room_types (
       id, hotel_id, name, description, bed_type, capacity, amenities, image_urls,
       nightly_rate_cents, currency, enabled, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  // 更新：同时带 hotel_id 条件，双重保证不会改到别家门店的房型。
  const update = db.prepare(
    `UPDATE room_types
        SET name = ?, description = ?, bed_type = ?, capacity = ?, amenities = ?, image_urls = ?,
            nightly_rate_cents = ?, currency = ?, enabled = ?, updated_at = ?
      WHERE id = ? AND hotel_id = ?`,
  )

  // 逐行处理：任何一行失败只影响它自己。
  for (const row of rows) {
    // 字段级校验；失败即计入 skipped 并记录行号与原因。
    const parsed = parseRow(row, columns)
    // 非法行：跳过自身，继续处理下一行。
    if (!parsed.ok) {
      // 跳过计数 +1。
      result.skipped += 1
      // 记录行号与原因，前端可逐行展示。
      result.errors.push({ line: row.line, message: parsed.message })
      // 进入下一行。
      continue
    }
    // 校验通过后的归一化字段。
    const values = parsed.values

    // 先按 id 匹配本门店已有房型；id 为空或不存在时退回按 name 匹配
    // target 为 undefined 表示「本店没有对应房型」，后续会走新建分支。
    let target: RoomTypeKeyRow | undefined
    // 只有提供了 id 才查（空 id 无法作为匹配依据）。
    if (values.id !== '') {
      // 命中：本店存在该 id 的房型
      target = findById.get(hotelId, values.id) as RoomTypeKeyRow | undefined
    }
    // 未命中（id 为空，或 id 属于其它门店 / 已被删除）则退回按名称匹配。
    if (target === undefined) {
      // 未命中：退回按名称匹配
      target = findByName.get(hotelId, values.name) as RoomTypeKeyRow | undefined
    }

    // 名称冲突预判：查一次本店同名房型，用于拦截「把 A 改名成 B 已占用的名字」。
    const nameOwner = findByName.get(hotelId, values.name) as RoomTypeKeyRow | undefined
    // 同名房型存在且不是本行正在更新的房型 → 名称冲突，跳过该行避免整批回滚。
    if (nameOwner !== undefined && nameOwner.id !== target?.id) {
      // 跳过计数 +1。
      result.skipped += 1
      // 错误文案与接口层的重复资源提示保持一致的语义。
      result.errors.push({ line: row.line, message: '该房型名称在本店已存在' })
      // 进入下一行。
      continue
    }

    // 停用护栏：只有当「目标房型当前启用」且「本行要求停用」时才需要检查在途预订。
    // 条件顺序即短路顺序，避免无谓的 hasActiveReservations 查询。
    if (
      // 停用护栏：仅当「当前启用 + 本行要求停用 + 仍有在途预订」才拦截
      target !== undefined &&
      // 当前处于启用状态
      target.enabled === 1 &&
      // 本行要求停用
      !values.enabled &&
      // 且仍有待入住 / 在住预订
      hasActiveReservations(db, target.id)
    ) {
      // 整行跳过：不做部分写入，避免「名字改了但没停用」的半截状态。
      result.skipped += 1
      // 错误原因与 PATCH 接口的文案语义一致。
      result.errors.push({ line: row.line, message: '仍有未完成的预订或入住，不能停用' })
      // 进入下一行。
      continue
    }

    // 时间戳：创建与更新都刷新为当前时间（新建时两者相同）。
    const timestamp = nowIso()
    // 没有匹配到已有房型 → 新建（id 一律由服务端生成，CSV 里的 id 不采用）。
    if (target === undefined) {
      // 插入参数：主键、门店、业务字段
      insert.run(
        // 服务端生成的主键。
        randomUUID(),
        // 门店归属。
        hotelId,
        // 名称、描述、床型、容量。
        values.name,
        // 描述
        values.description,
        // 床型
        values.bedType,
        // 容量
        values.capacity,
        // 列表字段以 JSON 文本存储（sqlite 无数组类型）。
        JSON.stringify(values.amenities),
        // 图片地址（JSON 文本）
        JSON.stringify(values.imageUrls),
        // 房价（整数分）与币种。
        values.nightlyRateCents,
        // 计价币种
        values.currency,
        // 布尔转 0/1。
        values.enabled ? 1 : 0,
        // 创建与更新时间。
        timestamp,
        // 创建时间（与 updated_at 相同）
        timestamp,
      )
      // 新建计数 +1。
      result.created += 1
      // 本行处理完毕。
      continue
    }

    // 命中已有房型 → 全字段覆盖更新（语义上 CSV 就是该房型的完整目标状态）。
    update.run(
      // 字段顺序与 update 语句的占位符严格一致。
      values.name,
      // 描述（CSV 即该房型的完整目标状态）
      values.description,
      // 床型
      values.bedType,
      // 容量
      values.capacity,
      // 设施（JSON 文本）
      JSON.stringify(values.amenities),
      // 图片地址（JSON 文本）
      JSON.stringify(values.imageUrls),
      // 房价（整数分）
      values.nightlyRateCents,
      // 计价币种
      values.currency,
      // 启用状态（0/1）
      values.enabled ? 1 : 0,
      // 更新时间
      timestamp,
      // WHERE 条件：目标行 id + 门店（双重隔离）。
      target.id,
      // WHERE 条件：目标房型 + 门店（双重隔离）
      hotelId,
    )
    // 更新计数 +1。
    result.updated += 1
  }

  // 返回统计结果（dryRun 时这份结果同样可用，因为走的是同一段代码）。
  return result
}

/**
 * 执行导入。
 *
 * `dryRun` 的「不落库」用真实事务 + 回滚实现：先按正式流程执行全部写入并统计，
 * 再整体 ROLLBACK，因此两边的计数、跳过原因与约束行为完全一致，不存在两套代码。
 */
// 返回 ImportResult：调用方（路由）直接作为响应体返回，dryRun 时给运营预览用。
export function importRoomTypes(
  // 门店作用域。
  hotelId: string,
  // 已解析的 CSV（列映射 + 数据行）。
  parsed: ParsedRoomTypeCsv,
  // 是否只预检不落库。
  dryRun: boolean,
): ImportResult {
  // 把「在某个连接上跑完全部行」抽成函数，两种模式共用。
  const work = (db: DatabaseSync): ImportResult =>
    // 在事务连接上执行全部行（预检与正式导入共用）
    applyRows(db, hotelId, parsed.columns, parsed.rows)

  // 正式导入：交给 withTransaction 统一提交（异常时自动回滚）。
  if (!dryRun) {
    // 正式导入：由 withTransaction 统一提交
    return withTransaction(work)
  }

  // dryRun：手动开启立即写事务（BEGIN IMMEDIATE 先取写锁，避免预检期间数据被改动）。
  const db = getDb()
  // 开启立即写事务：先取写锁，避免预检期间数据被改动
  db.exec('BEGIN IMMEDIATE')
  // 预检：走与正式导入完全相同的逻辑
  try {
    // 走与正式导入完全相同的逻辑，拿到一份真实的统计结果。
    return work(db)
  // 无论成功与否都回滚：dryRun 不留下任何数据
  } finally {
    // 无论成功与否都回滚：dryRun 的语义就是「什么都不留下」。
    db.exec('ROLLBACK')
  }
}
