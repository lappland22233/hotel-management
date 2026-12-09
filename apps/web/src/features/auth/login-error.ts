/**
 * 登录失败文案归一化。
 * 同一原因只给一处提示：网络层失败、服务端异常、凭据错误、限流必须能区分开，
 * 且每条文案都要能指导用户下一步做什么。
 */
import { ApiError, ErrorCode } from '@/shared/api-client'

/** 无法连接服务：后端未启动、断网或请求被网关拦下 */
export const NETWORK_UNAVAILABLE_MESSAGE = '无法连接服务，请确认后端已启动后重试'

/** 会话恢复失败（非网络原因，例如服务端 5xx）时的提示 */
export const RESTORE_FAILED_MESSAGE = '读取登录状态失败，请稍后重试'

/** 凭据错误文案 */
export const INVALID_CREDENTIALS_MESSAGE = '账号或密码错误'

/**
 * 是否属于网络层失败。
 * `status === 0` 表示请求没有拿到任何 HTTP 响应（连接被拒绝、断网、跨域被拦）。
 */
export function isNetworkFailure(error: ApiError): boolean {
  return error.code === ErrorCode.NETWORK_ERROR || error.status === 0
}

/** 是否被限流；文案与倒计时由调用方接管，保持既有行为 */
export function isRateLimited(error: ApiError): boolean {
  return error.code === ErrorCode.RATE_LIMITED || error.status === 429
}

/**
 * 把登录异常翻译成可操作的用户提示。
 * 429 需要启动倒计时，由调用方用 `isRateLimited` 分流，不进入这里。
 */
export function describeLoginError(error: ApiError): string {
  if (error.code === ErrorCode.INVALID_CREDENTIALS || error.status === 401) {
    return INVALID_CREDENTIALS_MESSAGE
  }
  if (isNetworkFailure(error)) {
    return NETWORK_UNAVAILABLE_MESSAGE
  }
  if (error.code === ErrorCode.INTERNAL_ERROR || error.status >= 500) {
    return '服务暂时不可用，请稍后重试'
  }
  return error.message || '登录失败，请稍后重试'
}
