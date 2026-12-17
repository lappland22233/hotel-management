/*
 * 模块职责（auth/auth.routes.ts）
 * ---------------------------------------------------------------------------
 * 员工身份相关的 HTTP 边界（路由层，不含业务实现）：
 *   POST /auth/login                  账号密码登录，签发会话 Cookie + CSRF 令牌
 *   GET  /auth/session                用会话 Cookie 恢复登录态（刷新页面用）
 *   POST /auth/logout                 注销会话并清除 Cookie
 *   POST /auth/register               邀请码注册（公开写接口，成功后直接建会话）
 *   POST /auth/password-reset/request 申请找回密码（公开，防账号枚举）
 *   POST /auth/password-reset/confirm 用令牌重设密码（公开，令牌一次性）
 * 本层只做四件事：同源校验、请求体 Zod 解析、限流判断、把结果写进 Cookie/响应体；
 * 认证、注册、重置密码的实际逻辑分别在 auth.service / registration.service /
 * password-reset.service 中，便于复用与单测。
 */

// Node 加密：找回密码在无交付渠道时回一个随机无效令牌，保持响应形状一致
import { randomBytes } from 'node:crypto'

// Express 路由工厂：每个模块导出一个 Router，挂到 /api/v1 前缀下
import { Router } from 'express'
// Zod：请求体校验（strictObject 会拒绝未声明字段）
import { z } from 'zod'

// 全局配置：会话时长、找回密码调试开关等
import { config } from '../../config.ts'
// 认证与安全基础设施：
//   assertSameOrigin   —— 写请求同源校验，挡 CSRF 与跨站提交
//   clearSessionCookie —— 注销时清 Cookie
//   deleteSession      —— 服务端删除会话记录
//   getAuth            —— 取由 requireStaff 注入的认证上下文
//   requireCsrf        —— 校验 CSRF 令牌（配合 SameSite Cookie 双重防护）
//   requireStaff       —— 要求已登录，否则 401
//   setSessionCookie   —— 下发会话 Cookie（HttpOnly）
import {
  assertSameOrigin,
  clearSessionCookie,
  deleteSession,
  getAuth,
  requireCsrf,
  requireStaff,
  setSessionCookie,
} from '../../http/auth.ts'
// 错误类型与错误码：登录失败要靠 ErrorCode.INVALID_CREDENTIALS 判断「是否计入限流失败」
import { ApiError, ErrorCode, errors } from '../../http/errors.ts'
// 限流器：登录与找回密码各自独立计数，互不影响
import { loginRateLimiter, passwordResetRateLimiter } from '../../http/rate-limit.ts'
// 统一的 Zod 解析封装：校验失败自动抛 400 并带 fieldErrors
import { parseWith } from '../../http/validation.ts'
// 业务实现：校验凭据并创建会话、组装 /session 响应
import { authenticate, sessionPayload } from './auth.service.ts'
// 会话签发结果类型（登录与注册共用同一形状）
import type { IssuedSession } from './auth.service.ts'
// 找回密码的两个步骤
import { confirmPasswordReset, createPasswordReset } from './password-reset.service.ts'
// 邀请码注册（角色与门店取自邀请码）
import { registerWithInvite } from './registration.service.ts'

/**
 * 登录请求体。
 * `hotelId` 可选：账号只在门店内唯一，同名账号可能存在于多家门店（见 005 迁移），
 * 此时必须由调用方指定门店；门店选择项来自 `GET /public/hotels`。
 */
// 登录请求体校验：用 strictObject 拒绝多余字段，避免前端误传 role / hotelId 之外的提权字段
const loginSchema = z.strictObject({
  // 账号：去空格后非空，上限与数据库列宽一致
  username: z.string().trim().min(1, '请输入账号').max(100, '账号过长'),
  // 密码：不去空格（空格可能是密码的一部分），只做非空与长度上限校验；
  // 复杂度不在请求层约束，由 docs/roles-and-permissions.md 的密码策略决定
  password: z.string().min(1, '请输入密码').max(200, '密码过长'),
  // 门店 ID：仅在同名账号存在于多家门店时才需要；此处只校验形态，业务判定在 authenticate 中
  hotelId: z.string().trim().min(1, '门店标识不能为空').max(200, '内容过长').optional(),
})

/**
 * 注册请求体。
 * `role` / `hotelId` 不在其中：权限由邀请码决定，注册者不能自选角色或门店。
 * 密码只要求非空（与员工建档一致，见 docs/roles-and-permissions.md），上限 100 仅限请求体规模。
 */
