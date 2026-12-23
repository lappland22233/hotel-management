/*
 * 【测试目标详述】角色-权限映射（auth/permissions.ts）的授权模型：
 * 1) ROLE_LABELS：五个角色的中文名称与 STAFF_ROLES 数量固定为 5；
 * 2) ROLE_PERMISSIONS：保洁/客房服务员只有房态类权限；前台追加预订权限但无员工与审计；
 *    经理拥有全部业务权限（含 audit:view / staff:manage）；运维与经理权限集合相同；
 * 3) 逐级包含关系：保洁 ⊂ 客房服务员 ⊂ 前台 ⊂ 经理，保证职责上移时权限单调扩张；
 * 4) hasPermissions：多个权限码需「同时满足」；
 * 5) canManageRole / assignableRoles：谁能管理谁、谁能把账号设成哪个角色（防止提权到 ops_admin）。
 */
/**
 * 角色与权限映射的单元测试。
 * 覆盖五角色的权限差异：经理拥有 audit:view，保洁没有任何预订权限。
 */
// 引入 vitest 原语
import { describe, expect, it } from 'vitest'

// 导入被测的权限模型常量与判定函数
import {
  // 角色中文名映射
  ROLE_LABELS,
  // 角色 -> 权限码集合
  ROLE_PERMISSIONS,
  // 全部角色列表（顺序即展示顺序）
  STAFF_ROLES,
  // 某角色可分配的候选角色
  assignableRoles,
  // 当前角色能否管理目标角色
  canManageRole,
  // 单权限判定
  hasPermission,
  // 多权限判定（全部满足）
  hasPermissions,
  // 房态看板按角色的筛选能力
  roomStatusFilterCapabilities,
  // 结束导入
} from './permissions'
// 导入角色联合类型，保证夹具类型安全
import type { StaffRole } from './api/types'

// 分组：角色中文名映射
describe('ROLE_LABELS', () => {
  // 用例：五个角色都有中文名称，且数量固定
  it('为五个角色提供中文名称', () => {
    // 断言：角色总数为 5，新增/删除角色必须同步改测试与文案
    expect(STAFF_ROLES).toHaveLength(5)
    // 断言：中文名映射完整且与后端角色码一一对应
    expect(ROLE_LABELS).toEqual({
      // 保洁：只负责客房清洁
      housekeeping: '保洁',
      // 客房服务员：负责楼层客房服务
      room_attendant: '客房服务员',
      // 前台：办理入住退房与预订
      front_desk: '前台',
      // 门店经理：门店内全业务管理
      manager: '门店经理',
      // 运维管理员：平台级运营
      ops_admin: '运维管理员',
      // 结束断言
    })
  })
})

// 分组：角色与权限码的对应关系
describe('ROLE_PERMISSIONS', () => {
  // 用例：保洁与客房服务员只有房态类权限，绝不能碰预订与员工数据
  it('保洁与客房服务员只有房态类权限', () => {
    // 两个一线客房角色权限集合相同
    for (const role of ['housekeeping', 'room_attendant'] as StaffRole[]) {
      // 断言：权限集合恰为房态查看、清洁、房型查看三项（精确匹配，防止被偷偷放宽）
      expect(ROLE_PERMISSIONS[role]).toEqual(['room:view', 'room:clean', 'roomType:view'])
      // 断言：没有预订查看权限，看不到客人订单
      expect(hasPermission(role, 'reservation:view')).toBe(false)
      // 断言：没有预订操作权限，不能办理入住退房
      expect(hasPermission(role, 'reservation:operate')).toBe(false)
      // 断言：没有员工查看权限
      expect(hasPermission(role, 'staff:view')).toBe(false)
      // 断言：没有审计日志权限
      expect(hasPermission(role, 'audit:view')).toBe(false)
      // 结束循环
    }
  })

  // 用例：前台在房态权限之上追加预订权限，但没有房型/房间管理与员工、审计权限
  it('前台在此基础上追加预订权限，但没有员工与审计权限', () => {
    // 断言：可查看房态
    expect(hasPermission('front_desk', 'room:view')).toBe(true)
    // 断言：可把房间标记为已清洁
    expect(hasPermission('front_desk', 'room:clean')).toBe(true)
    // 断言：可查看预订
    expect(hasPermission('front_desk', 'reservation:view')).toBe(true)
    // 断言：可管理预订（改期、取消等）
    expect(hasPermission('front_desk', 'reservation:manage')).toBe(true)
    // 断言：可执行入住/退房操作
    expect(hasPermission('front_desk', 'reservation:operate')).toBe(true)
    // 断言：不能管理房间（房号、维修等）——属于经理职责
    expect(hasPermission('front_desk', 'room:manage')).toBe(false)
    // 断言：不能管理房型（价格、可售状态）
    expect(hasPermission('front_desk', 'roomType:manage')).toBe(false)
    // 断言：不能查看员工
    expect(hasPermission('front_desk', 'staff:view')).toBe(false)
    // 断言：不能查看审计日志
    expect(hasPermission('front_desk', 'audit:view')).toBe(false)
    // 结束用例
  })

  // 用例：经理拥有全部业务权限，含审计与员工管理
  it('经理拥有全部业务权限，包含 audit:view 与 staff:manage', () => {
    // 断言：可查看审计日志（内控要求只有管理者可见）
    expect(hasPermission('manager', 'audit:view')).toBe(true)
    // 断言：可查看员工列表
    expect(hasPermission('manager', 'staff:view')).toBe(true)
    // 断言：可新增/修改员工账号
    expect(hasPermission('manager', 'staff:manage')).toBe(true)
    // 断言：可执行入住退房
    expect(hasPermission('manager', 'reservation:operate')).toBe(true)
    // 断言：可管理房型与房间
    expect(hasPermission('manager', 'room:manage')).toBe(true)
  })

  // 用例：运维管理员与经理拥有相同的兜底权限集合
  it('运维管理员拥有与经理相同的兜底权限集合', () => {
    // 断言：两个集合完全相等，避免出现「运维权限少于经理」的诡异现象
    expect(ROLE_PERMISSIONS.ops_admin).toEqual(ROLE_PERMISSIONS.manager)
  })

  // 用例：权限按业务线逐级包含，形成单调的职责阶梯
  it('业务线权限逐级包含：保洁 ⊂ 客房服务员 ⊂ 前台 ⊂ 经理', () => {
    // 定义「包含」判定：outer 的权限码覆盖 inner 的全部权限码
    const contains = (outer: StaffRole, inner: StaffRole): boolean =>
      // 用 every + includes 表达集合包含关系
      ROLE_PERMISSIONS[inner].every((permission) => ROLE_PERMISSIONS[outer].includes(permission))

    // 断言：客房服务员 ⊇ 保洁
    expect(contains('room_attendant', 'housekeeping')).toBe(true)
    // 断言：前台 ⊇ 客房服务员
    expect(contains('front_desk', 'room_attendant')).toBe(true)
    // 断言：经理 ⊇ 前台
    expect(contains('manager', 'front_desk')).toBe(true)
  })
})

