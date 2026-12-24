/*
 * 权限模型（服务端）：角色枚举、权限码与角色中文名来自仓库根 contracts/。
 * 角色到权限码的映射仍由服务端定义；前端按同一权限码表隐藏菜单与按钮。
 */
import { BUSINESS_ROLES, ROLE_LABELS, STAFF_ROLES } from '../../../../../contracts/domain.ts'
import type { Permission, StaffRole } from '../../../../../contracts/domain.ts'

export type { Permission, StaffRole }
export { BUSINESS_ROLES, ROLE_LABELS, STAFF_ROLES }

/** 房态、房间与房型只读权限，全部员工角色都具备；含门店信息只读 */
const ROOM_VIEW: readonly Permission[] = [
  'room:view',
  'room:clean',
  'roomType:view',
  'hotel:view',
]

/** 经理级业务权限全集（不含 hotel:manage 与经营报表以外的平台能力） */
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
  'hotel:view',
  'report:view',
]

/** 运维专属权限：门店与汇率维护 */
const OPS_ONLY_PERMISSIONS: readonly Permission[] = ['hotel:manage']

/** 岗位 → 权限码集合 */
export const ROLE_PERMISSIONS: Record<StaffRole, readonly Permission[]> = {
  housekeeping: ROOM_VIEW,
  room_attendant: ROOM_VIEW,
  front_desk: [
    ...ROOM_VIEW,
    'reservation:view',
    'reservation:manage',
    'reservation:operate',
  ],
  manager: BUSINESS_PERMISSIONS,
  ops_admin: [...BUSINESS_PERMISSIONS, ...OPS_ONLY_PERMISSIONS],
}

/** 判断某岗位是否持有指定权限码 */
export function hasPermission(role: StaffRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission)
}

/** 取出某岗位的完整权限码清单 */
export function permissionsFor(role: StaffRole): readonly Permission[] {
  return ROLE_PERMISSIONS[role]
}

/** 经理只能管理业务角色，运维管理员可管理全部角色 */
export function canManageRole(actorRole: StaffRole, targetRole: StaffRole): boolean {
  if (actorRole === 'ops_admin') {
    return true
  }
  return actorRole === 'manager' && BUSINESS_ROLES.includes(targetRole)
}
