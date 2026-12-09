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
import { loginRateLimiter, passwordResetRateLimiter } from '../../http/rate-limit.ts'
import { parseWith } from '../../http/validation.ts'
import { authenticate, sessionPayload } from './auth.service.ts'
import type { IssuedSession } from './auth.service.ts'
import { confirmPasswordReset, createPasswordReset } from './password-reset.service.ts'
import { registerWithInvite } from './registration.service.ts'

const loginSchema = z.strictObject({
  username: z.string().trim().min(1, '请输入账号').max(100, '账号过长'),
  password: z.string().min(1, '请输入密码').max(200, '密码过长'),
})

/**
 * 注册请求体。
 * `role` / `hotelId` 不在其中：权限由邀请码决定，注册者不能自选角色或门店。
 * 密码只要求非空（与员工建档一致，见 docs/roles-and-permissions.md），上限 100 仅限请求体规模。
 */
const registerSchema = z.strictObject({
  inviteCode: z.string().trim().min(1, '请输入邀请码').max(200, '邀请码过长'),
  username: z
    .string()
    .trim()
    .min(1, '请输入账号')
    .max(100, '账号过长')
    .regex(/^[A-Za-z0-9._-]+$/, '账号只能包含字母、数字、点、下划线与连字符'),
  password: z.string().min(1, '请输入密码').max(100, '密码过长'),
  displayName: z.string().trim().min(1, '请输入姓名').max(100, '姓名过长'),
})

const passwordResetRequestSchema = z.strictObject({
  username: z.string().trim().min(1, '请输入账号').max(100, '账号过长'),
})

const passwordResetConfirmSchema = z.strictObject({
  username: z.string().trim().min(1, '请输入账号').max(100, '账号过长'),
  token: z.string().trim().min(1, '请输入重置令牌').max(500, '重置令牌过长'),
  password: z.string().min(1, '请输入新密码').max(100, '密码过长'),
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

/**
 * 邀请注册（公开写接口）。
 * 要求同源（与其他写请求一致），但此时还没有会话，因此不校验 CSRF 令牌。
 * 成功后直接建立会话：Cookie + `csrfToken`，响应体与登录同形（`Session`）。
 */
authRouter.post('/register', (req, res) => {
  assertSameOrigin(req)
  const input = parseWith(registerSchema, req.body, '请检查注册信息')
  const session = registerWithInvite(input)
  res.setHeader('Cache-Control', 'no-store')
  setSessionCookie(res, session.sessionId, new Date(session.expiresAt))
  res.status(201).json({ user: session.user, csrfToken: session.csrfToken })
})

/**
 * 找回密码第一步（公开）：无论账号是否存在都返回 202。
 *
 * 生产环境返回空正文；非生产环境额外返回 `{ devToken }` 便于本地调试
 * （状态码仍是 202，不因为多带一个字段而改变语义）。
 * 限流用独立计数器，按「IP|username」5 次 / 5 分钟。
 */
authRouter.post('/password-reset/request', (req, res) => {
  assertSameOrigin(req)
  const input = parseWith(passwordResetRequestSchema, req.body, '请输入账号')
  const key = rateLimitKey(req.ip, input.username)

  const retryAfterSeconds = passwordResetRateLimiter.retryAfterSeconds(key)
  if (retryAfterSeconds !== null) {
    throw errors.rateLimited(retryAfterSeconds)
  }
  // 每一次请求都计数：只在「账号存在」时计数会让响应时间/次数差异泄露账号是否存在
  passwordResetRateLimiter.recordFailure(key)

  const devToken = createPasswordReset(input.username)
  res.setHeader('Cache-Control', 'no-store')
  res.status(202)
  if (devToken !== null && process.env.NODE_ENV !== 'production') {
    res.json({ devToken })
    return
  }
  res.end()
})

/** 找回密码第二步（公开）：令牌一次性、15 分钟有效；任何失败都是同一个 400。 */
authRouter.post('/password-reset/confirm', (req, res) => {
  assertSameOrigin(req)
  const input = parseWith(passwordResetConfirmSchema, req.body, '请检查重置信息')
  confirmPasswordReset(input.username, input.token, input.password)
  res.status(204).end()
})
