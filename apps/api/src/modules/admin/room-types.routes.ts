import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { z } from 'zod'

import { requirePermission } from '../../http/auth.ts'
import { errors } from '../../http/errors.ts'
import { parseWith } from '../../http/validation.ts'
import { getDb } from '../../db/index.ts'
import { nowIso } from '../../lib/date.ts'
import { toAdminRoomType } from '../shared/mappers.ts'
import type { RoomTypeRow } from '../shared/mappers.ts'
import {
  centsSchema,
  currencySchema,
  idParamsSchema,
  nonEmptyTextSchema,
  paginationSchema,
  toPagination,
} from '../shared/schemas.ts'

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
})

const updateRoomTypeSchema = createRoomTypeSchema.partial()

function roomTypeNameTaken(name: string, exceptId?: string): boolean {
  const row = getDb()
    .prepare('SELECT id FROM room_types WHERE name = ? AND id <> ?')
    .get(name, exceptId ?? '') as { id: string } | undefined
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

function loadRoomType(id: string): RoomTypeRow {
  const row = getDb().prepare('SELECT * FROM room_types WHERE id = ?').get(id) as
    | RoomTypeRow
    | undefined
  if (!row) {
    throw errors.notFound('未找到该房型')
  }
  return row
}

/** 房型管理：查看对全部员工开放，维护仅经理与运维管理员。 */
export const adminRoomTypesRouter: Router = Router()

adminRoomTypesRouter.get('/room-types', requirePermission('roomType:view'), (req, res) => {
  const query = parseWith(paginationSchema, req.query)
  const { page, pageSize, offset } = toPagination(query)
  const db = getDb()
  const total = (db.prepare('SELECT COUNT(*) AS count FROM room_types').get() as { count: number })
    .count
  const rows = db
    .prepare('SELECT * FROM room_types ORDER BY name ASC, id ASC LIMIT ? OFFSET ?')
    .all(pageSize, offset) as unknown as RoomTypeRow[]
  res.json({ items: rows.map(toAdminRoomType), total, page, pageSize })
})

adminRoomTypesRouter.post('/room-types', requirePermission('roomType:manage'), (req, res) => {
  const input = parseWith(createRoomTypeSchema, req.body)
  if (roomTypeNameTaken(input.name)) {
    throw errors.duplicateResource('房型名称已存在')
  }
  const id = randomUUID()
  const timestamp = nowIso()
  getDb()
    .prepare(
      `INSERT INTO room_types (
         id, name, description, bed_type, capacity, amenities, image_urls,
         nightly_rate_cents, currency, enabled, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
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
  res.status(201).json(toAdminRoomType(loadRoomType(id)))
})

adminRoomTypesRouter.patch(
  '/room-types/:id',
  requirePermission('roomType:manage'),
  (req, res) => {
    const { id } = parseWith(idParamsSchema, req.params)
    const input = parseWith(updateRoomTypeSchema, req.body)
    const existing = loadRoomType(id)

    if (
      input.name !== undefined &&
      input.name !== existing.name &&
      roomTypeNameTaken(input.name, id)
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
    res.json(toAdminRoomType(loadRoomType(id)))
  },
)
