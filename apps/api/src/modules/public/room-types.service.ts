/*
 * 模块职责（public/room-types.service.ts）
 * ---------------------------------------------------------------------------
 * 门户房型查询的业务实现（无 Express 依赖）：
 *   - listPublicRoomTypes 分页列表：只返回上架房型，可按入住人数过滤；
 *     若请求带了入住/离店日期，则为每条房型附加「该区间是否可售」标记；
 *   - getPublicRoomType  详情：按门店 + 上架状态定位，人数超限按 404 处理（不泄露房型存在性）。
 * 多酒店隔离：所有查询都带 hotel_id，同名房型在不同门店互不影响；
 * 库存判定统一复用 shared/availability 的 areRoomTypesAvailable（列表批量）与
 * isRoomTypeAvailable（详情），二者共用同一套占用窗口逐晚计算，
 * 因此门户展示的可售量与下单校验永远同口径。
 */

// 数据库句柄：只读查询，无需事务
import { getDb } from '../../db/index.ts'
// 统一错误工厂：详情不存在或人数超限时返回 404
import { errors } from '../../http/errors.ts'
// 可售判定：
//   areRoomTypesAvailable —— 批量判定当前页多个房型（合并房间数 / 预订 / 门店时区查询）
//   isRoomTypeAvailable   —— 单个房型详情（与批量判定共用同一套逐晚口径）
import { areRoomTypesAvailable, isRoomTypeAvailable } from '../shared/availability.ts'
// 行 → 门户 DTO 映射：snake_case 转 camelCase，JSON 列展开为数组
import { toPublicRoomType } from '../shared/mappers.ts'
// 类型：DTO 与数据库行
import type { PublicRoomType, RoomTypeRow } from '../shared/mappers.ts'

/** 门户公开查询的筛选条件。日期要么同时提供，要么都不提供。 */
// 门户查询条件：日期成对出现才会计算可售量（由上层 assertDateFilters 保证成对）
export interface RoomTypeFilters {
  // 入住日（门店当地 YYYY-MM-DD）；缺省表示不查可售
  checkinDate?: string
  // 离店日（右端不含）
  checkoutDate?: string
  // 入住人数：按 capacity >= guestCount 过滤
  guestCount?: number
}

// 通用分页结果：与其它列表接口同形，前端可复用分页组件
export interface PageResult<T> {
  // 当前页数据
  items: T[]
  // 满足条件的总条数（用于计算总页数）
  total: number
  // 当前页码
  page: number
  // 每页条数
  pageSize: number
}

// 判断是否两个日期都给了：只有都在才计算可售量，避免半区间造成误判
function hasDates(filters: RoomTypeFilters): boolean {
  // 两个字段都非 undefined 才算「带日期查询」
  return filters.checkinDate !== undefined && filters.checkoutDate !== undefined
}

