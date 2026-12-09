import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

import { getDb, withTransaction } from '../../db/index.ts'
import { errors } from '../../http/errors.ts'
import { joinListCell, parseCsv, splitListCell, toCsvText } from '../../lib/csv.ts'
import { nowIso } from '../../lib/date.ts'
import { toStringArray } from '../shared/mappers.ts'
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
export const ROOM_TYPE_CSV_COLUMNS = [
  'id',
  'name',
  'bedType',
  'capacity',
  'currency',
  'nightlyRateCents',
  'enabled',
  'description',
  'amenities',
  'imageUrls',
] as const

type RoomTypeCsvColumn = (typeof ROOM_TYPE_CSV_COLUMNS)[number]

/** 单次导入的数据行上限（不含表头）。 */
export const MAX_IMPORT_ROWS = 500

export interface ImportRowError {
  line: number
  message: string
}

export interface ImportResult {
  created: number
  updated: number
  skipped: number
  errors: ImportRowError[]
}

/** 导出行：`id` 为空表示新建，`enabled` 输出 true/false，金额输出整数分。 */
export function roomTypesCsv(rows: readonly RoomTypeRow[]): string {
  return toCsvText([
    [...ROOM_TYPE_CSV_COLUMNS],
    ...rows.map((row) => [
      row.id,
      row.name,
      row.bed_type,
      row.capacity,
      row.currency,
      row.nightly_rate_cents,
      row.enabled === 1 ? 'true' : 'false',
      row.description,
      joinListCell(toStringArray(row.amenities)),
      joinListCell(toStringArray(row.image_urls)),
    ]),
  ])
}

/** 内容级错误统一挂在 `fieldErrors.content` 上，便于前端定位到上传控件。 */
function contentError(message: string): ReturnType<typeof errors.validation> {
  return errors.validation(message, { content: message })
}

/** 一行数据：`line` 为文件中的行号，表头是第 1 行，首个数据行是第 2 行。 */
export interface ImportRow {
  line: number
  cells: string[]
}

/** 解析结果：列名到索引的映射 + 数据行。 */
export interface ParsedRoomTypeCsv {
  columns: Map<RoomTypeCsvColumn, number>
  rows: ImportRow[]
}

/** 空白行（所有单元格都是空白）不算数据行，也不计入行数上限。 */
function isBlankRow(cells: readonly string[]): boolean {
  return cells.every((cell) => cell.trim() === '')
}

function isKnownColumn(value: string): value is RoomTypeCsvColumn {
  return (ROOM_TYPE_CSV_COLUMNS as readonly string[]).includes(value)
}

/**
 * 解析并校验表头，返回列映射与数据行。
 * 表头必须与导出一致的列集合（顺序可不同）；缺列、未知列、重复列都按 400 处理。
 */
export function parseRoomTypeCsv(content: string): ParsedRoomTypeCsv {
  const table = parseCsv(content)
  const header = table[0]?.map((cell) => cell.trim()) ?? []
  if (header.length === 0 || isBlankRow(header)) {
    throw contentError('文件内容为空，请使用导出的 CSV 模板')
  }

  const missing = ROOM_TYPE_CSV_COLUMNS.filter((column) => !header.includes(column))
  if (missing.length > 0) {
    throw contentError(`缺少必需的列：${missing.join('、')}`)
  }
  const unknown = header.filter((column) => !isKnownColumn(column))
  if (unknown.length > 0) {
    throw contentError(`存在不支持的列：${unknown.join('、')}`)
  }
  if (new Set(header).size !== header.length) {
    throw contentError('表头存在重复的列名')
  }

  const columns = new Map<RoomTypeCsvColumn, number>()
  header.forEach((name, index) => {
    if (isKnownColumn(name)) {
      columns.set(name, index)
    }
  })

  const rows: ImportRow[] = []
  for (let index = 1; index < table.length; index += 1) {
    const cells = table[index] ?? []
    if (isBlankRow(cells)) {
      continue
    }
    rows.push({ line: index + 1, cells })
  }

  if (rows.length > MAX_IMPORT_ROWS) {
    throw contentError(`单次最多导入 ${MAX_IMPORT_ROWS} 行数据，本次 ${rows.length} 行`)
  }
  return { columns, rows }
}

