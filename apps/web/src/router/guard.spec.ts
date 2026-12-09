/**
 * 路由守卫逻辑测试。
 * 覆盖未登录跳转 `/login`、非 `/admin` 的 next 被丢弃、会话恢复网络失败带 reason。
 */
import { describe, expect, it } from 'vitest'

import { isSafeRedirectPath, loginLocation, resolveAccess, safeRedirectPath } from './guard'

const required = { requiresAuth: true }

describe('isSafeRedirectPath', () => {
  it('只接受站内 /admin 开头的路径', () => {
    expect(isSafeRedirectPath('/admin')).toBe(true)
    expect(isSafeRedirectPath('/admin/reservations?status=reserved')).toBe(true)
    expect(isSafeRedirectPath('/login')).toBe(false)
    expect(isSafeRedirectPath('/')).toBe(false)
    expect(isSafeRedirectPath('https://evil.example.com/admin')).toBe(false)
    expect(isSafeRedirectPath('//evil.example.com/admin')).toBe(false)
    expect(isSafeRedirectPath('/administer')).toBe(false)
  })

  it('拒绝路径穿越与空值', () => {
    expect(isSafeRedirectPath('/admin/../login')).toBe(false)
    expect(isSafeRedirectPath('/admin\\..\\login')).toBe(false)
    expect(isSafeRedirectPath('')).toBe(false)
    expect(isSafeRedirectPath(null)).toBe(false)
    expect(isSafeRedirectPath(undefined)).toBe(false)
  })
})

describe('safeRedirectPath', () => {
  it('非法地址回退到后台首页', () => {
    expect(safeRedirectPath('/admin/staff')).toBe('/admin/staff')
    expect(safeRedirectPath('https://evil.example.com')).toBe('/admin')
    expect(safeRedirectPath(undefined)).toBe('/admin')
  })
})

describe('loginLocation', () => {
  it('保留安全的 next 作为回跳目标', () => {
    expect(loginLocation('/admin/rooms')).toEqual({
      path: '/login',
      query: { next: '/admin/rooms' },
    })
  })

  it('丢弃非 /admin 的 next', () => {
    expect(loginLocation('/portal/rooms')).toEqual({ path: '/login', query: {} })
    expect(loginLocation('https://evil.example.com')).toEqual({ path: '/login', query: {} })
  })

  it('会话恢复网络失败时附带 reason=unavailable', () => {
    expect(loginLocation('/admin', 'unavailable')).toEqual({
      path: '/login',
      query: { next: '/admin', reason: 'unavailable' },
    })
  })
})

describe('resolveAccess', () => {
  it('公开页面无需登录', () => {
    expect(resolveAccess({ meta: {} }, { status: 'anonymous' })).toEqual({ allow: true })
  })

  it('未登录访问受保护页面时引导登录', () => {
    expect(resolveAccess({ meta: required }, { status: 'anonymous' })).toEqual({
      allow: false,
      kind: 'login',
    })
    expect(resolveAccess({ meta: required }, { status: 'unknown' })).toEqual({
      allow: false,
      kind: 'login',
    })
  })

  it('会话恢复失败时要求重新登录并标记原因', () => {
    expect(resolveAccess({ meta: required }, { status: 'error' })).toEqual({
      allow: false,
      kind: 'login',
      reason: 'unavailable',
    })
  })

  it('已登录但角色不足时进入 403', () => {
    expect(
      resolveAccess(
        { meta: { ...required, roles: ['manager', 'ops_admin'] } },
        { status: 'authenticated', role: 'front_desk' },
      ),
    ).toEqual({ allow: false, kind: 'forbidden' })
  })

  it('已登录且角色满足时放行', () => {
    expect(
      resolveAccess(
        { meta: { ...required, roles: ['manager', 'ops_admin'] } },
        { status: 'authenticated', role: 'manager' },
      ),
    ).toEqual({ allow: true })
  })

  it('缺少所需权限码时进入 403', () => {
    expect(
      resolveAccess(
        { meta: { ...required, permissions: ['audit:view'] } },
        { status: 'authenticated', role: 'front_desk' },
      ),
    ).toEqual({ allow: false, kind: 'forbidden' })

    expect(
      resolveAccess(
        { meta: { ...required, permissions: ['audit:view'] } },
        { status: 'authenticated', role: 'manager' },
      ),
    ).toEqual({ allow: true })
  })

  it('保洁没有预订权限，无法访问预订页', () => {
    expect(
      resolveAccess(
        { meta: { ...required, permissions: ['reservation:view'] } },
        { status: 'authenticated', role: 'housekeeping' },
      ),
    ).toEqual({ allow: false, kind: 'forbidden' })
  })
})
