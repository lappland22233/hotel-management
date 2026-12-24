/*
 * 模块职责（shared/availability.ts）
 * ---------------------------------------------------------------------------
 * 库存与占用计算的唯一实现（不建库存表，按需实时计算）：
 *   - 供给：某房型在本门店「启用且未维修」的房间数（countUsableRooms）；
 *   - 需求：与该房晚重叠的有效预订数（reserved / checked_in），
 *     且每条预订的占用窗口按「实际状态」推导（occupancyWindow）；
 *   - 判定：房型维度逐晚比较（isRoomTypeAvailable / findRoomTypeShortageNight），
 *     房间维度检查在住与日期重叠（hasOccupyingStay / isRoomFree）；
 *   - 「今天」一律按门店时区（hotelToday），跨时区门店才不会差一天。
 * 所有 SQL 都带 hotel_id 条件，保证多酒店隔离、同名房型互不干扰；
 * 所有调用方都在事务内做「校验 + 写入」，避免并发超卖。
 */

// 全局配置：时区兜底值、会话时长等，这里只用到 hotelTimeZone 作为合法时区的回落
import { config } from '../../config.ts'
// 数据库句柄：本模块大量使用同步 prepared statement，全部通过 getDb() 获取
import { getDb } from '../../db/index.ts'
// 门店行查询：hotelToday 需要读 hotels.time_zone
import { findHotelRow } from '../../db/hotels.ts'
// 日期工具：加天数、枚举房晚、按时区求「今天」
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
// 重叠行最小列集合：只保留判断日期区间所需的两列，供内部工具与 OccupancyRow 复用
interface OverlapRow {
  // 计划入住日（门店当地 YYYY-MM-DD）
  checkin_date: string
  // 计划离店日（右端不含）
  checkout_date: string
}

/** 占用计算需要的最小列集合：`status` + 计划日期 + 实际入住日期（可空）。 */
// 占用计算的行结构：在计划区间之上补状态与实际入住日，occupancyWindow 的全部输入
export interface OccupancyRow extends OverlapRow {
  // 预订状态：决定用计划区间还是实际窗口（只有 checked_in 需要特殊处理）
  status: string
  // 实际入住日：提前入住时早于计划入住日，占用起点以它为准
  checked_in_date: string | null
}

/** 批量可售判定用的候选行：在占用行上补房型 ID，便于一次查询后按房型分组。 */
interface RoomTypeOccupancyRow extends OccupancyRow {
  // 该候选预订所属房型
  room_type_id: string
}

/** 一条活跃预订的**实际**占用窗口：`[start, endExclusive)`。 */
// 占用窗口（左闭右开）：start 为第一个被占用的房晚，endExclusive 为第一个不占用的日期
export interface OccupancyWindow {
  // 窗口起点（含）：第一个被占用的房晚日期
  start: string
  // 窗口终点（不含）：这一天不再占用（通常等于计划离店日）
  endExclusive: string
}

/**
 * 门店时区的今天（YYYY-MM-DD）。
 *
 * 读 `hotels.time_zone`：门店可能和部署时区不在同一时区，
 * 用部署时区判断「今天」会把逾期未退当成已退房，也会让维修校验漏拦。
 * 门店行缺失或时区非法（脏数据）时回落到 `config.hotelTimeZone`，不抛错。
 */