// 注册请求体校验：strictObject 使得多传 role / hotelId 会直接 400，堵住自选权限的路径
const registerSchema = z.strictObject({
  // 邀请码：有效期与一次性由服务层校验
  inviteCode: z.string().trim().min(1, '请输入邀请码').max(200, '邀请码过长'),
  // 账号：除长度外还限制字符集，避免空格、emoji、控制字符进入后续的日志与 URL
  username: z
    // 字符串
    .string()
    // 去掉首尾空格后再判长度（避免「全是空格」通过非空校验）
    .trim()
    // 非空
    .min(1, '请输入账号')
    // 长度上限
    .max(100, '账号过长')
    // 只允许字母、数字、点、下划线、连字符：账号会出现在日志与审计里，限制字符集便于排障
    .regex(/^[A-Za-z0-9._-]+$/, '账号只能包含字母、数字、点、下划线与连字符'),
  // 密码：与员工建档同一规则，只校验非空与长度（上限 100 控制请求体规模）
  password: z.string().min(1, '请输入密码').max(100, '密码过长'),
  // 显示姓名：用于页面展示与审计日志
  displayName: z.string().trim().min(1, '请输入姓名').max(100, '姓名过长'),
})

// 找回密码第一步（申请）请求体：只需账号；不返回账号是否存在，避免枚举
const passwordResetRequestSchema = z.strictObject({
  // 申请重置的账号
  username: z.string().trim().min(1, '请输入账号').max(100, '账号过长'),
})

// 找回密码第二步（确认）请求体：账号 + 令牌 + 新密码，三者必须同时正确
const passwordResetConfirmSchema = z.strictObject({
  // 账号：令牌在库中按 staff_id 绑定，账号用于定位候选（同名账号可能跨店）
  username: z.string().trim().min(1, '请输入账号').max(100, '账号过长'),
  // 重置令牌：一次性、15 分钟有效，长度上限只是请求体规模保护
  token: z.string().trim().min(1, '请输入重置令牌').max(500, '重置令牌过长'),
  // 新密码：与注册同规则的弱约束，实际强度由密码策略文档约定
  password: z.string().min(1, '请输入新密码').max(100, '密码过长'),
})

/** 限流键：同一 IP 下的同一账号，大小写不敏感，避免改大小写绕过限流。 */
// 组装限流键 "IP|账号小写"：让同一来源对同一账号的暴力尝试共享配额
// 参数 ip：req.ip，可能为 undefined（部分代理场景），用 'unknown' 兜底成同一桶
// 返回：限流器使用的键字符串
function rateLimitKey(ip: string | undefined, username: string): string {
  // 账号统一转小写：把 Alice / alice 视作同一目标，防止改大小写绕开计数
  return `${ip ?? 'unknown'}|${username.toLowerCase()}`
}

/**
 * 找回密码第一步的交付方式。
 * `dev-token` 只用于本地调试（直接回令牌），`unavailable` 表示当前没有交付渠道。
 */
// 交付渠道的取值集合：显式建模，避免响应体出现第三种拼写
type PasswordResetDelivery = 'dev-token' | 'unavailable'

/** 调试令牌通道：必须显式开启（默认关闭）且不是生产环境。 */
// 判断是否允许直接回令牌（仅本地调试）：双重开关，避免生产环境误开导致任意改密
// 返回：配置开启 且 NODE_ENV 非 production → true
function passwordResetDevTokenEnabled(): boolean {
  // 必须同时满足「配置开关打开」与「非生产环境」，任一不满足都不回令牌
  return config.passwordResetDevToken && process.env.NODE_ENV !== 'production'
}

/** 员工认证：登录、会话恢复与退出。 */
// 认证模块的路由实例：由 app 层挂载到 /api/v1/auth
export const authRouter: Router = Router()

