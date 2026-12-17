/**
 * 全局会话状态。
 * 所有模块共用这一份会话；CSRF 令牌只保存在内存，绝不写入 localStorage/sessionStorage。
 * 网络失败与会话失效必须可区分：前者可重试，后者引导重新登录。
 */

/*
 * 模块补充说明（auth/session.ts）：
 * 1. 模块级 reactive 单例保存会话：当前员工、CSRF 令牌、状态机状态、失败详情；
 * 2. 状态机：unknown（尚未读取）→ authenticated / anonymous / error（可重试）；
 * 3. restoreSession 带「并发去重 + 会话代次（epoch）」双保险：
 *    并发调用共享同一请求；旧请求返回时必须丢弃结果，避免把新登录的会话覆盖成匿名；
 * 4. login / register 走同一套 applySession 落地逻辑；logout 无论服务端是否确认都清空本地状态；
 * 5. 找回密码接口采用「保守归一化」：只有确实拿到 devToken 才认为可自助重置，否则提示联系管理员。
 */
// 引入 reactive：会话状态需要响应式，页面与守卫读取后才能随登录/登出自动更新
import { reactive } from 'vue'

// 引入统一客户端与错误码：所有认证请求都走同一套错误归一化
import { ErrorCode, requestJson, toApiError } from '@/shared/api-client'
// 引入网络失败判定：用于区分「连不上服务」与「服务端有响应但失败」
import { isNetworkFailure } from './login-error'
// 引入认证相关契约类型，保证请求体与响应体均有静态检查
import type {
  // 登录请求体
  LoginInput,
  // 重置密码请求体
  PasswordResetConfirmInput,
  // 找回密码申请请求体
  PasswordResetRequestInput,
  // 找回密码申请响应
  PasswordResetRequestResult,
  // 注册请求体
  RegisterInput,
  // 会话响应（含 user 与 csrfToken）
  Session,
  // 会话中的员工身份
  SessionUser,
} from './api/types'

/** 会话状态：未尝试恢复 / 已认证 / 未认证 / 恢复失败（可重试） */
// unknown 表示「还没读过会话」，用于首次导航时触发恢复；error 表示失败但可重试
export type SessionStatus = 'unknown' | 'authenticated' | 'anonymous' | 'error'

/**
 * 会话恢复失败的归类。
 * `network`：没拿到任何 HTTP 响应（后端未启动、断网、网关拦截）——可重试并提示检查后端；
 * `server`：拿到了响应但失败（5xx、响应无法解析）——提示服务暂时不可用，不要引导用户排查网络。
 */
// 两种失败原因决定登录页展示哪种警示卡，避免误导用户排查方向
export type SessionErrorKind = 'network' | 'server'

// 会话内部状态结构：对外只读，所有写入都必须经过本文件内的动作函数
interface SessionState {
  // 当前登录员工；未登录为 null
  user: SessionUser | null
  /** CSRF 令牌仅在内存中流转，用于写请求的 X-CSRF-Token */
  // 刻意不落盘：刷新页面后通过 GET /auth/session 重新获取
  csrfToken: string | null
  // 会话状态机当前状态
  status: SessionStatus
  /** 恢复失败时的可展示文案 */
  // 供登录页警示卡直接展示，避免页面自己拼文案
  errorMessage: string | null
  /** 恢复失败原因；非 `error` 状态固定为 null */
  // 与 errorMessage 配对使用：一个给用户看，一个给逻辑分支用
  errorKind: SessionErrorKind | null
}

// 模块级单例：整个应用共享同一份会话，避免各页面各自维护导致状态分裂
const state = reactive<SessionState>({
  // 初始未登录
  user: null,
  // 初始无 CSRF 令牌
  csrfToken: null,
  // 初始为「尚未读取会话」，守卫会据此触发一次恢复
  status: 'unknown',
  // 初始无错误文案
  errorMessage: null,
  // 初始无错误分类
  errorKind: null,
})

