import { randomBytes } from 'node:crypto'

import { config } from '../../config.ts'
import { getDb, withTransaction } from '../../db/index.ts'
import { findHotel } from '../../db/hotels.ts'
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
  /** 员工所属门店；前端据此显示门店名并作为默认数据范围。 */
  hotelId: string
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
  hotel_id: string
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

interface SessionStaffRow {
  id: string
  username: string
  display_name: string
  role: StaffRole
  hotel_id: string
}

/**
 * 为指定员工创建会话。
 *
 * 登录与邀请注册共用这一实现：会话 ID 与 CSRF 令牌都在服务端生成并落库，
 * 调用方只负责把 sessionId 写进 Cookie、把 csrfToken 放进响应体。
 */
export function createSession(staffId: string): IssuedSession {
  const row = getDb()
    .prepare('SELECT id, username, display_name, role, hotel_id FROM staff WHERE id = ?')
    .get(staffId) as SessionStaffRow | undefined
  if (!row) {
    throw errors.notFound('未找到该员工')
  }

  const sessionId = newToken()
  const csrfToken = newToken()
  const createdAt = new Date()
  const expiresAt = new Date(createdAt.getTime() + config.sessionTtlHours * 60 * 60 * 1000)

  withTransaction((db) => {
    db.prepare(
      `INSERT INTO sessions (id, staff_id, csrf_token, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(sessionId, row.id, csrfToken, expiresAt.toISOString(), createdAt.toISOString())
  })

  return {
    user: {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      role: row.role,
      hotelId: row.hotel_id,
    },
    csrfToken,
    sessionId,
    expiresAt: expiresAt.toISOString(),
  }
}

export function toSessionUser(staff: StaffIdentity): SessionUser {
  return {
    id: staff.id,
    username: staff.username,
    displayName: staff.displayName,
    role: staff.role,
    hotelId: staff.hotelId,
  }
}

/**
 * 校验账号密码并创建会话。
 * 失败统一返回 INVALID_CREDENTIALS，不区分账号不存在、密码错误与账号停用。
 *
 * 账号只在门店内唯一（见 005 迁移的 UNIQUE (hotel_id, username)），所以同一账号名
 * 可能来自多家门店：
 * - 未提供 `hotelId` 且同名账号跨店存在时返回 400 `VALIDATION_ERROR`
 *   （`fieldErrors.hotelId`），由前端让用户选门店，而不是按创建时间猜一家；
 * - 提供了 `hotelId` 时**优先**只在该门店查账号；该门店没有此账号时回退到全部门店
 *   （含停用门店）按用户名查找：用户名全局唯一时按该账号登录并返回真实 `hotelId`，
 *   同名多家仍返回 401，不泄露账号分布；
 * - 门店本身不存在返回 400 `VALIDATION_ERROR`（`fieldErrors.hotelId`）。
 *
 * 回退是为了运维能从登录页重新启用门店：门店停用后不出现在 `GET /public/hotels`，
 * 前端只能拿到「首家启用门店」的 `hotelId`，若严格按门店校验，停用门店的运维就永远进不来。
 * 登录本身**不检查门店启用状态**（能不能写由各管理接口判定）。
 */
export function authenticate(
  username: string,
  password: string,
  hotelId?: string,
): IssuedSession {
  purgeExpiredSessions()

  if (hotelId !== undefined) {
    if (findHotel(hotelId) === undefined) {
      throw errors.validation('未找到该门店，请重新选择', {
        hotelId: '未找到该门店，请重新选择',
      })
    }
    const scoped = getDb()
      .prepare(
        `SELECT id, username, display_name, role, password_hash, enabled, hotel_id
           FROM staff
          WHERE username = ? AND hotel_id = ?
          ORDER BY created_at ASC, id ASC`,
      )
      .all(username, hotelId) as unknown as LoginRow[]
    if (scoped.length > 0) {
      return signIn(scoped, password)
    }
    // 该门店没有此账号：可能前端传的是「首家启用门店」，而账号属于另一家（甚至已停用的）门店。
    // 只有用户名全局唯一时才回退，同名多家一律 401，避免按创建时间猜一家。
    return signIn(singleHotelRows(username, false), password)
  }

  return signIn(singleHotelRows(username, true), password)
}

/**
 * 按用户名跨店查找账号（含停用门店：停用门店的员工同样需要登录）。
 * `rejectAmbiguous` 为真时同名多家返回 400（由前端选门店）；
 * 为假时返回 401 —— 此时调用方已给过 `hotelId`，只是该门店没有这个账号。
 */
function singleHotelRows(username: string, rejectAmbiguous: boolean): LoginRow[] {
  const rows = getDb()
    .prepare(
      `SELECT id, username, display_name, role, password_hash, enabled, hotel_id
         FROM staff
        WHERE username = ?
        ORDER BY created_at ASC, id ASC`,
    )
    .all(username) as unknown as LoginRow[]

  const hotels = new Set(rows.map((row) => row.hotel_id))
  if (hotels.size > 1) {
    if (!rejectAmbiguous) {
      throw errors.invalidCredentials()
    }
    // 停用账号也计入判断：否则「是否返回 400」会泄露哪家门店有启用中的同名账号
    throw errors.validation('该账号在多家门店存在，请选择门店', {
      hotelId: '该账号在多家门店存在，请选择门店',
    })
  }

  return rows
}

/** 在给定的同名账号集合里按密码命中一个启用的账号并建立会话。 */
function signIn(rows: readonly LoginRow[], password: string): IssuedSession {
  if (rows.length === 0) {
    verifyPassword(password, decoyHash())
    throw errors.invalidCredentials()
  }

  const row = rows.find(
    (candidate) => candidate.enabled === 1 && verifyPassword(password, candidate.password_hash),
  )
  if (!row) {
    throw errors.invalidCredentials()
  }

  return createSession(row.id)
}

/** 由已认证上下文组装 `GET /auth/session` 的响应。 */
export function sessionPayload(auth: AuthContext): SessionPayload {
  return { user: toSessionUser(auth.staff), csrfToken: auth.csrfToken }
}