// 求门店当地「今天」：逾期未退判定、提前入住占用、办理入住的窗口计算都依赖它
// 参数 hotelId：查询的门店，必须是调用方已校验过的有效门店
// 返回：门店时区下的 YYYY-MM-DD；异常情况回落配置默认时区，绝不抛错
export function hotelToday(hotelId: string): string {
  // 读门店时区并去掉首尾空白（脏数据可能带空格导致 Intl 抛错）
  const timeZone = findHotelRow(hotelId)?.time_zone?.trim()
  // 门店不存在或时区列为空：无法确定门店时区，回落到部署配置的默认时区
  if (timeZone === undefined || timeZone === '') {
    // 兜底：用配置时区求今天，保证接口仍可用
    return todayInTimeZone(config.hotelTimeZone)
  }
  // 时区字符串存在但可能非法（如拼错），Intl 会抛 RangeError，需要捕获
  try {
    // 正常路径：按门店时区求今天
    return todayInTimeZone(timeZone)
  } catch {
    // 脏时区：同样回落到配置默认时区，不让一条脏数据打断整个请求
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
// 把一条预订换算成它真正占用的房晚窗口
// 参数 row：至少包含 status、计划日期与实际入住日
// 参数 today：门店当地的今天（由 hotelToday 提供，保证口径统一）
// 返回：左闭右开的占用窗口；纯函数，无副作用
export function occupancyWindow(row: OccupancyRow, today: string): OccupancyWindow {
  // 非在住状态（reserved）：客人还没来，占用的就是计划区间
  if (row.status !== 'checked_in') {
    // 计划区间本身即占用窗口，右端为其计划离店日
    return { start: row.checkin_date, endExclusive: row.checkout_date }
  }
  // 在住状态：实际入住日存在就用它，缺失（历史数据）时回落到计划入住日
  const actualStart = row.checked_in_date ?? row.checkin_date
  // 起点取两者较早者：提前入住时实际入住日更早，必须从那天开始算占用
  // 注意起点**不参与**与 today 的比较，避免回查历史日期时起点被抬高
  const start = actualStart < row.checkin_date ? actualStart : row.checkin_date
  // 终点：计划离店日还没到就照计划；已到或已过（逾期未退）则延到明天，即至少再占住今晚
  const endExclusive = row.checkout_date > today ? row.checkout_date : addDays(today, 1)
  // 返回按实际状态推导出的窗口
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
// 计算「若此刻办理入住，这笔预订将占用哪些房晚」——用于入住前的库存校验
// 参数 checkinDate/checkoutDate：该预订的计划区间
// 参数 today：门店今天（入住后 checked_in_date 会被写成它）
// 返回：与 occupancyWindow 对 checked_in 完全同口径的窗口
export function checkInOccupancyWindow(
  // 计划入住日
  checkinDate: string,
  // 计划离店日
  checkoutDate: string,
  // 门店当地时间今天
  today: string,
): OccupancyWindow {
  // 组装窗口
  return {
    // 起点取较早者：提前入住（计划入住日未来）时从今天开始占用
    start: checkinDate < today ? checkinDate : today,
    // 终点取较晚者：逾期到店（计划离店日已过）时至少延到明天，与在住记录同口径
    endExclusive: checkoutDate > today ? checkoutDate : addDays(today, 1),
  }
}

/**
 * 某门店内某房型的可实际入住房间数（`enabled = 1` 且未维修）。
 * 排除维修中的房间，保证可售库存与「真的能住进去」一致。
 * `excludeRoomId` 用于预演变更后的房量：把即将退出可售库存的房间先扣掉。
 */
// 统计房型的可用供给（间数）：库存计算的分母
// 参数 roomTypeId/hotelId：必须同时限定房型与门店，否则多店同名房型会串库存
// 参数 excludeRoomId：可选，变更预演时先把即将退出该房型的房间扣掉
// 返回：满足「启用且未维修」的房间数；无副作用（只读查询）
export function countUsableRooms(
  // 目标房型
  roomTypeId: string,
  // 目标门店（多酒店隔离条件）
  hotelId: string,
  // 预演变更时要排除的房间
  excludeRoomId?: string,
): number {
  // SQL 参数数组：顺序必须与下方占位符出现顺序严格一致
  const params: Array<string | number> = [roomTypeId, hotelId]
  // 基础 SQL：只数「启用（enabled=1）且非维修（maintenance=0）」的房间
  // 维修中的房间无法办理入住，若计入库存会造成「门户可售但到店 409」
  let sql = `SELECT COUNT(*) AS count
               FROM rooms
              WHERE room_type_id = ?
                AND hotel_id = ?
                AND enabled = 1
                AND maintenance = 0`
  // 传了 excludeRoomId：在同一门店同一房型内再排除这一间（换房型 / 停用 / 置维修的预演）
  if (excludeRoomId !== undefined) {
    // 追加排除条件（必须同时带 hotel_id，防止误排除其他门店的同 ID 房间）
    sql += ' AND id <> ?'
    // 参数顺序与占位符保持一致
    params.push(excludeRoomId)
  }
  // 同步执行 COUNT 查询：prepared statement 拼接动态 SQL 后一次性绑定参数
  const row = getDb().prepare(sql).get(...params) as { count: number }
  // 返回间数（COUNT 永远有值，不会为 undefined）
  return row.count
}

/**
 * 变更预演用的供给调整：房间换房型、停用或置维修时，
 * 「变更后」该房型的可用房量往往与当前值不同，不能直接用当前库存校验。
 */
// 供给调整描述：分别表达「变更后少了哪间」与「变更后多了哪间」
export interface UsableSupplyAdjustment {
  /** 预演变更后退出该房型库存的房间（换出、停用或置维修）。 */
  // 从当前供给中扣除的房间 ID
  excludeRoomId?: string
  /** 预演变更后进入该房型的房间；仅当 `includeAsUsable` 为真时才贡献 1 间供给。 */
  // 进入该房型的房间 ID
  includeRoomId?: string
  /** 该房间在变更后是否仍可入住（`enabled && !maintenance`）。 */
  // 该房间变更后是否仍可入住：停用/维修时不加回供给
  includeAsUsable?: boolean
}

/**
 * 变更**之后**某房型的可用房量（模拟值）。
 *
 * 房间换房型时两边都要看：旧房型少了这间（`excludeRoomId`），
 * 新房型多了这间（`includeRoomId` + `includeAsUsable`）。
 * 房间停用/置维修时只影响原房型，`includeAsUsable` 为假即不加回。
 */
// 计算「变更后」的可用房量：换房型要同时校验旧房型（会不会变得超过在售）与新房型（够不够卖）
// 参数 roomTypeId/hotelId：被评估的房型
// 参数 adjustment：变更带来的供给增减
// 返回：模拟后的间数（纯计算，不改库）
export function countUsableRoomsAfterChange(
  // 被评估的房型
  roomTypeId: string,
  // 被评估的门店
  hotelId: string,
  // 变更带来的调整，缺省表示不变更
  adjustment: UsableSupplyAdjustment = {},
): number {
  // 基础供给：先扣掉即将退出该房型的房间（换出 / 停用 / 置维修）
  const base = countUsableRooms(roomTypeId, hotelId, adjustment.excludeRoomId)
  // 新增供给：只有「房间确实进入该房型」且「变更后仍可入住」时才贡献 1 间
  const gains =
    // 必须同时给出房间 ID 与其可入住性，避免停用/维修的房间被误算进库存
    adjustment.includeRoomId !== undefined && adjustment.includeAsUsable === true ? 1 : 0
  // 模拟结果 = 基础供给 + 新增供给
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
// 取「可能与该区间相关」的活跃预订（粗筛）：房型维度与房间维度共用，保证口径一致
// 参数 scope：按房型还是按房间聚合（只能是这两列，避免 SQL 注入）
// 参数 scopeId：房型或房间的 ID
// 参数 hotelId：门店条件，必须带（多酒店隔离）
// 参数 checkinDate/checkoutDate：查询区间，仅用于 reserved 的粗筛
// 参数 excludeReservationId：修改预订时排除自身，避免自己与自己冲突
// 返回：尚未精确过滤的候选行；精确判断由 occupancyWindow 逐条完成
function candidateStays(
  // 聚合维度列名（内部常量，不接受外部输入）
  scope: 'room_type_id' | 'room_id',
  // 维度值
  scopeId: string,
  // 门店 ID
  hotelId: string,
  // 查询区间起点
  checkinDate: string,
  // 查询区间终点（不含）
  checkoutDate: string,
  // 需要排除的预订（编辑场景）
  excludeReservationId?: string,
): OccupancyRow[] {
  // 占位顺序：scopeId、hotelId、checkoutDate（对应 checkin_date < ?）、checkinDate（对应 checkout_date > ?）
  // 参数数组必须与下方占位符出现顺序一一对应
  const params: Array<string | number> = [scopeId, hotelId, checkoutDate, checkinDate]
  // 粗筛 SQL：只取两列日期与状态，条件是「在住 或 计划区间与查询区间相交」
  // 单独放 `status = 'checked_in'` 的 OR 分支，是为了不漏掉逾期未退与提前入住两类真实占用
  let sql = `SELECT status, checkin_date, checkout_date, checked_in_date
               FROM reservations
              WHERE ${scope} = ?
                AND hotel_id = ?
                AND status IN ('reserved', 'checked_in')
                AND (status = 'checked_in' OR (checkin_date < ? AND checkout_date > ?))`
  // 编辑预订时排除自身，否则「自己与自己重叠」
  if (excludeReservationId) {
    // 追加排除条件
    sql += ' AND id <> ?'
    // 同步追加参数
    params.push(excludeReservationId)
  }
  // 执行查询并断言为行数组：粗筛结果交给 occupancyWindow 做精确逐晚判断
  return getDb().prepare(sql).all(...params) as unknown as OccupancyRow[]
}

/**
 * 给定可用房量与该房型候选占用窗口，逐晚判断是否每晚都还有余量。
 * 单房型判定（isRoomTypeAvailable）与批量判定（areRoomTypesAvailable）共用本函数，
 * 保证两者的售罄 / 边界 / 提前入住 / 逾期未退口径完全一致。
 */
function hasCapacityOnEveryNight(
  // 可实际入住的房间数（分母）
  capacity: number,
  // 该房型所有候选预订换算后的实际占用窗口
  windows: readonly OccupancyWindow[],
  // 需要检查的房晚列表（含入住日、不含离店日）
  nights: readonly string[],
): boolean {
  // 无供给或无房晚：无意义，保守判不可售
  if (capacity <= 0 || nights.length === 0) {
    // 不可售
    return false
  }
  // 逐晚检查需求是否达到供给上限
  for (const night of nights) {
    // 该晚已被占用的间数
    let used = 0
    // 累加所有落在该晚的占用窗口
    for (const window of windows) {
      // 左闭右开重叠判断：start <= night < endExclusive
      if (window.start <= night && night < window.endExclusive) {
        // 命中一间，累加
        used += 1
      }
    }
    // 该晚已全部占满：无需再看其它晚，直接判不可售
    if (used >= capacity) {
      // 售罄
      return false
    }
  }
  // 所有房晚都还有余量
  return true
}

/**
 * 房型在本门店、区间内每晚是否都还有可售量。
 * 口径为「可实际入住的房量」：维修中的房间不贡献库存；
 * 需求为该晚落在某个预订的**实际占用窗口**内的记录数
 * （提前入住从实际入住日起占住，逾期未退占住今天）。
 */
// 判定房型在 [checkinDate, checkoutDate) 每晚是否都还有余量（门户可售标记 / 下单校验）
// 返回：全部房晚都有余量 → true；任一晚售罄或无可用房 → false；纯读，无副作用
export function isRoomTypeAvailable(
  // 房型
  roomTypeId: string,
  // 门店
  hotelId: string,
  // 区间起点（入住日）
  checkinDate: string,
  // 区间终点（离店日，不含）
  checkoutDate: string,
  // 编辑预订时排除自身，避免把自己的占用算成冲突
  excludeReservationId?: string,
): boolean {
  // 供给：该房型在本门店「启用且未维修」的房间数
  const capacity = countUsableRooms(roomTypeId, hotelId)
  // 一间可入住房间都没有：直接判不可售，省掉后续查询
  if (capacity <= 0) {
    // 无供给
    return false
  }
  // 枚举区间内每一晚（右端不含离店日，因为离店当天不占房）
  const nights = nightDates(checkinDate, checkoutDate)
  // 区间为空（同日或倒置，正常已被 assertDateFilters 拦截）：保守判不可售
  if (nights.length === 0) {
    // 无房晚即无意义
    return false
  }
  // 门店今天：用于把每条候选预订换算成实际占用窗口（逾期未退 / 提前入住口径）
  const today = hotelToday(hotelId)
  // 候选预订 → 实际占用窗口：一次换算、逐晚复用，避免每晚重复查询
  const windows = candidateStays(
    // 按房型聚合
    'room_type_id',
    // 目标房型
    roomTypeId,
    // 门店隔离
    hotelId,
    // 粗筛区间起点
    checkinDate,
    // 粗筛区间终点
    checkoutDate,
    // 排除自身（编辑场景）
    excludeReservationId,
    // 逐条换算成实际占用窗口
  ).map((row) => occupancyWindow(row, today))
  // 与批量判定共用逐晚比较逻辑，保证口径一致
  return hasCapacityOnEveryNight(capacity, windows, nights)
}

/**
 * 批量判定多个房型在本门店、区间内是否可售（门户列表用）。
 *
 * 与逐个调用 `isRoomTypeAvailable` 口径完全一致，只是把重复查询按房型集合合并：
 * - 可用房间数按房型 GROUP BY 一次查询；
 * - 候选预订按房型 IN (...) 一次查询，再在内存按房型分组并用 `occupancyWindow` 换算；
 * - 门店时区的「今天」只解析一次（只读一次门店行）。
 * 所有查询同样带 hotel_id 条件（多酒店隔离），边界日期、维修房排除、
 * 提前入住 / 逾期未退占用窗口都与单房型判定保持一致。
 *
 * @param roomTypeIds 需要判定的房型 ID 列表（可为当前页的多个房型）
 * @param hotelId 门店（多酒店隔离）
 * @param checkinDate 区间起点（入住日，含）
 * @param checkoutDate 区间终点（离店日，不含）
 * @returns 每个输入房型 ID → 是否可售；无可用房、无房晚都返回 false
 */
export function areRoomTypesAvailable(
  // 当前页需要判定的房型 ID 集合
  roomTypeIds: readonly string[],
  // 门店
  hotelId: string,
  // 区间起点
  checkinDate: string,
  // 区间终点（不含）
  checkoutDate: string,
): Map<string, boolean> {
  // 去重后保持输入顺序：分页列表不会有重复 id，但去重可避免多余占位符
  const uniqueIds = [...new Set(roomTypeIds)]
  // 结果表：先全部置为不可售，后续只把可售的改为 true
  const result = new Map<string, boolean>()
  for (const id of uniqueIds) {
    result.set(id, false)
  }
  // 空列表：无需查询
  if (uniqueIds.length === 0) {
    return result
  }
  // 枚举区间内每一晚（与单房型判定相同的边界口径）
  const nights = nightDates(checkinDate, checkoutDate)
  // 区间为空（同日或倒置）：保守判全部不可售，不查询数据库
  if (nights.length === 0) {
    return result
  }
  // 复用同一连接执行分组查询
  const db = getDb()

  // 1) 供给：一次查询本页所有房型「启用且未维修」的房间数（按房型分组）
  const capacityPlaceholders = uniqueIds.map(() => '?').join(', ')
  const capacityRows = db
    .prepare(
      `SELECT room_type_id, COUNT(*) AS count
         FROM rooms
        WHERE room_type_id IN (${capacityPlaceholders})
          AND hotel_id = ?
          AND enabled = 1
          AND maintenance = 0
        GROUP BY room_type_id`,
    )
    .all(...uniqueIds, hotelId) as unknown as Array<{ room_type_id: string; count: number }>
  // 房型 ID → 可实际入住房间数（未出现在结果里的房型供给为 0）
  const capacityByType = new Map<string, number>()
  for (const row of capacityRows) {
    capacityByType.set(row.room_type_id, Number(row.count))
  }
  // 只对至少有一间可用房的房型继续查预订；无供给的房型直接保持 false
  const candidateTypeIds = uniqueIds.filter((id) => (capacityByType.get(id) ?? 0) > 0)
  if (candidateTypeIds.length === 0) {
    return result
  }

  // 2) 门店时区的今天：批量只读一次门店行（单房型判定会为每个房型各读一次）
  const today = hotelToday(hotelId)

  // 3) 需求：一次查出本页所有有供给房型的候选预订（与 candidateStays 同一条粗筛 SQL 口径）
  const stayPlaceholders = candidateTypeIds.map(() => '?').join(', ')
  const stayRows = db
    .prepare(
      `SELECT room_type_id, status, checkin_date, checkout_date, checked_in_date
         FROM reservations
        WHERE room_type_id IN (${stayPlaceholders})
          AND hotel_id = ?
          AND status IN ('reserved', 'checked_in')
          AND (status = 'checked_in' OR (checkin_date < ? AND checkout_date > ?))`,
    )
    .all(...candidateTypeIds, hotelId, checkoutDate, checkinDate) as unknown as RoomTypeOccupancyRow[]

  // 按房型分组换算成实际占用窗口：occupancyWindow 与单房型判定同一函数、同一个 today
  const windowsByType = new Map<string, OccupancyWindow[]>()
  for (const row of stayRows) {
    // 该预订的实际占用窗口
    const window = occupancyWindow(row, today)
    // 放入对应房型的窗口列表
    const existing = windowsByType.get(row.room_type_id)
    if (existing === undefined) {
      windowsByType.set(row.room_type_id, [window])
    } else {
      existing.push(window)
    }
  }

  // 4) 逐房型逐晚比较，复用与 isRoomTypeAvailable 完全相同的判定函数
  for (const typeId of candidateTypeIds) {
    result.set(
      typeId,
      hasCapacityOnEveryNight(
        capacityByType.get(typeId) ?? 0,
        windowsByType.get(typeId) ?? [],
        nights,
      ),
    )
  }
  // 返回房型 ID → 可售结果
  return result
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
// 找出「办理入住后」供给不足的第一个房晚：办理入住的库存校验入口
// 参数 window：本次入住的实际占用窗口（由 checkInOccupancyWindow 计算）
// 返回：第一个供给不足的日期（用于报错文案定位），全部够则 null
export function findRoomTypeShortageNight(
  // 房型
  roomTypeId: string,
  // 门店
  hotelId: string,
  // 本次入住将占用的窗口
  window: OccupancyWindow,
  // 排除自身（重复办理入住 / 幂等场景），避免把自己的记录重复计一遍
  excludeReservationId?: string,
): string | null {
  // 供给：启用且未维修的房间数
  const supply = countUsableRooms(roomTypeId, hotelId)
  // 门店今天：用于换算其他预订的实际占用窗口
  const today = hotelToday(hotelId)
  // 其他活跃预订的实际占用窗口
  const windows = candidateStays(
    // 按房型聚合
    'room_type_id',
    // 目标房型
    roomTypeId,
    // 门店隔离
    hotelId,
    // 用本次入住的窗口做粗筛
    window.start,
    // 粗筛终点
    window.endExclusive,
    // 排除自身
    excludeReservationId,
    // 逐条换算成实际窗口
  ).map((row) => occupancyWindow(row, today))

  // 逐晚比较需求与供给（同样右端不含离店日）
  for (const night of nightDates(window.start, window.endExclusive)) {
    // 需求从 1 起算：本次入住本身也算一间（这是与 isRoomTypeAvailable 的关键差异）
    let demand = 1
    // 叠加其他预订在该晚的占用
    for (const other of windows) {
      // 左闭右开重叠判断
      if (other.start <= night && night < other.endExclusive) {
        // 命中一间
        demand += 1
      }
    }
    // 需求超过供给：该晚放不下，返回日期用于「某日库存不足」的报错定位
    if (demand > supply) {
      // 第一个不足的房晚
      return night
    }
  }
  // 全部房晚都放得下
  return null
}

/**
 * 该房间是否存在其他未退房的在住记录（`status='checked_in'`），**不比较日期**。
 *
 * 前一位客人到期未退房时，后续「日期不重叠」的预订仍然不能住进同一间房；
 * 只按日期区间判断会留下两条 checked_in，所以这里单独做一次在住检查。
 */
// 检查房间是否已被占用（有未退房的在住记录）：房间维度的入住前置校验
// 不看日期，因为逾期未退的客人仍然实际住着，日期上可能完全不重叠
// 返回：存在其他在住记录 → true
export function hasOccupyingStay(
  // 房间
  roomId: string,
  // 门店（防止跨店同 ID 误判）
  hotelId: string,
  // 排除自身（重复校验 / 幂等场景）
  excludeReservationId?: string,
): boolean {
  // 参数数组：房间、门店，可能追加排除 ID
  const params: Array<string | number> = [roomId, hotelId]
  // 统计该房间当前在住（checked_in）的记录数
  let sql = `SELECT COUNT(*) AS count
               FROM reservations
              WHERE room_id = ?
                AND hotel_id = ?
                AND status = 'checked_in'`
  // 排除自身
  if (excludeReservationId) {
    // 追加条件
    sql += ' AND id <> ?'
    // 追加参数
    params.push(excludeReservationId)
  }
  // 执行计数
  const row = getDb().prepare(sql).get(...params) as { count: number }
  // 只要有一条在住记录就视为「有占用」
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
// 判定房间在给定窗口内是否空闲（可分配给本次预订/入住）
// 两步：先查是否有在住记录（不看日期）→ 再按实际窗口做日期重叠
// 返回：空闲 → true；已被占用 / 日期冲突 → false；纯读，无副作用
export function isRoomFree(
  // 房间
  roomId: string,
  // 门店
  hotelId: string,
  // 本次占用的窗口起点
  checkinDate: string,
  // 本次占用的窗口终点（不含）
  checkoutDate: string,
  // 编辑预订时排除自身
  excludeReservationId?: string,
): boolean {
  // 第一道闸：房间里还有人没退房（日期无关），无论日期是否重叠都不能再住人
  if (hasOccupyingStay(roomId, hotelId, excludeReservationId)) {
    // 已有在住记录，判定占用
    return false
  }

  // 第二道闸：取与该窗口可能相关的候选预订（reserved 与 checked_in 都在内）
  const rows = candidateStays(
    // 按房间聚合
    'room_id',
    // 目标房间
    roomId,
    // 门店隔离
    hotelId,
    // 粗筛起点
    checkinDate,
    // 粗筛终点
    checkoutDate,
    // 排除自身
    excludeReservationId,
  )
  // 没有候选：房间在此期间完全空闲
  if (rows.length === 0) {
    // 直接可用，省掉今天的计算
    return true
  }
  // 门店今天：用于把候选预订换算成实际占用窗口
  const today = hotelToday(hotelId)
  // 逐条做精确的重叠判断
  for (const row of rows) {
    // 该预订的实际占用窗口
    const window = occupancyWindow(row, today)
    // 标准区间相交判断（半开区间）：窗口起点早于本次终点，且窗口终点晚于本次起点
    if (window.start < checkoutDate && window.endExclusive > checkinDate) {
      // 存在重叠，房间不可用
      return false
    }
  }
  // 所有候选都不重叠：房间可用
  return true
}
