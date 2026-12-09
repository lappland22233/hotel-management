import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { z } from 'zod'

import { requirePermission } from '../../http/auth.ts'
import { errors } from '../../http/errors.ts'
import { resolveHotelId, resolveWritableHotelId } from '../../http/scope.ts'
import { parseWith } from '../../http/validation.ts'
import { getDb } from '../../db/index.ts'
import { nowIso } from '../../lib/date.ts'
import { toAdminRoomType } from '../shared/mappers.ts'
import type { RoomTypeRow } from '../shared/mappers.ts'
import {
  centsSchema,
  currencySchema,
  hotelScopeShape,
  idParamsSchema,
  nonEmptyTextSchema,
  paginationSchema,
  toPagination,
} from '../shared/schemas.ts'
import {
  importRoomTypes,
  parseRoomTypeCsv,
  roomTypesCsv,
} from './room-types-io.service.ts'
import type { ImportResult } from './room-types-io.service.ts'

const textListSchema = (maxItems: number) =>
  z
    .array(z.string().trim().min(1, '不能为空').max(120, '单项内容过长'))
    .max(maxItems, '数量过多')

const createRoomTypeSchema = z.strictObject({
  name: nonEmptyTextSchema,
  bedType: nonEmptyTextSchema,
  capacity: z.number().int('容量必须为整数').min(1, '容量至少为 1').max(20, '容量不能超过 20'),
  nightlyRateCents: centsSchema,
  currency: currencySchema,
  enabled: z.boolean(),
  description: z.string().max(1000, '描述不能超过 1000 字').optional(),
  amenities: textListSchema(50).optional(),
  imageUrls: textListSchema(20).optional(),
  ...hotelScopeShape,
})

const updateRoomTypeSchema = createRoomTypeSchema.partial()

const listQuerySchema = z.strictObject({
  ...hotelScopeShape,
  ...paginationSchema.shape,
})

/** 导出固定为 CSV：`format` 可省略，传其它值按未支持的参数处理（400）。 */
const exportQuerySchema = z.strictObject({
  ...hotelScopeShape,
  format: z.literal('csv').optional(),
})

/**
 * 导入请求体。`content` 是整份 CSV 文本（含表头），`dryRun` 只校验不落库。
 * 未声明的字段一律 400，避免调用方以为传了参数却没生效。
 */
const importBodySchema = z.strictObject({
  format: z.literal('csv'),
  content: z.string().min(1, '请提供 CSV 内容'),
  dryRun: z.boolean().optional(),
  ...hotelScopeShape,
})

/**
 * 房型名称在门店内唯一（见 005 迁移的 UNIQUE (hotel_id, name)）。
 * 不同门店可以有同名房型，跨店重复不再算冲突。
 */
function roomTypeNameTaken(name: string, hotelId: string, exceptId?: string): boolean {
  const row = getDb()
    .prepare('SELECT id FROM room_types WHERE hotel_id = ? AND name = ? AND id <> ?')
    .get(hotelId, name, exceptId ?? '') as { id: string } | undefined
  return row !== undefined
}

function activeReservationCount(roomTypeId: string): number {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS count FROM reservations
        WHERE room_type_id = ? AND status IN ('reserved', 'checked_in')`,
    )
    .get(roomTypeId) as { count: number }
  return row.count
}

/** 按 id 读取房型并校验门店归属；跨店与不存在同样返回 404。 */
function loadRoomType(id: string, hotelId: string): RoomTypeRow {
  const row = getDb().prepare('SELECT * FROM room_types WHERE id = ?').get(id) as
    | RoomTypeRow
    | undefined
  if (!row || row.hotel_id !== hotelId) {
    throw errors.notFound('未找到该房型')
  }
  return row
}

/** 房型管理：查看对全部员工开放，维护仅经理与运维管理员。 */
export const adminRoomTypesRouter: Router = Router()

adminRoomTypesRouter.get('/room-types', requirePermission('roomType:view'), (req, res) => {
  const query = parseWith(listQuerySchema, req.query)
  const { page, pageSize, offset } = toPagination(query)
  const hotelId = resolveHotelId(res, req)
  const db = getDb()
  const total = (
    db.prepare('SELECT COUNT(*) AS count FROM room_types WHERE hotel_id = ?').get(hotelId) as {
      count: number
    }
  ).count
  const rows = db
    .prepare(
      'SELECT * FROM room_types WHERE hotel_id = ? ORDER BY name ASC, id ASC LIMIT ? OFFSET ?',
    )
    .all(hotelId, pageSize, offset) as unknown as RoomTypeRow[]
  res.json({ items: rows.map(toAdminRoomType), total, page, pageSize })
})

adminRoomTypesRouter.post('/room-types', requirePermission('roomType:manage'), (req, res) => {
  const input = parseWith(createRoomTypeSchema, req.body)
  const hotelId = resolveWritableHotelId(res, req)
  if (roomTypeNameTaken(input.name, hotelId)) {
    throw errors.duplicateResource('房型名称已存在')
  }
  const id = randomUUID()
  const timestamp = nowIso()
  getDb()
    .prepare(
      `INSERT INTO room_types (
         id, hotel_id, name, description, bed_type, capacity, amenities, image_urls,
         nightly_rate_cents, currency, enabled, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      hotelId,
      input.name,
      input.description ?? '',
      input.bedType,
      input.capacity,
      JSON.stringify(input.amenities ?? []),
      JSON.stringify(input.imageUrls ?? []),
      input.nightlyRateCents,
      input.currency,
      input.enabled ? 1 : 0,
      timestamp,
      timestamp,
    )
  res.status(201).json(toAdminRoomType(loadRoomType(id, hotelId)))
})

