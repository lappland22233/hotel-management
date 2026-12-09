import { randomBytes, randomUUID } from 'node:crypto'
import { Router } from 'express'
import { z } from 'zod'

import { deleteStaffSessions, getAuth, requirePermission } from '../../http/auth.ts'
import { errors } from '../../http/errors.ts'
import { assertHotelWritable, resolveHotelId, resolveWritableHotelId } from '../../http/scope.ts'
import { parseWith } from '../../http/validation.ts'
import { getDb, withTransaction } from '../../db/index.ts'
import { findHotel } from '../../db/hotels.ts'
import { usernameTaken } from '../../db/staff.ts'
import { nowIso } from '../../lib/date.ts'
import { hashPassword } from '../../lib/password.ts'
import { toInvite, toStaff } from '../shared/mappers.ts'
import type { InviteRow, Staff, StaffRow } from '../shared/mappers.ts'
import { BUSINESS_ROLES, STAFF_ROLES, canManageRole } from '../shared/roles.ts'
import type { StaffRole } from '../shared/roles.ts'
import {
  hotelScopeShape,
  idParamsSchema,
  paginationSchema,
  toPagination,
} from '../shared/schemas.ts'

const roleSchema = z.enum(STAFF_ROLES as readonly [StaffRole, ...StaffRole[]])

const createStaffSchema = z.strictObject({
  username: z
    .string()
    .trim()
    .min(1, '请输入账号')
    .max(100, '账号过长')
    .regex(/^[A-Za-z0-9._-]+$/, '账号只能包含字母、数字、点、下划线与连字符'),
  displayName: z.string().trim().min(1, '请输入姓名').max(100, '姓名过长'),
  role: roleSchema,
  enabled: z.boolean(),
  /**
   * 密码只要求非空，不强制复杂度与长度策略（见 docs/roles-and-permissions.md）。
   * 上限 100 仅用于限制请求体规模。
   */
  password: z.string().min(1, '请输入密码').max(100, '密码过长'),
  ...hotelScopeShape,
})

const updateStaffSchema = z.strictObject({
  username: z
    .string()
    .trim()
    .min(1, '请输入账号')
    .max(100, '账号过长')
    .regex(/^[A-Za-z0-9._-]+$/, '账号只能包含字母、数字、点、下划线与连字符')
    .optional(),
  displayName: z.string().trim().min(1, '请输入姓名').max(100, '姓名过长').optional(),
  role: roleSchema.optional(),
  enabled: z.boolean().optional(),
  password: z.string().min(1, '请输入密码').max(100, '密码过长').optional(),
  ...hotelScopeShape,
})

const listQuerySchema = z.strictObject({
  ...hotelScopeShape,
  ...paginationSchema.shape,
})

/** 邀请码请求体：角色必填，门店只对运维管理员生效（见 resolveInviteHotelId）。 */
const createInviteSchema = z.strictObject({
  role: roleSchema,
  ...hotelScopeShape,
})

/** 邀请码有效期：24 小时，一次性使用。 */
const INVITE_TTL_MS = 24 * 60 * 60 * 1000

/**
 * 按 id 读取员工并校验门店归属。
 * 跨店与不存在同样返回 404，避免通过员工 id 探测其它门店的账号。
 */
function loadStaff(id: string, hotelId: string): StaffRow {
  const row = getDb().prepare('SELECT * FROM staff WHERE id = ?').get(id) as StaffRow | undefined
  if (!row || row.hotel_id !== hotelId) {
    throw errors.notFound('未找到该员工')
  }
  return row
}

/**
 * 账号在门店内唯一（见 005 迁移的 UNIQUE (hotel_id, username)）。
 * 判重逻辑放在 db/staff.ts，邀请注册复用同一实现。
 */

/** 仍处于启用状态的某角色数量，用于保护最后一个经理与运维管理员。 */
function enabledRoleCount(role: StaffRole, exceptId?: string): number {
  const row = getDb()
    .prepare('SELECT COUNT(*) AS count FROM staff WHERE role = ? AND enabled = 1 AND id <> ?')
    .get(role, exceptId ?? '') as { count: number }
  return row.count
}

/**
 * 最后一个启用中 manager / ops_admin 的保护判断。
 * 停用或降级都会让该角色消失，导致无人可管理，返回 409 INVALID_STATE。
 */
