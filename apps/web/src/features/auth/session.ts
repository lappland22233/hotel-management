/**
 * 全局会话状态。
 * 所有模块共用这一份会话；CSRF 令牌只保存在内存，绝不写入 localStorage/sessionStorage。
 * 网络失败与会话失效必须可区分：前者可重试，后者引导重新登录。
 */
import { reactive } from 'vue'

import { ErrorCode, requestJson, toApiError } from '@/shared/api-client'
import { isNetworkFailure } from './login-error'
import type {
  LoginInput,
  PasswordResetConfirmInput,
  PasswordResetRequestInput,
  PasswordResetRequestResult,
  RegisterInput,
  Session,
  SessionUser,
} from './api/types'

/** 会话状态：未尝试恢复 / 已认证 / 未认证 / 恢复失败（可重试） */
export type SessionStatus = 'unknown' | 'authenticated' | 'anonymous' | 'error'

/**
 * 会话恢复失败的归类。
 * `network`：没拿到任何 HTTP 响应（后端未启动、断网、网关拦截）——可重试并提示检查后端；
 * `server`：拿到了响应但失败（5xx、响应无法解析）——提示服务暂时不可用，不要引导用户排查网络。
 */
export type SessionErrorKind = 'network' | 'server'

interface SessionState {
  user: SessionUser | null
  /** CSRF 令牌仅在内存中流转，用于写请求的 X-CSRF-Token */
  csrfToken: string | null
  status: SessionStatus
  /** 恢复失败时的可展示文案 */
  errorMessage: string | null
  /** 恢复失败原因；非 `error` 状态固定为 null */
  errorKind: SessionErrorKind | null
}

const state = reactive<SessionState>({
  user: null,
  csrfToken: null,
  status: 'unknown',
  errorMessage: null,
  errorKind: null,
})

/** 并发去重：同一时刻只发起一次会话恢复 */
let pendingRestore: Promise<SessionUser | null> | null = null

/**
 * 会话代次（generation / epoch）。
 * 每完成一次会话落地（登录、注册、恢复成功）或清空（注销、重置）就推进一次。
 * 仍在飞行中的恢复请求凭它判断自己是否已经过时：过时的结果必须整体丢弃，不得回写状态。
 *
 * 典型竞态：登录页「重试读取会话」的 `GET /auth/session` 还没返回，用户已经直接登录成功；
 * 旧请求随后带着 401 返回，如果没有代次保护就会把刚登录的会话清成 anonymous。
 */
let sessionEpoch = 0

function applySession(session: Session): SessionUser {
  // 新的会话落地即作废仍在飞行中的恢复请求：旧结果不得覆盖这份更新的会话
  sessionEpoch += 1
  pendingRestore = null
  state.user = session.user
  state.csrfToken = session.csrfToken
  state.status = 'authenticated'
  state.errorMessage = null
  state.errorKind = null
  return session.user
}

function clearSession(
  status: SessionStatus,
  errorMessage: string | null = null,
  errorKind: SessionErrorKind | null = null,
): void {
  // 清空同样推进代次：此前的恢复请求即使随后返回也不再有资格改写状态
  sessionEpoch += 1
  state.user = null
  state.csrfToken = null
  state.status = status
  state.errorMessage = errorMessage
  state.errorKind = errorKind
}

/** 读取会话状态（只读快照，修改请使用导出的动作函数） */
export function useSession(): Readonly<SessionState> {
  return state
}

/** 当前员工，未登录为 null */
export function currentUser(): SessionUser | null {
  return state.user
}

/** 当前 CSRF 令牌，未登录为 null */
export function currentCsrfToken(): string | null {
  return state.csrfToken
}

/** 是否还需要读取会话（已认证或明确匿名时无需再读） */
function shouldRestore(): boolean {
  return state.status === 'unknown' || state.status === 'error'
}

/**
 * 恢复会话。
 * - 并发调用共享同一个请求；
 * - `UNAUTHENTICATED` 视为匿名，其他失败保留 error 状态以便重试；
 * - 已认证时不重复请求；
 * - 请求期间会话若已被别的动作改过（登录、注册、注销、重置），本次结果直接丢弃。
 */