/** 校验通过后的一行字段，已转成数据库列所需的类型。 */
interface RoomTypeImportValues {
  id: string
  name: string
  bedType: string
  capacity: number
  currency: string
  nightlyRateCents: number
  enabled: boolean
  description: string
  amenities: string[]
  imageUrls: string[]
}

type RowParseResult =
  | { ok: true; values: RoomTypeImportValues }
  | { ok: false; message: string }

const INTEGER_PATTERN = /^\d+$/
const CURRENCY_PATTERN = /^[A-Z]{3}$/

function parseInteger(raw: string): number | null {
  const text = raw.trim()
  if (!INTEGER_PATTERN.test(text)) {
    return null
  }
  const value = Number(text)
  return Number.isSafeInteger(value) ? value : null
}

/**
 * 逐字段校验一行。
 * 只做「能否安全写入」的必要校验：名称与床型非空、容量 1~20、币种三字母大写、
 * 金额非负整数分、`enabled` 只接受 true/false/1/0。
 * 列表列按 `|` 拆分，空白项直接丢弃。
 */
function parseRow(row: ImportRow, columns: Map<RoomTypeCsvColumn, number>): RowParseResult {
  const cell = (column: RoomTypeCsvColumn): string => {
    const index = columns.get(column)
    return index === undefined ? '' : (row.cells[index] ?? '')
  }

  const name = cell('name').trim()
  if (name === '') {
    return { ok: false, message: 'name 不能为空' }
  }
  if (name.length > 200) {
    return { ok: false, message: 'name 不能超过 200 个字符' }
  }

  const bedType = cell('bedType').trim()
  if (bedType === '') {
    return { ok: false, message: 'bedType 不能为空' }
  }

  const capacity = parseInteger(cell('capacity'))
  if (capacity === null || capacity < 1 || capacity > 20) {
    return { ok: false, message: 'capacity 必须是 1 到 20 之间的整数' }
  }

  const currency = cell('currency').trim()
  if (!CURRENCY_PATTERN.test(currency)) {
    return { ok: false, message: 'currency 必须是三位大写字母' }
  }

  const nightlyRateCents = parseInteger(cell('nightlyRateCents'))
  if (nightlyRateCents === null) {
    return { ok: false, message: 'nightlyRateCents 必须是非负整数分' }
  }

  const enabledCell = cell('enabled').trim()
  if (enabledCell !== 'true' && enabledCell !== 'false' && enabledCell !== '1' && enabledCell !== '0') {
    return { ok: false, message: 'enabled 只接受 true/false/1/0' }
  }

  const description = cell('description')
  if (description.length > 1000) {
    return { ok: false, message: 'description 不能超过 1000 个字符' }
  }

  return {
    ok: true,
    values: {
      id: cell('id').trim(),
      name,
      bedType,
      capacity,
      currency,
      nightlyRateCents,
      enabled: enabledCell === 'true' || enabledCell === '1',
      description,
      amenities: splitListCell(cell('amenities')),
      imageUrls: splitListCell(cell('imageUrls')),
    },
  }
}

interface RoomTypeKeyRow {
  id: string
  enabled: number
}

/**
 * 该房型是否还有 `reserved` / `checked_in` 的预订。
 * 与 `PATCH /admin/room-types/:id` 的停用校验同一口径：有未完成的预订或入住时不能停用。
 */
