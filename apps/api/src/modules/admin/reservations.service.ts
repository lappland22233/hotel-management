import { randomUUID } from 'node:crypto'

import { getDb, withTransaction } from '../../db/index.ts'
import { nowIso, isValidDateRange } from '../../lib/date.ts'
import { errors } from '../../http/errors.ts'
import { isRoomFree, isRoomTypeAvailable } from '../shared/availability.ts'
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
}

export function loadReservationRow(id: string): ReservationRow {
  const row = getDb().prepare('SELECT * FROM reservations WHERE id = ?').get(id) as
    | ReservationRow
    | undefined
  if (!row) {
    throw errors.notFound('未找到该预订')
  }
  return row
}

function assertRoomTypeCapacity(roomTypeId: string, guestCount: number): void {
  const row = getDb()
    .prepare('SELECT capacity, enabled FROM room_types WHERE id = ?')
    .get(roomTypeId) as { capacity: number; enabled: number } | undefined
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

export function createReservation(input: ReservationInputValue): Reservation {
  assertDateRange(input.checkinDate, input.checkoutDate)

  return withTransaction((db) => {
    assertRoomTypeCapacity(input.roomTypeId, input.guestCount)
    if (
      !isRoomTypeAvailable(input.roomTypeId, input.checkinDate, input.checkoutDate)
    ) {
      throw errors.inventoryConflict()
    }
    const id = randomUUID()
    const timestamp = nowIso()
    db.prepare(
      `INSERT INTO reservations (
         id, room_type_id, room_id, checkin_date, checkout_date, guest_count,
         contact_name, contact_phone, status, checked_in_at, checked_in_by,
         checked_out_at, checked_out_by, created_at, updated_at
       ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, 'reserved', NULL, NULL, NULL, NULL, ?, ?)`,
    ).run(
      id,
      input.roomTypeId,
      input.checkinDate,
      input.checkoutDate,
      input.guestCount,
      input.contactName,
      input.contactPhone,
      timestamp,
      timestamp,
    )
    return toReservation(loadReservationRow(id))
  })
}

export function updateReservation(id: string, patch: ReservationPatch): Reservation {
  const existing = loadReservationRow(id)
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
    assertRoomTypeCapacity(merged.roomTypeId, merged.guestCount)
    if (
      !isRoomTypeAvailable(merged.roomTypeId, merged.checkinDate, merged.checkoutDate, id)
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
    return toReservation(loadReservationRow(id))
  })
}

export function cancelReservation(id: string): Reservation {
  const existing = loadReservationRow(id)
  if (existing.status !== 'reserved') {
    throw errors.invalidState('只有待入住的预订可以取消')
  }
  getDb()
    .prepare(`UPDATE reservations SET status = 'cancelled', updated_at = ? WHERE id = ?`)
    .run(nowIso(), id)
  return toReservation(loadReservationRow(id))
}

function loadRoomStay(roomId: string): RoomStayRow {
  const row = getDb()
    .prepare(
      `SELECT id, room_type_id, enabled, maintenance, cleaning_status, room_number
         FROM rooms WHERE id = ?`,
    )
    .get(roomId) as RoomStayRow | undefined
  if (!row) {
    throw errors.validation('房间不存在', { roomId: '请选择有效的房间' })
  }
  return row
}

export function checkIn(id: string, roomId: string, staffId: string): Reservation {
  const existing = loadReservationRow(id)
  if (existing.status !== 'reserved') {
    throw errors.invalidState('只有待入住的预订可以办理入住')
  }

  return withTransaction((db) => {
    const room = loadRoomStay(roomId)
    if (room.room_type_id !== existing.room_type_id) {
      throw errors.validation('房间与预订房型不一致', { roomId: '请选择该房型的房间' })
    }
    if (room.enabled !== 1 || room.maintenance === 1) {
      throw errors.roomUnavailable('该房间已停用或处于维修中')
    }
    if (room.cleaning_status !== 'clean') {
      throw errors.roomUnavailable('该房间尚未清洁，请先确认清洁')
    }
    if (!isRoomFree(roomId, existing.checkin_date, existing.checkout_date, id)) {
      throw errors.roomUnavailable('该房间在入住区间已有其他占用')
    }

    const timestamp = nowIso()
    db.prepare(
      `UPDATE reservations
          SET room_id = ?, status = 'checked_in', checked_in_at = ?, checked_in_by = ?,
              updated_at = ?
        WHERE id = ?`,
    ).run(roomId, timestamp, staffId, timestamp, id)
    return toReservation(loadReservationRow(id))
  })
}

export function checkOut(id: string, staffId: string): Reservation {
  const existing = loadReservationRow(id)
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
    return toReservation(loadReservationRow(id))
  })
}

export function listReservations(
  filters: ReservationFilters,
  page: number,
  pageSize: number,
): { items: ReservationSummary[]; total: number; page: number; pageSize: number } {
  const conditions: string[] = []
  const params: Array<string | number> = []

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
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''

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
