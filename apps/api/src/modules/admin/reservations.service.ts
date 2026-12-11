import { randomUUID } from 'node:crypto'

import { getDb, withTransaction } from '../../db/index.ts'
import { nowIso, isValidDateRange } from '../../lib/date.ts'
import { errors } from '../../http/errors.ts'
import {
  checkInOccupancyWindow,
  findRoomTypeShortageNight,
  hasOccupyingStay,
  hotelToday,
  isRoomFree,
  isRoomTypeAvailable,
} from '../shared/availability.ts'
import { toReservation, toReservationSummary } from '../shared/mappers.ts'
import type { Reservation, ReservationRow, ReservationSummary } from '../shared/mappers.ts'

export interface ReservationInputValue {
  roomTypeId: string
  checkinDate: string
  checkoutDate: string
  guestCount: number
  contactName: string
  contactPhone: string
}

export type ReservationPatch = Partial<ReservationInputValue>

export interface ReservationFilters {
  status?: ReservationRow['status']
  checkinDateFrom?: string
  checkinDateTo?: string
}

interface RoomStayRow {
  id: string
  room_type_id: string
  enabled: number
  maintenance: number
  cleaning_status: 'clean' | 'needs_cleaning'
  room_number: string
  hotel_id: string
}

/**
 * 按 id 读取预订，并校验门店归属。
 * 跨店访问与不存在同样返回 404，避免泄露其它门店的资源是否存在。
 */
export function loadReservationRow(id: string, hotelId: string): ReservationRow {
  const row = getDb().prepare('SELECT * FROM reservations WHERE id = ?').get(id) as
    | ReservationRow
    | undefined
  if (!row || row.hotel_id !== hotelId) {
    throw errors.notFound('未找到该预订')
  }
  return row
}

function assertRoomTypeCapacity(roomTypeId: string, hotelId: string, guestCount: number): void {
  const row = getDb()
    .prepare('SELECT capacity, enabled FROM room_types WHERE id = ? AND hotel_id = ?')
    .get(roomTypeId, hotelId) as { capacity: number; enabled: number } | undefined
  if (!row) {
    throw errors.validation('房型不存在', { roomTypeId: '请选择有效的房型' })
  }
  if (row.enabled !== 1) {
    throw errors.validation('房型已停用', { roomTypeId: '请选择已启用的房型' })
  }
  if (guestCount > row.capacity) {
    throw errors.validation('入住人数超过房型上限', {
      guestCount: `该房型最多入住 ${row.capacity} 人`,
    })
  }
}

function assertDateRange(checkinDate: string, checkoutDate: string): void {
  if (!isValidDateRange(checkinDate, checkoutDate)) {
    throw errors.validation('离店日必须晚于入住日', { checkoutDate: '离店日必须晚于入住日' })
  }
}

export function createReservation(input: ReservationInputValue, hotelId: string): Reservation {
  assertDateRange(input.checkinDate, input.checkoutDate)

  return withTransaction((db) => {
    assertRoomTypeCapacity(input.roomTypeId, hotelId, input.guestCount)
    if (
      !isRoomTypeAvailable(input.roomTypeId, hotelId, input.checkinDate, input.checkoutDate)
    ) {
      throw errors.inventoryConflict()
    }
    const id = randomUUID()
    const timestamp = nowIso()
    db.prepare(
      `INSERT INTO reservations (
         id, hotel_id, room_type_id, room_id, checkin_date, checkout_date, guest_count,
         contact_name, contact_phone, status, checked_in_at, checked_in_by,
         checked_out_at, checked_out_by, created_at, updated_at
       ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, 'reserved', NULL, NULL, NULL, NULL, ?, ?)`,
    ).run(
      id,
      hotelId,
      input.roomTypeId,
      input.checkinDate,
      input.checkoutDate,
      input.guestCount,
      input.contactName,
      input.contactPhone,
      timestamp,
      timestamp,
    )
    return toReservation(loadReservationRow(id, hotelId))
  })
}

