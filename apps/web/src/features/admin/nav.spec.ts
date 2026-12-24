/*
 * 【测试目标详述】后台菜单（nav.ts）与平台级权限码的授权分布：
 * 1) 权限码：hotel:manage 只有运维管理员拥有；hotel:view 所有角色都有（只在店铺内读）；
 *    report:view 只有经理与运维拥有；
 * 2) 菜单过滤 filterNavByPermissions：按角色权限裁掉无权菜单项，
 *    保证普通员工既看不到「门店与汇率」，也进不去（菜单与路由守卫共用同一套权限）；
 * 3) 菜单配置质量：路径不重复、全部落在 /admin 下、关键项的相对顺序稳定（门店在员工之后、报表在审计之前）。
 */
/**
 * 菜单与平台权限码测试。
 * 覆盖 `hotel:view` / `hotel:manage` / `report:view` 的角色分布与菜单过滤结果，
 * 保证普通员工既看不到、也进不去「门店与汇率」。
 */
// 引入 vitest 原语
import { describe, expect, it } from 'vitest'

// 导入权限判定函数，菜单过滤依赖同一套权限映射
import { hasPermission } from '@/features/auth/permissions'
// 导入后台菜单常量与按权限过滤的函数
import { ADMIN_NAV, filterNavByPermissions } from './nav'
// 导入权限码与角色类型，保证夹具与业务类型一致
import type { Permission, StaffRole } from '@/features/auth/api/types'

// 按角色计算可见菜单：把 hasPermission 作为判定谓词注入过滤器
function navFor(role: StaffRole) {
  // 过滤函数以「权限判定器」为参数，便于测试注入不同角色
  return filterNavByPermissions((permission: Permission) => hasPermission(role, permission))
  // 结束 navFor
}

// 取某角色可见菜单的标签列表，便于直接断言「能不能看到某菜单」
const labelsFor = (role: StaffRole) => navFor(role).map((item) => item.label)

// 分组：平台级权限码的分布
describe('平台权限码', () => {
  // 用例：hotel:manage 是平台级高危权限，只有运维管理员拥有
  it('hotel:manage 仅运维管理员拥有', () => {
    // 断言：运维管理员拥有门店管理权限（可新建/编辑门店与汇率）
    expect(hasPermission('ops_admin', 'hotel:manage')).toBe(true)
    // 遍历其余全部前台/后台角色
    for (const role of ['housekeeping', 'room_attendant', 'front_desk', 'manager'] as StaffRole[]) {
      // 断言：都不具备 hotel:manage，避免门店级账号改动平台配置
      expect(hasPermission(role, 'hotel:manage')).toBe(false)
      // 结束循环
    }
    // 结束用例
  })

  // 用例：hotel:view 全员具备，report:view 仅经理与运维
  it('hotel:view 全部角色都有，report:view 只有经理与运维', () => {
    // 遍历所有角色
    for (const role of [
      // 保洁
      'housekeeping',
      // 客房服务员
      'room_attendant',
      // 前台
      'front_desk',
      // 经理
      'manager',
      // 运维管理员
      'ops_admin',
      // 断言循环的参数类型
    ] as StaffRole[]) {
      // 断言：每个角色都能读取门店信息（顶栏展示门店名需要）
      expect(hasPermission(role, 'hotel:view')).toBe(true)
      // 结束循环
    }
    // 断言：经理可看营收报表
    expect(hasPermission('manager', 'report:view')).toBe(true)
    // 断言：运维管理员可看营收报表
    expect(hasPermission('ops_admin', 'report:view')).toBe(true)
    // 断言：前台不可看报表，避免一线员工看到全店营收
    expect(hasPermission('front_desk', 'report:view')).toBe(false)
    // 断言：保洁不可看报表
    expect(hasPermission('housekeeping', 'report:view')).toBe(false)
  })
})