/** 并发去重：同一时刻只发起一次会话恢复 */
// 保存进行中的恢复请求；null 表示当前没有飞行中的请求
let pendingRestore: Promise<SessionUser | null> | null = null

/**
 * 会话代次（generation / epoch）。
 * 每完成一次会话落地（登录、注册、恢复成功）或清空（注销、重置）就推进一次。
 * 仍在飞行中的恢复请求凭它判断自己是否已经过时：过时的结果必须整体丢弃，不得回写状态。
 *
 * 典型竞态：登录页「重试读取会话」的 `GET /auth/session` 还没返回，用户已经直接登录成功；
 * 旧请求随后带着 401 返回，如果没有代次保护就会把刚登录的会话清成 anonymous。
 */
// 代次只增不减，作为「状态是否被别人改过」的版本号
let sessionEpoch = 0

// 内部工具：把一次成功的会话写入状态（登录、注册、恢复成功三条路径共用）
function applySession(session: Session): SessionUser {
  // 新的会话落地即作废仍在飞行中的恢复请求：旧结果不得覆盖这份更新的会话
  sessionEpoch += 1
  // 解除并发登记的旧请求引用，使后续 restoreSession 会重新发起请求
  pendingRestore = null
  // 写入当前员工
  state.user = session.user
  // 写入 CSRF 令牌（只在内存）
  state.csrfToken = session.csrfToken
  // 状态置为已认证
  state.status = 'authenticated'
  // 清除历史错误文案
  state.errorMessage = null
  // 清除历史错误分类
  state.errorKind = null
  // 返回员工对象，便于调用方直接使用（如注册后跳转）
  return session.user
}

// 内部工具：清空会话并记录状态与失败详情（注销、匿名、恢复失败共用）
function clearSession(
  // 目标状态：anonymous 或 error（也可传 unknown 用于重置）
  status: SessionStatus,
  // 可选的失败文案
  errorMessage: string | null = null,
  // 可选的失败分类
  errorKind: SessionErrorKind | null = null,
): void {
  // 清空同样推进代次：此前的恢复请求即使随后返回也不再有资格改写状态
  sessionEpoch += 1
  // 清空当前员工
  state.user = null
  // 清空 CSRF 令牌（避免继续用已失效的令牌发起写请求）
  state.csrfToken = null
  // 写入目标状态
  state.status = status
  // 写入失败文案（无失败为 null）
  state.errorMessage = errorMessage
  // 写入失败分类（非 error 状态为 null）
  state.errorKind = errorKind
}

/** 读取会话状态（只读快照，修改请使用导出的动作函数） */
// 返回 Readonly 视图：组件可响应式读取，但不应绕过动作函数改状态
export function useSession(): Readonly<SessionState> {
  // 直接返回响应式单例
  return state
}

/** 当前员工，未登录为 null */
// 供守卫与页面判断角色；返回 null 时调用方需自行处理未登录场景
export function currentUser(): SessionUser | null {
  // 读取状态中的 user
  return state.user
}

/** 当前 CSRF 令牌，未登录为 null */
// 供 admin-api 的写请求组装 X-CSRF-Token 头
export function currentCsrfToken(): string | null {
  // 读取状态中的 csrfToken
  return state.csrfToken
}

/** 是否还需要读取会话（已认证或明确匿名时无需再读） */
// 内部判断：只有 unknown 与 error 两种状态需要（重新）尝试读取会话
function shouldRestore(): boolean {
  // 未尝试过，或上次失败可重试
  return state.status === 'unknown' || state.status === 'error'
}

/**
 * 恢复会话。
 * - 并发调用共享同一个请求；
 * - `UNAUTHENTICATED` 视为匿名，其他失败保留 error 状态以便重试；
 * - 已认证时不重复请求；
 * - 请求期间会话若已被别的动作改过（登录、注册、注销、重置），本次结果直接丢弃。
 */