function assertNotLastEnabledRole(existing: StaffRow, nextRole: StaffRole, nextEnabled: boolean): void {
  const leavingRole =
    existing.enabled === 1 &&
    (nextRole !== existing.role || !nextEnabled) &&
    (existing.role === 'manager' || existing.role === 'ops_admin')
  if (!leavingRole) {
    return
  }
  if (enabledRoleCount(existing.role, existing.id) === 0) {
    const label = existing.role === 'manager' ? '经理' : '运维管理员'
    throw errors.invalidState(`系统至少需要保留一个启用中的${label}账号`)
  }
}

/** 经理只能查看与维护业务角色，运维管理员可管理全部角色。 */
function assertCanManageRole(actorRole: StaffRole, targetRole: StaffRole): void {
  if (!canManageRole(actorRole, targetRole)) {
    throw errors.forbidden(`${targetRole === 'ops_admin' ? '运维管理员账号' : '该角色'}仅能由运维管理员管理`)
  }
}

/**
 * 邀请码的门店归属。
 *
 * - 经理（及其它非运维角色）：只能签发本店。显式传入其它门店按 **404** 处理，
 *   与「跨店资源一律 404」保持一致，不泄露目标门店是否存在（403 的语义是
 *   「无权限」，这里更接近「本店内没有这个门店」）。
 * - 运维管理员：可用 `hotelId` 指定任意已存在的门店，缺省为本店。
 */
function resolveInviteHotelId(
  actorRole: StaffRole,
  actorHotelId: string,
  requested: string | undefined,
): string {
  if (actorRole !== 'ops_admin') {
    if (requested !== undefined && requested !== actorHotelId) {
      throw errors.notFound('未找到该门店')
    }
    return actorHotelId
  }
  if (requested === undefined) {
    return actorHotelId
  }
  if (findHotel(requested) === undefined) {
    throw errors.notFound('未找到该门店')
  }
  return requested
}

/** 员工账号管理：经理只能管理业务角色，运维管理员管理全部角色。 */
export const adminStaffRouter: Router = Router()

adminStaffRouter.get('/staff', requirePermission('staff:view'), (req, res) => {
  const auth = getAuth(res)
  const query = parseWith(listQuerySchema, req.query)
  const { page, pageSize, offset } = toPagination(query)
  const hotelId = resolveHotelId(res, req)

  const roleFilter = auth.staff.role === 'ops_admin' ? [...STAFF_ROLES] : [...BUSINESS_ROLES]
  const placeholders = roleFilter.map(() => '?').join(', ')

  const db = getDb()
  const total = (
    db
      .prepare(
        `SELECT COUNT(*) AS count FROM staff WHERE hotel_id = ? AND role IN (${placeholders})`,
      )
      .get(hotelId, ...roleFilter) as { count: number }
  ).count
  const rows = db
    .prepare(
      `SELECT * FROM staff WHERE hotel_id = ? AND role IN (${placeholders})
        ORDER BY role ASC, username ASC, id ASC
        LIMIT ? OFFSET ?`,
    )
    .all(hotelId, ...roleFilter, pageSize, offset) as unknown as StaffRow[]

  res.json({ items: rows.map(toStaff), total, page, pageSize })
})