adminRoomTypesRouter.patch(
  '/room-types/:id',
  requirePermission('roomType:manage'),
  (req, res) => {
    const { id } = parseWith(idParamsSchema, req.params)
    const input = parseWith(updateRoomTypeSchema, req.body)
    const hotelId = resolveWritableHotelId(res, req)
    const existing = loadRoomType(id, hotelId)

    if (
      input.name !== undefined &&
      input.name !== existing.name &&
      roomTypeNameTaken(input.name, hotelId, id)
    ) {
      throw errors.duplicateResource('房型名称已存在')
    }
    if (input.enabled === false && existing.enabled === 1 && activeReservationCount(id) > 0) {
      throw errors.invalidState('该房型仍有未完成的预订或入住，不能停用')
    }

    const assignments: string[] = []
    const params: Array<string | number> = []
    const push = (column: string, value: string | number): void => {
      assignments.push(`${column} = ?`)
      params.push(value)
    }

    if (input.name !== undefined) push('name', input.name)
    if (input.description !== undefined) push('description', input.description)
    if (input.bedType !== undefined) push('bed_type', input.bedType)
    if (input.capacity !== undefined) push('capacity', input.capacity)
    if (input.amenities !== undefined) push('amenities', JSON.stringify(input.amenities))
    if (input.imageUrls !== undefined) push('image_urls', JSON.stringify(input.imageUrls))
    if (input.nightlyRateCents !== undefined) push('nightly_rate_cents', input.nightlyRateCents)
    if (input.currency !== undefined) push('currency', input.currency)
    if (input.enabled !== undefined) push('enabled', input.enabled ? 1 : 0)

    if (assignments.length > 0) {
      push('updated_at', nowIso())
      getDb()
        .prepare(`UPDATE room_types SET ${assignments.join(', ')} WHERE id = ?`)
        .run(...params, id)
    }
    res.json(toAdminRoomType(loadRoomType(id, hotelId)))
  },
)

/**
 * 房型导出。
 * 范围与列表一致（resolveHotelId），列固定、金额为整数分、`amenities` / `imageUrls`
 * 用 `|` 连接；`text/csv; charset=utf-8` 且带 BOM，便于 Excel 正确识别中文。
 */
adminRoomTypesRouter.get('/room-types/export', requirePermission('roomType:view'), (req, res) => {
  parseWith(exportQuerySchema, req.query, '查询条件有误，请检查后重试')
  const hotelId = resolveHotelId(res, req)
  const rows = getDb()
    .prepare('SELECT * FROM room_types WHERE hotel_id = ? ORDER BY name ASC, id ASC')
    .all(hotelId) as unknown as RoomTypeRow[]

  res.setHeader('Content-Type', 'text/csv; charset=utf-8')
  res.setHeader('Content-Disposition', 'attachment; filename="room-types.csv"')
  res.send(roomTypesCsv(rows))
})

/**
 * 房型导入：`{ format: 'csv', content, dryRun? }`。
 *
 * 逐行校验，非法行只跳过自身并记入 `errors`；正式导入在一个事务内完成，
 * `dryRun` 用事务回滚实现，两者统计口径一致。导入本身是写请求，
 * 成功与否的审计口径沿用审计中间件（成功记一条写操作）。
 */
adminRoomTypesRouter.post('/room-types/import', requirePermission('roomType:manage'), (req, res) => {
  const input = parseWith(importBodySchema, req.body, '请检查导入内容')
  const hotelId = resolveWritableHotelId(res, req)
  const parsed = parseRoomTypeCsv(input.content)
  const result: ImportResult = importRoomTypes(hotelId, parsed, input.dryRun ?? false)
  res.json(result)
})
