/**
 * 房态看板（前台每天交接班、排房、卖房依赖的核心视图）。
 *
 * 一个请求返回「查询日当天」每间房的状态，状态判定优先级严格为：
 * 维修中 > 入住中 > 已预订 > 待清洁 > 可用。
 *
 * 为什么优先级这样排：
 * - 维修中的房间无论如何都不能卖，必须最优先；
 * - 有人住着比「有预订」更硬（客人在房里），所以 occupied 高于 reserved；
 * - 待清洁虽然物理空着，但客人不能直接入住（checkIn 会拒绝），因此要排在可用之前把状态暴露出来。
 *
 * 实现方式：用一段派生表（innerSql）先把每间房的原始字段算成一个 status 列，
 * 外层再对 status 做筛选、计数与分页 —— 这样「按状态筛选」与「分页 total」天然一致，
 * 不会出现「本页显示 3 条、total 却是 0」的错位。
 */
// Router：本模块的子路由实例（绝对路径，由 admin 聚合路由挂载）。
import { Router } from 'express'
// z：查询参数校验。
import { z } from 'zod'

// getAuth：读取当前登录角色，用于限制房态看板的筛选参数。
// requirePermission：权限码 room:view（前台即可查看房态）。
import { getAuth, requirePermission } from '../../http/auth.ts'
// errors.forbidden：传入当前角色不允许的筛选参数时返回 403，而不是静默忽略。
import { errors } from '../../http/errors.ts'
// resolveHotelId：解析门店作用域（房态看板按单门店查询）。
import { resolveHotelId } from '../../http/scope.ts'
// parseWith：schema 校验，失败抛 400。
import { parseWith } from '../../http/validation.ts'
// getDb：执行房态 SQL 的连接。
import { getDb } from '../../db/index.ts'
// addDays：计算「门店今天 + 1」，用于逾期未退的占用终点。
import { addDays } from '../../lib/date.ts'
// RoomStatus / RoomStatusItem：状态字面量联合与对外列表项类型（仅类型导入）。
import type { RoomStatus, RoomStatusItem } from '../shared/mappers.ts'
// ROLE_LABELS / StaffRole：角色中文名与角色联合类型，用于按角色限制筛选并生成提示。
import { ROLE_LABELS } from '../shared/roles.ts'
import type { StaffRole } from '../shared/roles.ts'
// hotelToday：门店时区的今天（跨时区门店必须用它，不能用部署机时区）。
import { hotelToday } from '../shared/availability.ts'
import {
  // hotelScopeShape：hotelId 参数（仅 ops_admin 生效）。
  hotelScopeShape,
  // localDateSchema：查询日期必须是合法的 YYYY-MM-DD。
  localDateSchema,
  // paginationSchema：page / pageSize 定义。
  paginationSchema,
  // toPagination：分页参数 → page / pageSize / offset。
  toPagination,
} from '../shared/schemas.ts'

// 房态枚举：作为筛选参数的合法取值，顺序对应前端筛选器的展示顺序（按业务优先级）。
const roomStatusValues = [
  // 可售：无占用、无维修、已清洁。
  'available',
  // 已预订但未入住（当日有预订覆盖）。
  'reserved',
  // 入住中（含提前入住与逾期未退）。
  'occupied',
  // 待清洁：退房后尚未打扫。
  'needs_cleaning',
  // 维修中：整修或暂停使用。
  'maintenance',
] as const

/**
 * 查询参数。
 * date 必填：房态是「某一天」的快照，没有默认值可以合理推断；
 * roomTypeId / floor 用于前台按房型或楼层分区查看。
 */
const querySchema = z.strictObject({
  // 查询日期（通常为今天，也支持查昨天 / 明天做预测）。
  date: localDateSchema,
  // 房型筛选：只看某个房型（例如「还有几间大床房」）。
  roomTypeId: z.string().trim().min(1).optional(),
  // 楼层筛选：前台按楼层排房时使用。
  floor: z.string().trim().min(1).optional(),
  // 房态筛选：只看待清洁 / 只看可售等。
  status: z.enum(roomStatusValues).optional(),
  // 门店范围参数。
  ...hotelScopeShape,
  // 分页参数。
  ...paginationSchema.shape,
})

