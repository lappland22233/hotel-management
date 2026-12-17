/*
 * 模块职责（shared/roles.ts）
 * ---------------------------------------------------------------------------
 * 全系统权限模型的唯一事实来源，纯常量与纯函数，无 IO、无副作用：
 *   1) StaffRole   —— 员工岗位枚举（保洁 / 客房服务员 / 前台 / 门店经理 / 运维管理员）；
 *   2) Permission  —— 细粒度权限码（统一 `资源:动作` 形式），服务端中间件按它拦截请求；
 *   3) ROLE_PERMISSIONS —— 岗位 → 权限码集合的映射，前端菜单/按钮可见性复用同一张表；
 *   4) canManageRole     —— 「谁能管理谁」的层级约束，防止越权创建或修改账号。
 * 服务端只认权限码、不认岗位名，因此新增岗位时只需在此文件扩展映射表。
 */

/**
 * 员工角色与权限码。
 * 服务端按权限码校验，前端按同一张表决定菜单与按钮的可见性。
 * 权限模型见 docs/roles-and-permissions.md。
 */
// 员工岗位的联合类型：五个字面量即全部合法岗位，编译期与运行期（Zod 枚举）都以此为准
export type StaffRole = 'housekeeping' | 'room_attendant' | 'front_desk' | 'manager' | 'ops_admin'

// 权限码联合类型：`资源:动作` 命名，路由层用它声明「访问该接口需要哪一项权限」；
// 这里穷举出所有合法权限码，写错拼写会在编译期报错，避免权限校验被静默绕过
export type Permission =
  // 房间维度：查看房态看板、维护房间档案（增删改/换房型）、标记已打扫
  | 'room:view'
  | 'room:manage'
  | 'room:clean'
  // 房型维度：查看房型（含门户报价）、维护房型档案
  | 'roomType:view'
  | 'roomType:manage'
  // 预订维度：查看预订、编辑预订信息、执行入住/退房/取消等前台操作
  | 'reservation:view'
  | 'reservation:manage'
  | 'reservation:operate'
  // 员工维度：查看员工列表与详情、创建/修改/停用员工（含生成邀请码）
  | 'staff:view'
  | 'staff:manage'
  // 审计日志：查看操作留痕，供追责与排查
  | 'audit:view'
  // 门店维度：查看门店信息；维护门店与汇率（仅运维管理员持有）
  | 'hotel:view'
  | 'hotel:manage'
  // 报表维度：跨店经营数据的读取
  | 'report:view'

// 全部合法岗位的只读清单：用于 Zod 枚举校验、前端下拉选项、批量遍历校验
export const STAFF_ROLES: readonly StaffRole[] = [
  // 保洁：只负责打扫，不接触预订与账务
  'housekeeping',
  // 客房服务员：与保洁同一权限档，负责客房服务
  'room_attendant',
  // 前台：在客房岗位之上增加预订的查看/编辑/操作能力
  'front_desk',
  // 门店经理：可管理本店日常运营（房型、房间、员工、报表），但不可变更门店本身
  'manager',
  // 运维管理员：平台级角色，可跨店维护门店与汇率，是权限兜底角色
  'ops_admin',
]

/** 业务角色：经理可管理，运维管理员不可由经理创建或修改。 */
// 业务角色清单（不含 ops_admin）：门店经理的「可管理对象」上限，用于越权校验与下拉选项
export const BUSINESS_ROLES: readonly StaffRole[] = [
  // 保洁
  'housekeeping',
  // 客房服务员
  'room_attendant',
  // 前台
  'front_desk',
  // 门店经理（经理可以被其他经理/运维创建）
  'manager',
]

// 岗位 → 中文显示名：仅用于 UI 展示与审计日志可读性，不参与任何权限判断
export const ROLE_LABELS: Record<StaffRole, string> = {
  // 保洁
  housekeeping: '保洁',
  // 客房服务员
  room_attendant: '客房服务员',
  // 前台
  front_desk: '前台',
  // 门店经理
  manager: '门店经理',
  // 运维管理员
  ops_admin: '运维管理员',
}

/** 房态、房间与房型只读权限，全部员工角色都具备；含门店信息的只读能力。 */
// 基础只读权限组：任何员工都至少要能看房态、看房型、知道自己在哪家门店
const ROOM_VIEW: readonly Permission[] = ['room:view', 'room:clean', 'roomType:view', 'hotel:view']