// 分组：hasPermissions 多权限判定
describe('hasPermissions', () => {
  // 用例：多个权限码必须同时满足才返回 true（用于页面级组合权限校验）
  it('要求同时拥有全部权限', () => {
    // 断言：经理同时拥有房态查看与审计查看
    expect(hasPermissions('manager', ['room:view', 'audit:view'])).toBe(true)
    // 断言：前台缺少 audit:view，整体判定为 false（任一缺失即不通过）
    expect(hasPermissions('front_desk', ['room:view', 'audit:view'])).toBe(false)
    // 断言：空数组视为无额外要求，恒为 true（便于统一调用）
    expect(hasPermissions('housekeeping', [])).toBe(true)
  })
})

// 分组：canManageRole 账号管理越权防护
describe('canManageRole', () => {
  // 用例：经理只能管理业务角色，不能管理运维管理员
  it('经理只能管理业务角色', () => {
    // 断言：经理可管理前台
    expect(canManageRole('manager', 'front_desk')).toBe(true)
    // 断言：经理可管理同级经理
    expect(canManageRole('manager', 'manager')).toBe(true)
    // 断言：经理不能管理运维管理员，防止越权提权
    expect(canManageRole('manager', 'ops_admin')).toBe(false)
  })

  // 用例：运维管理员可管理全部角色；其他角色完全不能管理账号
  it('运维管理员可管理全部角色，其他角色不能管理任何账号', () => {
    // 断言：运维可管理运维（同级管理允许，保证平台可自运维）
    expect(canManageRole('ops_admin', 'ops_admin')).toBe(true)
    // 断言：运维可管理保洁等业务角色
    expect(canManageRole('ops_admin', 'housekeeping')).toBe(true)
    // 断言：前台不能管理任何账号，即使目标角色更低
    expect(canManageRole('front_desk', 'housekeeping')).toBe(false)
    // 断言：保洁不能管理保洁，说明「无 staff:manage 权限者一律不能管理」
    expect(canManageRole('housekeeping', 'housekeeping')).toBe(false)
  })
})

// 分组：assignableRoles 可分配角色范围
describe('assignableRoles', () => {
  // 用例：运维可选全部角色，经理只能选业务角色
  it('运维管理员可选全部角色，经理只能选业务角色', () => {
    // 断言：运维的候选角色为 5 个（全部角色）
    expect(assignableRoles('ops_admin')).toHaveLength(5)
    // 断言：经理的候选角色精确为四个业务角色
    expect(assignableRoles('manager')).toEqual([
      // 保洁
      'housekeeping',
      // 客房服务员
      'room_attendant',
      // 前台
      'front_desk',
      // 经理
      'manager',
      // 结束候选列表断言
    ])
    // 断言：经理不能把账号设为运维管理员，堵死提权路径
    expect(assignableRoles('manager')).not.toContain('ops_admin')
  })
})

describe('roomStatusFilterCapabilities', () => {
  it('与后端按角色的房态筛选限制一致', () => {
    expect(roomStatusFilterCapabilities('housekeeping')).toEqual({ roomType: false, status: false })
    expect(roomStatusFilterCapabilities('room_attendant')).toEqual({
      roomType: false,
      status: true,
    })
    expect(roomStatusFilterCapabilities('front_desk')).toEqual({ roomType: true, status: true })
    expect(roomStatusFilterCapabilities('manager')).toEqual({ roomType: true, status: true })
    expect(roomStatusFilterCapabilities('ops_admin')).toEqual({ roomType: true, status: true })
  })
})
