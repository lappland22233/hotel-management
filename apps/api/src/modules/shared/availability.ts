import { getDb } from '../../db/index.ts'
import { nightDates } from '../../lib/date.ts'

/**
 * 库存与占用计算。
 *
 * 首版不建库存表：某房型在某个房晚的可售量 = 该房型在本门店的可实际入住房间数 − 该晚重叠的有效预订数。
 * 「可实际入住」= 启用且非维修：维修中的房间无法办理入住，不能计入可售库存，
 * 否则门户会显示可售、下单成功，到店才 409。
 * 有效预订指 reserved 与 checked_in；已取消、已退房不占库存。
 * 所有统计都带 hotel_id 条件，否则多门店会串用库存（同名房型在不同门店互不影响）。
 * 所有调用方都在事务内进行「校验 + 写入」，避免并发超卖。
 */
interface OverlapRow {
  checkin_date: string
  checkout_date: string
}

/**
 * 某门店内某房型的可实际入住房间数（`enabled = 1` 且未维修）。
 * 排除维修中的房间，保证可售库存与「真的能住进去」一致。
 * `excludeRoomId` 用于预演变更后的房量：把即将退出可售库存的房间先扣掉。
 */
export function countUsableRooms(
  roomTypeId: string,
  hotelId: string,
  excludeRoomId?: string,
): number {
  const params: Array<string | number> = [roomTypeId, hotelId]
  let sql = `SELECT COUNT(*) AS count
               FROM rooms
              WHERE room_type_id = ?
                AND hotel_id = ?
                AND enabled = 1
                AND maintenance = 0`
  if (excludeRoomId !== undefined) {
    sql += ' AND id <> ?'
    params.push(excludeRoomId)
  }
  const row = getDb().prepare(sql).get(...params) as { count: number }
  return row.count
}

/**
 * 变更预演用的供给调整：房间换房型、停用或置维修时，
 * 「变更后」该房型的可用房量往往与当前值不同，不能直接用当前库存校验。
 */
export interface UsableSupplyAdjustment {
  /** 预演变更后退出该房型库存的房间（换出、停用或置维修）。 */
  excludeRoomId?: string
  /** 预演变更后进入该房型的房间；仅当 `includeAsUsable` 为真时才贡献 1 间供给。 */
  includeRoomId?: string
  /** 该房间在变更后是否仍可入住（`enabled && !maintenance`）。 */
  includeAsUsable?: boolean
}

/**
 * 变更**之后**某房型的可用房量（模拟值）。
 *
 * 房间换房型时两边都要看：旧房型少了这间（`excludeRoomId`），
 * 新房型多了这间（`includeRoomId` + `includeAsUsable`）。
 * 房间停用/置维修时只影响原房型，`includeAsUsable` 为假即不加回。
 */
export function countUsableRoomsAfterChange(
  roomTypeId: string,
  hotelId: string,
  adjustment: UsableSupplyAdjustment = {},
): number {
  const base = countUsableRooms(roomTypeId, hotelId, adjustment.excludeRoomId)
  const gains =
    adjustment.includeRoomId !== undefined && adjustment.includeAsUsable === true ? 1 : 0
  return base + gains
}

function overlappingTypeReservations(
  roomTypeId: string,
  hotelId: string,
  checkinDate: string,
  checkoutDate: string,
  excludeReservationId?: string,
): OverlapRow[] {
  const params: Array<string | number> = [roomTypeId, hotelId, checkoutDate, checkinDate]
  let sql = `SELECT checkin_date, checkout_date
               FROM reservations
              WHERE room_type_id = ?
                AND hotel_id = ?
                AND status IN ('reserved', 'checked_in')
                AND checkin_date < ?
                AND checkout_date > ?`
  if (excludeReservationId) {
    sql += ' AND id <> ?'
    params.push(excludeReservationId)
  }
  return getDb().prepare(sql).all(...params) as unknown as OverlapRow[]
}

/**
 * 房型在本门店、区间内每晚是否都还有可售量。
 * 口径为「可实际入住的房量」：维修中的房间不贡献库存。
 */
export function isRoomTypeAvailable(
  roomTypeId: string,
  hotelId: string,
  checkinDate: string,
  checkoutDate: string,
  excludeReservationId?: string,
): boolean {
  const capacity = countUsableRooms(roomTypeId, hotelId)
  if (capacity <= 0) {
    return false
  }
  const nights = nightDates(checkinDate, checkoutDate)
  if (nights.length === 0) {
    return false
  }
  const reservations = overlappingTypeReservations(
    roomTypeId,
    hotelId,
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

/**
 * 该房间是否存在其他未退房的在住记录（`status='checked_in'`），**不比较日期**。
 *
 * 前一位客人到期未退房时，后续「日期不重叠」的预订仍然不能住进同一间房；
 * 只按日期区间判断会留下两条 checked_in，所以这里单独做一次在住检查。
 */
export function hasOccupyingStay(
  roomId: string,
  hotelId: string,
  excludeReservationId?: string,
): boolean {
  const params: Array<string | number> = [roomId, hotelId]
  let sql = `SELECT COUNT(*) AS count
               FROM reservations
              WHERE room_id = ?
                AND hotel_id = ?
                AND status = 'checked_in'`
  if (excludeReservationId) {
    sql += ' AND id <> ?'
    params.push(excludeReservationId)
  }
  const row = getDb().prepare(sql).get(...params) as { count: number }
  return row.count > 0
}

/**
 * 指定房间在区间内是否没有其他预订或入住占用（房间与门店需一致）。
 * 只要还有其他未退房的在住记录就直接判定不可用，不看日期；随后再做常规的日期重叠检查。
 */
export function isRoomFree(
  roomId: string,
  hotelId: string,
  checkinDate: string,
  checkoutDate: string,
  excludeReservationId?: string,
): boolean {
  if (hasOccupyingStay(roomId, hotelId, excludeReservationId)) {
    return false
  }

  const params: Array<string | number> = [roomId, hotelId, checkoutDate, checkinDate]
  let sql = `SELECT COUNT(*) AS count
               FROM reservations
              WHERE room_id = ?
                AND hotel_id = ?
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
