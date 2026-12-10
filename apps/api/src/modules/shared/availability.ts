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
 * `checked_in` 在客人真的退房前持续占用 —— 提前入住（计划入住日还在未来）从**实际入住日**
 * （`checked_in_date`，办理入住当天写入）开始占用，计划离店日已过的在住记录仍占住当晚。
 * 只按计划日期统计会让「A 逾期未退 + B 置维修」的房型在当天仍显示可售，
 * 也会让「提前入住 + 当天待售」的房间被当成空房卖出去，下单都放行，
 * 随后客人到店才发现两间都住不进人。
 * 「今天」按**门店时区**（`hotelToday`）而非部署时区，跨时区门店才不会差一天。
 *
 * 所有统计都带 hotel_id 条件，否则多门店会串用库存（同名房型在不同门店互不影响）。
 * 所有调用方都在事务内进行「校验 + 写入」，避免并发超卖。
 */
interface OverlapRow {
  checkin_date: string
  checkout_date: string
}

/** 占用计算需要的最小列集合：`status` + 计划日期 + 实际入住日期（可空）。 */
export interface OccupancyRow extends OverlapRow {
  status: string
  checked_in_date: string | null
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
 * - `reserved`：按计划区间 `[checkin, checkout)`（客人还没来，窗口就是计划区间）；
 * - `checked_in`：客人已经住进去了，窗口按**实际**发生的事算：
 *   - 起点取 `min(计划入住日, 实际入住日)`，实际入住日即 `checked_in_date`
 *     （办理入住时写入的门店今天，缺失时回落到计划入住日）。提前入住
 *     （计划入住日还在未来，客人今天就办完入住）的房间从实际入住当天起就真的住着人，
 *     必须从那天开始算占用，否则当天的房态看板、门户可售量与下单校验都会把这间已住人的
 *     房当空房卖出去，真办入住时才 409。
 *     **起点不能随查询日期移动**：早先的写法是 `min(计划入住日, 查询时的今天)`，
 *     客人 10 日入住、计划 12 日到店，11 日回查 10 日时起点被抬到 11 日，
 *     已经被住过的那一晚又变成可售 —— 所以起点固定在 `checked_in_date` 上。
 *   - 终点：计划离店日还没到就按计划离店日；计划离店日已到/已过
 *     （`checkout_date <= today`，即逾期未退）则延到 `today + 1`，也就是「至少再占住今晚」。
 *
 * 终点这条与入住校验（`isRoomFree` / `hasOccupyingStay`）本来就按「还有未退房的记录」
 * 拒绝同一间房的下一位客人同口径，库存与维修校验必须一致。
 */
export function occupancyWindow(row: OccupancyRow, today: string): OccupancyWindow {
  if (row.status !== 'checked_in') {
    return { start: row.checkin_date, endExclusive: row.checkout_date }
  }
  const actualStart = row.checked_in_date ?? row.checkin_date
  const start = actualStart < row.checkin_date ? actualStart : row.checkin_date
  const endExclusive = row.checkout_date > today ? row.checkout_date : addDays(today, 1)
  return { start, endExclusive }
}

/**
 * **办理入住**这一刻该笔预订将占用的窗口：`[min(计划入住日, 今天), max(计划离店日, 今天+1))`。
 *
 * 与 `occupancyWindow` 对 `checked_in` 的口径一致（入住后 `checked_in_date = 今天`，
 * 起点即 `min(计划入住日, 实际入住日)`），但这里用于**校验**：
 * 提前入住（计划入住日还在未来）会新增「今天」这一晚的占用，必须按新窗口重算需求，
 * 不能只看计划日期，否则当天最后一间房会被超卖，当天客人到店才 409。
 * 计划离店日已过（逾期到店）时同样延到 `今天+1`，与前一位客人的口径保持对称。
 */
export function checkInOccupancyWindow(
  checkinDate: string,
  checkoutDate: string,
  today: string,
): OccupancyWindow {
  return {
    start: checkinDate < today ? checkinDate : today,
    endExclusive: checkoutDate > today ? checkoutDate : addDays(today, 1),
  }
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
 * 区间内**可能**相关的活跃预订候选集（`reserved` / `checked_in`），不做精确窗口判断。
 *
 * 候选集不能按计划区间过滤 `checked_in`，否则两类真实占用会整条漏掉：
 * - 逾期未退：计划离店日早已过去，客人还住着；
 * - 提前入住：计划入住日还在未来（明天），客人今天已经办完入住住进去了。
 *   对「今天」查询，`checkin_date < :checkout` 为假，这条记录会被直接丢弃。
 * 因此条件放宽成「`checked_in`，或计划区间与查询区间相交」，再由 `occupancyWindow`
 * 按实际窗口逐晚精确过滤 —— 放宽只多取几行，不会多算占用。
 *
 * 房型维度的库存校验与房间维度的入住校验共用本函数，避免两处口径分叉。
 */
function candidateStays(
  scope: 'room_type_id' | 'room_id',
  scopeId: string,
  hotelId: string,
  checkinDate: string,
  checkoutDate: string,
  excludeReservationId?: string,
): OccupancyRow[] {
  // 占位顺序：scopeId、hotelId、checkoutDate（对应 checkin_date < ?）、checkinDate（对应 checkout_date > ?）
  const params: Array<string | number> = [scopeId, hotelId, checkoutDate, checkinDate]
  let sql = `SELECT status, checkin_date, checkout_date, checked_in_date
               FROM reservations
              WHERE ${scope} = ?
                AND hotel_id = ?
                AND status IN ('reserved', 'checked_in')
                AND (status = 'checked_in' OR (checkin_date < ? AND checkout_date > ?))`
  if (excludeReservationId) {
    sql += ' AND id <> ?'
    params.push(excludeReservationId)
  }
  return getDb().prepare(sql).all(...params) as unknown as OccupancyRow[]
}

/**
 * 房型在本门店、区间内每晚是否都还有可售量。
 * 口径为「可实际入住的房量」：维修中的房间不贡献库存；
 * 需求为该晚落在某个预订的**实际占用窗口**内的记录数
 * （提前入住从实际入住日起占住，逾期未退占住今天）。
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
  const windows = candidateStays(
    'room_type_id',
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
 * 本次入住按 `window` 占用时，房型维度**第一晚**供给不足的日期；全部够则返回 `null`。
 *
 * 与 `isRoomTypeAvailable` 的区别是需求侧把**本次入住本身**算进去（`used` 从 1 起）：
 * 下单前那笔预订还没落库，而办理入住时它已经是一条 `reserved` 记录，若仍按
 * 「已有占用数 >= 供给」判断就会少算自己这一间。
 *
 * 用途是办理入住的库存校验：提前入住会新增「今天」这一晚的占用，逐晚比较
 * 「本次入住 1 间 + 该房型其他活跃预订（`reserved` / `checked_in`）覆盖该晚的数量」
 * 与「可入住房间数（`enabled && !maintenance`）」，任一晚需求 > 供给即视为库存不足。
 * 其他预订的窗口同样用 `occupancyWindow` 换算，提前入住 / 逾期未退不会漏算。
 */
export function findRoomTypeShortageNight(
  roomTypeId: string,
  hotelId: string,
  window: OccupancyWindow,
  excludeReservationId?: string,
): string | null {
  const supply = countUsableRooms(roomTypeId, hotelId)
  const today = hotelToday(hotelId)
  const windows = candidateStays(
    'room_type_id',
    roomTypeId,
    hotelId,
    window.start,
    window.endExclusive,
    excludeReservationId,
  ).map((row) => occupancyWindow(row, today))

  for (const night of nightDates(window.start, window.endExclusive)) {
    let demand = 1
    for (const other of windows) {
      if (other.start <= night && night < other.endExclusive) {
        demand += 1
      }
    }
    if (demand > supply) {
      return night
    }
  }
  return null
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
 * 只要还有其他未退房的在住记录就直接判定不可用，不看日期；随后再按**实际占用窗口**
 * 做日期重叠检查（提前入住从实际入住日起占住、逾期未退占住今天，与 `hasOccupyingStay` 同口径）。
 *
 * 传入的 `[checkinDate, checkoutDate)` 是**本次入住**的实际占用窗口：办理入住时应传
 * `checkInOccupancyWindow(...)` 的结果，这样提前入住新增的「今天」也会参与重叠判断，
 * 而其他预订各自用 `occupancyWindow` 换算，双方口径一致。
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

  const rows = candidateStays(
    'room_id',
    roomId,
    hotelId,
    checkinDate,
    checkoutDate,
    excludeReservationId,
  )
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
