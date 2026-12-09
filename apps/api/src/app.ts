import cookieParser from 'cookie-parser'
import express from 'express'
import type { Express } from 'express'

import { config } from './config.ts'
import { errorHandler, notFoundHandler } from './http/errors.ts'
import { adminRouter } from './modules/admin/index.ts'
import { authRouter } from './modules/auth/auth.routes.ts'
import { publicHotelsRouter } from './modules/public/hotels.routes.ts'
import { publicRoomTypesRouter } from './modules/public/room-types.routes.ts'

const API_PREFIX = '/api/v1'

/**
 * 组装 Express 应用。
 * 路由分组：公开查询、员工认证、管理后台（逐请求校验会话、CSRF 与权限码）。
 */
export function createApp(): Express {
  const app = express()

  app.disable('x-powered-by')
  if (config.trustProxy) {
    app.set('trust proxy', 1)
  }

  // 基础安全响应头：避免 MIME 嗅探、来源泄露与框架嵌套
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Frame-Options', 'DENY')
    next()
  })

  /**
   * 请求体上限 1mb。
   * 房型导入（POST /admin/room-types/import）承载整份 CSV：单次最多 500 行，
   * 描述上限 1000 字，正常文件约 0.5mb，留一倍余量；其余接口的请求体远小于此。
   */
  app.use(express.json({ limit: '1mb' }))
  app.use(cookieParser())

  const api = express.Router()
  api.use('/public', publicHotelsRouter)
  api.use('/public', publicRoomTypesRouter)
  api.use('/auth', authRouter)
  api.use('/admin', adminRouter)
  app.use(API_PREFIX, api)

  app.use(notFoundHandler)
  app.use(errorHandler)

  return app
}
