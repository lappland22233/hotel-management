import { Router } from 'express'
import { z } from 'zod'

import {
  assertSameOrigin,
  clearSessionCookie,
  deleteSession,
  getAuth,
  requireCsrf,
  requireStaff,
  setSessionCookie,
} from '../../http/auth.ts'
import { ApiError, ErrorCode, errors } from '../../http/errors.ts'
import { loginRateLimiter } from '../../http/rate-limit.ts'
import { parseWith } from '../../http/validation.ts'
import { authenticate, sessionPayload } from './auth.service.ts'
import type { IssuedSession } from './auth.service.ts'

const loginSchema = z.strictObject({
  username: z.string().trim().min(1, '请输入账号').max(100, '账号过长'),
  password: z.string().min(1, '请输入密码').max(200, '密码过长'),
})

/** 限流键：同一 IP 下的同一账号，大小写不敏感，避免改大小写绕过限流。 */
function rateLimitKey(ip: string | undefined, username: string): string {
  return `${ip ?? 'unknown'}|${username.toLowerCase()}`
}

/** 员工认证：登录、会话恢复与退出。 */
export const authRouter: Router = Router()

authRouter.post('/login', (req, res) => {
  assertSameOrigin(req)
  const input = parseWith(loginSchema, req.body, '请输入账号与密码')
  const key = rateLimitKey(req.ip, input.username)

  const retryAfterSeconds = loginRateLimiter.retryAfterSeconds(key)
  if (retryAfterSeconds !== null) {
    throw errors.rateLimited(retryAfterSeconds)
  }

  const session = login(input.username, input.password, key)
  res.setHeader('Cache-Control', 'no-store')
  setSessionCookie(res, session.sessionId, new Date(session.expiresAt))
  res.status(200).json({ user: session.user, csrfToken: session.csrfToken })
})

/** 只在凭据错误时计一次失败，业务错误不应影响限流窗口。 */
function login(username: string, password: string, key: string): IssuedSession {
  try {
    const session = authenticate(username, password)
    loginRateLimiter.reset(key)
    return session
  } catch (error) {
    if (error instanceof ApiError && error.code === ErrorCode.INVALID_CREDENTIALS) {
      loginRateLimiter.recordFailure(key)
    }
    throw error
  }
}

authRouter.get('/session', requireStaff, (_req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.json(sessionPayload(getAuth(res)))
})

authRouter.post('/logout', requireStaff, requireCsrf, (_req, res) => {
  deleteSession(getAuth(res).sessionId)
  clearSessionCookie(res)
  res.status(204).end()
})
