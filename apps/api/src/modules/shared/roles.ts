/**
 * 员工角色与权限码。
 * 服务端按权限码校验，前端按同一张表决定菜单与按钮的可见性。
 * 权限模型见 docs/roles-and-permissions.md。
 */
export type StaffRole = 'housekeeping' | 'room_attendant' | 'front_desk' | 'manager' | 'ops_admin'

export type Permission =
  | 'room:view'
  | 'room:manage'
  | 'room:clean'
  | 'roomType:view'
  | 'roomType:manage'
  | 'reservation:view'
  | 'reservation:manage'
  | 'reservation:operate'
  | 'staff:view'
  | 'staff:manage'
  | 'audit:view'

export const STAFF_ROLES: readonly StaffRole[] = [
  'housekeeping',
  'room_attendant',
  'front_desk',
  'manager',
  'ops_admin',
]

/** 业务角色：经理可管理，运维管理员不可由经理创建或修改。 */
export const BUSINESS_ROLES: readonly StaffRole[] = [
  'housekeeping',
  'room_attendant',
  'front_desk',
  'manager',
]

export const ROLE_LABELS: Record<StaffRole, string> = {
  housekeeping: '保洁',
  room_attendant: '客房服务员',
  front_desk: '前台',
  manager: '门店经理',
  ops_admin: '运维管理员',
}

const ROOM_VIEW: readonly Permission[] = ['room:view', 'room:clean', 'roomType:view']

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
 * 业务线按岗位递增：保洁、客房服务员、前台依次包含前一级。
 * 运维管理员拥有全部权限，作为兜底。
 */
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
  ops_admin: BUSINESS_PERMISSIONS,
}

export function hasPermission(role: StaffRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission)
}

export function permissionsFor(role: StaffRole): readonly Permission[] {
  return ROLE_PERMISSIONS[role]
}

/** 经理只能管理业务角色，运维管理员可管理全部角色。 */
export function canManageRole(actorRole: StaffRole, targetRole: StaffRole): boolean {
  if (actorRole === 'ops_admin') {
    return true
  }
  return actorRole === 'manager' && BUSINESS_ROLES.includes(targetRole)
}
