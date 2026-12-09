import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { z } from 'zod'

import { requirePermission } from '../../http/auth.ts'
import { errors } from '../../http/errors.ts'
import { parseWith } from '../../http/validation.ts'
import { getDb, withTransaction } from '../../db/index.ts'
import { nowIso } from '../../lib/date.ts'
import { toRoom } from '../shared/mappers.ts'
import type { RoomRow } from '../shared/mappers.ts'
import {
  idParamsSchema,
  nonEmptyTextSchema,
  paginationSchema,
  toPagination,
} from '../shared/schemas.ts'

const createRoomSchema = z.strictObject({
  roomNumber: nonEmptyTextSchema,
  roomTypeId: z.string().trim().min(1, '请选择房型'),
  floor: nonEmptyTextSchema,
  enabled: z.boolean(),
  maintenance: z.boolean().optional(),
})

const updateRoomSchema = createRoomSchema.partial()

function loadRoom(id: string): RoomRow {
  const row = getDb().prepare('SELECT * FROM rooms WHERE id = ?').get(id) as RoomRow | undefined
  if (!row) {
    throw errors.notFound('未找到该房间')
  }
  return row
}

function roomNumberTaken(roomNumber: string, exceptId?: string): boolean {
  const row = getDb()
    .prepare('SELECT id FROM rooms WHERE room_number = ? AND id <> ?')
    .get(roomNumber, exceptId ?? '') as { id: string } | undefined
  return row !== undefined
}

function assertRoomTypeExists(roomTypeId: string): void {
  const row = getDb().prepare('SELECT id FROM room_types WHERE id = ?').get(roomTypeId) as
    | { id: string }
    | undefined
  if (!row) {
    throw errors.validation('房型不存在', { roomTypeId: '请选择有效的房型' })
  }
}

function activeRoomReservationCount(roomId: string): number {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS count FROM reservations
        WHERE room_id = ? AND status IN ('reserved', 'checked_in')`,
    )
    .get(roomId) as { count: number }
  return row.count
}

/** 房间管理：查看对全部员工开放，维护仅经理与运维管理员。 */
export const adminRoomsRouter: Router = Router()

adminRoomsRouter.get('/rooms', requirePermission('room:view'), (req, res) => {
  const query = parseWith(paginationSchema, req.query)
  const { page, pageSize, offset } = toPagination(query)
  const db = getDb()
  const total = (db.prepare('SELECT COUNT(*) AS count FROM rooms').get() as { count: number }).count
  const rows = db
    .prepare('SELECT * FROM rooms ORDER BY floor ASC, room_number ASC, id ASC LIMIT ? OFFSET ?')
    .all(pageSize, offset) as unknown as RoomRow[]
  res.json({ items: rows.map(toRoom), total, page, pageSize })
})

adminRoomsRouter.post('/rooms', requirePermission('room:manage'), (req, res) => {
  const input = parseWith(createRoomSchema, req.body)
  assertRoomTypeExists(input.roomTypeId)
  if (roomNumberTaken(input.roomNumber)) {
    throw errors.duplicateResource('房号已存在')
  }
  const id = randomUUID()
  const timestamp = nowIso()
  withTransaction((db) => {
    db.prepare(
      `INSERT INTO rooms (
         id, room_number, room_type_id, floor, enabled, maintenance,
         cleaning_status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 'clean', ?, ?)`,
    ).run(
      id,
      input.roomNumber,
      input.roomTypeId,
      input.floor,
      input.enabled ? 1 : 0,
      input.maintenance ? 1 : 0,
      timestamp,
      timestamp,
    )
  })
  res.status(201).json(toRoom(loadRoom(id)))
})

adminRoomsRouter.patch('/rooms/:id', requirePermission('room:manage'), (req, res) => {
  const { id } = parseWith(idParamsSchema, req.params)
  const input = parseWith(updateRoomSchema, req.body)
  const existing = loadRoom(id)

  if (input.roomTypeId !== undefined) {
    assertRoomTypeExists(input.roomTypeId)
    if (input.roomTypeId !== existing.room_type_id && activeRoomReservationCount(id) > 0) {
      throw errors.invalidState('该房间仍有未完成的预订或入住，不能更换房型')
    }
  }
  if (input.roomNumber !== undefined && input.roomNumber !== existing.room_number) {
    if (roomNumberTaken(input.roomNumber, id)) {
      throw errors.duplicateResource('房号已存在')
    }
  }
  if (input.enabled === false && existing.enabled === 1 && activeRoomReservationCount(id) > 0) {
    throw errors.invalidState('该房间仍有未完成的预订或入住，不能停用')
  }

  const assignments: string[] = []
  const params: Array<string | number> = []
  const push = (column: string, value: string | number): void => {
    assignments.push(`${column} = ?`)
    params.push(value)
  }

  if (input.roomNumber !== undefined) push('room_number', input.roomNumber)
  if (input.roomTypeId !== undefined) push('room_type_id', input.roomTypeId)
  if (input.floor !== undefined) push('floor', input.floor)
  if (input.enabled !== undefined) push('enabled', input.enabled ? 1 : 0)
  if (input.maintenance !== undefined) push('maintenance', input.maintenance ? 1 : 0)

  if (assignments.length > 0) {
    push('updated_at', nowIso())
    getDb()
      .prepare(`UPDATE rooms SET ${assignments.join(', ')} WHERE id = ?`)
      .run(...params, id)
  }
  res.json(toRoom(loadRoom(id)))
})

adminRoomsRouter.post('/rooms/:id/mark-clean', requirePermission('room:clean'), (req, res) => {
  const { id } = parseWith(idParamsSchema, req.params)
  const existing = loadRoom(id)
  if (existing.cleaning_status !== 'clean') {
    getDb()
      .prepare(`UPDATE rooms SET cleaning_status = 'clean', updated_at = ? WHERE id = ?`)
      .run(nowIso(), id)
  }
  res.json(toRoom(loadRoom(id)))
})
