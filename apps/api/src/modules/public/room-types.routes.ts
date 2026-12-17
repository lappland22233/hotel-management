/*
 * 模块职责（public/room-types.routes.ts）
 * ---------------------------------------------------------------------------
 * 门户房型查询的 HTTP 边界（公开，无需登录）：
 *   GET /public/room-types                 分页列表，支持日期 + 人数 + 门店筛选
 *   GET /public/room-types/:roomTypeId     详情，支持日期 + 人数 + 门店筛选
 * 本层只负责：拼装查询 schema（复用 shared/schemas 与 shared/filters 的片段）、
 * 校验日期成对、解析门店作用域，然后交给 room-types.service 执行业务。
 * 门店省略时由 resolvePublicHotelId 回落到首家启用门店，保持既有门户调用不变。
 */

// Express 路由工厂：导出 Router 由 app 挂到 /api/v1/public
import { Router } from 'express'
// Zod：查询串校验（strictObject 拒绝未声明参数，避免拼错的过滤条件被静默忽略）
import { z } from 'zod'

// 公开接口的门店解析：省略 hotelId 时回落首家启用门店；显式传入非法值时 404
import { resolvePublicHotelId } from '../../http/scope.ts'
// 统一 Zod 解析封装：失败自动 400 + fieldErrors
import { parseWith } from '../../http/validation.ts'
// 复用的校验片段：
//   hotelScopeShape —— 可选 hotelId（多酒店隔离的公开入口）
//   localDateSchema —— 门店当地日历日 YYYY-MM-DD
//   paginationSchema / toPagination —— 通用分页与归一化
import {
  hotelScopeShape,
  localDateSchema,
  paginationSchema,
  toPagination,
} from '../shared/schemas.ts'
// 日期成对校验：避免只传一半区间导致 can 可售判定口径混乱
import { assertDateFilters } from '../shared/filters.ts'
// 业务实现：列表与详情查询
import { getPublicRoomType, listPublicRoomTypes } from './room-types.service.ts'

// 日期 + 人数的校验片段：列表与详情共用，保证两处规则一致（含中文错误文案）
const dateFilterShape = {
  // 入住日：可省略；若提供则必须是真实日历日
  checkinDate: localDateSchema.optional(),
  // 离店日：可省略；与入住日必须成对（由 assertDateFilters 校验顺序与成对性）
  checkoutDate: localDateSchema.optional(),
  // 入住人数：查询串是字符串，用 coerce 转数字；至少 1 人
  guestCount: z.coerce
    // 先转数字
    .number()
    // 必须为整数
    .int('入住人数必须为正整数')
    // 至少 1 人（0 人入住没有业务含义）
    .min(1, '入住人数必须为正整数')
    // 可选：不传则不按人数过滤
    .optional(),
}

// 列表查询 schema：日期片段 + 门店片段 + 分页字段，三者展开合并成一个严格对象
const listQuerySchema = z.strictObject({
  // 日期与人数条件
  ...dateFilterShape,
  // 可选门店（省略时回落首家启用门店）
  ...hotelScopeShape,
  // 分页字段（page / pageSize）：取 shape 而非整个 schema，便于与其它片段合并
  ...paginationSchema.shape,
})

// 详情查询 schema：没有分页（单条资源），只有日期与门店
const detailQuerySchema = z.strictObject({
  // 日期与人数条件
  ...dateFilterShape,
  // 可选门店
  ...hotelScopeShape,
})

/**
 * 门户公开房型查询，无需登录。
 * 门店可选：省略时使用首家启用门店，保持既有门户调用不变。
 */
// 门户房型路由实例：挂载到 /api/v1/public
export const publicRoomTypesRouter: Router = Router()

// 房型列表：GET /public/room-types
// 公开只读：无会话、无 CSRF、无副作用；带日期时返回 available 标记
publicRoomTypesRouter.get('/room-types', (req, res) => {
  // 解析查询串：未知参数会被 strictObject 拒绝，防止前端拼错过滤条件却以为生效了
  const query = parseWith(listQuerySchema, req.query, '查询条件有误，请检查后重试')
  // 日期成对校验：只给一个日期或区间倒置都返回 400（错误信息定位到具体字段）
  assertDateFilters(query)
  // 解析目标门店：省略时取首家启用门店；显式传入但不存在/未启用则 404
  const hotelId = resolvePublicHotelId(query.hotelId)
  // 分页归一化：补默认值并算出 LIMIT/OFFSET（pageSize 上限 100）
  const { page, pageSize } = toPagination(query)
  // 直接返回 service 的分页结果（{ items, total, page, pageSize }）
  res.json(
    // 列表查询：带日期则逐条计算可售量，带人数则按 capacity 过滤
    listPublicRoomTypes(
      // 只透传筛选条件，避免把分页/门店参数混进 service 的职责里
      {
        // 入住日
        checkinDate: query.checkinDate,
        // 离店日
        checkoutDate: query.checkoutDate,
        // 入住人数
        guestCount: query.guestCount,
      },
      // 当前页码
      page,
      // 每页条数
      pageSize,
      // 门店（多酒店隔离）
      hotelId,
    ),
  )
})

// 房型详情：GET /public/room-types/:roomTypeId
// 与列表同口径校验；房型不属于该门店或已下架时统一 404
publicRoomTypesRouter.get('/room-types/:roomTypeId', (req, res) => {
  // 解析查询串（详情无分页，用更窄的 schema）
  const query = parseWith(detailQuerySchema, req.query, '查询条件有误，请检查后重试')
  // 日期成对校验：详情也需要完整区间才能判定可售
  assertDateFilters(query)
  // 解析目标门店：与列表一致的回落/报错规则
  const hotelId = resolvePublicHotelId(query.hotelId)
  // 返回单个房型 DTO
  res.json(
    // 详情查询：路径参数由 Express 提供，业务层负责 404 与人数超限判定
    getPublicRoomType(
      // 路径参数（Express 5 中为字符串）
      req.params.roomTypeId,
      // 筛选条件
      {
        // 入住日
        checkinDate: query.checkinDate,
        // 离店日
        checkoutDate: query.checkoutDate,
        // 入住人数（超限按 404 处理，避免探测房型容量）
        guestCount: query.guestCount,
      },
      // 门店（多酒店隔离）
      hotelId,
    ),
  )
})