// 无参；返回当前员工或 null（未登录/失败）
export async function restoreSession(): Promise<SessionUser | null> {
  // 已认证：直接返回当前员工，避免每次导航都请求 /auth/session
  if (state.status === 'authenticated') {
    // 复用内存中的会话
    return state.user
  }
  // 明确匿名（服务端已确认未登录）时无需再读，避免无意义的 401 请求
  if (!shouldRestore()) {
    // 返回 null 表示未登录
    return null
  }
  // 已有飞行中的请求：共享其结果，实现并发去重
  if (pendingRestore) {
    // 复用同一 Promise
    return pendingRestore
  }

  // 记录发起时的代次：请求返回后据此判断状态是否已被别的动作改过
  const epochAtStart = sessionEpoch
  /** 本次请求自身的引用，`finally` 里用来判断「待清理的登记项还是不是我」 */
  // 先声明再赋值，便于 finally 中按引用比较
  let ownRequest: Promise<SessionUser | null> | null = null
  // 立即执行异步函数，得到本次恢复请求的 Promise
  const request = (async (): Promise<SessionUser | null> => {
    // 用 try/catch/finally 覆盖成功、失败与清理三条路径
    try {
      // 读取会话：成功返回 user 与 csrfToken
      const session = await requestJson<Session>('/auth/session')
      // 期间已有更新的会话落地（例如用户直接登录成功）：这份结果过期，既不能写状态也不能清空
      if (sessionEpoch !== epochAtStart) {
        // 返回当前（更新的）员工，保持调用方语义正确
        return currentUser()
      }
      // 结果未过期：正常落地会话
      return applySession(session)
    } catch (error) {
      // 同上：旧请求的失败（401 / 网络错误 / 5xx）都不能污染更新后的会话
      if (sessionEpoch !== epochAtStart) {
        // 返回当前员工，忽略本次失败
        return currentUser()
      }
      // 归一化为 ApiError，便于按 code/status 分支
      const apiError = toApiError(error)
      // 401 或 UNAUTHENTICATED：服务端明确表示未登录
      const unauthenticated = apiError.code === ErrorCode.UNAUTHENTICATED || apiError.status === 401
      // 明确未登录：置为匿名状态，不再提示错误
      if (unauthenticated) {
        // 清空会话并标记 anonymous
        clearSession('anonymous')
        // 返回 null 表示未登录
        return null
      }
      // 没有任何 HTTP 响应才算网络层故障；5xx 或响应无法解析一律归为服务端故障
      const errorKind: SessionErrorKind = isNetworkFailure(apiError) ? 'network' : 'server'
      // 置为 error 状态并保留可展示文案，守卫随后据此把用户导向带原因的登录页
      clearSession('error', apiError.message || '无法读取会话，请检查网络后重试', errorKind)
      // 返回 null 表示本次未能恢复会话
      return null
    } finally {
      // 只清掉「自己登记的那一个」：旧请求结束时不得把新请求的 promise 引用清掉。
      // 这里按引用判断而不是按代次，因为上面的 clearSession 自身也会推进代次。
      if (ownRequest !== null && pendingRestore === ownRequest) {
        // 清理并发登记，允许后续重新发起恢复
        pendingRestore = null
      }
    }
  })()

  // 记录自身引用（供 finally 做引用比较）
  ownRequest = request
  // 登记为飞行中的请求，供并发调用共享
  pendingRestore = request
  // 返回本次请求结果
  return request
}

/**
 * 登录。
 * 成功后写入内存会话；凭据错误抛 `INVALID_CREDENTIALS`，限流抛 `RATE_LIMITED`，
 * 同名账号跨店存在又未指定 `hotelId` 时抛 400 `VALIDATION_ERROR`（`fieldErrors.hotelId`）。
 * `hotelId` 只在拿到有效值时发送，避免把空串当成一次错误的门店选择。
 * 成功时（`applySession`）推进会话代次并解除 `pendingRestore` 的登记，
 * 因此在飞行中的旧恢复请求不会再回写状态，也不会让后续恢复复用旧结果。
 */
