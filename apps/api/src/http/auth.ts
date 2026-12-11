import { timingSafeEqual } from 'node:crypto'
import type { Request, RequestHandler, Response } from 'express'

import { config } from '../config.ts'
import { getDb } from '../db/index.ts'
import { nowIso } from '../lib/date.ts'
import { hasPermission } from '../modules/shared/roles.ts'
import type { Permission, StaffRole } from '../modules/shared/roles.ts'
import { errors } from './errors.ts'

/** 对客户端展示的员工身份，不含密码与哈希。 */
export interface StaffIdentity {
  id: string
  username: string
  displayName: string
  role: StaffRole
  enabled: boolean
  /** 员工所属门店；非 ops_admin 的全部数据访问都限定为该门店。 */
  hotelId: string
}

export interface AuthContext {
  staff: StaffIdentity
  sessionId: string
  csrfToken: string
}

interface SessionJoinRow {
  session_id: string
  csrf_token: string
  expires_at: string
  staff_id: string
  username: string
  display_name: string
  role: StaffRole
  enabled: number
  hotel_id: string
}

/** 按会话 ID 读取会话与员工，不含过期判断。 */
function findSessionRow(sessionId: string): SessionJoinRow | undefined {
  return getDb()
    .prepare(
      `SELECT s.id AS session_id, s.csrf_token, s.expires_at,
              st.id AS staff_id, st.username, st.display_name, st.role, st.enabled, st.hotel_id
         FROM sessions s
         JOIN staff st ON st.id = s.staff_id
        WHERE s.id = ?`,
    )
    .get(sessionId) as SessionJoinRow | undefined
}

export function deleteSession(sessionId: string): void {
  getDb().prepare('DELETE FROM sessions WHERE id = ?').run(sessionId)
}

/** 删除员工的会话；可保留当前会话，用于改密后不影响本次操作。 */
export function deleteStaffSessions(staffId: string, exceptSessionId?: string): void {
  if (exceptSessionId) {
    getDb()
      .prepare('DELETE FROM sessions WHERE staff_id = ? AND id <> ?')
      .run(staffId, exceptSessionId)
    return
  }
  getDb().prepare('DELETE FROM sessions WHERE staff_id = ?').run(staffId)
}

/** 删除已过期的会话，由启动时和读取会话时调用。 */
export function purgeExpiredSessions(): void {
  getDb().prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso())
}

export function toStaffIdentity(row: SessionJoinRow): StaffIdentity {
  return {
    id: row.staff_id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    enabled: row.enabled === 1,
    hotelId: row.hotel_id,
  }
}

/** 从 Cookie 读取并校验会话；过期或员工停用时清除会话并返回 null。 */
export function readAuth(req: Request): AuthContext | null {
  const raw: unknown = (req.cookies as Record<string, unknown> | undefined)?.[config.sessionCookieName]
  if (typeof raw !== 'string' || raw.length === 0) {
    return null
  }
  const row = findSessionRow(raw)
  if (!row) {
    return null
  }
  if (row.expires_at <= nowIso() || row.enabled !== 1) {
    deleteSession(row.session_id)
    return null
  }
  return { staff: toStaffIdentity(row), sessionId: row.session_id, csrfToken: row.csrf_token }
}

export function setSessionCookie(res: Response, sessionId: string, expiresAt: Date): void {
  res.cookie(config.sessionCookieName, sessionId, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    path: '/',
    expires: expiresAt,
  })
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(config.sessionCookieName, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    path: '/',
  })
}

/**
 * 写请求来源校验：浏览器带上 Origin 时必须与当前 Host 严格同源，
 * 或命中 config.trustedOrigins 白名单。
 *
 * 白名单里的来源等同于信任它代为转发的同源请求：Vite 等开发代理只改 Host、
 * 保留浏览器 Origin，后端看到的 Host 与 Origin 必然不同源，需显式声明。
 * 生产同源部署无需配置该项，留空即只允许严格同源。
 * 没有 Origin 的请求（如服务端调用、curl）由 CSRF 令牌继续保护。
 */
export function assertSameOrigin(req: Request): void {
  const origin = req.get('Origin')
  if (!origin) {
    return
  }

  let parsed: URL
  try {
    parsed = new URL(origin)
  } catch {
    throw errors.csrfInvalid()
  }
  // 非 http/https 或不可序列化为来源（如 file:、null）一律拒绝
  const normalized = parsed.origin
  if (normalized === 'null' || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    throw errors.csrfInvalid()
  }

  const host = req.get('Host')
  if (host && parsed.host === host) {
    return
  }

  if (config.trustedOrigins.includes(normalized)) {
    return
  }

  throw errors.csrfInvalid()
}

/** 认证中间件：要求有效会话，把身份挂到 res.locals.auth。 */
export const requireStaff: RequestHandler = (req, res, next) => {
  const auth = readAuth(req)
  if (!auth) {
    next(errors.unauthenticated())
    return
  }
  res.locals.auth = auth
  next()
}

/** 读取已认证身份；只能在 requireStaff 之后调用。 */
export function getAuth(res: Response): AuthContext {
  const auth = res.locals.auth as AuthContext | undefined
  if (!auth) {
    throw errors.unauthenticated()
  }
  return auth
}

/** 校验写请求的 CSRF 令牌。 */
export const requireCsrf: RequestHandler = (req, res, next) => {
  const auth = getAuth(res)
  const header = req.get('X-CSRF-Token')
  const provided = Buffer.from(header ?? '', 'utf8')
  const expected = Buffer.from(auth.csrfToken, 'utf8')
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    next(errors.csrfInvalid())
    return
  }
  next()
}

/** 角色校验中间件。 */
export function requireRole(...roles: StaffRole[]): RequestHandler {
  return (_req, res, next) => {
    const auth = getAuth(res)
    if (!roles.includes(auth.staff.role)) {
      next(errors.forbidden())
      return
    }
    next()
  }
}

/** 权限校验中间件：拥有任一所需权限即可通过。 */
export function requirePermission(...permissions: Permission[]): RequestHandler {
  return (_req, res, next) => {
    const auth = getAuth(res)
    if (!permissions.some((permission) => hasPermission(auth.staff.role, permission))) {
      next(errors.forbidden())
      return
    }
    next()
  }
}
