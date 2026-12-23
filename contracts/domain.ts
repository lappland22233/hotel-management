/**
 * 领域枚举与展示文案的唯一来源。
 * 纯 TypeScript、无框架依赖，后端通过相对路径导入，前端通过 @contracts 别名导入。
 * 规则详见 docs/design-system.md；前端颜色映射在 apps/web/src/shared/status.ts。
 */

/** 五种员工角色 */
export type StaffRole = 'housekeeping' | 'room_attendant' | 'front_desk' | 'manager' | 'ops_admin'

/** 权限码，统一「资源:动作」形式 */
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
  | 'hotel:view'
  | 'hotel:manage'
  | 'report:view'

/** 全部角色，按岗位职责递增排序 */
export const STAFF_ROLES: readonly StaffRole[] = [
  'housekeeping',
  'room_attendant',
  'front_desk',
  'manager',
  'ops_admin',
]

/** 业务角色：经理可管理，运维管理员不由经理创建或修改 */
export const BUSINESS_ROLES: readonly StaffRole[] = [
  'housekeeping',
  'room_attendant',
  'front_desk',
  'manager',
]

/** 角色中文名，仅用于展示 */
export const ROLE_LABELS: Record<StaffRole, string> = {
  housekeeping: '保洁',
  room_attendant: '客房服务员',
  front_desk: '前台',
  manager: '门店经理',
  ops_admin: '运维管理员',
}

/** 房态五值（房间运营状态，仅此含义使用「房态」） */
export const ROOM_STATUSES = [
  'available',
  'reserved',
  'occupied',
  'needs_cleaning',
  'maintenance',
] as const

export type RoomStatus = (typeof ROOM_STATUSES)[number]

export const ROOM_STATUS_LABELS: Record<RoomStatus, string> = {
  available: '可用',
  reserved: '已预订',
  occupied: '入住中',
  needs_cleaning: '待清洁',
  maintenance: '维修中',
}

/** 预订状态四值；展示文案固定为「已预订 / 入住中 / 已退房 / 已取消」 */
export const RESERVATION_STATUSES = [
  'reserved',
  'checked_in',
  'checked_out',
  'cancelled',
] as const

export type ReservationStatus = (typeof RESERVATION_STATUSES)[number]

export const RESERVATION_STATUS_LABELS: Record<ReservationStatus, string> = {
  reserved: '已预订',
  checked_in: '入住中',
  checked_out: '已退房',
  cancelled: '已取消',
}

/** 清洁状态 */
export const CLEANING_STATUSES = ['clean', 'needs_cleaning'] as const

export type CleaningStatus = (typeof CLEANING_STATUSES)[number]

export const CLEANING_STATUS_LABELS: Record<CleaningStatus, string> = {
  clean: '已清洁',
  needs_cleaning: '待清洁',
}
