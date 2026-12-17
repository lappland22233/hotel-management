/**
 * 后台侧栏菜单定义。
 * 每一项声明所需权限码，`AdminLayout` 按当前员工角色过滤。
 * 菜单隐藏只是体验优化，服务端仍逐请求校验权限。
 */

/*
 * 模块补充说明（admin/nav.ts）：
 * 1. 用声明式数据描述后台菜单：路径 + 文案 + 所需权限码，UI 只负责渲染；
 * 2. 菜单顺序即业务使用顺序（房态 → 房型 → 房间 → 预订 → 入住退房 → 员工 → 门店/汇率 → 报表 → 审计）；
 * 3. filterNavByPermissions 以「注入判断函数」的方式解耦权限来源，便于测试与复用；
 * 4. 前端隐藏菜单只是体验优化，不能替代服务端鉴权。
 */
// 引入权限码类型：菜单项声明的权限与路由 meta 使用同一套枚举，避免字符串写错
import type { Permission } from '@/features/auth/api/types'

// 单个菜单项的结构：路径用于路由跳转，label 用于展示，permissions 决定是否可见
export interface AdminNavItem {
  /** 路由路径，与 `admin/routes.ts` 对应 */
  // 必须与 admin/routes.ts 中的 path 完全一致，否则点击菜单会命中 404
  path: string
  /** 菜单文案 */
  // 中文文案，直接展示在侧栏
  label: string
  /** 需要的权限码，同时满足才显示 */
  // 使用 every 语义：全部具备才显示（多数菜单只有一个权限，此处保留扩展能力）
  permissions: readonly Permission[]
}

// 菜单常量表：声明为 readonly 数组，防止运行时被意外修改
export const ADMIN_NAV: readonly AdminNavItem[] = [
  // 房态看板：所有能查看房间的角色都能进入，作为后台首页
  { path: '/admin', label: '房态看板', permissions: ['room:view'] },
  // 房型管理：需要房型查看权限，用于维护房型与价格策略
  { path: '/admin/room-types', label: '房型', permissions: ['roomType:view'] },
  // 房间管理：维护具体房间号、楼层与状态
  { path: '/admin/rooms', label: '房间', permissions: ['room:view'] },
  // 预订管理：查看与维护预订单
  { path: '/admin/reservations', label: '预订', permissions: ['reservation:view'] },
  // 入住退房：前台高频操作，需要预订操作权限
  { path: '/admin/stays', label: '入住退房', permissions: ['reservation:operate'] },
  // 员工管理：仅具备 staff:view 的角色可见（路由层还会额外限制 manager/ops_admin）
  { path: '/admin/staff', label: '员工', permissions: ['staff:view'] },
  // 门店与汇率：平台级维护，仅运维管理员（`hotel:manage`）
  { path: '/admin/hotels', label: '门店与汇率', permissions: ['hotel:manage'] },
  // 营收报表：经理与运维（`report:view`），排在审计日志之前
  { path: '/admin/reports', label: '营收报表', permissions: ['report:view'] },
  // 审计日志：合规追溯用，仅具备 audit:view 的角色可见
  { path: '/admin/audit-logs', label: '审计日志', permissions: ['audit:view'] },
]

/** 按权限过滤菜单：需要同时拥有该菜单声明的全部权限 */
// 入参：权限判断函数（由调用方注入当前角色）与可选菜单源；返回：当前角色可见的菜单项
export function filterNavByPermissions(
  hasPermission: (permission: Permission) => boolean,
  nav: readonly AdminNavItem[] = ADMIN_NAV,
): AdminNavItem[] {
  // 保留 permissions 全部满足的项：every 保证「同时满足」语义，空数组视为无需权限
  return nav.filter((item) => item.permissions.every((permission) => hasPermission(permission)))
}
