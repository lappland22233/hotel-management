/**
 * 全局路由守卫。
 * 规则来源：README「登录与会话」与 docs/roles-and-permissions.md。
 * - 需要登录的页面先恢复会话；
 * - 未登录跳 `/login?next=<fullPath>`；会话恢复失败时按失败原因追加
 *   `reason=unavailable`（连不上服务，网络层）或 `reason=server`（服务端 5xx/响应异常）；
 * - 已登录但角色或权限不足跳 `/403`；
 * - 回跳地址只允许站内 `/admin` 开头，防止开放重定向。
 */

/*
 * 模块补充说明（guard.ts 实现概要）：
 * 1. 提供纯函数 resolveAccess：根据路由 meta 与会话状态判定本次导航是否放行，便于单元测试；
 * 2. 提供回跳地址白名单校验（isSafeRedirectPath / safeRedirectPath），防止开放重定向；
 * 3. 构造带 next / reason 查询参数的登录页跳转地址；
 * 4. 输出 setupGuards：注册 router.beforeEach，串联「恢复会话 → 判定访问 → 跳转」流程。
 */
// 仅类型引入 Router（注册守卫用）与 RouteLocationNormalized（取 to.meta、to.fullPath）
import type { Router, RouteLocationNormalized } from 'vue-router'

// 员工角色类型：用于角色白名单比对
import type { StaffRole } from '@/features/auth/api/types'
// 权限判定函数：把「角色 -> 权限码」的映射逻辑集中在 auth 域，避免守卫里重复实现
import { hasPermission } from '@/features/auth/permissions'
// 会话能力：currentUser 取当前用户，restoreSession 幂等恢复会话，useSession 取会话状态仓库
import { currentUser, restoreSession, useSession } from '@/features/auth/session'
// 会话错误分类与状态类型：区分网络层失败与服务端失败，决定登录页提示文案
import type { SessionErrorKind, SessionStatus } from '@/features/auth/session'

/** 登录后可作为回跳目标的路径前缀 */
// 只有站内 /admin 开头的地址才允许作为登录成功后的回跳目标，避免被利用跳去外站
export const ADMIN_PATH_PREFIX = '/admin'

/** 判断是否是允许作为登录回跳的站内后台地址 */
// 入参：待校验的路径（可能来自 URL query，属不可信输入）；返回：是否安全
export function isSafeRedirectPath(path: string | null | undefined): boolean {
  // 空值直接判定为非法：没有回跳目标时由调用方回退到后台首页
  if (!path) {
    // 返回 false 表示不接受该地址
    return false
  }
  // 必须是站内绝对路径，且落在 /admin 下；同时排除协议相对地址与路径穿越
  if (!isUnderAdminPrefix(path)) {
    // 不在 /admin 之下（含外站绝对 URL），拒绝
    return false
  }
  // '//' 开头是协议相对地址（会被浏览器当作外站域名）；含反斜杠在部分浏览器可绕过斜杠校验
  if (path.startsWith('//') || path.includes('\\')) {
    // 命中任一危险形态即拒绝
    return false
  }
  // 用正则拦住 '..' 路径穿越（形如 '/admin/../x' 或结尾 '/admin/..'），防止跳出 /admin 作用域
  return !/(^|\/)\.\.(\/|$)/.test(path)
}

/** 严格匹配 `/admin`、`/admin/...` 或 `/admin?...`，避免 `/administer` 与绝对 URL 通过 */
// 内部辅助函数：判断路径是否确实位于 /admin 前缀之下（含前缀本身与查询串/锚点形态）
function isUnderAdminPrefix(path: string): boolean {
  // 必须是单斜杠开头的站内路径，排除 `https://...` 与协议相对地址
  if (!path.startsWith('/') || path.startsWith('//')) {
    // 非站内绝对路径，直接拒绝
    return false
  }
  // 恰好等于 '/admin' 时合法（后台首页）
  if (path === ADMIN_PATH_PREFIX) {
    // 前缀完全相等，允许
    return true
  }
  // 截取前缀之后的部分，用于判断紧随其后的字符是否构成路径边界
  const rest = path.slice(ADMIN_PATH_PREFIX.length)
  // 后续字符必须是 '/'、'?' 或 '#' 之一，才能确认是 /admin 的子路径/查询/锚点，而非 /administer 之类同前缀词
  return rest.startsWith('/') || rest.startsWith('?') || rest.startsWith('#')
}

/** 把不可信的回跳地址归一化为安全地址，非法时回退到后台首页 */
// 入参：候选路径与自定义兜底值；返回：一定安全的路径，可直接用于跳转
export function safeRedirectPath(path: string | null | undefined, fallback = ADMIN_PATH_PREFIX) {
  // 合法则原样使用（此处断言为 string，因为合法分支已排除空值），否则用兜底路径
  return isSafeRedirectPath(path) ? (path as string) : fallback
}

/** 会话恢复失败时带给登录页的原因，决定警示卡文案 */
// 'unavailable'：网络层不可达，提示检查后端是否启动；'server'：服务端有响应但失败（5xx/响应异常）
export type LoginReason = 'unavailable' | 'server'

