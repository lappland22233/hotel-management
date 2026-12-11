/**
 * 后台侧栏菜单定义。
 * 每一项声明所需权限码，`AdminLayout` 按当前员工角色过滤。
 * 菜单隐藏只是体验优化，服务端仍逐请求校验权限。
 */
import type { Permission } from '@/features/auth/api/types'

export interface AdminNavItem {
  /** 路由路径，与 `admin/routes.ts` 对应 */
  path: string
  /** 菜单文案 */
  label: string
  /** 需要的权限码，同时满足才显示 */
  permissions: readonly Permission[]
}

export const ADMIN_NAV: readonly AdminNavItem[] = [
  { path: '/admin', label: '房态看板', permissions: ['room:view'] },
  { path: '/admin/room-types', label: '房型', permissions: ['roomType:view'] },
  { path: '/admin/rooms', label: '房间', permissions: ['room:view'] },
  { path: '/admin/reservations', label: '预订', permissions: ['reservation:view'] },
  { path: '/admin/stays', label: '入住退房', permissions: ['reservation:operate'] },
  { path: '/admin/staff', label: '员工', permissions: ['staff:view'] },
  // 门店与汇率：平台级维护，仅运维管理员（`hotel:manage`）
  { path: '/admin/hotels', label: '门店与汇率', permissions: ['hotel:manage'] },
  // 营收报表：经理与运维（`report:view`），排在审计日志之前
  { path: '/admin/reports', label: '营收报表', permissions: ['report:view'] },
  { path: '/admin/audit-logs', label: '审计日志', permissions: ['audit:view'] },
]

/** 按权限过滤菜单：需要同时拥有该菜单声明的全部权限 */
export function filterNavByPermissions(
  hasPermission: (permission: Permission) => boolean,
  nav: readonly AdminNavItem[] = ADMIN_NAV,
): AdminNavItem[] {
  return nav.filter((item) => item.permissions.every((permission) => hasPermission(permission)))
}
