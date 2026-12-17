/**
 * 预订管理路由（前台的日常主流程：下单 → 改单 → 入住 → 退房 / 取消）。
 *
 * 设计要点：
 * 1. **门店隔离**：读操作走 resolveHotelId（可查停用门店的历史数据用于对账），
 *    写操作走 resolveWritableHotelId（停用门店一律 404），
 *    只有「取消」与「退房」两个结清动作放开停用校验，避免订单被困死。
 * 2. **幂等**：下单 / 取消 / 入住 / 退房都用 idempotentAction 包一层，
 *    网络重试或前端重复点击不会产生第二笔预订或第二次退房。
 * 3. **库存**：真正的库存校验在 reservations.service（按房晚逐晚比较供需），
 *    本文件只负责参数校验、权限与事务边界。
 */
// Router：本模块的子路由实例（绝对路径，由 admin 聚合路由挂载）。
import { Router } from 'express'
// Request / Response / RequestHandler 仅类型使用，供幂等包装器标注签名。
import type { Request, RequestHandler, Response } from 'express'
// z：请求体 / 查询参数校验。
import { z } from 'zod'

// getAuth：取当前员工（幂等键按员工隔离，入住退房要记操作人）；requirePermission：权限码校验。
import { getAuth, requirePermission } from '../../http/auth.ts'
// errors：构造 400 / 409 等业务错误。
import { errors } from '../../http/errors.ts'
import {
  // findIdempotent：按键查找既有幂等记录（命中则回放，内容不一致则 409）。
  findIdempotent,
  // idempotencyPath：生成幂等记录的路径维度（已去掉查询串等易变部分）。
  idempotencyPath,
  // requireIdempotencyKey：强制要求 Idempotency-Key 请求头，缺失直接 400。
  requireIdempotencyKey,
  // requestHash：请求体指纹，用于判断「同键不同内容」的冲突。
  requestHash,
  // saveIdempotent：把成功响应（状态码 + 响应体）写入幂等表。
  saveIdempotent,
} from '../../http/idempotency.ts'
// parseWith：schema 校验，失败抛 400。
import { parseWith } from '../../http/validation.ts'
// resolveHotelId：只读作用域（不校验门店启用）；resolveWritableHotelId：写作用域（停用即 404）。
import { resolveHotelId, resolveWritableHotelId } from '../../http/scope.ts'
// withTransaction：把业务写入与幂等记录放进同一事务，保证原子性。
import { withTransaction } from '../../db/index.ts'
import {
  // cancelReservation：取消待入住预订（释放房型库存）。
  cancelReservation,
  // checkIn：办理入住（校验房间、清洁状态与实际占用窗口后写入实际入住日）。
  checkIn,
  // checkOut：办理退房（同时把房间置为待清洁）。
  checkOut,
  // createReservation：创建预订（校验容量与房型库存）。
  createReservation,
  // listReservations：分页查询预订列表。
  listReservations,
  // loadReservationRow：按 id 读预订并校验门店归属（跨店按 404 处理）。
  loadReservationRow,
  // updateReservation：修改待入住预订（重新校验库存）。
  updateReservation,
} from './reservations.service.ts'
// toReservation：数据库行 → 对外 DTO（详情接口用；列表由 service 直接映射成 summary）。
import { toReservation } from '../shared/mappers.ts'
import {
  // hotelScopeShape：hotelId 参数（仅 ops_admin 生效）。
  hotelScopeShape,
  // idParamsSchema：:id 路径参数校验。
  idParamsSchema,
  // localDateSchema：YYYY-MM-DD 日期校验（入住日 / 离店日）。
  localDateSchema,
  // paginationSchema：page / pageSize 定义。
  paginationSchema,
  // toPagination：分页参数 → page / pageSize / offset。
  toPagination,
} from '../shared/schemas.ts'

