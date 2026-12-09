/**
 * 角色与权限映射的单元测试。
 * 覆盖五角色的权限差异：经理拥有 audit:view，保洁没有任何预订权限。
 */
import { describe, expect, it } from 'vitest'

import {
  ROLE_LABELS,
  ROLE_PERMISSIONS,
  STAFF_ROLES,
  assignableRoles,
  canManageRole,
  hasPermission,
  hasPermissions,
} from './permissions'
import type { StaffRole } from './api/types'

describe('ROLE_LABELS', () => {
  it('为五个角色提供中文名称', () => {
    expect(STAFF_ROLES).toHaveLength(5)
    expect(ROLE_LABELS).toEqual({
      housekeeping: '保洁',
      room_attendant: '客房服务员',
      front_desk: '前台',
      manager: '门店经理',
      ops_admin: '运维管理员',
    })
  })
})

describe('ROLE_PERMISSIONS', () => {
  it('保洁与客房服务员只有房态类权限', () => {
    for (const role of ['housekeeping', 'room_attendant'] as StaffRole[]) {
      expect(ROLE_PERMISSIONS[role]).toEqual(['room:view', 'room:clean', 'roomType:view'])
      expect(hasPermission(role, 'reservation:view')).toBe(false)
      expect(hasPermission(role, 'reservation:operate')).toBe(false)
      expect(hasPermission(role, 'staff:view')).toBe(false)
      expect(hasPermission(role, 'audit:view')).toBe(false)
    }
  })

  it('前台在此基础上追加预订权限，但没有员工与审计权限', () => {
    expect(hasPermission('front_desk', 'room:view')).toBe(true)
    expect(hasPermission('front_desk', 'room:clean')).toBe(true)
    expect(hasPermission('front_desk', 'reservation:view')).toBe(true)
    expect(hasPermission('front_desk', 'reservation:manage')).toBe(true)
    expect(hasPermission('front_desk', 'reservation:operate')).toBe(true)
    expect(hasPermission('front_desk', 'room:manage')).toBe(false)
    expect(hasPermission('front_desk', 'roomType:manage')).toBe(false)
    expect(hasPermission('front_desk', 'staff:view')).toBe(false)
    expect(hasPermission('front_desk', 'audit:view')).toBe(false)
  })

  it('经理拥有全部业务权限，包含 audit:view 与 staff:manage', () => {
    expect(hasPermission('manager', 'audit:view')).toBe(true)
    expect(hasPermission('manager', 'staff:view')).toBe(true)
    expect(hasPermission('manager', 'staff:manage')).toBe(true)
    expect(hasPermission('manager', 'reservation:operate')).toBe(true)
    expect(hasPermission('manager', 'room:manage')).toBe(true)
  })

  it('运维管理员拥有与经理相同的兜底权限集合', () => {
    expect(ROLE_PERMISSIONS.ops_admin).toEqual(ROLE_PERMISSIONS.manager)
  })

  it('业务线权限逐级包含：保洁 ⊂ 客房服务员 ⊂ 前台 ⊂ 经理', () => {
    const contains = (outer: StaffRole, inner: StaffRole): boolean =>
      ROLE_PERMISSIONS[inner].every((permission) => ROLE_PERMISSIONS[outer].includes(permission))

    expect(contains('room_attendant', 'housekeeping')).toBe(true)
    expect(contains('front_desk', 'room_attendant')).toBe(true)
    expect(contains('manager', 'front_desk')).toBe(true)
  })
})

describe('hasPermissions', () => {
  it('要求同时拥有全部权限', () => {
    expect(hasPermissions('manager', ['room:view', 'audit:view'])).toBe(true)
    expect(hasPermissions('front_desk', ['room:view', 'audit:view'])).toBe(false)
    expect(hasPermissions('housekeeping', [])).toBe(true)
  })
})

describe('canManageRole', () => {
  it('经理只能管理业务角色', () => {
    expect(canManageRole('manager', 'front_desk')).toBe(true)
    expect(canManageRole('manager', 'manager')).toBe(true)
    expect(canManageRole('manager', 'ops_admin')).toBe(false)
  })

  it('运维管理员可管理全部角色，其他角色不能管理任何账号', () => {
    expect(canManageRole('ops_admin', 'ops_admin')).toBe(true)
    expect(canManageRole('ops_admin', 'housekeeping')).toBe(true)
    expect(canManageRole('front_desk', 'housekeeping')).toBe(false)
    expect(canManageRole('housekeeping', 'housekeeping')).toBe(false)
  })
})

describe('assignableRoles', () => {
  it('运维管理员可选全部角色，经理只能选业务角色', () => {
    expect(assignableRoles('ops_admin')).toHaveLength(5)
    expect(assignableRoles('manager')).toEqual([
      'housekeeping',
      'room_attendant',
      'front_desk',
      'manager',
    ])
    expect(assignableRoles('manager')).not.toContain('ops_admin')
  })
})