// 登录：POST /auth/login
// 流程：同源校验 → 请求体校验 → 限流预检 → 校验凭据并建会话 → 写 Cookie + 返回用户与 CSRF 令牌
authRouter.post('/login', (req, res) => {
  // 同源校验：挡掉跨站表单提交（登录接口无需 CSRF 令牌，因为没有会话可借）
  assertSameOrigin(req)
  // 解析请求体：失败时抛 400，统一提示「请输入账号与密码」
  const input = parseWith(loginSchema, req.body, '请输入账号与密码')
  // 限流键：IP + 账号（小写），同一目标共享配额
  const key = rateLimitKey(req.ip, input.username)

  // 先查限流：不再消耗一次密码哈希（scrypt 昂贵），也能快速拒绝暴力尝试
  const retryAfterSeconds = loginRateLimiter.retryAfterSeconds(key)
  // 仍处于锁定窗口：返回 429 并带上 Retry-After 秒数
  if (retryAfterSeconds !== null) {
    // 抛出限流错误，由全局错误中间件转成 429 + Retry-After
    throw errors.rateLimited(retryAfterSeconds)
  }

  // 校验凭据并创建会话（失败计数与重置的细节封装在下方 login() 里）
  const session = login(input.username, input.password, key, input.hotelId)
  // 登录响应含会话信息与 CSRF 令牌，禁止任何缓存（含代理与浏览器）
  res.setHeader('Cache-Control', 'no-store')
  // 下发会话 Cookie：sessionId + 过期时间（HttpOnly，前端不可读，防 XSS 窃取）
  setSessionCookie(res, session.sessionId, new Date(session.expiresAt))
  // 200 返回用户资料与 CSRF 令牌：前端需把它放进后续写请求的头部
  res.status(200).json({ user: session.user, csrfToken: session.csrfToken })
})

/** 只在凭据错误时计一次失败，业务错误不应影响限流窗口。 */
// 登录的服务层封装：把「成功则重置计数 / 凭据错误则记一次失败」的策略集中在这里
// 参数 key：限流键；hotelId：可选门店提示
// 返回：IssuedSession（含 user / csrfToken / sessionId / expiresAt）
// 异常：凭据错误、门店不存在、同名跨店需选门店等，原样抛给路由层
function login(
  // 账号
  username: string,
  // 明文密码（仅在内存中与哈希比对，绝不落库）
  password: string,
  // 限流键
  key: string,
  // 可选门店提示
  hotelId: string | undefined,
): IssuedSession {
  // 捕获异常以决定是否计入限流失败数
  try {
    // 真正的认证：跨店收集候选账号、逐个校验密码、必要时按门店消歧
    const session = authenticate(username, password, hotelId)
    // 登录成功即清零失败计数，避免「白天输错几次、晚上正常登录却被锁」
    loginRateLimiter.reset(key)
    // 返回会话给路由层写 Cookie
    return session
  } catch (error) {
    // 只有「凭据错误」才计一次失败：门店不存在、需要选门店等业务错误不该消耗配额
    if (error instanceof ApiError && error.code === ErrorCode.INVALID_CREDENTIALS) {
      // 累加失败次数（达到阈值后 retryAfterSeconds() 会返回锁定秒数）
      loginRateLimiter.recordFailure(key)
    }
    // 原样上抛，由全局错误中间件输出对应状态码
    throw error
  }
}

// 会话恢复：GET /auth/session
// requireStaff 会用 Cookie 中的 sessionId 查库，并把 staff + csrfToken 注入 res.locals
authRouter.get('/session', requireStaff, (_req, res) => {
  // 会话数据同样禁止缓存：否则退出登录后浏览器的缓存副本仍会「已登录」
  res.setHeader('Cache-Control', 'no-store')
  // 返回当前员工资料与 CSRF 令牌（前端刷新后重新拿到令牌）
  res.json(sessionPayload(getAuth(res)))
})

// 注销：POST /auth/logout
// requireStaff 保证只有已登录会话才可注销；requireCsrf 防止被第三方页面强制踢下线
authRouter.post('/logout', requireStaff, requireCsrf, (_req, res) => {
  // 服务端删除会话记录：即便 Cookie 被保留也无法再认证
  deleteSession(getAuth(res).sessionId)
  // 清除浏览器 Cookie（与下发时的 path/属性保持一致才清得掉）
  clearSessionCookie(res)
  // 204 无响应体：注销成功没有需要返回的数据
  res.status(204).end()
})

/**
 * 邀请注册（公开写接口）。
 * 要求同源（与其他写请求一致），但此时还没有会话，因此不校验 CSRF 令牌。
 * 成功后直接建立会话：Cookie + `csrfToken`，响应体与登录同形（`Session`）。
 */