// 预订状态枚举：作为查询筛选的合法取值来源，顺序即前端下拉框的展示顺序。
const reservationStatusValues = ['reserved', 'checked_in', 'checked_out', 'cancelled'] as const

/**
 * 下单 / 改单的字段定义。
 * 房型 + 日期 + 人数 + 联系人 + 电话是首版的全部输入；价格由服务端取房型当前房价，
 * 因此这里**不接受**金额字段（防止客户端篡改价格）。
 */
const reservationInputSchema = z.strictObject({
  // 房型 id：决定房价与容量上限。
  roomTypeId: z.string().trim().min(1, '请选择房型').max(200, '内容过长'),
  // 计划入住日（含）：须是合法日历日。
  checkinDate: localDateSchema,
  // 计划离店日（不含）：必须晚于入住日，具体校验在 service 里做（需要跨字段比较）。
  checkoutDate: localDateSchema,
  // 入住人数：正整数，且不得超过房型容量（容量校验在 service）。
  guestCount: z.number().int('入住人数必须为正整数').min(1, '入住人数必须为正整数'),
  // 联系人姓名：用于前台核对与通知。
  contactName: z.string().trim().min(1, '请填写联系人').max(100, '联系人姓名过长'),
  // 联系电话：允许数字、加号、连字符、空格与括号（覆盖国际号码与分机写法）。
  contactPhone: z
    .string()
    .trim()
    .min(1, '请填写联系电话')
    .max(50, '联系电话过长')
    .regex(/^[0-9+\-\s()]{3,50}$/, '联系电话格式不正确'),
  // 门店范围参数：ops_admin 可指定为某家门店下单。
  ...hotelScopeShape,
})

// 改单：所有字段可选（PATCH 语义），未提供的字段保持原值（在 service 里与既有行合并）。
const updateReservationSchema = reservationInputSchema.partial()

/**
 * 列表查询参数。
 * status 用枚举限定，避免把非法状态传给 SQL 导致永远空结果；
 * checkinDateFrom / To 按**计划入住日**筛选，符合前台「查今天到店」的习惯。
 */
const listQuerySchema = z.strictObject({
  // 状态筛选：缺省为全部状态。
  status: z.enum(reservationStatusValues).optional(),
  // 入住日下限（含）。
  checkinDateFrom: localDateSchema.optional(),
  // 入住日上限（含）。
  checkinDateTo: localDateSchema.optional(),
  // 门店范围参数。
  ...hotelScopeShape,
  // 分页参数。
  ...paginationSchema.shape,
})

/**
 * 办理入住的额外参数：必须指定一间具体房间。
 * 下单时只锁定房型库存（room_id 为 NULL），到店后才把客人分配进具体房间。
 */
const checkInSchema = z.strictObject({
  // 要分配的房间 id：必须属于该预订的房型且处于可入住状态。
  roomId: z.string().trim().min(1, '请选择房间').max(200, '内容过长'),
  // 门店范围参数。
  ...hotelScopeShape,
})

/** 幂等动作的返回：状态码与响应体由包装函数统一回放。 */
// 用普通对象而不是直接 res.json：只有拿到结果才能先写幂等记录、再发响应。
interface IdempotentOutcome {
  // 业务结果对应的 HTTP 状态码（创建为 201，其余为 200）。
  status: number
  // 业务结果响应体（会被原样序列化并缓存用于回放）。
  body: unknown
}