// 分组：菜单过滤结果
describe('菜单过滤', () => {
  // 用例：「门店与汇率」要求 hotel:manage，且排在「员工」之后
  it('「门店与汇率」要求 hotel:manage，且排在「员工」之后', () => {
    // 在菜单常量的下标位置查找门店菜单项
    const index = ADMIN_NAV.findIndex((item) => item.path === '/admin/hotels')
    // 同时查找员工菜单项的下标，用于比较相对顺序
    const staffIndex = ADMIN_NAV.findIndex((item) => item.path === '/admin/staff')

    // 断言：该路径对应的标签为「门店与汇率」
    expect(ADMIN_NAV[index]?.label).toBe('门店与汇率')
    // 断言：该菜单只要求 hotel:manage，权限声明不能被放宽
    expect(ADMIN_NAV[index]?.permissions).toEqual(['hotel:manage'])
    // 断言：门店菜单排在员工菜单之后，符合「平台配置放最后」的信息架构
    expect(index).toBeGreaterThan(staffIndex)
  })

  // 用例：运维管理员能看到门店菜单
  it('运维管理员能看到门店菜单', () => {
    // 断言：运维可见菜单中包含「门店与汇率」
    expect(labelsFor('ops_admin')).toContain('门店与汇率')
  })

  // 用例：经理与前台看不到门店菜单，但保留各自的业务菜单
  it('经理与前台看不到门店菜单，但保留各自的业务菜单', () => {
    // 取经理可见菜单标签
    const manager = labelsFor('manager')
    // 断言：经理看不到门店菜单，门店配置属于平台权限
    expect(manager).not.toContain('门店与汇率')
    // 断言：经理仍能看到「员工」菜单，说明过滤是精确裁剪而非整体降级
    expect(manager).toContain('员工')
    // 断言：经理能看到「审计日志」，保留内控能力
    expect(manager).toContain('审计日志')

    // 取前台可见菜单标签
    const frontDesk = labelsFor('front_desk')
    // 断言：前台看不到门店菜单
    expect(frontDesk).not.toContain('门店与汇率')
    // 断言：前台看不到员工管理，避免一线员工管理账号
    expect(frontDesk).not.toContain('员工')
    // 断言：前台能看到「入住退房」，其核心业务入口不能被误裁
    expect(frontDesk).toContain('入住退房')
  })

  // 用例：保洁的可见菜单被精确裁剪到三个业务项
  it('保洁只能看到房态、房型与房间', () => {
    // 断言：保洁只能看到房态看板、房型、房间，菜单项与顺序都要精确匹配
    expect(labelsFor('housekeeping')).toEqual(['房态看板', '房型', '房间'])
  })

  // 用例：菜单路径不重复，且都落在 /admin 下
  it('菜单路径不重复，且都落在 /admin 下', () => {
    // 取出所有菜单路径
    const paths = ADMIN_NAV.map((item) => item.path)
    // 断言：去重后数量不变，说明没有重复注册的菜单
    expect(new Set(paths).size).toBe(paths.length)
    // 断言：所有路径都是 /admin 或其子路径，避免菜单把用户带到站外或门户
    expect(paths.every((path) => path === '/admin' || path.startsWith('/admin/'))).toBe(true)
  })
})

// 分组：营收报表菜单
describe('营收报表菜单', () => {
  // 用例：「营收报表」要求 report:view，且排在「审计日志」之前
  it('「营收报表」要求 report:view，且排在「审计日志」之前', () => {
    // 查找报表菜单项下标
    const index = ADMIN_NAV.findIndex((item) => item.path === '/admin/reports')
    // 查找审计日志菜单项下标，用于比较顺序
    const auditIndex = ADMIN_NAV.findIndex((item) => item.path === '/admin/audit-logs')

    // 断言：该路径对应的标签为「营收报表」
    expect(ADMIN_NAV[index]?.label).toBe('营收报表')
    // 断言：该菜单只要求 report:view
    expect(ADMIN_NAV[index]?.permissions).toEqual(['report:view'])
    // 断言：下标有效（-1 表示没找到，必须先排除）
    expect(index).toBeGreaterThan(-1)
    // 断言：报表排在审计日志之前，符合「先看经营数据再查操作留痕」的使用顺序
    expect(index).toBeLessThan(auditIndex)
  })

  // 用例：报表菜单对经理与运维可见，其余角色不可见
  it('经理与运维可见，前台、客房服务员与保洁不可见', () => {
    // 断言：经理可见营收报表
    expect(labelsFor('manager')).toContain('营收报表')
    // 断言：运维可见营收报表
    expect(labelsFor('ops_admin')).toContain('营收报表')
    // 断言：前台不可见
    expect(labelsFor('front_desk')).not.toContain('营收报表')
    // 断言：客房服务员不可见
    expect(labelsFor('room_attendant')).not.toContain('营收报表')
    // 断言：保洁不可见
    expect(labelsFor('housekeeping')).not.toContain('营收报表')
  })
})
