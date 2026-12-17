/**
 * 登录失败文案归一化。
 * 同一原因只给一处提示：网络层失败、服务端异常、凭据错误、限流必须能区分开，
 * 且每条文案都要能指导用户下一步做什么。
 */

/*
 * 模块补充说明（auth/login-error.ts）：
 * 1. 把 ApiError 的 code/status 映射为四类可操作提示：网络不可达 / 服务端异常 / 凭据错误 / 需选门店；
 * 2. isNetworkFailure、isRateLimited 作为「分流依据」，供登录页决定是否启动倒计时或展示网络排查提示；
 * 3. hotelSelectionError 单独处理 400 的 fieldErrors.hotelId：属于字段级可修正错误，
 *    应展示在门店下拉下方而不是顶部错误条；
 * 4. describeLoginError 是最终兜底：任何未识别错误都给一条可读文案，绝不把原始异常抛给用户。
 */
// 引入错误类与错误码常量：按 code 分支可避免仅凭 status 猜测语义
import { ApiError, ErrorCode } from '@/shared/api-client'

/** 无法连接服务：后端未启动、断网或请求被网关拦下 */
// 该文案会引导用户排查环境，因此只在确认为网络层失败时使用
export const NETWORK_UNAVAILABLE_MESSAGE = '无法连接服务，请确认后端已启动后重试'

/** 服务端有响应但失败（5xx、响应无法解析）时的提示，不引导用户排查网络 */
// 与网络失败区分开，避免用户在服务端故障时白费力气排查本地网络
export const SERVER_UNAVAILABLE_MESSAGE = '服务暂时不可用，请稍后重试'

/** 凭据错误文案 */
// 出于安全考虑不区分「账号不存在」与「密码错误」，统一提示，避免账号枚举
export const INVALID_CREDENTIALS_MESSAGE = '账号或密码错误'

/** 同名账号存在于多家门店时的兜底文案（与服务端 `fieldErrors.hotelId` 一致） */
// 服务端未返回具体文案时使用该兜底，保证字段下方仍有提示
export const HOTEL_SELECTION_REQUIRED_MESSAGE = '该账号在多家门店存在，请选择门店'

/**
 * 是否属于网络层失败。
 * `status === 0` 表示请求没有拿到任何 HTTP 响应（连接被拒绝、断网、跨域被拦）。
 */
// 入参：归一化后的 ApiError；返回：是否属于「没拿到响应」的失败
export function isNetworkFailure(error: ApiError): boolean {
  // code 为网络错误，或状态码为 0（无 HTTP 响应）都判定为网络层失败
  return error.code === ErrorCode.NETWORK_ERROR || error.status === 0
}

/** 是否被限流；文案与倒计时由调用方接管，保持既有行为 */
// 入参：ApiError；返回：是否为限流错误（页面据此启动倒计时并禁用提交按钮）
export function isRateLimited(error: ApiError): boolean {
  // code 或 status 任一命中即视为限流，兼容后端未返回稳定 code 的情况
  return error.code === ErrorCode.RATE_LIMITED || error.status === 429
}

/**
 * 是否需要用户补充门店选择。
 * 服务端 400 `VALIDATION_ERROR` 会把原因挂在 `fieldErrors.hotelId`，
 * 这类错误属于「字段可修正」，页面应把它显示在门店下拉下方而不是顶部错误条。
 */
// 入参：ApiError；返回：门店字段的错误文案，非此类错误时返回 null
export function hotelSelectionError(error: ApiError): string | null {
  // 先确认是校验类错误：code 与 status 双重判断，兼容服务端只给其中一种的情况
  if (error.code !== ErrorCode.VALIDATION_ERROR && error.status !== 400) {
    // 不是校验错误，与本函数无关
    return null
  }
  // 取出 hotelId 字段的错误文案
  const message = error.fieldErrors.hotelId
  // 必须是非空字符串才可作为展示文案，避免展示空提示造成困惑
  if (typeof message === 'string' && message.trim().length > 0) {
    // 返回可展示的门店错误文案
    return message
  }
  // 校验错误但未提供 hotelId 文案：交给上层其他分支处理
  return null
}

/**
 * 把登录异常翻译成可操作的用户提示。
 * 429 需要启动倒计时，由调用方用 `isRateLimited` 分流，不进入这里。
 */
// 入参：ApiError；返回：面向用户的可读文案（一定有值）
export function describeLoginError(error: ApiError): string {
  // 凭据错误优先判断：401 也表示未认证，登录场景下等价于账号密码不对
  if (error.code === ErrorCode.INVALID_CREDENTIALS || error.status === 401) {
    // 统一提示账号或密码错误
    return INVALID_CREDENTIALS_MESSAGE
  }
  // 网络层失败：引导用户确认后端是否启动
  if (isNetworkFailure(error)) {
    // 网络不可达文案
    return NETWORK_UNAVAILABLE_MESSAGE
  }
  // 服务端异常：5xx 或显式内部错误码
  if (error.code === ErrorCode.INTERNAL_ERROR || error.status >= 500) {
    // 服务不可用文案（不误导用户排查网络）
    return SERVER_UNAVAILABLE_MESSAGE
  }
  // 其他情况：优先用后端 message，缺失时给通用兜底文案
  return error.message || '登录失败，请稍后重试'
}