/**
 * 写动作的幂等包装。
 * 同员工 + 同门店 + 方法 + 路径 + 键且内容一致时原样回放原状态码与响应体；
 * 内容不同由 findIdempotent 抛出 409 IDEMPOTENCY_CONFLICT；只缓存 2xx 成功响应。
 *
 * 门店作用域用 resolveWritableHotelId 解析（ops_admin 带 hotelId 时按该店，其他角色按本店；
 * 停用门店一律 404），因此切店后同一个键不会回放另一家门店的旧结果。
 *
 * `allowDisabledHotel` 只放开「门店是否启用」这一条（改用 resolveHotelId）：
 * 幂等记录仍按门店隔离，用于停用门店的在途订单结清（取消 / 退房），
 * 否则门店一停用，压在店里的订单就再也退不了房。
 *
 * 业务写入与幂等记录必须在同一个事务里提交：handler 内部的 withTransaction 是嵌套调用，
 * 由这里的 withTransaction 统一提交。幂等记录写失败时整笔回滚，
 * 不会出现「预订已落库但没记住幂等键」导致同键重试再下一单的情况。
 */
// 高阶函数：接收业务 handler，返回符合 Express 签名的中间件。
function idempotentAction(
  // handler 只负责业务，返回 { status, body }，不直接写响应（否则无法先提交事务）。
  handler: (req: Request, res: Response) => IdempotentOutcome,
  // 选项：allowDisabledHotel 用于放开「门店必须启用」这一条校验。
  options: { allowDisabledHotel?: boolean } = {},
): RequestHandler {
  // 返回真正的 Express 中间件。
  return (req, res, next) => {
    // 整体 try/catch：任何异常都交给全局错误处理中间件，转成统一错误响应。
    try {
      // 读取并校验 Idempotency-Key 请求头；缺失或非法直接 400。
      const key = requireIdempotencyKey(req)
      // 幂等记录的路径维度：同一路径 + 同一键才算同一次操作。
      const path = idempotencyPath(req)
      // 请求体指纹：同键不同内容属于客户端错误（409 IDEMPOTENCY_CONFLICT）。
      const hash = requestHash(req.body ?? null)
      // 幂等按员工隔离：不同员工的同键请求互不影响。
      const staffId = getAuth(res).staff.id
      // 写动作默认：停用门店一律 404（读接口仍可查历史数据用于对账）；
      // 结清在途订单的两个动作例外，作用域仍按门店，只是不校验门店启用
      // 这里用三元而不是提前分支，是为了让两种作用域共用一个变量，后续逻辑完全一致。
      const hotelId =
        // 结清动作放开停用校验（幂等记录仍按门店隔离）
        options.allowDisabledHotel === true
          ? resolveHotelId(res, req)
          : resolveWritableHotelId(res, req)

      // 先查幂等记录：命中即说明这是一次重试，直接回放上次的结果。
      const replayed = findIdempotent(staffId, hotelId, req.method, path, key, hash)
      // 有回放结果：跳过业务逻辑与审计。
      if (replayed) {
        // 幂等回放不重复写审计日志
        // auditSkip 由审计中间件在 finish 时读取，确保同一次业务动作只留一条日志。
        res.locals.auditSkip = true
        // 原样回放状态码与响应体，客户端感知与首次调用完全一致。
        res.status(replayed.status).json(replayed.body)
        // 结束本次请求。
        return
      }

      // 整体成功后才发送响应：任一步失败（含幂等记录写入）都由最外层回滚
      // 事务内执行：handler 内的嵌套 withTransaction 复用同一事务，由这里统一提交 / 回滚。
      const outcome = withTransaction(() => {
        // 执行业务逻辑（可能抛业务错误，如库存不足 409）。
        const result = handler(req, res)
        // 只缓存成功响应：失败不记录幂等，客户端可以用同一个键重试。
        if (result.status >= 200 && result.status < 300) {
          // 落幂等记录：与业务写入同事务，保证「业务成功但幂等没记住」不会发生。
          saveIdempotent(
            // 幂等隔离维度：员工 + 门店 + 方法 + 路径 + 键。
            staffId,
            // 幂等维度：员工 + 门店 + 方法 + 路径 + 键
            hotelId,
            // HTTP 方法：同路径不同方法视为不同操作
            req.method,
            // 幂等路径：已去掉查询串等易变部分
            path,
            // 客户端提供的幂等键
            key,
            // 内容指纹：用于识别同键不同内容。
            hash,
            // 回放所需的响应状态码与响应体。
            result.status,
            // 成功响应体：用于原样回放
            result.body,
          )
        }
        // 把结果交给事务外层，用于提交后的响应发送。
        return result
      })
      // 事务提交成功后才发响应：此时业务数据与幂等记录都已持久化。
      res.status(outcome.status).json(outcome.body)
    // 统一交给全局错误处理中间件
    } catch (error) {
      // 交给全局错误处理中间件（统一错误码与文案），避免在这里各自拼错误响应。
      next(error)
    }
  }
}