export function updateReservation(
  id: string,
  patch: ReservationPatch,
  hotelId: string,
): Reservation {
  const existing = loadReservationRow(id, hotelId)
  if (existing.status !== 'reserved') {
    throw errors.invalidState('只有待入住的预订可以修改')
  }

  const merged: ReservationInputValue = {
    roomTypeId: patch.roomTypeId ?? existing.room_type_id,
    checkinDate: patch.checkinDate ?? existing.checkin_date,
    checkoutDate: patch.checkoutDate ?? existing.checkout_date,
    guestCount: patch.guestCount ?? existing.guest_count,
    contactName: patch.contactName ?? existing.contact_name,
    contactPhone: patch.contactPhone ?? existing.contact_phone,
  }
  assertDateRange(merged.checkinDate, merged.checkoutDate)

  return withTransaction((db) => {
    assertRoomTypeCapacity(merged.roomTypeId, hotelId, merged.guestCount)
    if (
      !isRoomTypeAvailable(
        merged.roomTypeId,
        hotelId,
        merged.checkinDate,
        merged.checkoutDate,
        id,
      )
    ) {
      throw errors.inventoryConflict()
    }
    db.prepare(
      `UPDATE reservations
          SET room_type_id = ?, checkin_date = ?, checkout_date = ?, guest_count = ?,
              contact_name = ?, contact_phone = ?, updated_at = ?
        WHERE id = ?`,
    ).run(
      merged.roomTypeId,
      merged.checkinDate,
      merged.checkoutDate,
      merged.guestCount,
      merged.contactName,
      merged.contactPhone,
      nowIso(),
      id,
    )
    return toReservation(loadReservationRow(id, hotelId))
  })
}

export function cancelReservation(id: string, hotelId: string): Reservation {
  const existing = loadReservationRow(id, hotelId)
  if (existing.status !== 'reserved') {
    throw errors.invalidState('只有待入住的预订可以取消')
  }
  getDb()
    .prepare(`UPDATE reservations SET status = 'cancelled', updated_at = ? WHERE id = ?`)
    .run(nowIso(), id)
  return toReservation(loadReservationRow(id, hotelId))
}

/**
 * 读取入住要用的房间。
 * 房间不存在、或存在但不属于本次请求的门店时都按 404 处理：
 * 跨店房间不能用于本店预订，也不应暴露它属于谁。
 */
function loadRoomStay(roomId: string, hotelId: string): RoomStayRow {
  const row = getDb()
    .prepare(
      `SELECT id, room_type_id, enabled, maintenance, cleaning_status, room_number, hotel_id
         FROM rooms WHERE id = ?`,
    )
    .get(roomId) as RoomStayRow | undefined
  if (!row) {
    throw errors.validation('房间不存在', { roomId: '请选择有效的房间' })
  }
  if (row.hotel_id !== hotelId) {
    throw errors.notFound('未找到该房间')
  }
  return row
}

/** 房型名仅用于错误文案：房型行缺失时退回 id，保证提示仍可定位。 */
function roomTypeName(roomTypeId: string, hotelId: string): string {
  const row = getDb()
    .prepare('SELECT name FROM room_types WHERE id = ? AND hotel_id = ?')
    .get(roomTypeId, hotelId) as { name: string } | undefined
  return row?.name ?? roomTypeId
}

/**
 * 入住时房型库存不足的提示。
 *
 * 只有「实际占用窗口的起点早于计划入住日」才是提前入住新增的房晚，
 * 这时必须点明「会占用当天已售出的库存」—— 前台看到的不是房型整体售罄，
 * 而是提前入住这一动作把当天最后一间房（别人已经付过钱的那间）抢掉了。
 */
function roomShortageMessage(existing: ReservationRow, hotelId: string, night: string): string {
  const name = roomTypeName(existing.room_type_id, hotelId)
  const label = `房型「${name}」（${existing.room_type_id}）`
  if (night < existing.checkin_date) {
    return `${night} 当晚${label}已无可用房量：提前入住会占用当天已售出的库存，请先为该房型腾出房间或改约日期`
  }
  return `${night} 当晚${label}已无可用房量，请先为该房型腾出房间或改约日期`
}

/**
 * 办理入住。
 *
 * 校验的是**实际占用窗口**而不是计划区间：`[min(计划入住, 今天), max(计划离店, 今天+1))`
 * （`checkInOccupancyWindow`，「今天」取门店时区）。提前入住的客人计划入住日还在未来，
 * 但从今天起就真的住着人 —— 这一晚是**新增**的占用，必须按新窗口重算库存：
 * - 房型维度逐晚校验：需求 = 本次入住 1 间 + 该房型其他活跃预订（`reserved` / `checked_in`）
 *   覆盖该晚的数量，供给 = 可入住房间数（`enabled && !maintenance`），
 *   任一晚需求 > 供给即 409 `ROOM_UNAVAILABLE`。只按计划日期校验会漏掉「今天」这一晚，
 *   于是当天最后一间房被提前入住占掉，当天客人到场办理入住才 409。
 * - 房间维度：`isRoomFree` 用双方的实际占用窗口判断重叠（其他预订各自按
 *   `occupancyWindow` 换算），提前入住同样会把「今天」纳入重叠判断。
 *
 * 实际入住日期随后写进 `checked_in_date`：占用起点从此固定，跨过午夜后回查
 * 已被住过的那一晚不会再变回可用。
 * 校验与写入在同一事务内完成，并发请求不会同时占到同一份库存或同一间房。
 */
