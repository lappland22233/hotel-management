import type { RequestHandler } from 'express'
import { Router } from 'express'

import { requireCsrf, requireStaff } from '../../http/auth.ts'
import { auditMiddleware } from './audit.ts'
import { adminAuditLogsRouter } from './audit-logs.routes.ts'
import { adminExchangeRatesRouter } from './exchange-rates.routes.ts'
import { adminHotelsRouter } from './hotels.routes.ts'
import { adminReportsRouter } from './reports.routes.ts'
import { adminReservationsRouter } from './reservations.routes.ts'
import { adminRoomsRouter } from './rooms.routes.ts'
import { adminRoomStatusRouter } from './room-status.routes.ts'
import { adminRoomTypesRouter } from './room-types.routes.ts'
import { adminStaffRouter } from './staff.routes.ts'

/**
 * 只对写请求校验 CSRF。
 * GET/HEAD 为只读，不携带 CSRF 令牌也能访问。
 */
const csrfForWrites: RequestHandler = (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') {
    next()
    return
  }
  requireCsrf(req, res, next)
}

/**
 * 管理后台路由。
 * 顺序：认证 → 写请求 CSRF → 审计 → 子路由。
 * 审计中间件在 CSRF 之后，因此被拒绝的写请求不会留下「成功操作」日志。
 */
export const adminRouter: Router = Router()

adminRouter.use(requireStaff)
adminRouter.use(csrfForWrites)
adminRouter.use(auditMiddleware)

adminRouter.use(adminHotelsRouter)
adminRouter.use(adminExchangeRatesRouter)
adminRouter.use(adminRoomStatusRouter)
adminRouter.use(adminRoomTypesRouter)
adminRouter.use(adminRoomsRouter)
adminRouter.use(adminReservationsRouter)
adminRouter.use(adminStaffRouter)
adminRouter.use(adminReportsRouter)
adminRouter.use(adminAuditLogsRouter)