/** 预订管理：列表与详情对前台及以上开放，写动作与办理入住退房按权限码校验。 */
// 子路由实例：由 admin 聚合路由挂载。
export const adminReservationsRouter: Router = Router()

// GET /reservations：分页列表。权限码 reservation:view（前台即可查看）。
adminReservationsRouter.get(
  // 集合型路径，不带 id。
  '/reservations',
  // 读权限。
  requirePermission('reservation:view'),
  // 列表处理器：校验参数后交给 service
  (req, res) => {
    // 校验查询参数（状态枚举、日期格式、分页）。
    const query = parseWith(listQuerySchema, req.query, '查询条件有误，请检查后重试')
    // 解构出入住日区间，便于做顺序校验。
    const { checkinDateFrom, checkinDateTo } = query
    // 两端都给出时校验顺序：起始日晚于截止日属于无效查询，直接 400。
    if (
      // 两端都给出时才需要比较顺序
      checkinDateFrom !== undefined &&
      // 截止日存在
      checkinDateTo !== undefined &&
      // 起始日晚于截止日：属于非法区间
      checkinDateFrom > checkinDateTo
    ) {
      // 把错误挂到 checkinDateFrom 字段上，前端可高亮对应输入框。
      throw errors.validation('入住日期起始日不能晚于截止日', {
        // 字段级错误：前端可高亮起始日输入框
        checkinDateFrom: '起始日不能晚于截止日',
      })
    }
    // 换算分页参数；offset 由 service 内部按 page 计算，这里只取 page / pageSize。
    const { page, pageSize } = toPagination(query)
    // 直接返回 service 组装好的 { items, total, page, pageSize }。
    res.json(
      // 直接返回 service 组装的列表结构
      listReservations(
        // 筛选条件：状态与入住日区间（未指定即不过滤）。
        { status: query.status, checkinDateFrom, checkinDateTo },
        // 分页参数。
        page,
        // 每页条数
        pageSize,
        // 门店作用域：读操作不校验门店启用，便于对账历史订单。
        resolveHotelId(res, req),
      ),
    )
  },
)

// GET /reservations/:id：预订详情。跨店访问与不存在同样 404（service 内统一处理）。
adminReservationsRouter.get(
  // 详情路径：id 为预订主键。
  '/reservations/:id',
  // 与列表同一权限码。
  requirePermission('reservation:view'),
  // 下单处理器：校验请求体后创建预订
  (req, res) => {
    // 校验路径参数并取出 id。
    const { id } = parseWith(idParamsSchema, req.params)
    // 读出预订行（含门店归属校验）后映射成 DTO。
    res.json(toReservation(loadReservationRow(id, resolveHotelId(res, req))))
  },
)

// POST /reservations：下单。写操作要求 reservation:manage，并用幂等包装防重复下单。
adminReservationsRouter.post(
  // 集合型写路径。
  '/reservations',
  // 写权限：前台可以下单，但需要该权限码。
  requirePermission('reservation:manage'),
  // 幂等包装：缺 Idempotency-Key 直接 400，命中则回放，不重复扣库存。
  idempotentAction((req, res) => {
    // 校验请求体（房型、日期、人数、联系人等）。
    const input = parseWith(reservationInputSchema, req.body)
    // 201 + 新建的预订：库存与容量校验在 createReservation 内完成（事务内逐晚比较供需）。
    return { status: 201, body: createReservation(input, resolveWritableHotelId(res, req)) }
  }),
)

