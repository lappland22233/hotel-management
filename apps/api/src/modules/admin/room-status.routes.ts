import { Router } from 'express'
import { z } from 'zod'

import { requirePermission } from '../../http/auth.ts'
import { resolveHotelId } from '../../http/scope.ts'
import { parseWith } from '../../http/validation.ts'
import { getDb } from '../../db/index.ts'
import { addDays } from '../../lib/date.ts'
import type { RoomStatus, RoomStatusItem } from '../shared/mappers.ts'
import { hotelToday } from '../shared/availability.ts'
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
 * 只返回本次门店范围内的启用房间。
 *
 * `occupied` 按**实际占用窗口**判断（与共享的 `occupancyWindow` 同口径）：
 * 「已入住，且窗口 `[min(计划入住日, 实际入住日), max(计划离店日, 今天+1))` 覆盖查询日」。
 * - 提前入住：计划入住日还在未来、客人今天（或更早）就住进去了，房间从**实际入住日**起
 *   就算入住中，否则看板会把它显示成可售，前台照着卖，真办入住时才 409；
 *   起点必须用 `checked_in_date`（办理入住时写入的门店当天）而不是查询时的「今天」，
 *   否则跨过午夜后回查已被住过的那一晚，起点会跟着日期往后移，那一晚又变回可用；
 * - 到期未退：计划离店日已过仍显示入住中，不因离店日已到而变成可售。
 * 因此条件写成 `min(checkin_date, checked_in_date) <= :date` 且
 * `max(checkout_date, :todayPlus1) > :date`：前半段是「计划区间」与「实际入住日」取早，
 * 后半段是「计划离店日」与「逾期未退至少占住今天」取晚。
 * `checked_in_date` 为 NULL（升级前的历史行）时用 `COALESCE` 回落到计划入住日。
 * `reserved` 仍按房晚区间计算，预订子查询额外限制 v.hotel_id = r.hotel_id，
 * 避免把其它门店的预订算到本店房间上。
 * 看板按单门店查询，`:today` 取该门店时区的今天，只取一次。
 */
export const adminRoomStatusRouter: Router = Router()

adminRoomStatusRouter.get('/room-status', requirePermission('room:view'), (req, res) => {
  const query = parseWith(querySchema, req.query, '查询条件有误，请检查后重试')
  const { page, pageSize, offset } = toPagination(query)
  const date = query.date
  const hotelId = resolveHotelId(res, req)
  const today = hotelToday(hotelId)
  const todayPlus1 = addDays(today, 1)

  // 占位符顺序与下面的 SQL 一一对应（count 与 list 共用同一组参数，顺序必须一致）：
  // occupied → (MIN(checkin_date, COALESCE(checked_in_date, checkin_date)) <= ?, MAX(checkout_date, ?) > ?)
  //            即 date / todayPlus1 / date
  // reserved → (checkin_date <= ?, checkout_date > ?)，即 date / date
  const innerParams: Array<string | number> = [date, todayPlus1, date, date, date]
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
             AND MIN(v.checkin_date, COALESCE(v.checked_in_date, v.checkin_date)) <= ?
             AND MAX(v.checkout_date, ?) > ?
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
