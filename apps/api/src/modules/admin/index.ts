/**
 * 管理后台模块入口（酒店 P 端后台的聚合路由）。
 *
 * 职责：把 admin 目录下的各个子路由（门店、汇率、房态、房型、房间、预订、员工、报表、
 * 审计日志）组装成一个可挂载的 Express Router，并在进入任何子路由之前统一完成三件事：
 * 1. 员工身份认证（requireStaff）—— 后台接口不对外匿名开放，未登录一律 401；
 * 2. 写请求 CSRF 校验（csrfForWrites）—— 防止跨站伪造下单、退房、改房价等写动作；
 * 3. 审计（auditMiddleware）—— 成功的管理写操作落 audit_logs，供交叉审计与责任追溯。
 *
 * 中间件的注册顺序不可调整：审计必须在 CSRF 之后，否则被拒绝的伪造写请求
 * 也会留下一条「看起来成功」的日志，污染审计结论。
 */
// 只用类型导入 RequestHandler：它仅用于给中间件变量标注函数签名，编译后被完全擦除。
import type { RequestHandler } from 'express'
// Router 是运行时值：通过 Router() 创建可被 use() 挂载的路由集合。
import { Router } from 'express'

// requireCsrf：写请求的 CSRF 令牌校验；requireStaff：员工登录态与角色校验。
import { requireCsrf, requireStaff } from '../../http/auth.ts'
// 审计中间件：在响应结束后把成功的写操作写入 audit_logs 表。
import { auditMiddleware } from './audit.ts'
// 审计日志子路由：按门店隔离的日志查询与 CSV 导出（经理 / 运维管理员可见）。
import { adminAuditLogsRouter } from './audit-logs.routes.ts'
// 汇率维护子路由：全局唯一的一份汇率表，与门店无关。
import { adminExchangeRatesRouter } from './exchange-rates.routes.ts'
// 门店子路由：门店列表（运维管理员可据此切换门店）与门店维护。
import { adminHotelsRouter } from './hotels.routes.ts'
// 营收报表子路由：按日 / 按房型的营收统计与 CSV 导出。
import { adminReportsRouter } from './reports.routes.ts'
// 预订子路由：列表、详情、下单、改单、取消、办理入住与退房。
import { adminReservationsRouter } from './reservations.routes.ts'
// 房间子路由：房号、楼层、启停与维修开关、清洁状态维护。
import { adminRoomsRouter } from './rooms.routes.ts'
// 房态看板子路由：按查询日给出每间房的可用 / 已预订 / 入住中 / 待清洁 / 维修中。
import { adminRoomStatusRouter } from './room-status.routes.ts'
// 房型子路由：房价、容量、币种、图片，以及房型 CSV 导入导出。
import { adminRoomTypesRouter } from './room-types.routes.ts'
// 员工子路由：员工账号管理与一次性邀请码签发 / 查询。
import { adminStaffRouter } from './staff.routes.ts'

/**
 * 只对写请求校验 CSRF。
 * GET/HEAD 为只读，不携带 CSRF 令牌也能访问。
 */
// 组合型中间件：按请求方法决定是否走 CSRF 校验，避免读接口被迫改造前端。
const csrfForWrites: RequestHandler = (req, res, next) => {
  // GET / HEAD 是只读语义（不改变服务端状态），因此跳过 CSRF 校验。
  if (req.method === 'GET' || req.method === 'HEAD') {
    // 直接放行到下一个处理环节（审计中间件）。
    next()
    // 提前 return，避免继续执行下面的 requireCsrf 造成重复 next()。
    return
  }
  // 其余方法（POST / PUT / PATCH / DELETE）都视为写操作，必须携带合法 CSRF 令牌；
  // 令牌缺失或错误时由 requireCsrf 直接返回 403，后续的审计也不会执行。
  requireCsrf(req, res, next)
}

/**
 * 管理后台路由。
 * 顺序：认证 → 写请求 CSRF → 审计 → 子路由。
 * 审计中间件在 CSRF 之后，因此被拒绝的写请求不会留下「成功操作」日志。
 */
// 聚合路由实例：所有 /admin 前缀下的请求都由它分发（挂载前缀见 app 层）。
export const adminRouter: Router = Router()

// 第一层：认证与角色。未登录 / 会话失效的请求在这里就被拦下，不会触达任何业务逻辑。
adminRouter.use(requireStaff)
// 第二层：写请求 CSRF 校验。放在认证之后，才能针对「已登录员工的会话」校验令牌。
adminRouter.use(csrfForWrites)
// 第三层：审计。注册在业务路由之前，才能监听后续 handler 的 finish 事件并记录结果。
adminRouter.use(auditMiddleware)

// 门店：后台顶栏的门店名 / 币种，以及运维管理员切换门店所需的全部门店列表。
adminRouter.use(adminHotelsRouter)
// 汇率：报表折算所需的「1 CNY 兑换目标币数量」维护。
adminRouter.use(adminExchangeRatesRouter)
// 房态看板：前台每日交接班与排房的核心视图。
adminRouter.use(adminRoomStatusRouter)
// 房型：房价、容量与库存供给的源头，需先于房间 / 预订维护就绪。
adminRouter.use(adminRoomTypesRouter)
// 房间：具体房号、楼层与维修 / 清洁状态。
adminRouter.use(adminRoomsRouter)
// 预订：下单、改单、取消、入住、退房等主业务流程。
adminRouter.use(adminReservationsRouter)
// 员工：账号、角色与邀请码，涉及权限边界，单独成组。
adminRouter.use(adminStaffRouter)
// 报表：营收统计与导出，只读，放在业务路由之后不影响语义。
adminRouter.use(adminReportsRouter)
// 审计日志：查询历史写操作，最后挂载以便覆盖前面所有子路由产生的写动作。
adminRouter.use(adminAuditLogsRouter)