// PATCH /reservations/:id：改单。只允许修改「待入住」的预订（service 内校验状态）。
adminReservationsRouter.patch(
  // 单条资源的修改路径。
  '/reservations/:id',
  // 写权限。
  requirePermission('reservation:manage'),
  // 取消处理器：只有待入住可取消（service 内校验）
  (req, res) => {
    // 校验路径参数。
    const { id } = parseWith(idParamsSchema, req.params)
    // 校验请求体（部分字段）。
    const patch = parseWith(updateReservationSchema, req.body)
    // 合并既有字段、重新校验容量与库存后写回，返回更新后的预订。
    res.json(updateReservation(id, patch, resolveWritableHotelId(res, req)))
  },
)

// POST /reservations/:id/cancel：取消预订。释放房型库存，状态置为 cancelled。
adminReservationsRouter.post(
  // 状态流转型路径：动作用子路径表达，而不是 PATCH 状态字段。
  '/reservations/:id/cancel',
  // 取消属于预订管理写操作。
  requirePermission('reservation:manage'),
  // 幂等包装：重复取消不会报冲突，而是回放第一次的结果。
  idempotentAction(
    // 入住处理器：必须指定具体房间
    (req, res) => {
      // 校验路径参数。
      const { id } = parseWith(idParamsSchema, req.params)
      // 200 + 取消后的预订：service 会校验「只有待入住可取消」。
      return { status: 200, body: cancelReservation(id, resolveHotelId(res, req)) }
    },
    // 取消是结清动作：门店停用后仍必须能把压着的预订取消掉
    // 因此这里放开停用校验（幂等记录仍按门店隔离）。
    { allowDisabledHotel: true },
  ),
)

// POST /reservations/:id/check-in：办理入住。需要 reservation:operate（前台操作权限）。
adminReservationsRouter.post(
  // 入住动作路径。
  '/reservations/:id/check-in',
  // 操作类权限：与「管理预订」区分，便于给不同岗位授权。
  requirePermission('reservation:operate'),
  // 幂等包装：同键重试不会把同一间房重复占用。
  idempotentAction((req, res) => {
    // 校验路径参数。
    const { id } = parseWith(idParamsSchema, req.params)
    // 校验请求体：必须指定具体房间。
    const input = parseWith(checkInSchema, req.body)
    // 200 + 入住后的预订：service 内校验房间房型、启用 / 维修 / 清洁状态与实际占用窗口。
    return {
      // 成功状态码 200
      status: 200,
      // 入住结果：房间、实际入住日与状态均已落库
      body: checkIn(id, input.roomId, getAuth(res).staff.id, resolveWritableHotelId(res, req)),
    }
  }),
)

// POST /reservations/:id/check-out：办理退房。需要 reservation:operate。
adminReservationsRouter.post(
  // 退房动作路径。
  '/reservations/:id/check-out',
  // 与入住相同的操作类权限。
  requirePermission('reservation:operate'),
  // 幂等包装：重复点击不会重复写退房时间、也不会重复把房间置为待清洁。
  idempotentAction(
    // 退房处理器
    (req, res) => {
      // 校验路径参数。
      const { id } = parseWith(idParamsSchema, req.params)
      // 200 + 退房后的预订：service 会把房间 cleaning_status 置为 needs_cleaning。
      return {
        // 成功状态码 200
        status: 200,
        // 退房结果：房间同时被置为待清洁
        body: checkOut(id, getAuth(res).staff.id, resolveHotelId(res, req)),
      }
    },
    // 退房是结清动作：门店停用后仍必须能把已入住的客人退掉
    // 否则客人无法离店结账，门店也永远满足不了「无在途订单」的停用条件。
    { allowDisabledHotel: true },
  ),
)
