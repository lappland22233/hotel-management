/**
 * 全局路由守卫。
 * 规则来源：README「登录与会话」与 docs/roles-and-permissions.md。
 * - 需要登录的页面先恢复会话；
 * - 未登录跳 `/login?next=<fullPath>`；会话恢复失败时按失败原因追加
 *   `reason=unavailable`（连不上服务，网络层）或 `reason=server`（服务端 5xx/响应异常）；
 * - 已登录但角色或权限不足跳 `/403`；
 * - 回跳地址只允许站内 `/admin` 开头，防止开放重定向。
 */
import type { Router, RouteLocationNormalized } from 'vue-router'

import type { StaffRole } from '@/features/auth/api/types'
import { hasPermission } from '@/features/auth/permissions'
import { currentUser, restoreSession, useSession } from '@/features/auth/session'
import type { SessionErrorKind, SessionStatus } from '@/features/auth/session'

/** 登录后可作为回跳目标的路径前缀 */
export const ADMIN_PATH_PREFIX = '/admin'

/** 判断是否是允许作为登录回跳的站内后台地址 */
export function isSafeRedirectPath(path: string | null | undefined): boolean {
  if (!path) {
    return false
  }
  // 必须是站内绝对路径，且落在 /admin 下；同时排除协议相对地址与路径穿越
  if (!isUnderAdminPrefix(path)) {
    return false
  }
  if (path.startsWith('//') || path.includes('\\')) {
    return false
  }
  return !/(^|\/)\.\.(\/|$)/.test(path)
}

/** 严格匹配 `/admin`、`/admin/...` 或 `/admin?...`，避免 `/administer` 与绝对 URL 通过 */
function isUnderAdminPrefix(path: string): boolean {
  // 必须是单斜杠开头的站内路径，排除 `https://...` 与协议相对地址
  if (!path.startsWith('/') || path.startsWith('//')) {
    return false
  }
  if (path === ADMIN_PATH_PREFIX) {
    return true
  }
  const rest = path.slice(ADMIN_PATH_PREFIX.length)
  return rest.startsWith('/') || rest.startsWith('?') || rest.startsWith('#')
}

/** 把不可信的回跳地址归一化为安全地址，非法时回退到后台首页 */
export function safeRedirectPath(path: string | null | undefined, fallback = ADMIN_PATH_PREFIX) {
  return isSafeRedirectPath(path) ? (path as string) : fallback
}

/** 会话恢复失败时带给登录页的原因，决定警示卡文案 */
export type LoginReason = 'unavailable' | 'server'

/** 构造登录跳转地址 */
export function loginLocation(
  fullPath: string,
  reason?: LoginReason,
): { path: string; query: Record<string, string> } {
  const query: Record<string, string> = {}
  if (isSafeRedirectPath(fullPath)) {
    query.next = fullPath
  }
  if (reason) {
    query.reason = reason
  }
  return { path: '/login', query }
}

/** 访问检查结果 */
export type AccessResult =
  | { allow: true }
  | { allow: false; kind: 'login'; reason?: LoginReason }
  | { allow: false; kind: 'forbidden' }

/**
 * 纯函数形式的访问判定，便于单元测试。
 * `status` 为守卫中恢复会话后的状态，`errorKind` 说明失败属于网络层还是服务端。
 */
export function resolveAccess(
  to: Pick<RouteLocationNormalized, 'meta'>,
  context: {
    status: SessionStatus
    role?: StaffRole | undefined
    errorKind?: SessionErrorKind | null
  },
): AccessResult {
  const { meta } = to
  if (!meta.requiresAuth) {
    return { allow: true }
  }
  if (context.status === 'error') {
    // 只有「连不上服务」才提示确认后端已启动；服务端有响应但失败不应误导用户排查网络
    return {
      allow: false,
      kind: 'login',
      reason: context.errorKind === 'network' ? 'unavailable' : 'server',
    }
  }
  if (context.status !== 'authenticated' || !context.role) {
    return { allow: false, kind: 'login' }
  }

  const role = context.role
  if (meta.roles?.length && !meta.roles.includes(role)) {
    return { allow: false, kind: 'forbidden' }
  }
  if (meta.permissions?.length && !meta.permissions.every((p) => hasPermission(role, p))) {
    return { allow: false, kind: 'forbidden' }
  }
  return { allow: true }
}

/** 注册全局前置守卫 */
export function setupGuards(router: Router): void {
  router.beforeEach(async (to) => {
    document.title = to.meta.title ? `${to.meta.title} · 酒店管理系统` : '酒店管理系统'

    if (!to.meta.requiresAuth) {
      return true
    }

    await restoreSession()
    const session = useSession()
    const user = currentUser()

    const result = resolveAccess(to, {
      status: session.status,
      role: user?.role,
      errorKind: session.errorKind,
    })
    if (result.allow) {
      return true
    }
    if (result.kind === 'login') {
      return loginLocation(to.fullPath, result.reason)
    }
    return { path: '/403' }
  })
}
