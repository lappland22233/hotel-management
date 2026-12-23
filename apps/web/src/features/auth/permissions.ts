/**
 * 角色、权限码与角色到权限的映射。
 * 与 `docs/roles-and-permissions.md` 及后端 `apps/api/src/modules/shared/roles.ts` 保持一致。
 * 前端只用于隐藏菜单与按钮，权限边界始终由服务端逐请求校验。
 */

/*
 * 模块补充说明（auth/permissions.ts）：
 * 1. 用「角色 → 权限码集合」的两张表表达权限模型：
 *    ROLE_PERMISSIONS 描述岗位职责（业务线），ROLE_PLATFORM_PERMISSIONS 描述跨业务线的平台能力；
 * 2. 判定时把两张表取并集（effectivePermissions），避免把平台能力混进岗位层级导致语义混乱；
 * 3. 提供菜单过滤、按钮禁用、角色管理范围（canManageRole/assignableRoles）等判定函数；
 * 4. 所有函数都是纯函数，便于单元测试；前端判定只优化体验，不能作为安全边界。
 */
// 引入权限码与角色类型：映射表的键与值都受类型约束，漏配角色会编译报错
import type { Permission, StaffRole } from './api/types'

/** 角色中文名，用于菜单、表格与提示文案 */
// Record<StaffRole, string> 保证五个角色都有中文名，新增角色时编译期即可发现遗漏
export const ROLE_LABELS: Record<StaffRole, string> = {
  // 保洁：主要负责清洁任务
  housekeeping: '保洁',
  // 客房服务员：负责客房服务与清洁
  room_attendant: '客房服务员',
  // 前台：办理预订、入住、退房
  front_desk: '前台',
  // 门店经理：管理本店业务与员工
  manager: '门店经理',
  // 运维管理员：平台级管理，可跨门店
  ops_admin: '运维管理员',
}

/** 全部角色，按岗位职责递增排序 */
// 用于运维管理员的角色下拉与权限说明表格，顺序即职责由低到高
export const STAFF_ROLES: readonly StaffRole[] = [
  // 最低职责：保洁
  'housekeeping',
  // 客房服务员
  'room_attendant',
  // 前台
  'front_desk',
  // 门店经理
  'manager',
  // 运维管理员（最高）
  'ops_admin',
]

/** 业务角色：经理可查看与维护，运维管理员不可被经理管理 */
// 从 STAFF_ROLES 中排除 ops_admin，用于「经理能管理谁」的判定
export const BUSINESS_ROLES: readonly StaffRole[] = [
  // 保洁属于业务角色
  'housekeeping',
  // 客房服务员属于业务角色
  'room_attendant',
  // 前台属于业务角色
  'front_desk',
  // 经理属于业务角色（经理之间的管理由服务端进一步约束）
  'manager',
]

/** 房态类权限：保洁、客房服务员、前台及以上 */
// 抽成常量复用，避免在三个角色上重复列出同一串权限导致维护分歧
const ROOM_VIEW: readonly Permission[] = ['room:view', 'room:clean', 'roomType:view']

/** 经理与运维的全部业务权限（含员工与审计） */
// 经理与运维在业务线权限上等价，差异只在平台能力（见 ROLE_PLATFORM_PERMISSIONS）
const BUSINESS_PERMISSIONS: readonly Permission[] = [
  // 查看房间
  'room:view',
  // 维护房间
  'room:manage',
  // 清洁操作
  'room:clean',
  // 查看房型
  'roomType:view',
  // 维护房型（含导入导出）
  'roomType:manage',
  // 查看预订
  'reservation:view',
  // 管理预订
  'reservation:manage',
  // 入住退房操作
  'reservation:operate',
  // 查看员工
  'staff:view',
  // 维护员工与邀请码
  'staff:manage',
  // 查看审计日志
  'audit:view',
]

/**
 * 角色到权限码的映射。
 * 业务线按岗位递增：保洁 = 客房服务员 ⊂ 前台 ⊂ 经理；运维管理员拥有全部权限作为兜底。
 */
// 业务线权限表：只描述岗位职责内的能力
export const ROLE_PERMISSIONS: Record<StaffRole, readonly Permission[]> = {
  // 保洁：只有房态与清洁相关权限
  housekeeping: ROOM_VIEW,
  // 客房服务员：与保洁一致（差异在业务流程上，不在权限码上）
  room_attendant: ROOM_VIEW,
  // 前台：在房态权限基础上增加预订查看/管理/入住退房
  front_desk: [...ROOM_VIEW, 'reservation:view', 'reservation:manage', 'reservation:operate'],
  // 门店经理：全部业务权限
  manager: BUSINESS_PERMISSIONS,
  // 运维管理员：业务权限与经理相同，额外能力放在平台权限表中
  ops_admin: BUSINESS_PERMISSIONS,
}

