/**
 * 菜单与平台权限码测试。
 * 覆盖 `hotel:view` / `hotel:manage` / `report:view` 的角色分布与菜单过滤结果，
 * 保证普通员工既看不到、也进不去「门店与汇率」。
 */
import { describe, expect, it } from 'vitest'

import { hasPermission } from '@/features/auth/permissions'
import { ADMIN_NAV, filterNavByPermissions } from './nav'
import type { Permission, StaffRole } from '@/features/auth/api/types'

function navFor(role: StaffRole) {
  return filterNavByPermissions((permission: Permission) => hasPermission(role, permission))
}

const labelsFor = (role: StaffRole) => navFor(role).map((item) => item.label)

describe('平台权限码', () => {
  it('hotel:manage 仅运维管理员拥有', () => {
    expect(hasPermission('ops_admin', 'hotel:manage')).toBe(true)
    for (const role of ['housekeeping', 'room_attendant', 'front_desk', 'manager'] as StaffRole[]) {
      expect(hasPermission(role, 'hotel:manage')).toBe(false)
    }
  })

  it('hotel:view 全部角色都有，report:view 只有经理与运维', () => {
    for (const role of [
      'housekeeping',
      'room_attendant',
      'front_desk',
      'manager',
      'ops_admin',
    ] as StaffRole[]) {
      expect(hasPermission(role, 'hotel:view')).toBe(true)
    }
    expect(hasPermission('manager', 'report:view')).toBe(true)
    expect(hasPermission('ops_admin', 'report:view')).toBe(true)
    expect(hasPermission('front_desk', 'report:view')).toBe(false)
    expect(hasPermission('housekeeping', 'report:view')).toBe(false)
  })
})

describe('菜单过滤', () => {
  it('「门店与汇率」要求 hotel:manage，且排在「员工」之后', () => {
    const index = ADMIN_NAV.findIndex((item) => item.path === '/admin/hotels')
    const staffIndex = ADMIN_NAV.findIndex((item) => item.path === '/admin/staff')

    expect(ADMIN_NAV[index]?.label).toBe('门店与汇率')
    expect(ADMIN_NAV[index]?.permissions).toEqual(['hotel:manage'])
    expect(index).toBeGreaterThan(staffIndex)
  })

  it('运维管理员能看到门店菜单', () => {
    expect(labelsFor('ops_admin')).toContain('门店与汇率')
  })

  it('经理与前台看不到门店菜单，但保留各自的业务菜单', () => {
    const manager = labelsFor('manager')
    expect(manager).not.toContain('门店与汇率')
    expect(manager).toContain('员工')
    expect(manager).toContain('审计日志')

    const frontDesk = labelsFor('front_desk')
    expect(frontDesk).not.toContain('门店与汇率')
    expect(frontDesk).not.toContain('员工')
    expect(frontDesk).toContain('入住退房')
  })

  it('保洁只能看到房态、房型与房间', () => {
    expect(labelsFor('housekeeping')).toEqual(['房态看板', '房型', '房间'])
  })

  it('菜单路径不重复，且都落在 /admin 下', () => {
    const paths = ADMIN_NAV.map((item) => item.path)
    expect(new Set(paths).size).toBe(paths.length)
    expect(paths.every((path) => path === '/admin' || path.startsWith('/admin/'))).toBe(true)
  })
})

describe('营收报表菜单', () => {
  it('「营收报表」要求 report:view，且排在「审计日志」之前', () => {
    const index = ADMIN_NAV.findIndex((item) => item.path === '/admin/reports')
    const auditIndex = ADMIN_NAV.findIndex((item) => item.path === '/admin/audit-logs')

    expect(ADMIN_NAV[index]?.label).toBe('营收报表')
    expect(ADMIN_NAV[index]?.permissions).toEqual(['report:view'])
    expect(index).toBeGreaterThan(-1)
    expect(index).toBeLessThan(auditIndex)
  })

  it('经理与运维可见，前台、客房服务员与保洁不可见', () => {
    expect(labelsFor('manager')).toContain('营收报表')
    expect(labelsFor('ops_admin')).toContain('营收报表')
    expect(labelsFor('front_desk')).not.toContain('营收报表')
    expect(labelsFor('room_attendant')).not.toContain('营收报表')
    expect(labelsFor('housekeeping')).not.toContain('营收报表')
  })
})