export function checkIn(id: string, roomId: string, staffId: string, hotelId: string): Reservation {
  const existing = loadReservationRow(id, hotelId)
  if (existing.status !== 'reserved') {
    throw errors.invalidState('只有待入住的预订可以办理入住')
  }

  return withTransaction((db) => {
    const room = loadRoomStay(roomId, hotelId)
    if (room.room_type_id !== existing.room_type_id) {
      throw errors.validation('房间与预订房型不一致', { roomId: '请选择该房型的房间' })
    }
    if (room.enabled !== 1 || room.maintenance === 1) {
      throw errors.roomUnavailable('该房间已停用或处于维修中')
    }
    if (room.cleaning_status !== 'clean') {
      throw errors.roomUnavailable('该房间尚未清洁，请先确认清洁')
    }
    // 前一位客人未退房时不能把新客人安排进同一间房（与日期区间无关）
    if (hasOccupyingStay(roomId, hotelId, id)) {
      throw errors.roomUnavailable('该房间仍有未退房的客人')
    }

    // 实际占用窗口：「今天」按门店时区，提前入住会新增今天这一晚的占用
    const today = hotelToday(hotelId)
    const window = checkInOccupancyWindow(existing.checkin_date, existing.checkout_date, today)

    const shortageNight = findRoomTypeShortageNight(existing.room_type_id, hotelId, window, id)
    if (shortageNight !== null) {
      throw errors.roomUnavailable(roomShortageMessage(existing, hotelId, shortageNight))
    }

    if (!isRoomFree(roomId, hotelId, window.start, window.endExclusive, id)) {
      throw errors.roomUnavailable('该房间在入住区间已有其他占用')
    }

    const timestamp = nowIso()
    db.prepare(
      `UPDATE reservations
          SET room_id = ?, status = 'checked_in', checked_in_at = ?, checked_in_by = ?,
              checked_in_date = ?, updated_at = ?
        WHERE id = ?`,
    ).run(roomId, timestamp, staffId, today, timestamp, id)
    return toReservation(loadReservationRow(id, hotelId))
  })
}

export function checkOut(id: string, staffId: string, hotelId: string): Reservation {
  const existing = loadReservationRow(id, hotelId)
  if (existing.status !== 'checked_in') {
    throw errors.invalidState('只有已入住的预订可以办理退房')
  }

  return withTransaction((db) => {
    const timestamp = nowIso()
    db.prepare(
      `UPDATE reservations
          SET status = 'checked_out', checked_out_at = ?, checked_out_by = ?, updated_at = ?
        WHERE id = ?`,
    ).run(timestamp, staffId, timestamp, id)
    if (existing.room_id) {
      db.prepare(
        `UPDATE rooms SET cleaning_status = 'needs_cleaning', updated_at = ? WHERE id = ?`,
      ).run(timestamp, existing.room_id)
    }
    return toReservation(loadReservationRow(id, hotelId))
  })
}

export function listReservations(
  filters: ReservationFilters,
  page: number,
  pageSize: number,
  hotelId: string,
): { items: ReservationSummary[]; total: number; page: number; pageSize: number } {
  const conditions: string[] = ['hotel_id = ?']
  const params: Array<string | number> = [hotelId]

  if (filters.status !== undefined) {
    conditions.push('status = ?')
    params.push(filters.status)
  }
  if (filters.checkinDateFrom !== undefined) {
    conditions.push('checkin_date >= ?')
    params.push(filters.checkinDateFrom)
  }
  if (filters.checkinDateTo !== undefined) {
    conditions.push('checkin_date <= ?')
    params.push(filters.checkinDateTo)
  }
  const where = `WHERE ${conditions.join(' AND ')}`

  const db = getDb()
  const total = (
    db.prepare(`SELECT COUNT(*) AS count FROM reservations ${where}`).get(...params) as {
      count: number
    }
  ).count

  const rows = db
    .prepare(
      `SELECT * FROM reservations ${where}
        ORDER BY checkin_date DESC, id ASC
        LIMIT ? OFFSET ?`,
    )
    .all(...params, pageSize, (page - 1) * pageSize) as unknown as ReservationRow[]

  return { items: rows.map(toReservationSummary), total, page, pageSize }
}