// 门户房型列表（分页）
// 参数 filters：日期与人数条件；page/pageSize：已归一化的分页参数；hotelId：门店隔离
// 返回：PageResult<PublicRoomType>，带日期时每条附 available 字段
// 副作用：只读；无异常（条件非法已在路由层被 Zod 与 assertDateFilters 拦下）
export function listPublicRoomTypes(
  // 筛选条件
  filters: RoomTypeFilters,
  // 当前页码（从 1 开始）
  page: number,
  // 每页条数（已限制 ≤100）
  pageSize: number,
  // 门店（多酒店隔离）
  hotelId: string,
): PageResult<PublicRoomType> {
  // 取数据库句柄：多次查询复用同一实例
  const db = getDb()
  // WHERE 条件片段数组：以「上架 + 本门店」为基线，后续按需追加
  const conditions: string[] = ['enabled = 1', 'hotel_id = ?']
  // 与 conditions 一一对应的参数数组（顺序必须严格一致）
  const params: Array<string | number> = [hotelId]

  // 按入住人数过滤：房型最大可住人数必须 ≥ 请求人数
  if (filters.guestCount !== undefined) {
    // 追加条件（用 >= 而非 =，人数更少的客人当然也能住）
    conditions.push('capacity >= ?')
    // 追加参数
    params.push(filters.guestCount)
  }
  // 拼成完整 WHERE：条件之间统一 AND
  const where = `WHERE ${conditions.join(' AND ')}`

  // 先查总数：分页需要 total 才能算出总页数（与列表查询共用同一组条件，保证两者一致）
  const totalRow = db
    // COUNT 查询：不含 ORDER BY / LIMIT，成本低
    .prepare(`SELECT COUNT(*) AS count FROM room_types ${where}`)
    // 绑定条件参数
    .get(...params) as { count: number }

  // 再查当前页数据：SELECT * 因为 toPublicRoomType 需要映射全部对外字段
  const rows = db
    // 固定排序（名称, id）保证分页稳定，翻页不会重复或漏项
    .prepare(
      `SELECT * FROM room_types ${where}
        ORDER BY name ASC, id ASC
        LIMIT ? OFFSET ?`,
    )
    // 追加分页参数：LIMIT = pageSize，OFFSET = (page - 1) * pageSize
    .all(...params, pageSize, (page - 1) * pageSize) as unknown as RoomTypeRow[]

  // 是否计算可售量：只有带齐入住/离店日期才算（否则 available 字段不输出）
  const withAvailability = hasDates(filters)
  // 批量判定当前页所有房型的可售性：一次房间数查询 + 一次预订查询 + 一次门店时区读取，
  // 结果与逐个调用 isRoomTypeAvailable 完全一致（同一判定函数与占用窗口口径）。
  const availability = withAvailability
    ? areRoomTypesAvailable(
        // 当前页房型 ID 列表
        rows.map((row) => row.id),
        // 门店隔离：同一房型在不同门店库存互不影响
        hotelId,
        // 经 hasDates 保证非空，此处断言为 string
        filters.checkinDate as string,
        // 同上
        filters.checkoutDate as string,
      )
    // 未带日期：不做判定，保持响应体形状为「无 available 字段」
    : undefined
  // 行 → DTO：带日期时附上批量判定结果（未命中时保守按不可售处理）
  const items = rows.map((row) =>
    // 公开字段映射；第二个参数为 undefined 时响应体不含 available 键
    toPublicRoomType(
      // 数据库行
      row,
      // 带日期：取本房型的批量判定结果；未带日期不输出 available 字段
      availability === undefined ? undefined : (availability.get(row.id) ?? false),
    ),
  )

  // 组装分页结果：total 用先前的 COUNT 值，page/pageSize 原样回显便于前端渲染
  return { items, total: totalRow.count, page, pageSize }
}

// 门户房型详情
// 参数 roomTypeId：路径参数；filters：日期与人数；hotelId：门店隔离
// 返回：单个房型 DTO（带日期时含 available）
// 异常：房型不存在 / 已下架 / 不属于该门店 / 人数超限 → 404
export function getPublicRoomType(
  // 房型 ID
  roomTypeId: string,
  // 筛选条件
  filters: RoomTypeFilters,
  // 门店
  hotelId: string,
): PublicRoomType {
  // 按「ID + 门店 + 上架」三重条件定位：下架房型对外等同于不存在，避免泄露内部数据
  const row = getDb()
    // 精确匹配，不带 LIKE，避免被当作通配符
    .prepare('SELECT * FROM room_types WHERE id = ? AND hotel_id = ? AND enabled = 1')
    // 绑定参数
    .get(roomTypeId, hotelId) as RoomTypeRow | undefined

  // 未查到：可能是 ID 不存在、属于其他门店、或已下架，统一 404（不区分原因）
  if (!row) {
    // 404，不泄露「存在但不属于当前门店」这类信息
    throw errors.notFound('未找到该房型')
  }
  // 人数超限：按 404 处理而不是 400，避免通过状态码差异探测房型容量
  if (filters.guestCount !== undefined && row.capacity < filters.guestCount) {
    // 提示语与「未找到」略有区分，仍为 404 以保持探测难度
    throw errors.notFound('该房型不支持所选入住人数')
  }

  // 返回详情：带日期时附加可售判定，口径与列表接口完全一致
  return toPublicRoomType(
    // 数据库行
    row,
    // 只在日期齐全时计算，否则不输出 available 字段
    hasDates(filters)
      ? isRoomTypeAvailable(
          // 房型 ID
          row.id,
          // 门店
          hotelId,
          // 已由 hasDates 保证非空
          filters.checkinDate as string,
          // 同上
          filters.checkoutDate as string,
        )
      // 未带日期：不判定
      : undefined,
  )
}