/** 构造登录跳转地址 */
// 入参：当前访问的完整路径（用于登录后回跳）与可选的失败原因；返回：vue-router 可直接使用的 path + query
export function loginLocation(
  fullPath: string,
  reason?: LoginReason,
): { path: string; query: Record<string, string> } {
  // 查询参数容器：只放必要的 next 与 reason，避免把无关参数带进登录页
  const query: Record<string, string> = {}
  // 只有通过白名单校验的站内后台地址才写入 next，防止开放重定向
  if (isSafeRedirectPath(fullPath)) {
    // 记录登录成功后的回跳目标
    query.next = fullPath
  }
  // 存在失败原因时透传，登录页据此展示「后端未启动」或「服务异常」的差异化提示
  if (reason) {
    // 写入 reason 查询参数
    query.reason = reason
  }
  // 固定跳转到 /login，并附带上面收集的参数
  return { path: '/login', query }
}

/** 访问检查结果 */
// 判别式联合：allow 为 true 时放行；为 false 时用 kind 区分「需登录」与「无权限」，登录场景可带原因
export type AccessResult =
  // 放行
  | { allow: true }
  // 需要登录：可携带会话恢复失败原因，供登录页展示提示
  | { allow: false; kind: 'login'; reason?: LoginReason }
  // 已登录但角色/权限不足，应跳 403
  | { allow: false; kind: 'forbidden' }

/**
 * 纯函数形式的访问判定，便于单元测试。
 * `status` 为守卫中恢复会话后的状态，`errorKind` 说明失败属于网络层还是服务端。
 */
// 入参 to 只取 meta 字段（降低耦合，测试可构造最小对象）；context 提供会话状态、角色与错误分类
export function resolveAccess(
  to: Pick<RouteLocationNormalized, 'meta'>,
  context: {
    // 会话状态：unknown/restoring/authenticated/anonymous/error 等
    status: SessionStatus
    // 当前登录员工角色；未登录时为 undefined
    role?: StaffRole | undefined
    // 会话恢复失败时的错误分类；成功或未尝试时为 null/undefined
    errorKind?: SessionErrorKind | null
  },
): AccessResult {
  // 取出路由元信息，后续按 requiresAuth / roles / permissions 逐项判定
  const { meta } = to
  // 公开页面（门户、登录页、403、404）不做任何鉴权，直接放行
  if (!meta.requiresAuth) {
    // 放行
    return { allow: true }
  }
  // 会话恢复失败：无法确认身份，按未登录处理但保留失败原因
  if (context.status === 'error') {
    // 只有「连不上服务」才提示确认后端已启动；服务端有响应但失败不应误导用户排查网络
    return {
      // 不放行，跳登录页
      allow: false,
      // 需要登录（先让用户重新认证）
      kind: 'login',
      // 网络层错误 -> unavailable；其余（5xx/响应异常）-> server
      reason: context.errorKind === 'network' ? 'unavailable' : 'server',
    }
  }
  // 未认证或已认证但缺少角色信息：都属于身份不足，跳登录页（不带失败原因，正常提示即可）
  if (context.status !== 'authenticated' || !context.role) {
    // 不放行，跳登录页
    return { allow: false, kind: 'login' }
  }

  // 收紧类型：此处已确认 role 存在，避免后续判定里的可选值比较
  const role = context.role
  // 角色白名单校验：meta 未声明 roles 视为不限制；声明了就要求当前角色在其中
  if (meta.roles?.length && !meta.roles.includes(role)) {
    // 角色不匹配 -> 403（已登录但无权访问）
    return { allow: false, kind: 'forbidden' }
  }
  // 权限码校验：meta 声明的每个权限码都必须由当前角色具备（every 表示全部满足）
  if (meta.permissions?.length && !meta.permissions.every((p) => hasPermission(role, p))) {
    // 任一权限缺失 -> 403
    return { allow: false, kind: 'forbidden' }
  }
  // 所有校验通过
  return { allow: true }
}

/** 注册全局前置守卫 */
// 入参为路由实例；函数内部只做注册，不返回任何值
export function setupGuards(router: Router): void {
  // beforeEach 在每次导航确认前执行；返回 true 表示放行，返回路由地址表示重定向
  router.beforeEach(async (to) => {
    // 先设置浏览器标题：有 meta.title 时拼接系统名，否则仅显示系统名，任何页面都有明确标题
    document.title = to.meta.title ? `${to.meta.title} · 酒店管理系统` : '酒店管理系统'

    // 公开页面无需鉴权，直接放行，避免无意义的会话恢复请求拖慢首屏
    if (!to.meta.requiresAuth) {
      // 放行本次导航
      return true
    }

    // 需要身份的页面才恢复会话：restoreSession 内部幂等（并发/重复调用只发一次请求），刷新页面后也能续上登录态
    await restoreSession()
    // 读取会话状态仓库（status / errorKind 等），用于判定访问是否允许
    const session = useSession()
    // 读取当前登录用户（含角色），未登录时为 null
    const user = currentUser()

    // 调用纯函数做判定，把「状态 + 角色 + 错误分类」与路由 meta 对齐
    const result = resolveAccess(to, {
      // 会话整体状态
      status: session.status,
      // 当前用户角色（未登录时为 undefined）
      role: user?.role,
      // 会话恢复失败分类
      errorKind: session.errorKind,
    })
    // 判定放行则结束守卫流程
    if (result.allow) {
      // 放行
      return true
    }
    // 需要登录：跳登录页，并带上安全的回跳地址与可能的失败原因
    if (result.kind === 'login') {
      // 返回路由位置对象即触发重定向，fullPath 保留查询串与锚点
      return loginLocation(to.fullPath, result.reason)
    }
    // 其余情况为已登录但角色/权限不足，跳无权限提示页
    return { path: '/403' }
  })
}
