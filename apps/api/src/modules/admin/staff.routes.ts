import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { z } from 'zod'

import { deleteStaffSessions, getAuth, requirePermission } from '../../http/auth.ts'
import { errors } from '../../http/errors.ts'
import { parseWith } from '../../http/validation.ts'
import { getDb, withTransaction } from '../../db/index.ts'
import { nowIso } from '../../lib/date.ts'
import { hashPassword } from '../../lib/password.ts'
import { toStaff } from '../shared/mappers.ts'
import type { Staff, StaffRow } from '../shared/mappers.ts'
import { BUSINESS_ROLES, STAFF_ROLES, canManageRole } from '../shared/roles.ts'
import type { StaffRole } from '../shared/roles.ts'
import { idParamsSchema, paginationSchema, toPagination } from '../shared/schemas.ts'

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
})

function loadStaff(id: string): StaffRow {
  const row = getDb().prepare('SELECT * FROM staff WHERE id = ?').get(id) as StaffRow | undefined
  if (!row) {
    throw errors.notFound('未找到该员工')
  }
  return row
}

function usernameTaken(username: string, exceptId?: string): boolean {
  const row = getDb()
    .prepare('SELECT id FROM staff WHERE username = ? AND id <> ?')
    .get(username, exceptId ?? '') as { id: string } | undefined
  return row !== undefined
}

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

/** 员工账号管理：经理只能管理业务角色，运维管理员管理全部角色。 */
export const adminStaffRouter: Router = Router()

adminStaffRouter.get('/staff', requirePermission('staff:view'), (req, res) => {
  const auth = getAuth(res)
  const query = parseWith(paginationSchema, req.query)
  const { page, pageSize, offset } = toPagination(query)

  const roleFilter = auth.staff.role === 'ops_admin' ? [...STAFF_ROLES] : [...BUSINESS_ROLES]
  const placeholders = roleFilter.map(() => '?').join(', ')

  const db = getDb()
  const total = (
    db
      .prepare(`SELECT COUNT(*) AS count FROM staff WHERE role IN (${placeholders})`)
      .get(...roleFilter) as { count: number }
  ).count
  const rows = db
    .prepare(
      `SELECT * FROM staff WHERE role IN (${placeholders})
        ORDER BY role ASC, username ASC, id ASC
        LIMIT ? OFFSET ?`,
    )
    .all(...roleFilter, pageSize, offset) as unknown as StaffRow[]

  res.json({ items: rows.map(toStaff), total, page, pageSize })
})

adminStaffRouter.post('/staff', requirePermission('staff:manage'), (req, res) => {
  const auth = getAuth(res)
  const input = parseWith(createStaffSchema, req.body, '请检查员工信息')
  assertCanManageRole(auth.staff.role, input.role)
  if (usernameTaken(input.username)) {
    throw errors.duplicateResource('账号已存在')
  }

  const id = randomUUID()
  const timestamp = nowIso()
  withTransaction((db) => {
    db.prepare(
      `INSERT INTO staff (
         id, username, display_name, role, password_hash, enabled, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.username,
      input.displayName,
      input.role,
      hashPassword(input.password),
      input.enabled ? 1 : 0,
      timestamp,
      timestamp,
    )
  })
  res.status(201).json(toStaff(loadStaff(id)))
})

adminStaffRouter.patch('/staff/:id', requirePermission('staff:manage'), (req, res) => {
  const auth = getAuth(res)
  const { id } = parseWith(idParamsSchema, req.params)
  const input = parseWith(updateStaffSchema, req.body, '请检查员工信息')
  const existing = loadStaff(id)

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
    usernameTaken(input.username, id)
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

  const updated: Staff = toStaff(loadStaff(id))
  res.json(updated)
})