export async function restoreSession(): Promise<SessionUser | null> {
  if (state.status === 'authenticated') {
    return state.user
  }
  if (!shouldRestore()) {
    return null
  }
  if (pendingRestore) {
    return pendingRestore
  }

  const epochAtStart = sessionEpoch
  /** 本次请求自身的引用，`finally` 里用来判断「待清理的登记项还是不是我」 */
  let ownRequest: Promise<SessionUser | null> | null = null
  const request = (async (): Promise<SessionUser | null> => {
    try {
      const session = await requestJson<Session>('/auth/session')
      // 期间已有更新的会话落地（例如用户直接登录成功）：这份结果过期，既不能写状态也不能清空
      if (sessionEpoch !== epochAtStart) {
        return currentUser()
      }
      return applySession(session)
    } catch (error) {
      // 同上：旧请求的失败（401 / 网络错误 / 5xx）都不能污染更新后的会话
      if (sessionEpoch !== epochAtStart) {
        return currentUser()
      }
      const apiError = toApiError(error)
      const unauthenticated = apiError.code === ErrorCode.UNAUTHENTICATED || apiError.status === 401
      if (unauthenticated) {
        clearSession('anonymous')
        return null
      }
      // 没有任何 HTTP 响应才算网络层故障；5xx 或响应无法解析一律归为服务端故障
      const errorKind: SessionErrorKind = isNetworkFailure(apiError) ? 'network' : 'server'
      clearSession('error', apiError.message || '无法读取会话，请检查网络后重试', errorKind)
      return null
    } finally {
      // 只清掉「自己登记的那一个」：旧请求结束时不得把新请求的 promise 引用清掉。
      // 这里按引用判断而不是按代次，因为上面的 clearSession 自身也会推进代次。
      if (ownRequest !== null && pendingRestore === ownRequest) {
        pendingRestore = null
      }
    }
  })()

  ownRequest = request
  pendingRestore = request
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
export async function login(
  username: string,
  password: string,
  hotelId?: string,
): Promise<SessionUser> {
  const payload: LoginInput = hotelId ? { username, password, hotelId } : { username, password }
  const session = await requestJson<Session>('/auth/login', { method: 'POST', body: payload })
  return applySession(session)
}

/**
 * 注销结果。
 * `remoteRevoked` 表示服务端是否确认会话已失效：只有 204（已注销）或 401（会话本就失效）才算确认。
 * 网络失败或 5xx 时本地状态仍会清空（避免继续使用旧令牌），但服务端会话可能依然有效，
 * 共用前台电脑场景下必须提示用户，不能谎报「已退出登录」。
 */
export interface LogoutResult {
  remoteRevoked: boolean
}

/** 服务端未确认注销时的警告文案：本地已退出，但服务端会话可能仍可用 */
export const LOGOUT_PARTIAL_MESSAGE =
  '已退出本机，但服务器会话可能仍然有效；网络恢复后请重新登录并确认已退出'

/**
 * 退出登录。
 * - 服务端返回 204 或 401 → `remoteRevoked: true`（前者已注销，后者会话本就失效）；
 * - 网络失败 / 5xx → `remoteRevoked: false`；
 * - 任何情况下都清除本地状态，避免残留已失效的令牌。
 */
export async function logout(): Promise<LogoutResult> {
  const token = state.csrfToken
  let remoteRevoked = false
  try {
    await requestJson<void>('/auth/logout', {
      method: 'POST',
      headers: token ? { 'X-CSRF-Token': token } : undefined,
    })
    remoteRevoked = true
  } catch (error) {
    const apiError = toApiError(error)
    // 401 说明服务端已不认这份会话，退出的目的已经达成
    remoteRevoked = apiError.status === 401 || apiError.code === ErrorCode.UNAUTHENTICATED
  } finally {
    clearSession('anonymous')
  }
  return { remoteRevoked }
}

/** 测试与登出后重置用：清空内存会话（同时推进代次，作废进行中的恢复请求） */
export function resetSession(): void {
  clearSession('unknown')
  pendingRestore = null
}

/**
 * 凭邀请码注册员工账号（公开接口）。
 * 角色与门店由邀请码决定，成功后与登录走同一套会话落地逻辑，因此无需二次登录。
 * 邀请码无效或账号重复由服务端返回 `fieldErrors`，页面据此回填到对应输入框。
 */
export async function register(input: RegisterInput): Promise<SessionUser> {
  const session = await requestJson<Session>('/auth/register', {
    method: 'POST',
    body: input,
  })
  return applySession(session)
}

/** 没有自动交付渠道时的保守结果：必须由门店经理或运维管理员协助重置 */
const PASSWORD_RESET_UNAVAILABLE: PasswordResetRequestResult = { delivery: 'unavailable' }

/**
 * 归一化找回密码的响应体。
 * 只有拿到可直接使用的 `devToken` 才算 `dev-token`；
 * 空正文、无法解析、字段缺失或形状不符一律按 `unavailable` 处理（保守，绝不谎报已交付）。
 */
function normalizePasswordResetResult(body: unknown): PasswordResetRequestResult {
  if (typeof body !== 'object' || body === null) {
    return { ...PASSWORD_RESET_UNAVAILABLE }
  }
  const devToken = (body as { devToken?: unknown }).devToken
  if (typeof devToken === 'string' && devToken.length > 0) {
    return { delivery: 'dev-token', devToken }
  }
  return { ...PASSWORD_RESET_UNAVAILABLE }
}

/**
 * 申请密码重置（公开接口，避免枚举账号）。
 * 契约固定返回 202：`{ delivery, devToken? }`。
 * `dev-token` 表示开发环境拿到了可用令牌；`unavailable` 表示没有自动交付渠道，
 * 页面必须引导用户联系门店经理或运维管理员，不得承诺「已发送」。
 */
export async function requestPasswordReset(username: string): Promise<PasswordResetRequestResult> {
  const payload: PasswordResetRequestInput = { username }
  try {
    const body = await requestJson<unknown>('/auth/password-reset/request', {
      method: 'POST',
      body: payload,
    })
    return normalizePasswordResetResult(body)
  } catch (error) {
    // 202 是「无正文」的成功响应；解析空 body 会抛 INVALID_RESPONSE，这里按 unavailable 处理
    if (toApiError(error).code === ErrorCode.INVALID_RESPONSE) {
      return { ...PASSWORD_RESET_UNAVAILABLE }
    }
    throw error
  }
}

/**
 * 用一次性令牌重置密码（公开接口），成功为 204。
 * 改密成功后该员工的全部会话失效，因此不写入本地会话，页面引导回登录页。
 */
export async function confirmPasswordReset(input: PasswordResetConfirmInput): Promise<void> {
  await requestJson<void>('/auth/password-reset/confirm', { method: 'POST', body: input })
}
