import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { z } from 'zod'

import { requirePermission } from '../../http/auth.ts'
import { errors } from '../../http/errors.ts'
import { resolveHotelId } from '../../http/scope.ts'
import { parseWith } from '../../http/validation.ts'
import { getDb, withTransaction } from '../../db/index.ts'
import { nowIso } from '../../lib/date.ts'
import { countUsableRooms } from '../shared/availability.ts'
import { toRoom } from '../shared/mappers.ts'
import type { RoomRow } from '../shared/mappers.ts'
import {
  hotelScopeShape,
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
  ...hotelScopeShape,
})

const updateRoomSchema = createRoomSchema.partial()

const listQuerySchema = z.strictObject({
  ...hotelScopeShape,
  ...paginationSchema.shape,
})

/** 按 id 读取房间并校验门店归属；跨店与不存在同样返回 404。 */
function loadRoom(id: string, hotelId: string): RoomRow {
  const row = getDb().prepare('SELECT * FROM rooms WHERE id = ?').get(id) as RoomRow | undefined
  if (!row || row.hotel_id !== hotelId) {
    throw errors.notFound('未找到该房间')
  }
  return row
}

/** 房号在门店内唯一（见 005 迁移的 UNIQUE (hotel_id, room_number)）；跨店同号互不影响。 */
function roomNumberTaken(roomNumber: string, hotelId: string, exceptId?: string): boolean {
  const row = getDb()
    .prepare('SELECT id FROM rooms WHERE hotel_id = ? AND room_number = ? AND id <> ?')
    .get(hotelId, roomNumber, exceptId ?? '') as { id: string } | undefined
  return row !== undefined
}

/** 房型必须存在于同一门店，否则会把房间挂到别家门店的房型上。 */
function assertRoomTypeExists(roomTypeId: string, hotelId: string): void {
  const row = getDb()
    .prepare('SELECT id FROM room_types WHERE id = ? AND hotel_id = ?')
    .get(roomTypeId, hotelId) as { id: string } | undefined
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

/**
 * 该房型「未完成且未绑定房间」的预订数（`reserved` 且 `room_id IS NULL`）。
 * 这些预订已占用可售库存但还没分房，停用/维修房间必须保证它们仍能入住。
 */
function unassignedReservedCount(roomTypeId: string): number {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS count FROM reservations
        WHERE room_type_id = ? AND status = 'reserved' AND room_id IS NULL`,
    )
    .get(roomTypeId) as { count: number }
  return row.count
}

/**
 * 停用或置维修后，该房型剩余可售房量是否还够安置未分房的预订。
 * 不够时说明这一步会把已售出的库存变成住不进去的房间，按 409 拒绝。
 */
function assertUsableRoomsRemainAfterChange(
  roomTypeId: string,
  roomId: string,
  hotelId: string,
): void {
  const remaining = countUsableRooms(roomTypeId, hotelId, roomId)
  const pending = unassignedReservedCount(roomTypeId)
  if (remaining < pending) {
    throw errors.invalidState(
      '该房型剩余可用房量不足，停用或置维修会导致已售出的库存无法入住，请先处理未分房的预订',
    )
  }
}

/** 房间管理：查看对全部员工开放，维护仅经理与运维管理员。 */
export const adminRoomsRouter: Router = Router()

adminRoomsRouter.get('/rooms', requirePermission('room:view'), (req, res) => {
  const query = parseWith(listQuerySchema, req.query)
  const { page, pageSize, offset } = toPagination(query)
  const hotelId = resolveHotelId(res, req)
  const db = getDb()
  const total = (
    db.prepare('SELECT COUNT(*) AS count FROM rooms WHERE hotel_id = ?').get(hotelId) as {
      count: number
    }
  ).count
  const rows = db
    .prepare(
      `SELECT * FROM rooms WHERE hotel_id = ?
        ORDER BY floor ASC, room_number ASC, id ASC
        LIMIT ? OFFSET ?`,
    )
    .all(hotelId, pageSize, offset) as unknown as RoomRow[]
  res.json({ items: rows.map(toRoom), total, page, pageSize })
})

adminRoomsRouter.post('/rooms', requirePermission('room:manage'), (req, res) => {
  const input = parseWith(createRoomSchema, req.body)
  const hotelId = resolveHotelId(res, req)
  assertRoomTypeExists(input.roomTypeId, hotelId)
  if (roomNumberTaken(input.roomNumber, hotelId)) {
    throw errors.duplicateResource('房号已存在')
  }
  const id = randomUUID()
  const timestamp = nowIso()
  withTransaction((db) => {
    db.prepare(
      `INSERT INTO rooms (
         id, hotel_id, room_number, room_type_id, floor, enabled, maintenance,
         cleaning_status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'clean', ?, ?)`,
    ).run(
      id,
      hotelId,
      input.roomNumber,
      input.roomTypeId,
      input.floor,
      input.enabled ? 1 : 0,
      input.maintenance ? 1 : 0,
      timestamp,
      timestamp,
    )
  })
  res.status(201).json(toRoom(loadRoom(id, hotelId)))
})

adminRoomsRouter.patch('/rooms/:id', requirePermission('room:manage'), (req, res) => {
  const { id } = parseWith(idParamsSchema, req.params)
  const input = parseWith(updateRoomSchema, req.body)
  const hotelId = resolveHotelId(res, req)
  const existing = loadRoom(id, hotelId)

  if (input.roomTypeId !== undefined) {
    assertRoomTypeExists(input.roomTypeId, hotelId)
    if (input.roomTypeId !== existing.room_type_id && activeRoomReservationCount(id) > 0) {
      throw errors.invalidState('该房间仍有未完成的预订或入住，不能更换房型')
    }
  }
  if (input.roomNumber !== undefined && input.roomNumber !== existing.room_number) {
    if (roomNumberTaken(input.roomNumber, hotelId, id)) {
      throw errors.duplicateResource('房号已存在')
    }
  }
  if (input.enabled === false && existing.enabled === 1 && activeRoomReservationCount(id) > 0) {
    throw errors.invalidState('该房间仍有未完成的预订或入住，不能停用')
  }
  if (
    input.maintenance === true &&
    existing.maintenance === 0 &&
    activeRoomReservationCount(id) > 0
  ) {
    throw errors.invalidState('该房间仍有未完成的预订或入住，不能置为维修')
  }

  // 停用或置维修会让该房间退出可售库存：变更后剩余可用房量不足以安置未分房的预订时拒绝，
  // 避免已售出的库存变成住不进去的房间（已绑定该房间的活跃预订由上面的检查拦截）。
  const nextEnabled = input.enabled ?? (existing.enabled === 1)
  const nextMaintenance = input.maintenance ?? (existing.maintenance === 1)
  if (!nextEnabled || nextMaintenance) {
    assertUsableRoomsRemainAfterChange(input.roomTypeId ?? existing.room_type_id, id, hotelId)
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
  res.json(toRoom(loadRoom(id, hotelId)))
})

adminRoomsRouter.post('/rooms/:id/mark-clean', requirePermission('room:clean'), (req, res) => {
  const { id } = parseWith(idParamsSchema, req.params)
  const hotelId = resolveHotelId(res, req)
  const existing = loadRoom(id, hotelId)
  if (existing.cleaning_status !== 'clean') {
    getDb()
      .prepare(`UPDATE rooms SET cleaning_status = 'clean', updated_at = ? WHERE id = ?`)
      .run(nowIso(), id)
  }
  res.json(toRoom(loadRoom(id, hotelId)))
})
