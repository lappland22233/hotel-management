/**
 * 全局会话状态。
 * 所有模块共用这一份会话；CSRF 令牌只保存在内存，绝不写入 localStorage/sessionStorage。
 * 网络失败与会话失效必须可区分：前者可重试，后者引导重新登录。
 */
import { reactive } from 'vue'

import { ApiError, ErrorCode, requestJson, toApiError } from '@/shared/api-client'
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

interface SessionState {
  user: SessionUser | null
  /** CSRF 令牌仅在内存中流转，用于写请求的 X-CSRF-Token */
  csrfToken: string | null
  status: SessionStatus
  /** 恢复失败时的可展示文案 */
  errorMessage: string | null
}

const state = reactive<SessionState>({
  user: null,
  csrfToken: null,
  status: 'unknown',
  errorMessage: null,
})

/** 并发去重：同一时刻只发起一次会话恢复 */
let pendingRestore: Promise<SessionUser | null> | null = null

function applySession(session: Session): SessionUser {
  state.user = session.user
  state.csrfToken = session.csrfToken
  state.status = 'authenticated'
  state.errorMessage = null
  return session.user
}

function clearSession(status: SessionStatus, errorMessage: string | null = null): void {
  state.user = null
  state.csrfToken = null
  state.status = status
  state.errorMessage = errorMessage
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
 * - 已认证时不重复请求。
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

  pendingRestore = (async () => {
    try {
      const session = await requestJson<Session>('/auth/session')
      return applySession(session)
    } catch (error) {
      const apiError = toApiError(error)
      const unauthenticated = apiError.code === ErrorCode.UNAUTHENTICATED || apiError.status === 401
      if (unauthenticated) {
        clearSession('anonymous')
        return null
      }
      clearSession('error', apiError.message || '无法读取会话，请检查网络后重试')
      return null
    } finally {
      pendingRestore = null
    }
  })()

  return pendingRestore
}

/**
 * 登录。
 * 成功后写入内存会话；凭据错误抛 `INVALID_CREDENTIALS`，限流抛 `RATE_LIMITED`。
 */
export async function login(username: string, password: string): Promise<SessionUser> {
  const payload: LoginInput = { username, password }
  const session = await requestJson<Session>('/auth/login', { method: 'POST', body: payload })
  return applySession(session)
}

/**
 * 退出登录。
 * 即使服务端注销失败也要清除本地状态，避免残留已失效的令牌。
 */
export async function logout(): Promise<void> {
  const token = state.csrfToken
  try {
    await requestJson<void>('/auth/logout', {
      method: 'POST',
      headers: token ? { 'X-CSRF-Token': token } : undefined,
    })
  } catch (error) {
    // 网络失败或会话已失效都视为已登出；仅保留日志上下文，不阻断跳转
    if (!(error instanceof ApiError)) {
      throw error
    }
  } finally {
    clearSession('anonymous')
  }
}

/** 测试与登出后重置用：清空内存会话 */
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

/**
 * 申请密码重置（公开接口，避免枚举账号）。
 * 契约固定返回 202；无正文时归一化为空对象。开发环境额外返回 `devToken`，
 * 页面据此展示并预填到重置页，生产环境不会返回该字段。
 */
export async function requestPasswordReset(username: string): Promise<PasswordResetRequestResult> {
  const payload: PasswordResetRequestInput = { username }
  try {
    const body = await requestJson<PasswordResetRequestResult | null>(
      '/auth/password-reset/request',
      { method: 'POST', body: payload },
    )
    return body ?? {}
  } catch (error) {
    // 202 是「无正文」的成功响应；解析空 body 会抛 INVALID_RESPONSE，这里按成功处理
    if (toApiError(error).code === ErrorCode.INVALID_RESPONSE) {
      return {}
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