// 入参：用户名、密码与可选门店 ID；返回：登录成功的员工信息
export async function login(
  // 登录用户名
  username: string,
  // 登录密码（不落盘，仅在请求体中传输）
  password: string,
  // 归属门店 ID，选填（跨店同名账号才需要）
  hotelId?: string,
): Promise<SessionUser> {
  // 只有拿到有效门店 ID 才放进请求体；空串视为未选择，避免服务端按空串匹配失败
  const payload: LoginInput = hotelId ? { username, password, hotelId } : { username, password }
  // POST /auth/login；成功即返回会话（含 CSRF 令牌）
  const session = await requestJson<Session>('/auth/login', { method: 'POST', body: payload })
  // 落地会话并返回员工（同时推进代次，作废飞行中的恢复请求）
  return applySession(session)
}

/**
 * 注销结果。
 * `remoteRevoked` 表示服务端是否确认会话已失效：只有 204（已注销）或 401（会话本就失效）才算确认。
 * 网络失败或 5xx 时本地状态仍会清空（避免继续使用旧令牌），但服务端会话可能依然有效，
 * 共用前台电脑场景下必须提示用户，不能谎报「已退出登录」。
 */
// 退出登录的返回值：页面据此决定是否展示「服务器会话可能仍有效」的警告
export interface LogoutResult {
  // 服务端是否确认会话已失效
  remoteRevoked: boolean
}

/** 服务端未确认注销时的警告文案：本地已退出，但服务端会话可能仍可用 */
// 共用设备场景下的重要提示，避免下一位使用者误以为已完全退出
export const LOGOUT_PARTIAL_MESSAGE =
  '已退出本机，但服务器会话可能仍然有效；网络恢复后请重新登录并确认已退出'

/**
 * 退出登录。
 * - 服务端返回 204 或 401 → `remoteRevoked: true`（前者已注销，后者会话本就失效）；
 * - 网络失败 / 5xx → `remoteRevoked: false`；
 * - 任何情况下都清除本地状态，避免残留已失效的令牌。
 */
// 无参；返回注销确认结果
export async function logout(): Promise<LogoutResult> {
  // 暂存当前令牌：清空状态后仍需用它发起注销请求的鉴权
  const token = state.csrfToken
  // 默认未确认服务端撤销，由下面两条分支改写
  let remoteRevoked = false
  // 无论服务端结果如何，finally 都会清空本地会话
  try {
    // POST /auth/logout：有令牌则带上 CSRF 头（无令牌说明本就未登录）
    await requestJson<void>('/auth/logout', {
      // 注销是写操作，使用 POST
      method: 'POST',
      // 有令牌才带鉴权头，避免发送空令牌
      headers: token ? { 'X-CSRF-Token': token } : undefined,
    })
    // 无异常即服务端返回成功（204），视为已确认注销
    remoteRevoked = true
  } catch (error) {
    // 归一化错误以便读取状态码
    const apiError = toApiError(error)
    // 401 说明服务端已不认这份会话，退出的目的已经达成
    remoteRevoked = apiError.status === 401 || apiError.code === ErrorCode.UNAUTHENTICATED
  } finally {
    // 任何情况下都清空本地会话，避免残留已失效的令牌
    clearSession('anonymous')
  }
  // 返回是否已确认服务端撤销
  return { remoteRevoked }
}

/** 测试与登出后重置用：清空内存会话（同时推进代次，作废进行中的恢复请求） */
// 无参无返回；把状态恢复为「尚未读取会话」
export function resetSession(): void {
  // 清空会话并置为 unknown（下次访问会重新读取会话）
  clearSession('unknown')
  // 解除并发登记，避免后续 restoreSession 复用已无意义的旧 Promise
  pendingRestore = null
}

/**
 * 凭邀请码注册员工账号（公开接口）。
 * 角色与门店由邀请码决定，成功后与登录走同一套会话落地逻辑，因此无需二次登录。
 * 邀请码无效或账号重复由服务端返回 `fieldErrors`，页面据此回填到对应输入框。
 */
