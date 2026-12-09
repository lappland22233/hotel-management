import { Router } from 'express'
import type { Request, RequestHandler, Response } from 'express'
import { z } from 'zod'

import { getAuth, requirePermission } from '../../http/auth.ts'
import { errors } from '../../http/errors.ts'
import {
  findIdempotent,
  idempotencyPath,
  requireIdempotencyKey,
  requestHash,
  saveIdempotent,
} from '../../http/idempotency.ts'
import { parseWith } from '../../http/validation.ts'
import { resolveHotelId, resolveWritableHotelId } from '../../http/scope.ts'
import { withTransaction } from '../../db/index.ts'
import {
  cancelReservation,
  checkIn,
  checkOut,
  createReservation,
  listReservations,
  loadReservationRow,
  updateReservation,
} from './reservations.service.ts'
import { toReservation } from '../shared/mappers.ts'
import {
  hotelScopeShape,
  idParamsSchema,
  localDateSchema,
  paginationSchema,
  toPagination,
} from '../shared/schemas.ts'

const reservationStatusValues = ['reserved', 'checked_in', 'checked_out', 'cancelled'] as const

const reservationInputSchema = z.strictObject({
  roomTypeId: z.string().trim().min(1, '请选择房型').max(200, '内容过长'),
  checkinDate: localDateSchema,
  checkoutDate: localDateSchema,
  guestCount: z.number().int('入住人数必须为正整数').min(1, '入住人数必须为正整数'),
  contactName: z.string().trim().min(1, '请填写联系人').max(100, '联系人姓名过长'),
  contactPhone: z
    .string()
    .trim()
    .min(1, '请填写联系电话')
    .max(50, '联系电话过长')
    .regex(/^[0-9+\-\s()]{3,50}$/, '联系电话格式不正确'),
  ...hotelScopeShape,
})

const updateReservationSchema = reservationInputSchema.partial()

const listQuerySchema = z.strictObject({
  status: z.enum(reservationStatusValues).optional(),
  checkinDateFrom: localDateSchema.optional(),
  checkinDateTo: localDateSchema.optional(),
  ...hotelScopeShape,
  ...paginationSchema.shape,
})

const checkInSchema = z.strictObject({
  roomId: z.string().trim().min(1, '请选择房间').max(200, '内容过长'),
  ...hotelScopeShape,
})

/** 幂等动作的返回：状态码与响应体由包装函数统一回放。 */
interface IdempotentOutcome {
  status: number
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
 * 业务写入与幂等记录必须在同一个事务里提交：handler 内部的 withTransaction 是嵌套调用，
 * 由这里的 withTransaction 统一提交。幂等记录写失败时整笔回滚，
 * 不会出现「预订已落库但没记住幂等键」导致同键重试再下一单的情况。
 */
function idempotentAction(
  handler: (req: Request, res: Response) => IdempotentOutcome,
): RequestHandler {
  return (req, res, next) => {
    try {
      const key = requireIdempotencyKey(req)
      const path = idempotencyPath(req)
      const hash = requestHash(req.body ?? null)
      const staffId = getAuth(res).staff.id
      // 写动作：停用门店一律 404（读接口仍可查历史数据用于对账）
      const hotelId = resolveWritableHotelId(res, req)

      const replayed = findIdempotent(staffId, hotelId, req.method, path, key, hash)
      if (replayed) {
        // 幂等回放不重复写审计日志
        res.locals.auditSkip = true
        res.status(replayed.status).json(replayed.body)
        return
      }

      // 整体成功后才发送响应：任一步失败（含幂等记录写入）都由最外层回滚
      const outcome = withTransaction(() => {
        const result = handler(req, res)
        if (result.status >= 200 && result.status < 300) {
          saveIdempotent(
            staffId,
            hotelId,
            req.method,
            path,
            key,
            hash,
            result.status,
            result.body,
          )
        }
        return result
      })
      res.status(outcome.status).json(outcome.body)
    } catch (error) {
      next(error)
    }
  }
}

/** 预订管理：列表与详情对前台及以上开放，写动作与办理入住退房按权限码校验。 */
export const adminReservationsRouter: Router = Router()

adminReservationsRouter.get(
  '/reservations',
  requirePermission('reservation:view'),
  (req, res) => {
    const query = parseWith(listQuerySchema, req.query, '查询条件有误，请检查后重试')
    const { checkinDateFrom, checkinDateTo } = query
    if (
      checkinDateFrom !== undefined &&
      checkinDateTo !== undefined &&
      checkinDateFrom > checkinDateTo
    ) {
      throw errors.validation('入住日期起始日不能晚于截止日', {
        checkinDateFrom: '起始日不能晚于截止日',
      })
    }
    const { page, pageSize } = toPagination(query)
    res.json(
      listReservations(
        { status: query.status, checkinDateFrom, checkinDateTo },
        page,
        pageSize,
        resolveHotelId(res, req),
      ),
    )
  },
)

adminReservationsRouter.get(
  '/reservations/:id',
  requirePermission('reservation:view'),
  (req, res) => {
    const { id } = parseWith(idParamsSchema, req.params)
    res.json(toReservation(loadReservationRow(id, resolveHotelId(res, req))))
  },
)

adminReservationsRouter.post(
  '/reservations',
  requirePermission('reservation:manage'),
  idempotentAction((req, res) => {
    const input = parseWith(reservationInputSchema, req.body)
    return { status: 201, body: createReservation(input, resolveWritableHotelId(res, req)) }
  }),
)

adminReservationsRouter.patch(
  '/reservations/:id',
  requirePermission('reservation:manage'),
  (req, res) => {
    const { id } = parseWith(idParamsSchema, req.params)
    const patch = parseWith(updateReservationSchema, req.body)
    res.json(updateReservation(id, patch, resolveWritableHotelId(res, req)))
  },
)

adminReservationsRouter.post(
  '/reservations/:id/cancel',
  requirePermission('reservation:manage'),
  idempotentAction((req, res) => {
    const { id } = parseWith(idParamsSchema, req.params)
    return { status: 200, body: cancelReservation(id, resolveWritableHotelId(res, req)) }
  }),
)

adminReservationsRouter.post(
  '/reservations/:id/check-in',
  requirePermission('reservation:operate'),
  idempotentAction((req, res) => {
    const { id } = parseWith(idParamsSchema, req.params)
    const input = parseWith(checkInSchema, req.body)
    return {
      status: 200,
      body: checkIn(id, input.roomId, getAuth(res).staff.id, resolveWritableHotelId(res, req)),
    }
  }),
)

adminReservationsRouter.post(
  '/reservations/:id/check-out',
  requirePermission('reservation:operate'),
  idempotentAction((req, res) => {
    const { id } = parseWith(idParamsSchema, req.params)
    return {
      status: 200,
      body: checkOut(id, getAuth(res).staff.id, resolveWritableHotelId(res, req)),
    }
  }),
)