/**
 * 平台与数据能力权限（多门店、报表）。
 * 这些能力是跨业务线的「维度」而不是岗位职责的一层，因此单独成表：
 * `hotel:view` 全员（普通员工只看到本店）、`hotel:manage` 仅运维、`report:view` 经理与运维。
 * 判定时与 `ROLE_PERMISSIONS` 取并集，见 `effectivePermissions`。
 */
// 平台权限表：门店可见性、门店维护、报表查看
export const ROLE_PLATFORM_PERMISSIONS: Record<StaffRole, readonly Permission[]> = {
  // 保洁：可看本店信息（用于显示门店名称等）
  housekeeping: ['hotel:view'],
  // 客房服务员：同上
  room_attendant: ['hotel:view'],
  // 前台：同上
  front_desk: ['hotel:view'],
  // 门店经理：额外可查看营收报表
  manager: ['hotel:view', 'report:view'],
  // 运维管理员：可维护门店与汇率，也可看报表
  ops_admin: ['hotel:view', 'hotel:manage', 'report:view'],
}

/** 某角色的全部权限码（业务线 + 平台能力），去重后返回 */
// 入参：角色；返回：该角色实际拥有的全部权限（含两张表的并集）
export function effectivePermissions(role: StaffRole): readonly Permission[] {
  // 用 Set 去重：两张表未来若出现重叠也不会产生重复项
  return [...new Set([...ROLE_PERMISSIONS[role], ...ROLE_PLATFORM_PERMISSIONS[role]])]
}

/** 当前角色是否拥有某权限 */
// 入参：角色与权限码；返回：是否具备（任一表命中即通过）
export function hasPermission(role: StaffRole, permission: Permission): boolean {
  // 任一表包含该权限即视为具备
  return (
    // 业务线权限命中
    ROLE_PERMISSIONS[role].includes(permission) ||
    // 平台能力权限命中
    ROLE_PLATFORM_PERMISSIONS[role].includes(permission)
  )
}

/** 角色是否拥有全部给定权限 */
// 入参：角色与权限码数组；返回：是否全部具备（空数组视为通过，便于无权限要求的菜单）
export function hasPermissions(role: StaffRole, permissions: readonly Permission[]): boolean {
  // every 保证「同时满足」语义，与路由 meta 与菜单声明的约定一致
  return permissions.every((permission) => hasPermission(role, permission))
}

/** 经理只能管理业务角色，运维管理员可管理全部角色（与后端一致） */
// 入参：操作者角色与被操作者角色；返回：是否允许管理（用于员工页的编辑/停用按钮）
export function canManageRole(actorRole: StaffRole, targetRole: StaffRole): boolean {
  // 运维管理员可管理任意角色（平台级最高权限）
  if (actorRole === 'ops_admin') {
    // 直接允许
    return true
  }
  // 经理只能管理业务角色，不能管理运维管理员，避免越权提升/降级
  return actorRole === 'manager' && BUSINESS_ROLES.includes(targetRole)
}

/** 员工表单中可选的目标角色：经理只能选业务角色，运维可选全部角色 */
// 入参：操作者角色；返回：该操作者可以分配的角色列表
export function assignableRoles(actorRole: StaffRole): readonly StaffRole[] {
  // 运维管理员可选全部角色；其他人（实际只有经理能进入员工页）只能选业务角色
  return actorRole === 'ops_admin' ? STAFF_ROLES : BUSINESS_ROLES
}

/** 房态看板的筛选能力，与服务端按角色限制保持同一口径 */
export interface RoomStatusFilterCapabilities {
  /** 是否可按房型筛选 */
  roomType: boolean
  /** 是否可按房态筛选（同时决定分布图图例能否点击） */
  status: boolean
}

/** 保洁仅楼层、客房服务员楼层+状态、其余前台/经理/运维全部 */
export function roomStatusFilterCapabilities(role: StaffRole): RoomStatusFilterCapabilities {
  if (role === 'housekeeping') return { roomType: false, status: false }
  if (role === 'room_attendant') return { roomType: false, status: true }
  return { roomType: true, status: true }
}