// 房态看板的筛选参数（date / 分页 / hotelId 不属于筛选参数）。
type RoomStatusFilter = 'roomTypeId' | 'floor' | 'status'

// 筛选参数的检查顺序（固定顺序保证同时传多个越权参数时错误提示稳定）。
const FILTER_ORDER: readonly RoomStatusFilter[] = ['roomTypeId', 'floor', 'status']

// 各角色允许使用的筛选参数，与 docs/roles-and-permissions.md 的权限矩阵保持一致：
// - 保洁只按楼层清扫，不能按房型或状态筛选；
// - 客房服务员可看楼层与状态，但不能按房型筛选；
// - 前台、经理、运维管理员可使用全部筛选。
const ROLE_ALLOWED_FILTERS: Record<StaffRole, readonly RoomStatusFilter[]> = {
  housekeeping: ['floor'],
  room_attendant: ['floor', 'status'],
  front_desk: ['roomTypeId', 'floor', 'status'],
  manager: ['roomTypeId', 'floor', 'status'],
  ops_admin: ['roomTypeId', 'floor', 'status'],
}

// 筛选参数的中文名，用于拼装可读的 403 提示。
const FILTER_LABELS: Record<RoomStatusFilter, string> = {
  roomTypeId: '房型',
  floor: '楼层',
  status: '状态',
}

/**
 * 按角色检查筛选参数：传入当前角色不允许的筛选参数时抛 403 FORBIDDEN。
 * 明确拒绝而不是静默忽略，否则调用方会误以为筛选生效而读到未过滤的数据。
 */
function assertRoomStatusFiltersAllowed(
  role: StaffRole,
  query: { roomTypeId?: string; floor?: string; status?: RoomStatus },
): void {
  // 当前角色允许的筛选集合
  const allowedFilters = ROLE_ALLOWED_FILTERS[role]
  // 允许筛选的中文清单：仅楼层 / 楼层、状态 / 房型、楼层、状态
  const allowedText = allowedFilters.map((filter) => FILTER_LABELS[filter]).join('、')
  // 逐项检查固定顺序，遇到第一个越权参数即拒绝
  for (const filter of FILTER_ORDER) {
    // 未传该参数或角色允许该参数：继续检查下一项
    if (query[filter] === undefined || allowedFilters.includes(filter)) {
      continue
    }
    // 越权筛选：403 + 中文文案说明当前角色无权使用该筛选以及可用的筛选
    throw errors.forbidden(
      `当前角色（${ROLE_LABELS[role]}）无权按${FILTER_LABELS[filter]}筛选房态，仅支持按${allowedText}筛选`,
    )
  }
}

/**
 * 派生表的一行：房间基础信息 + 计算出的房态。
 * 字段名用下划线风格，与 SQL 列别名保持一致，便于直接映射。
 */
