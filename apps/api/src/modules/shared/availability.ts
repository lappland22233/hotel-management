import { config } from '../../config.ts'
import { getDb } from '../../db/index.ts'
import { findHotelRow } from '../../db/hotels.ts'
import { addDays, nightDates, todayInTimeZone } from '../../lib/date.ts'

/**
 * 库存与占用计算。
 *
 * 首版不建库存表：某房型在某个房晚的可售量 = 该房型在本门店的可实际入住房间数 − 该晚重叠的有效预订数。
 * 「可实际入住」= 启用且非维修：维修中的房间无法办理入住，不能计入可售库存，
 * 否则门户会显示可售、下单成功，到店才 409。
 * 有效预订指 reserved 与 checked_in；已取消、已退房不占库存。
 *
 * 占用按**实际状态**统计（见 `occupancyWindow`）：`reserved` 用计划日期区间，
 * `checked_in` 在客人真的退房前持续占用 —— 计划离店日已过的在住记录仍占住当晚。
 * 只按计划离店日统计会让「A 逾期未退 + B 置维修」的房型在当天仍显示可售，
 * 下单也放行，随后两间都住不进人。
 * 「今天」按**门店时区**（`hotelToday`）而非部署时区，跨时区门店才不会差一天。
 *
 * 所有统计都带 hotel_id 条件，否则多门店会串用库存（同名房型在不同门店互不影响）。
 * 所有调用方都在事务内进行「校验 + 写入」，避免并发超卖。
 */
interface OverlapRow {
  checkin_date: string
  checkout_date: string
}

/** 占用计算需要的最小列集合：`status` + 计划日期。 */
export interface OccupancyRow extends OverlapRow {
  status: string
}

/** 一条活跃预订的**实际**占用窗口：`[start, endExclusive)`。 */
export interface OccupancyWindow {
  start: string
  endExclusive: string
}

/**
 * 门店时区的今天（YYYY-MM-DD）。
 *
 * 读 `hotels.time_zone`：门店可能和部署时区不在同一时区，
 * 用部署时区判断「今天」会把逾期未退当成已退房，也会让维修校验漏拦。
 * 门店行缺失或时区非法（脏数据）时回落到 `config.hotelTimeZone`，不抛错。
 */
export function hotelToday(hotelId: string): string {
  const timeZone = findHotelRow(hotelId)?.time_zone?.trim()
  if (timeZone === undefined || timeZone === '') {
    return todayInTimeZone(config.hotelTimeZone)
  }
  try {
    return todayInTimeZone(timeZone)
  } catch {
    return todayInTimeZone(config.hotelTimeZone)
  }
}

/**
 * 一条预订的**实际占用窗口**（右端不含）。
 *
 * - `reserved`：按计划区间 `[checkin, checkout)`；
 * - `checked_in`：客人还没退房。计划离店日还没到就按计划区间；
 *   计划离店日已到/已过（`checkout_date <= today`，即逾期未退）则延到 `today + 1`，
 *   也就是「至少再占住今晚」——入住校验（`isRoomFree` / `hasOccupyingStay`）本来就按
 *   「还有未退房的记录」拒绝同一间房的下一位客人，库存与维修校验必须同口径。
 */
export function occupancyWindow(row: OccupancyRow, today: string): OccupancyWindow {
  if (row.status !== 'checked_in') {
    return { start: row.checkin_date, endExclusive: row.checkout_date }
  }
  if (row.checkout_date > today) {
    return { start: row.checkin_date, endExclusive: row.checkout_date }
  }
  return { start: row.checkin_date, endExclusive: addDays(today, 1) }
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

/**
 * 区间内可能与本房型库存相关的活跃预订。
 *
 * `checked_in` 不能按计划区间过滤：逾期未退的记录计划离店日早已过去，
 * 但它实际仍占着房间（见 `occupancyWindow`），所以只要还没退房就取回来，
 * 由调用方按实际窗口逐晚判断。
 */
function overlappingTypeReservations(
  roomTypeId: string,
  hotelId: string,
  checkinDate: string,
  checkoutDate: string,
  excludeReservationId?: string,
): OccupancyRow[] {
  const params: Array<string | number> = [roomTypeId, hotelId, checkoutDate, checkinDate]
  let sql = `SELECT status, checkin_date, checkout_date
               FROM reservations
              WHERE room_type_id = ?
                AND hotel_id = ?
                AND status IN ('reserved', 'checked_in')
                AND checkin_date < ?
                AND (checkout_date > ? OR status = 'checked_in')`
  if (excludeReservationId) {
    sql += ' AND id <> ?'
    params.push(excludeReservationId)
  }
  return getDb().prepare(sql).all(...params) as unknown as OccupancyRow[]
}

/**
 * 房型在本门店、区间内每晚是否都还有可售量。
 * 口径为「可实际入住的房量」：维修中的房间不贡献库存；
 * 需求为该晚落在某个预订的**实际占用窗口**内的记录数（逾期未退的记录占住今天）。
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
  const today = hotelToday(hotelId)
  const windows = overlappingTypeReservations(
    roomTypeId,
    hotelId,
    checkinDate,
    checkoutDate,
    excludeReservationId,
  ).map((row) => occupancyWindow(row, today))
  for (const night of nights) {
    let used = 0
    for (const window of windows) {
      if (window.start <= night && night < window.endExclusive) {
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
 * 只要还有其他未退房的在住记录就直接判定不可用，不看日期；随后再做常规的日期重叠检查，
 * 日期重叠部分同样按**实际占用窗口**判断（逾期未退占住今天，与 `hasOccupyingStay` 同口径）。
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
  let sql = `SELECT status, checkin_date, checkout_date
               FROM reservations
              WHERE room_id = ?
                AND hotel_id = ?
                AND status IN ('reserved', 'checked_in')
                AND checkin_date < ?
                AND (checkout_date > ? OR status = 'checked_in')`
  if (excludeReservationId) {
    sql += ' AND id <> ?'
    params.push(excludeReservationId)
  }
  const rows = getDb().prepare(sql).all(...params) as unknown as OccupancyRow[]
  if (rows.length === 0) {
    return true
  }
  const today = hotelToday(hotelId)
  for (const row of rows) {
    const window = occupancyWindow(row, today)
    if (window.start < checkoutDate && window.endExclusive > checkinDate) {
      return false
    }
  }
  return true
}