/**
 * 业务权限：经理可管理的日常运营能力，含跨店可见后的报表读取。
 * 门店维护（`hotel:manage`）不在此列，避免经理改动门店与汇率。
 */
// 经理级权限全集：覆盖房型/房间/预订/员工/审计/报表的查看与管理，
// 刻意不含 `hotel:manage`（门店与汇率属于平台级配置，只能由运维管理员维护）
const BUSINESS_PERMISSIONS: readonly Permission[] = [
  // 房间：查看与维护（含更换房型、停用、置维修）
  'room:view',
  'room:manage',
  // 房屋清洁状态标记
  'room:clean',
  // 房型：查看与维护（价格、图片、可住人数）
  'roomType:view',
  'roomType:manage',
  // 预订：查看、编辑、入住/退房操作
  'reservation:view',
  'reservation:manage',
  'reservation:operate',
  // 员工：查看与维护（经理只能管理业务角色，详见 canManageRole）
  'staff:view',
  'staff:manage',
  // 审计日志读取
  'audit:view',
  // 门店信息只读（不授予维护权限）
  'hotel:view',
  // 报表读取
  'report:view',
]

/** 运维专属权限：门店与汇率维护，只能由 ops_admin 持有。 */
// 平台级权限组：门店档案与汇率配置的写权限，与业务权限严格分离
const OPS_ONLY_PERMISSIONS: readonly Permission[] = ['hotel:manage']

/**
 * 角色到权限码的映射。
 * 业务线按岗位递增：保洁、客房服务员、前台依次包含前一级。
 * 运维管理员 = 全部业务权限 + 运维专属权限，作为兜底。
 */
// 岗位 → 权限码集合：权限校验、前端菜单渲染、`/auth/session` 返回的能力清单都以本表为准
export const ROLE_PERMISSIONS: Record<StaffRole, readonly Permission[]> = {
  // 保洁：仅基础只读 + 打扫
  housekeeping: ROOM_VIEW,
  // 客房服务员：与保洁同一档
  room_attendant: ROOM_VIEW,
  // 前台：基础只读 + 预订的查看/编辑/操作（不能改房型价格与员工）
  front_desk: [
    // 复用基础只读权限组，保证前台也能看房态与房型
    ...ROOM_VIEW,
    // 预订查看与编辑
    'reservation:view',
    'reservation:manage',
    // 入住/退房/取消等前台实际操作
    'reservation:operate',
  ],
  // 门店经理：业务权限全集（不含门店维护）
  manager: BUSINESS_PERMISSIONS,
  // 运维管理员：业务权限全集 + 平台级权限，兜底拥有全部能力
  ops_admin: [...BUSINESS_PERMISSIONS, ...OPS_ONLY_PERMISSIONS],
}

// 判断某岗位是否持有指定权限码：路由守卫的唯一入口，O(权限码数量) 的数组查找即可
export function hasPermission(role: StaffRole, permission: Permission): boolean {
  // 直接查表；岗位非法时上层（Zod / 数据库约束）已拦截，此处不做额外兜底
  return ROLE_PERMISSIONS[role].includes(permission)
}

// 取出某岗位的完整权限码清单：用于 `/auth/session` 回传前端，让菜单与按钮按同一张表渲染
export function permissionsFor(role: StaffRole): readonly Permission[] {
  // 返回共享的只读数组引用（不做拷贝），调用方只读使用，避免每次请求复制数组
  return ROLE_PERMISSIONS[role]
}

/** 经理只能管理业务角色，运维管理员可管理全部角色。 */
// 越权校验：actorRole 想对 targetRole 执行「创建/修改/停用」时是否允许
export function canManageRole(actorRole: StaffRole, targetRole: StaffRole): boolean {
  // 运维管理员是平台兜底角色，可管理任意岗位（含其他运维管理员）
  if (actorRole === 'ops_admin') {
    // 放行：不受目标岗位限制
    return true
  }
  // 其余角色一律不能管理账号：只有经理能在业务角色范围内管理（保洁/客房/前台/经理），
  // 这样经理既升不了自己的权限、也碰不到门店与汇率相关的运维账号
  return actorRole === 'manager' && BUSINESS_ROLES.includes(targetRole)
}