interface RoomStatusRow {
  // 房间 id。
  room_id: string
  // 房号（展示用）。
  room_number: string
  // 房型 id（前端可按房型分组）。
  room_type_id: string
  // 楼层。
  floor: string
  // 计算出的房态（由 SQL 的 CASE 表达式给出）。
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
// 子路由实例：由 admin 聚合路由挂载。
export const adminRoomStatusRouter: Router = Router()

// GET /room-status：按日期返回房态列表。权限码 room:view。
adminRoomStatusRouter.get('/room-status', requirePermission('room:view'), (req, res) => {
  // 校验查询参数；失败返回 400 与「查询条件有误」的总提示。
  const query = parseWith(querySchema, req.query, '查询条件有误，请检查后重试')
  // 角色筛选边界：先校验参数形状，再按角色校验筛选权限（越权参数 403，不静默忽略）。
  assertRoomStatusFiltersAllowed(getAuth(res).staff.role, query)
  // 分页换算：page / pageSize 用于回显，offset 用于 SQL。
  const { page, pageSize, offset } = toPagination(query)
  // 查询日期：房态快照的目标日期（可能是今天，也可能是某天做预测 / 复盘）。
  const date = query.date
  // 门店作用域：ops_admin 可切店，其余角色强制本店。
  const hotelId = resolveHotelId(res, req)
  // 门店时区的今天：用于「逾期未退仍占住今天」的判断，只取一次避免多次读取产生不一致。
  const today = hotelToday(hotelId)
  // 门店今天 + 1：作为逾期未退占用的半开区间终点。
  const todayPlus1 = addDays(today, 1)

  // 占位符顺序与下面的 SQL 一一对应（count 与 list 共用同一组参数，顺序必须一致）：
  // occupied → (MIN(checkin_date, COALESCE(checked_in_date, checkin_date)) <= ?, MAX(checkout_date, ?) > ?)
  //            即 date / todayPlus1 / date
  // reserved → (checkin_date <= ?, checkout_date > ?)，即 date / date
  // 顺序固定写死在这里，SQL 里不能调整子查询顺序，否则参数会错位。
  const innerParams: Array<string | number> = [date, todayPlus1, date, date, date]
  // 派生表的基础条件：只看启用房间，且限定本门店（多酒店隔离）。
  let innerWhere = 'WHERE r.enabled = 1 AND r.hotel_id = ?'
  // 门店参数紧跟在 5 个房态参数之后（顺序见上）。
  innerParams.push(hotelId)
  // 房型筛选：追加条件与参数，保持「条件与参数同步追加」的写法避免错位。
  if (query.roomTypeId !== undefined) {
    // 房型条件：只看某个房型（如「还有几间大床房」）
    innerWhere += ' AND r.room_type_id = ?'
    // 绑定房型参数
    innerParams.push(query.roomTypeId)
  }
  // 楼层筛选：同上。
  if (query.floor !== undefined) {
    // 楼层条件：前台按楼层排房时使用
    innerWhere += ' AND r.floor = ?'
    // 绑定楼层参数
    innerParams.push(query.floor)
  }

  /**
   * 派生表 SQL：为每间房算出 status。
   * CASE 的分支顺序即房态优先级：维修 → 入住 → 预订 → 待清洁 → 可用。
   * 注意：这是模板字符串，内部的字符串内容必须保持原样（此处不能插入行内注释）。
   */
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

  // 外层筛选：只有按房态筛选时才追加 WHERE（作用在派生表的 status 列上）。
  const outerWhere = query.status !== undefined ? 'WHERE status = ?' : ''
  // 外层参数：与 outerWhere 对应，未筛选时为空数组。
  const outerParams: Array<string | number> = query.status !== undefined ? [query.status] : []

  // 复用同一连接执行两次查询（count 与 list 的参数拼接顺序保持一致）。
  const db = getDb()
  // 总数：必须把 innerSql 包成子查询再 count，才能统计「筛选后的房态」而不是全部房间。
  const total = (
    // 执行计数查询：把派生表包成子查询才能按 status 过滤
    db
      .prepare(`SELECT COUNT(*) AS count FROM (${innerSql}) t ${outerWhere}`)
      // 参数：派生表参数 + 外层状态参数
      .get(...innerParams, ...outerParams) as { count: number }
  ).count

  // 当前页数据：排序按楼层 → 房号 → id，符合前台按楼层巡视 / 排房的习惯。
  const rows = db
    // 当前页查询：字段与派生表保持一致
    .prepare(
      `SELECT room_id, room_number, room_type_id, floor, status
         FROM (${innerSql}) t
         ${outerWhere}
        ORDER BY floor ASC, room_number ASC, room_id ASC
        LIMIT ? OFFSET ?`,
    )
    // 参数：派生表参数 + 外层状态参数 + 分页参数
    .all(...innerParams, ...outerParams, pageSize, offset) as unknown as RoomStatusRow[]

  // 映射成对外 DTO：数据库下划线命名 → 前端 camelCase 命名。
  const items: RoomStatusItem[] = rows.map((row) => ({
    // 房间 id：前端后续对该房间操作（置维修、标记已清洁等）需要它。
    roomId: row.room_id,
    // 房号。
    roomNumber: row.room_number,
    // 房型 id。
    roomTypeId: row.room_type_id,
    // 楼层。
    floor: row.floor,
    // 房态（available / reserved / occupied / needs_cleaning / maintenance）。
    status: row.status,
  }))

  // 统一列表响应结构，与其它接口保持一致。
  res.json({ items, total, page, pageSize })
})
