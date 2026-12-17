/*
 * 模块职责：组装酒店管理系统的 Express 应用实例（HTTP 层入口）。
 *
 * 本文件只负责「把中间件与路由按正确顺序拼起来」，不承载任何业务规则：
 * - 全局中间件：安全响应头、JSON 请求体解析、Cookie 解析；
 * - 路由分组：公开查询（/public）、员工认证（/auth）、管理后台（/admin）；
 * - 收尾中间件：404 兜底与统一错误处理。
 *
 * 设计约束：
 * - 应用为纯函数式工厂（不监听端口），便于测试注入与 server.ts 复用；
 * - 所有业务路由统一挂在 /api/v1 前缀下，便于将来做版本演进与反向代理分流。
 */

// 解析 Cookie 的中间件：会话凭证放在 httpOnly Cookie 中，需要它把请求头还原成 req.cookies
import cookieParser from 'cookie-parser'
// Express 本体：提供 Router、json 解析与中间件管线
import express from 'express'
// 仅导入 Express 类型（编译期擦除），用于声明工厂函数的返回类型
import type { Express } from 'express'

// 运行配置（端口、时区、数据库路径、可信来源等）：本文件只用到 trustProxy
import { config } from './config.ts'
// 统一的 404 兜底与错误处理中间件，保证错误响应体格式一致、不泄露堆栈
import { errorHandler, notFoundHandler } from './http/errors.ts'
// 管理后台路由：每个请求都要校验会话、CSRF 与权限码，再进入各业务子路由
import { adminRouter } from './modules/admin/index.ts'
// 员工认证路由：登录、登出、找回密码、当前会话查询
import { authRouter } from './modules/auth/auth.routes.ts'
// 公开门店查询路由：门户首页需要列出可预订门店，无需登录
import { publicHotelsRouter } from './modules/public/hotels.routes.ts'
// 公开房型查询路由：按门店展示可售房型与房价，无需登录
import { publicRoomTypesRouter } from './modules/public/room-types.routes.ts'

/**
 * API 版本前缀。
 * 所有业务路由都挂在此前缀下（如 /api/v1/public/hotels），
 * 前端与反向代理只需按前缀分流，将来升级 v2 时可与 v1 并存。
 */
const API_PREFIX = '/api/v1'

/**
 * 组装 Express 应用。
 * 路由分组：公开查询、员工认证、管理后台（逐请求校验会话、CSRF 与权限码）。
 */
export function createApp(): Express {
  // 创建应用实例；不在此处 listen，端口监听交给 server.ts，方便测试直接使用内存实例
  const app = express()

  // 关闭 X-Powered-By 响应头：避免向外暴露后端框架与版本信息
  app.disable('x-powered-by')
  // 仅在显式配置（部署在反向代理之后）时信任一层代理，让 req.ip / 协议还原为真实客户端
  if (config.trustProxy) {
    // 信任 1 跳代理：保证审计日志里的来源 IP 不是代理地址，同时避免过度信任被伪造
    app.set('trust proxy', 1)
  }

  // 基础安全响应头：避免 MIME 嗅探、来源泄露与框架嵌套
  app.use((_req, res, next) => {
    // 禁止浏览器按内容嗅探 MIME，降低上传/静态资源引发的脚本执行风险
    res.setHeader('X-Content-Type-Options', 'nosniff')
    // 不外传 Referer，避免预订详情等 URL 中的敏感参数泄漏到第三方站点
    res.setHeader('Referrer-Policy', 'no-referrer')
    // 禁止被 iframe 嵌套，防止后台管理页面被点击劫持
    res.setHeader('X-Frame-Options', 'DENY')
    // 交棒给后续中间件
    next()
  })

  /**
   * 请求体上限 1mb。
   * 房型导入（POST /admin/room-types/import）承载整份 CSV：单次最多 500 行，
   * 描述上限 1000 字，正常文件约 0.5mb，留一倍余量；其余接口的请求体远小于此。
   */
  app.use(express.json({ limit: '1mb' }))
  // 解析 Cookie：会话、CSRF 令牌都从这里读取，必须早于路由注册
  app.use(cookieParser())

  // 单独建一层 v1 路由表：后续新增 /api/v2 时可并列，互不影响
  const api = express.Router()
  // 公开门店列表/详情：门户首页与门店切换器使用，无登录态
  api.use('/public', publicHotelsRouter)
  // 公开房型查询：按门店与日期区间返回可售房型与房价（含汇率换算）
  api.use('/public', publicRoomTypesRouter)
  // 员工认证：登录、登出、当前会话、找回密码
  api.use('/auth', authRouter)
  // 管理后台：内部先做会话 + CSRF + 权限码校验，再分发到房型/房态/预订/员工/审计等子模块
  api.use('/admin', adminRouter)
  // 把 v1 路由表挂到版本前缀上，业务访问路径统一为 /api/v1/**
  app.use(API_PREFIX, api)

  // 兜底 404：放在所有路由之后，未命中的路径返回结构化 JSON 而不是 Express 默认 HTML
  app.use(notFoundHandler)
  // 统一错误处理：必须最后注册，捕获前面中间件/路由抛出的异常并按契约输出
  app.use(errorHandler)

  // 返回组装好的实例，由调用方决定监听端口（server.ts）或直接用于测试
  return app
}
