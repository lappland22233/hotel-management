/**
 * 统一 API 响应与错误契约。
 * 分页列表统一返回 { items, total, page, pageSize }。
 * 错误响应包含稳定的 code 和可展示的 message，字段校验错误可附 fieldErrors。
 */

/** 分页列表响应 */
export interface PaginatedResult<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

/** 错误响应体 */
export interface ApiErrorBody {
  /** 稳定的错误码，供前端按码分支处理 */
  code: string
  /** 可直接展示给用户的中文文案 */
  message: string
  /** 字段校验错误，键为字段名 */
  fieldErrors?: Record<string, string>
}

/** 错误码常量 */
export const ErrorCode = {
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  FORBIDDEN: 'FORBIDDEN',
  CSRF_INVALID: 'CSRF_INVALID',
  NOT_FOUND: 'NOT_FOUND',
  INVENTORY_CONFLICT: 'INVENTORY_CONFLICT',
  ROOM_UNAVAILABLE: 'ROOM_UNAVAILABLE',
  INVALID_STATE: 'INVALID_STATE',
  DUPLICATE_RESOURCE: 'DUPLICATE_RESOURCE',
  IDEMPOTENCY_CONFLICT: 'IDEMPOTENCY_CONFLICT',
  RATE_LIMITED: 'RATE_LIMITED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  NETWORK_ERROR: 'NETWORK_ERROR',
  REQUEST_ABORTED: 'REQUEST_ABORTED',
  INVALID_RESPONSE: 'INVALID_RESPONSE',
  HTTP_ERROR: 'HTTP_ERROR',
} as const

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode]

/** 前端统一抛出的 API 错误 */
export class ApiError extends Error {
  readonly code: string
  readonly status: number
  readonly fieldErrors: Record<string, string>
  readonly retryAfterSeconds: number | undefined

  constructor(options: {
    code: string
    message: string
    status?: number | undefined
    fieldErrors?: Record<string, string> | undefined
    retryAfterSeconds?: number | undefined
  }) {
    super(options.message)
    this.name = 'ApiError'
    this.code = options.code
    this.status = options.status ?? 0
    this.fieldErrors = options.fieldErrors ?? {}
    this.retryAfterSeconds = options.retryAfterSeconds
  }
}

function codeFromStatus(status: number): string {
  switch (status) {
    case 400:
      return ErrorCode.VALIDATION_ERROR
    case 401:
      return ErrorCode.UNAUTHENTICATED
    case 403:
      return ErrorCode.FORBIDDEN
    case 404:
      return ErrorCode.NOT_FOUND
    case 429:
      return ErrorCode.RATE_LIMITED
    default:
      return status >= 500 ? ErrorCode.INTERNAL_ERROR : ErrorCode.HTTP_ERROR
  }
}

const DEFAULT_ERROR_MESSAGE = '请求失败，请稍后重试'

/** 把任意异常归一化为 ApiError，便于页面统一展示与重试 */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) {
    return error
  }
  if (error instanceof DOMException && error.name === 'AbortError') {
    return new ApiError({ code: ErrorCode.REQUEST_ABORTED, message: '请求已取消' })
  }
  return new ApiError({ code: ErrorCode.NETWORK_ERROR, message: DEFAULT_ERROR_MESSAGE })
}

function isApiErrorBody(
  value: unknown,
): value is Pick<ApiErrorBody, 'code' | 'message'> & { fieldErrors?: unknown } {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as ApiErrorBody).code === 'string' &&
    typeof (value as ApiErrorBody).message === 'string'
  )
}

function validFieldErrors(value: unknown): value is Record<string, string> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((entry) => typeof entry === 'string')
  )
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) {
    return undefined
  }
  if (/^\d+$/.test(value)) {
    const seconds = Number(value)
    return Number.isSafeInteger(seconds) ? seconds : undefined
  }
  if (/^[A-Za-z]{3}, /.test(value)) {
    const timestamp = Date.parse(value)
    if (Number.isFinite(timestamp)) {
      return Math.max(0, Math.ceil((timestamp - Date.now()) / 1000))
    }
  }
  return undefined
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT'
  query?: Record<string, string | number | undefined> | undefined
  body?: unknown
  headers?: HeadersInit
  signal?: AbortSignal | undefined
  /** 期望的响应类型，用于 CSV 等非 JSON 响应；默认 `application/json` */
  accept?: string
}

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api/v1'

function buildUrl(path: string, query?: RequestOptions['query']): string {
  const url = `${API_BASE_URL}${path}`
  if (!query) {
    return url
  }
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) {
      search.append(key, String(value))
    }
  }
  const queryString = search.toString()
  return queryString ? `${url}?${queryString}` : url
}

/** 统一发起请求；网络异常归一化为 ApiError，权限与限流交由调用方按码处理 */
async function sendRequest(path: string, options: RequestOptions = {}): Promise<Response> {
  const { method = 'GET', query, signal, body: requestBody } = options
  const headers = new Headers(options.headers)
  headers.set('Accept', options.accept ?? 'application/json')
  if (requestBody !== undefined) {
    headers.set('Content-Type', 'application/json')
  }

  try {
    return await fetch(buildUrl(path, query), {
      method,
      credentials: 'same-origin',
      headers,
      body: requestBody === undefined ? null : JSON.stringify(requestBody),
      signal: signal ?? null,
    })
  } catch (error) {
    throw toApiError(error)
  }
}

/** 把非 2xx 响应（已解析的错误体）转换为 ApiError */
function toResponseError(response: Response, body: unknown): ApiError {
  const errorBody = isApiErrorBody(body) ? body : undefined
  const limited = response.status === 429
  const retryAfterSeconds = limited
    ? parseRetryAfter(response.headers.get('Retry-After'))
    : undefined
  const message =
    errorBody?.message ?? (limited ? '请求过于频繁，请稍后重试' : DEFAULT_ERROR_MESSAGE)
  return new ApiError({
    code: errorBody?.code ?? codeFromStatus(response.status),
    message: retryAfterSeconds ? `${message}（请等待 ${retryAfterSeconds} 秒）` : message,
    status: response.status,
    fieldErrors: validFieldErrors(errorBody?.fieldErrors) ? errorBody.fieldErrors : undefined,
    retryAfterSeconds,
  })
}

/**
 * 发起 JSON 请求并解析响应。
 * 网络异常、非 2xx 响应统一抛出 ApiError，页面据此展示失败态与重试入口。
 */
export async function requestJson<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const response = await sendRequest(path, options)

  if (response.status === 204) {
    return undefined as T
  }

  let body: unknown = null
  try {
    body = await response.json()
  } catch {
    if (response.ok) {
      throw new ApiError({
        code: ErrorCode.INVALID_RESPONSE,
        message: '服务返回的数据无法解析，请稍后重试',
        status: response.status,
      })
    }
  }

  if (!response.ok) {
    throw toResponseError(response, body)
  }

  return body as T
}

/**
 * 发起请求并读取文本响应，用于 CSV 导出。
 * 失败分支与 `requestJson` 保持一致（错误体仍按 JSON 解析），便于页面统一提示。
 */
export async function requestText(path: string, options: RequestOptions = {}): Promise<string> {
  const response = await sendRequest(path, { accept: 'text/csv', ...options })

  if (!response.ok) {
    let body: unknown = null
    try {
      body = await response.json()
    } catch {
      // 非 JSON 错误体：沿用状态码推导文案
    }
    throw toResponseError(response, body)
  }

  if (response.status === 204) {
    return ''
  }
  return response.text()
}
