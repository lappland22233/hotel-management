import { Router } from 'express'
import { z } from 'zod'

import { requirePermission } from '../../http/auth.ts'
import { resolveHotelId } from '../../http/scope.ts'
import { parseWith } from '../../http/validation.ts'
import { getDb } from '../../db/index.ts'
import type { RoomStatus, RoomStatusItem } from '../shared/mappers.ts'
import {
  hotelScopeShape,
  localDateSchema,
  paginationSchema,
  toPagination,
} from '../shared/schemas.ts'

const roomStatusValues = [
  'available',
  'reserved',
  'occupied',
  'needs_cleaning',
  'maintenance',
] as const

const querySchema = z.strictObject({
  date: localDateSchema,
  roomTypeId: z.string().trim().min(1).optional(),
  floor: z.string().trim().min(1).optional(),
  status: z.enum(roomStatusValues).optional(),
  ...hotelScopeShape,
  ...paginationSchema.shape,
})

interface RoomStatusRow {
  room_id: string
  room_number: string
  room_type_id: string
  floor: string
  status: RoomStatus
}

/**
 * 房态看板。
 * 状态优先级严格为：维修中 > 入住中 > 已预订 > 待清洁 > 可用。
 * 只返回本次门店范围内的启用房间；`occupied` 只要求「已入住且入住日不晚于查询日」，
 * 不看离店日：客人到期未退房时房间在查询日仍应显示入住中，
 * 否则看板会把它显示成可售/已预订，掩盖真实占用。
 * `reserved` 仍按房晚区间计算，预订子查询额外限制 v.hotel_id = r.hotel_id，
 * 避免把其它门店的预订算到本店房间上。
 */
export const adminRoomStatusRouter: Router = Router()

adminRoomStatusRouter.get('/room-status', requirePermission('room:view'), (req, res) => {
  const query = parseWith(querySchema, req.query, '查询条件有误，请检查后重试')
  const { page, pageSize, offset } = toPagination(query)
  const date = query.date
  const hotelId = resolveHotelId(res, req)

  const innerParams: Array<string | number> = [date, date, date]
  let innerWhere = 'WHERE r.enabled = 1 AND r.hotel_id = ?'
  innerParams.push(hotelId)
  if (query.roomTypeId !== undefined) {
    innerWhere += ' AND r.room_type_id = ?'
    innerParams.push(query.roomTypeId)
  }
  if (query.floor !== undefined) {
    innerWhere += ' AND r.floor = ?'
    innerParams.push(query.floor)
  }

  const innerSql = `
    SELECT r.id AS room_id, r.room_number, r.room_type_id, r.floor,
      CASE
        WHEN r.maintenance = 1 THEN 'maintenance'
        WHEN EXISTS (
          SELECT 1 FROM reservations v
           WHERE v.room_id = r.id AND v.hotel_id = r.hotel_id AND v.status = 'checked_in'
             AND v.checkin_date <= ?
        ) THEN 'occupied'
        WHEN EXISTS (
          SELECT 1 FROM reservations v
           WHERE v.room_id = r.id AND v.hotel_id = r.hotel_id AND v.status = 'reserved'
             AND v.checkin_date <= ? AND v.checkout_date > ?
        ) THEN 'reserved'
        WHEN r.cleaning_status = 'needs_cleaning' THEN 'needs_cleaning'
        ELSE 'available'
      END AS status
    FROM rooms r
    ${innerWhere}
  `

  const outerWhere = query.status !== undefined ? 'WHERE status = ?' : ''
  const outerParams: Array<string | number> = query.status !== undefined ? [query.status] : []

  const db = getDb()
  const total = (
    db
      .prepare(`SELECT COUNT(*) AS count FROM (${innerSql}) t ${outerWhere}`)
      .get(...innerParams, ...outerParams) as { count: number }
  ).count

  const rows = db
    .prepare(
      `SELECT room_id, room_number, room_type_id, floor, status
         FROM (${innerSql}) t
         ${outerWhere}
        ORDER BY floor ASC, room_number ASC, room_id ASC
        LIMIT ? OFFSET ?`,
    )
    .all(...innerParams, ...outerParams, pageSize, offset) as unknown as RoomStatusRow[]

  const items: RoomStatusItem[] = rows.map((row) => ({
    roomId: row.room_id,
    roomNumber: row.room_number,
    roomTypeId: row.room_type_id,
    floor: row.floor,
    status: row.status,
  }))

  res.json({ items, total, page, pageSize })
})
