import { getDb } from '../../db/index.ts'
import { nightDates } from '../../lib/date.ts'

/**
 * 库存与占用计算。
 *
 * 首版不建库存表：某房型在某个房晚的可售量 = 该房型启用房间数 − 该晚重叠的有效预订数。
 * 有效预订指 reserved 与 checked_in；已取消、已退房不占库存。
 * 所有调用方都在事务内进行「校验 + 写入」，避免并发超卖。
 */
interface OverlapRow {
  checkin_date: string
  checkout_date: string
}

export function countEnabledRooms(roomTypeId: string): number {
  const row = getDb()
    .prepare('SELECT COUNT(*) AS count FROM rooms WHERE room_type_id = ? AND enabled = 1')
    .get(roomTypeId) as { count: number }
  return row.count
}

function overlappingTypeReservations(
  roomTypeId: string,
  checkinDate: string,
  checkoutDate: string,
  excludeReservationId?: string,
): OverlapRow[] {
  const params: Array<string | number> = [roomTypeId, checkoutDate, checkinDate]
  let sql = `SELECT checkin_date, checkout_date
               FROM reservations
              WHERE room_type_id = ?
                AND status IN ('reserved', 'checked_in')
                AND checkin_date < ?
                AND checkout_date > ?`
  if (excludeReservationId) {
    sql += ' AND id <> ?'
    params.push(excludeReservationId)
  }
  return getDb().prepare(sql).all(...params) as unknown as OverlapRow[]
}

/** 房型在区间内每晚是否都还有可售量。 */
export function isRoomTypeAvailable(
  roomTypeId: string,
  checkinDate: string,
  checkoutDate: string,
  excludeReservationId?: string,
): boolean {
  const capacity = countEnabledRooms(roomTypeId)
  if (capacity <= 0) {
    return false
  }
  const nights = nightDates(checkinDate, checkoutDate)
  if (nights.length === 0) {
    return false
  }
  const reservations = overlappingTypeReservations(
    roomTypeId,
    checkinDate,
    checkoutDate,
    excludeReservationId,
  )
  for (const night of nights) {
    let used = 0
    for (const reservation of reservations) {
      if (reservation.checkin_date <= night && night < reservation.checkout_date) {
        used += 1
      }
    }
    if (used >= capacity) {
      return false
    }
  }
  return true
}

/** 指定房间在区间内是否没有其他预订或入住占用。 */
export function isRoomFree(
  roomId: string,
  checkinDate: string,
  checkoutDate: string,
  excludeReservationId?: string,
): boolean {
  const params: Array<string | number> = [roomId, checkoutDate, checkinDate]
  let sql = `SELECT COUNT(*) AS count
               FROM reservations
              WHERE room_id = ?
                AND status IN ('reserved', 'checked_in')
                AND checkin_date < ?
                AND checkout_date > ?`
  if (excludeReservationId) {
    sql += ' AND id <> ?'
    params.push(excludeReservationId)
  }
  const row = getDb().prepare(sql).get(...params) as { count: number }
  return row.count === 0
}
