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
 * 账号只在门店内唯一（见 005 迁移的 UNIQUE (hotel_id, username)），所以同一用户名
 * 可能对应多家门店的账号（**含已停用门店** —— 停用门店的运维仍需从登录页登录去
 * 重新启用门店）。解析规则以「密码匹配的账号**集合**」为准（见 API.md「数据范围与酒店参数」）：
 * - 按用户名收集全部门店的候选（含停用门店），逐个校验密码且不短路
 *   （每个候选只跑一次 scrypt，时序不因命中位置而不同；停用账号同样参与校验，但不计入集合）；
 * - `|M| = 0` → 401，不泄露账号分布（也不泄露哪家门店有同名账号）；
 * - `|M| = 1` → 直接登录该账号并返回其真实 `hotelId`；`hotelId` 只作提示，
 *   **不覆盖**唯一结果（前端自动提交的门店往往只是「首家启用门店」）；
 * - `|M| > 1` → `hotelId` 命中其中恰好一个时登录该账号，否则 400 `VALIDATION_ERROR`
 *   （`fieldErrors.hotelId`）由前端选门店；
 * - `hotelId` 指向不存在的门店返回 400 `VALIDATION_ERROR`（`fieldErrors.hotelId`）。
 *
 * 「指定门店命中即登录」的老口径会让同名同密码的停用门店运维被登录成启用门店的前台，
 * 停用门店就再也打不开了，因此这里一律先算完整集合再决定。
 * 登录本身**不检查门店启用状态**（能不能写由各管理接口判定）。
 */
export function authenticate(
  username: string,
  password: string,
  hotelId?: string,
): IssuedSession {
  purgeExpiredSessions()

  if (hotelId !== undefined && findHotel(hotelId) === undefined) {
    throw errors.validation('未找到该门店，请重新选择', {
      hotelId: '未找到该门店，请重新选择',
    })
  }

  const candidates = loginCandidates(username)
  if (candidates.length === 0) {
    verifyPassword(password, decoyHash())
    throw errors.invalidCredentials()
  }

  // 每个候选都跑一次密码校验（不短路），再用「匹配 + 启用」筛出可登录的账号集合 M：
  // 短路会让响应时间暴露「账号是否存在 / 是否停用 / 命中在第几位」。
  const matches: LoginRow[] = []
  for (const candidate of candidates) {
    const verified = verifyPassword(password, candidate.password_hash)
    if (verified && candidate.enabled === 1) {
      matches.push(candidate)
    }
  }

  if (matches.length === 0) {
    throw errors.invalidCredentials()
  }
  if (matches.length === 1) {
    // 唯一匹配：hotelId 只作提示，不能把它当作「先命中」的短路条件
    return createSession(matches[0]!.id)
  }

  // 同名且密码相同的账号确实无法区分，才需要前端指定门店
  if (hotelId !== undefined) {
    const scoped = matches.filter((candidate) => candidate.hotel_id === hotelId)
    if (scoped.length === 1) {
      return createSession(scoped[0]!.id)
    }
  }
  throw errors.validation('该账号在多家门店存在，请选择门店', {
    hotelId: '该账号在多家门店存在，请选择门店',
  })
}

/** 按用户名跨店收集候选账号（含停用门店：停用门店的员工同样需要登录）。 */
function loginCandidates(username: string): LoginRow[] {
  return getDb()
    .prepare(
      `SELECT id, username, display_name, role, password_hash, enabled, hotel_id
         FROM staff
        WHERE username = ?
        ORDER BY created_at ASC, id ASC`,
    )
    .all(username) as unknown as LoginRow[]
}

/** 由已认证上下文组装 `GET /auth/session` 的响应。 */
export function sessionPayload(auth: AuthContext): SessionPayload {
  return { user: toSessionUser(auth.staff), csrfToken: auth.csrfToken }
}