// 注册：POST /auth/register
// 角色与门店完全来自邀请码，注册者无法自选，这是防止提权的关键设计
authRouter.post('/register', (req, res) => {
  // 同源校验：无会话可借，只能靠 Origin/Referer 判断请求来源
  assertSameOrigin(req)
  // 解析请求体：strictObject 会拒绝多传的 role / hotelId
  const input = parseWith(registerSchema, req.body, '请检查注册信息')
  // 业务处理：校验邀请码（存在/未用/未过期）、账号门店内唯一、建员工、标记邀请已用、建会话
  const session = registerWithInvite(input)
  // 响应含会话凭据，禁止缓存
  res.setHeader('Cache-Control', 'no-store')
  // 直接下发会话 Cookie：注册成功即登录，避免用户再输一次密码
  setSessionCookie(res, session.sessionId, new Date(session.expiresAt))
  // 201 表示创建了新资源（员工账号），响应体与登录同形便于前端复用
  res.status(201).json({ user: session.user, csrfToken: session.csrfToken })
})

/**
 * 找回密码第一步（公开）：无论账号是否存在都返回 202 与同形的响应体。
 *
 * 生产环境没有交付渠道，因此默认 `delivery: 'unavailable'`（由门店经理或运维
 * 管理员协助重置），不返回任何令牌；只有 `PASSWORD_RESET_DEV_TOKEN=true` 且非生产
 * 环境才返回 `delivery: 'dev-token'` 与 `devToken`。账号不存在时同样返回一个随机
 * 令牌，两个分支的形状、状态码与字段保持一致，避免账号枚举。
 *
 * 限流用独立计数器，按「IP|username」5 次 / 5 分钟。
 */
// 申请找回密码：POST /auth/password-reset/request
authRouter.post('/password-reset/request', (req, res) => {
  // 同源校验：公开写接口，靠 Origin 挡跨站提交
  assertSameOrigin(req)
  // 解析请求体：只需要账号
  const input = parseWith(passwordResetRequestSchema, req.body, '请输入账号')
  // 限流键：与登录分开计数（不同限流器实例），互不影响
  const key = rateLimitKey(req.ip, input.username)

  // 查限流窗口：防止有人用该接口批量探测账号或刷库
  const retryAfterSeconds = passwordResetRateLimiter.retryAfterSeconds(key)
  // 处于锁定窗口：直接 429
  if (retryAfterSeconds !== null) {
    // 带上 Retry-After，前端可提示「请稍后再试」
    throw errors.rateLimited(retryAfterSeconds)
  }
  // 每一次请求都计数：只在「账号存在」时计数会让响应时间/次数差异泄露账号是否存在
  passwordResetRateLimiter.recordFailure(key)

  // 账号不存在时 createPasswordReset 返回 null：仍然照常走完流程，只是不发令牌
  // 副作用：账号存在时会作废旧令牌并写入一条新的重置令牌（哈希存储）
  const devToken = createPasswordReset(input.username)
  // 该响应含安全敏感信息（可能带令牌），禁止缓存
  res.setHeader('Cache-Control', 'no-store')
  // 202 Accepted：请求已受理，但「是否真的发了令牌」不对外区分
  res.status(202)

  // 非调试环境（或生产）：没有任何交付渠道，只能告知需要管理员协助
  if (!passwordResetDevTokenEnabled()) {
    // 响应体形状与调试分支完全不同字段但同为 202，且不含任何令牌线索
    res.json({ delivery: 'unavailable' satisfies PasswordResetDelivery })
    // 提前结束，避免继续走调试分支
    return
  }
  // 调试通道：直接把明文令牌回给调用方，便于本地用 curl 完成整条流程
  res.json({
    // 标记交付方式，前端据此决定是否展示令牌输入框
    delivery: 'dev-token' satisfies PasswordResetDelivery,
    // 账号不存在时给一个随机无效令牌：形状与真实账号完全一致，且必然无法用于 confirm
    devToken: devToken ?? randomBytes(32).toString('base64url'),
  })
})

/** 找回密码第二步（公开）：令牌一次性、15 分钟有效；任何失败都是同一个 400。 */
// 确认重置：POST /auth/password-reset/confirm
// 成功后该员工全部会话被删除（含攻击者可能持有的旧会话），必须重新登录
authRouter.post('/password-reset/confirm', (req, res) => {
  // 同源校验：公开写接口的通用防护
  assertSameOrigin(req)
  // 解析请求体：账号 + 令牌 + 新密码
  const input = parseWith(passwordResetConfirmSchema, req.body, '请检查重置信息')
  // 业务处理：校验令牌（哈希比对 + 未用 + 未过期）→ 更新密码 → 标记已用 → 清会话（同一事务）
  confirmPasswordReset(input.username, input.token, input.password)
  // 204：改密成功无需返回内容（前端引导回登录页）
  res.status(204).end()
})