adminStaffRouter.post('/staff', requirePermission('staff:manage'), (req, res) => {
  const auth = getAuth(res)
  const input = parseWith(createStaffSchema, req.body, '请检查员工信息')
  const hotelId = resolveWritableHotelId(res, req)
  assertCanManageRole(auth.staff.role, input.role)
  if (usernameTaken(input.username, hotelId)) {
    throw errors.duplicateResource('账号已存在')
  }

  const id = randomUUID()
  const timestamp = nowIso()
  withTransaction((db) => {
    db.prepare(
      `INSERT INTO staff (
         id, hotel_id, username, display_name, role, password_hash, enabled, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      hotelId,
      input.username,
      input.displayName,
      input.role,
      hashPassword(input.password),
      input.enabled ? 1 : 0,
      timestamp,
      timestamp,
    )
  })
  res.status(201).json(toStaff(loadStaff(id, hotelId)))
})

adminStaffRouter.patch('/staff/:id', requirePermission('staff:manage'), (req, res) => {
  const auth = getAuth(res)
  const { id } = parseWith(idParamsSchema, req.params)
  const input = parseWith(updateStaffSchema, req.body, '请检查员工信息')
  const hotelId = resolveWritableHotelId(res, req)
  // 只能在本次门店范围内找到目标员工：经理无法改动其它门店的账号，
  // 员工的门店归属不随 PATCH 改变（跨店调动留待专门接口）。
  const existing = loadStaff(id, hotelId)

  // 目标本身是运维管理员时，只有运维管理员可以改动
  assertCanManageRole(auth.staff.role, existing.role)
  // 角色提权/降级到目标角色同样受管理边界约束
  if (input.role !== undefined && input.role !== existing.role) {
    assertCanManageRole(auth.staff.role, input.role)
  }

  const nextRole = input.role ?? existing.role
  const nextEnabled = input.enabled ?? existing.enabled === 1
  assertNotLastEnabledRole(existing, nextRole, nextEnabled)

  if (
    input.username !== undefined &&
    input.username !== existing.username &&
    usernameTaken(input.username, hotelId, id)
  ) {
    throw errors.duplicateResource('账号已存在')
  }

  const assignments: string[] = []
  const params: Array<string | number> = []
  const push = (column: string, value: string | number): void => {
    assignments.push(`${column} = ?`)
    params.push(value)
  }

  if (input.username !== undefined) push('username', input.username)
  if (input.displayName !== undefined) push('display_name', input.displayName)
  if (input.role !== undefined) push('role', input.role)
  if (input.enabled !== undefined) push('enabled', input.enabled ? 1 : 0)
  if (input.password !== undefined) push('password_hash', hashPassword(input.password))

  if (assignments.length > 0) {
    push('updated_at', nowIso())
    getDb()
      .prepare(`UPDATE staff SET ${assignments.join(', ')} WHERE id = ?`)
      .run(...params, id)
  }

  // 停用或改密后立即失效该员工的会话；改自己密码时保留当前会话。
  if (input.enabled === false) {
    deleteStaffSessions(id)
  } else if (input.password !== undefined) {
    deleteStaffSessions(id, id === auth.staff.id ? auth.sessionId : undefined)
  }

  const updated: Staff = toStaff(loadStaff(id, hotelId))
  res.json(updated)
})

/**
 * 签发一次性邀请码（`staff:manage`）。
 * 码本身不需要口令学强度：它是随机生成的 24 字节 base64url（192 位熵），
 * 24 小时有效、注册成功即置 `used_at`，因此不落库明文之外的任何派生数据。
 */
adminStaffRouter.post('/staff/invites', requirePermission('staff:manage'), (req, res) => {
  const auth = getAuth(res)
  const input = parseWith(createInviteSchema, req.body, '请检查邀请信息')
  // 与创建员工的边界一致：经理不能签发 ops_admin 邀请（403 FORBIDDEN）
  assertCanManageRole(auth.staff.role, input.role)
  const hotelId = resolveInviteHotelId(auth.staff.role, auth.staff.hotelId, input.hotelId)
  // 签发邀请码是写操作：停用门店不能再新增员工
  assertHotelWritable(hotelId)

  const code = randomBytes(24).toString('base64url')
  const createdAt = new Date()
  const expiresAt = new Date(createdAt.getTime() + INVITE_TTL_MS)

  getDb()
    .prepare(
      `INSERT INTO staff_invites (code, role, hotel_id, created_by, expires_at, used_at, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?)`,
    )
    .run(
      code,
      input.role,
      hotelId,
      auth.staff.id,
      expiresAt.toISOString(),
      createdAt.toISOString(),
    )

  const row = getDb().prepare('SELECT * FROM staff_invites WHERE code = ?').get(code) as
    | InviteRow
    | undefined
  if (row === undefined) {
    throw errors.notFound('未找到该邀请码')
  }
  res.status(201).json(toInvite(row))
})

/**
 * 列出可用邀请码（`staff:manage`）：未使用且未过期，不分页，便于前端复制。
 * 经理只能看到本店的业务角色邀请，运维管理员可用 hotelId 切换门店并看到全部角色。
 */
adminStaffRouter.get('/staff/invites', requirePermission('staff:manage'), (req, res) => {
  const auth = getAuth(res)
  const hotelId = resolveHotelId(res, req)

  const conditions = ['hotel_id = ?', 'used_at IS NULL', 'expires_at > ?']
  const params: Array<string | number> = [hotelId, nowIso()]
  if (auth.staff.role !== 'ops_admin') {
    conditions.push(`role IN (${BUSINESS_ROLES.map(() => '?').join(', ')})`)
    params.push(...BUSINESS_ROLES)
  }

  const rows = getDb()
    .prepare(
      `SELECT * FROM staff_invites
        WHERE ${conditions.join(' AND ')}
        ORDER BY created_at DESC, code ASC`,
    )
    .all(...params) as unknown as InviteRow[]

  res.json(rows.map(toInvite))
})
