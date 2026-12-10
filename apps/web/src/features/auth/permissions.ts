/**
 * 角色、权限码与角色到权限的映射。
 * 与 `docs/roles-and-permissions.md` 及后端 `apps/api/src/modules/shared/roles.ts` 保持一致。
 * 前端只用于隐藏菜单与按钮，权限边界始终由服务端逐请求校验。
 */
import type { Permission, StaffRole } from './api/types'

/** 角色中文名，用于菜单、表格与提示文案 */
export const ROLE_LABELS: Record<StaffRole, string> = {
  housekeeping: '保洁',
  room_attendant: '客房服务员',
  front_desk: '前台',
  manager: '门店经理',
  ops_admin: '运维管理员',
}

/** 全部角色，按岗位职责递增排序 */
export const STAFF_ROLES: readonly StaffRole[] = [
  'housekeeping',
  'room_attendant',
  'front_desk',
  'manager',
  'ops_admin',
]

/** 业务角色：经理可查看与维护，运维管理员不可被经理管理 */
export const BUSINESS_ROLES: readonly StaffRole[] = [
  'housekeeping',
  'room_attendant',
  'front_desk',
  'manager',
]

/** 房态类权限：保洁、客房服务员、前台及以上 */
const ROOM_VIEW: readonly Permission[] = ['room:view', 'room:clean', 'roomType:view']

/** 经理与运维的全部业务权限（含员工与审计） */
const BUSINESS_PERMISSIONS: readonly Permission[] = [
  'room:view',
  'room:manage',
  'room:clean',
  'roomType:view',
  'roomType:manage',
  'reservation:view',
  'reservation:manage',
  'reservation:operate',
  'staff:view',
  'staff:manage',
  'audit:view',
]

/**
 * 角色到权限码的映射。
 * 业务线按岗位递增：保洁 = 客房服务员 ⊂ 前台 ⊂ 经理；运维管理员拥有全部权限作为兜底。
 */
export const ROLE_PERMISSIONS: Record<StaffRole, readonly Permission[]> = {
  housekeeping: ROOM_VIEW,
  room_attendant: ROOM_VIEW,
  front_desk: [...ROOM_VIEW, 'reservation:view', 'reservation:manage', 'reservation:operate'],
  manager: BUSINESS_PERMISSIONS,
  ops_admin: BUSINESS_PERMISSIONS,
}

/**
 * 平台与数据能力权限（多门店、报表）。
 * 这些能力是跨业务线的「维度」而不是岗位职责的一层，因此单独成表：
 * `hotel:view` 全员（普通员工只看到本店）、`hotel:manage` 仅运维、`report:view` 经理与运维。
 * 判定时与 `ROLE_PERMISSIONS` 取并集，见 `effectivePermissions`。
 */
export const ROLE_PLATFORM_PERMISSIONS: Record<StaffRole, readonly Permission[]> = {
  housekeeping: ['hotel:view'],
  room_attendant: ['hotel:view'],
  front_desk: ['hotel:view'],
  manager: ['hotel:view', 'report:view'],
  ops_admin: ['hotel:view', 'hotel:manage', 'report:view'],
}

/** 某角色的全部权限码（业务线 + 平台能力），去重后返回 */
export function effectivePermissions(role: StaffRole): readonly Permission[] {
  return [...new Set([...ROLE_PERMISSIONS[role], ...ROLE_PLATFORM_PERMISSIONS[role]])]
}

/** 当前角色是否拥有某权限 */
export function hasPermission(role: StaffRole, permission: Permission): boolean {
  return (
    ROLE_PERMISSIONS[role].includes(permission) ||
    ROLE_PLATFORM_PERMISSIONS[role].includes(permission)
  )
}

/** 角色是否拥有全部给定权限 */
export function hasPermissions(role: StaffRole, permissions: readonly Permission[]): boolean {
  return permissions.every((permission) => hasPermission(role, permission))
}

/** 经理只能管理业务角色，运维管理员可管理全部角色（与后端一致） */
export function canManageRole(actorRole: StaffRole, targetRole: StaffRole): boolean {
  if (actorRole === 'ops_admin') {
    return true
  }
  return actorRole === 'manager' && BUSINESS_ROLES.includes(targetRole)
}

/** 员工表单中可选的目标角色：经理只能选业务角色，运维可选全部角色 */
export function assignableRoles(actorRole: StaffRole): readonly StaffRole[] {
  return actorRole === 'ops_admin' ? STAFF_ROLES : BUSINESS_ROLES
}
