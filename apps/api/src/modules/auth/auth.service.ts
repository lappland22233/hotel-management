import { randomBytes } from 'node:crypto'

import { config } from '../../config.ts'
import { getDb, withTransaction } from '../../db/index.ts'
import { hashPassword, verifyPassword } from '../../lib/password.ts'
import { errors } from '../../http/errors.ts'
import { purgeExpiredSessions } from '../../http/auth.ts'
import type { AuthContext, StaffIdentity } from '../../http/auth.ts'
import type { StaffRole } from '../shared/roles.ts'

/** 会话中的员工资料，与 API.md 的 `Session.user` 一致，不含密码与哈希。 */
export interface SessionUser {
  id: string
  username: string
  displayName: string
  role: StaffRole
}

/** 登录取到的会话信息：CSRF 令牌与会话 ID 只回给 HTTP 层，不落库到业务对象。 */
export interface IssuedSession {
  user: SessionUser
  csrfToken: string
  sessionId: string
  expiresAt: string
}

/** `GET /auth/session` 的响应体。 */
export interface SessionPayload {
  user: SessionUser
  csrfToken: string
}

interface LoginRow {
  id: string
  username: string
  display_name: string
  role: StaffRole
  password_hash: string
  enabled: number
}

/**
 * 账号不存在时使用的等时哈希。
 * 登录仍需执行一次 scrypt，避免用响应时间区分「账号不存在」与「密码错误」。
 */
let decoyPasswordHash: string | undefined

function decoyHash(): string {
  decoyPasswordHash ??= hashPassword(randomBytes(32).toString('hex'))
  return decoyPasswordHash
}

function newToken(): string {
  return randomBytes(32).toString('base64url')
}

export function toSessionUser(staff: StaffIdentity): SessionUser {
  return {
    id: staff.id,
    username: staff.username,
    displayName: staff.displayName,
    role: staff.role,
  }
}

/**
 * 校验账号密码并创建会话。
 * 失败统一返回 INVALID_CREDENTIALS，不区分账号不存在、密码错误与账号停用。
 */
export function authenticate(username: string, password: string): IssuedSession {
  purgeExpiredSessions()

  const row = getDb()
    .prepare(
      `SELECT id, username, display_name, role, password_hash, enabled
         FROM staff
        WHERE username = ?`,
    )
    .get(username) as LoginRow | undefined

  if (!row) {
    verifyPassword(password, decoyHash())
    throw errors.invalidCredentials()
  }
  if (!verifyPassword(password, row.password_hash) || row.enabled !== 1) {
    throw errors.invalidCredentials()
  }

  const sessionId = newToken()
  const csrfToken = newToken()
  const createdAt = new Date()
  const expiresAt = new Date(createdAt.getTime() + config.sessionTtlHours * 60 * 60 * 1000)
  const timestamp = createdAt.toISOString()

  withTransaction((db) => {
    db.prepare(
      `INSERT INTO sessions (id, staff_id, csrf_token, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(sessionId, row.id, csrfToken, expiresAt.toISOString(), timestamp)
  })

  return {
    user: {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      role: row.role,
    },
    csrfToken,
    sessionId,
    expiresAt: expiresAt.toISOString(),
  }
}

/** 由已认证上下文组装 `GET /auth/session` 的响应。 */
export function sessionPayload(auth: AuthContext): SessionPayload {
  return { user: toSessionUser(auth.staff), csrfToken: auth.csrfToken }
}