// 入参：注册请求体；返回：注册成功后的员工信息
export async function register(input: RegisterInput): Promise<SessionUser> {
  // POST /auth/register：公开接口，无需 CSRF 令牌
  const session = await requestJson<Session>('/auth/register', {
    // 注册是创建操作
    method: 'POST',
    // 请求体含邀请码、用户名、密码与展示名
    body: input,
  })
  // 与登录共用会话落地逻辑（代次推进、令牌写入、状态置为已认证）
  return applySession(session)
}

/** 没有自动交付渠道时的保守结果：必须由门店经理或运维管理员协助重置 */
// 作为常量复用，避免各处重复构造；展开使用（{ ... }）防止调用方误改共享对象
const PASSWORD_RESET_UNAVAILABLE: PasswordResetRequestResult = { delivery: 'unavailable' }

/**
 * 归一化找回密码的响应体。
 * 只有拿到可直接使用的 `devToken` 才算 `dev-token`；
 * 空正文、无法解析、字段缺失或形状不符一律按 `unavailable` 处理（保守，绝不谎报已交付）。
 */
// 入参：原始响应体；返回：归一化后的交付结果
function normalizePasswordResetResult(body: unknown): PasswordResetRequestResult {
  // 非对象（含 null）无法判断，按「无自动渠道」处理
  if (typeof body !== 'object' || body === null) {
    // 返回副本，避免调用方修改共享常量
    return { ...PASSWORD_RESET_UNAVAILABLE }
  }
  // 读取可能存在的 devToken
  const devToken = (body as { devToken?: unknown }).devToken
  // 非空字符串才算可用令牌
  if (typeof devToken === 'string' && devToken.length > 0) {
    // 开发环境可直接跳转到重置页并预填令牌
    return { delivery: 'dev-token', devToken }
  }
  // 其余情况一律保守处理
  return { ...PASSWORD_RESET_UNAVAILABLE }
}

/**
 * 申请密码重置（公开接口，避免枚举账号）。
 * 契约固定返回 202：`{ delivery, devToken? }`。
 * `dev-token` 表示开发环境拿到了可用令牌；`unavailable` 表示没有自动交付渠道，
 * 页面必须引导用户联系门店经理或运维管理员，不得承诺「已发送」。
 */
// 入参：用户名；返回：交付方式（可能附 devToken）
export async function requestPasswordReset(username: string): Promise<PasswordResetRequestResult> {
  // 组装请求体
  const payload: PasswordResetRequestInput = { username }
  // 用 try/catch 处理「202 无正文」这一特殊情况
  try {
    // POST /auth/password-reset/request：响应体用 unknown 接收，交给归一化函数
    const body = await requestJson<unknown>('/auth/password-reset/request', {
      // 申请是写操作
      method: 'POST',
      // 请求体只含用户名
      body: payload,
    })
    // 归一化后返回
    return normalizePasswordResetResult(body)
  } catch (error) {
    // 202 是「无正文」的成功响应；解析空 body 会抛 INVALID_RESPONSE，这里按 unavailable 处理
    if (toApiError(error).code === ErrorCode.INVALID_RESPONSE) {
      // 保守返回「无自动渠道」，避免误报已发送
      return { ...PASSWORD_RESET_UNAVAILABLE }
    }
    // 其他错误（网络、限流、服务端故障）原样抛出，由页面统一提示
    throw error
  }
}

/**
 * 用一次性令牌重置密码（公开接口），成功为 204。
 * 改密成功后该员工的全部会话失效，因此不写入本地会话，页面引导回登录页。
 */
// 入参：用户名 + 令牌 + 新密码；无返回值（成功即结束）
export async function confirmPasswordReset(input: PasswordResetConfirmInput): Promise<void> {
  // POST /auth/password-reset/confirm：成功后返回 204，因此泛型声明为 void
  await requestJson<void>('/auth/password-reset/confirm', { method: 'POST', body: input })
}