function hasActiveReservations(db: DatabaseSync, roomTypeId: string): boolean {
  const row = db
    .prepare(
      `SELECT EXISTS (
         SELECT 1 FROM reservations
          WHERE room_type_id = ? AND status IN ('reserved', 'checked_in')
       ) AS found`,
    )
    .get(roomTypeId) as { found: number }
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
function applyRows(
  db: DatabaseSync,
  hotelId: string,
  columns: Map<RoomTypeCsvColumn, number>,
  rows: readonly ImportRow[],
): ImportResult {
  const result: ImportResult = { created: 0, updated: 0, skipped: 0, errors: [] }

  const findById = db.prepare('SELECT id, enabled FROM room_types WHERE hotel_id = ? AND id = ?')
  const findByName = db.prepare('SELECT id, enabled FROM room_types WHERE hotel_id = ? AND name = ?')
  const insert = db.prepare(
    `INSERT INTO room_types (
       id, hotel_id, name, description, bed_type, capacity, amenities, image_urls,
       nightly_rate_cents, currency, enabled, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const update = db.prepare(
    `UPDATE room_types
        SET name = ?, description = ?, bed_type = ?, capacity = ?, amenities = ?, image_urls = ?,
            nightly_rate_cents = ?, currency = ?, enabled = ?, updated_at = ?
      WHERE id = ? AND hotel_id = ?`,
  )

  for (const row of rows) {
    const parsed = parseRow(row, columns)
    if (!parsed.ok) {
      result.skipped += 1
      result.errors.push({ line: row.line, message: parsed.message })
      continue
    }
    const values = parsed.values

    // 先按 id 匹配本门店已有房型；id 为空或不存在时退回按 name 匹配
    let target: RoomTypeKeyRow | undefined
    if (values.id !== '') {
      target = findById.get(hotelId, values.id) as RoomTypeKeyRow | undefined
    }
    if (target === undefined) {
      target = findByName.get(hotelId, values.name) as RoomTypeKeyRow | undefined
    }

    const nameOwner = findByName.get(hotelId, values.name) as RoomTypeKeyRow | undefined
    if (nameOwner !== undefined && nameOwner.id !== target?.id) {
      result.skipped += 1
      result.errors.push({ line: row.line, message: '该房型名称在本店已存在' })
      continue
    }

    if (
      target !== undefined &&
      target.enabled === 1 &&
      !values.enabled &&
      hasActiveReservations(db, target.id)
    ) {
      result.skipped += 1
      result.errors.push({ line: row.line, message: '仍有未完成的预订或入住，不能停用' })
      continue
    }

    const timestamp = nowIso()
    if (target === undefined) {
      insert.run(
        randomUUID(),
        hotelId,
        values.name,
        values.description,
        values.bedType,
        values.capacity,
        JSON.stringify(values.amenities),
        JSON.stringify(values.imageUrls),
        values.nightlyRateCents,
        values.currency,
        values.enabled ? 1 : 0,
        timestamp,
        timestamp,
      )
      result.created += 1
      continue
    }

    update.run(
      values.name,
      values.description,
      values.bedType,
      values.capacity,
      JSON.stringify(values.amenities),
      JSON.stringify(values.imageUrls),
      values.nightlyRateCents,
      values.currency,
      values.enabled ? 1 : 0,
      timestamp,
      target.id,
      hotelId,
    )
    result.updated += 1
  }

  return result
}

/**
 * 执行导入。
 *
 * `dryRun` 的「不落库」用真实事务 + 回滚实现：先按正式流程执行全部写入并统计，
 * 再整体 ROLLBACK，因此两边的计数、跳过原因与约束行为完全一致，不存在两套代码。
 */
export function importRoomTypes(
  hotelId: string,
  parsed: ParsedRoomTypeCsv,
  dryRun: boolean,
): ImportResult {
  const work = (db: DatabaseSync): ImportResult =>
    applyRows(db, hotelId, parsed.columns, parsed.rows)

  if (!dryRun) {
    return withTransaction(work)
  }

  const db = getDb()
  db.exec('BEGIN IMMEDIATE')
  try {
    return work(db)
  } finally {
    db.exec('ROLLBACK')
  }
}
