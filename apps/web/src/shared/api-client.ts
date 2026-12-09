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
  /** 请求失败（网络异常或服务端 5xx） */
  REQUEST_FAILED: 'REQUEST_FAILED',
  /** 资源不存在 */
  NOT_FOUND: 'NOT_FOUND',
  /** 参数校验失败 */
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  /** 库存或房态冲突 */
  CONFLICT: 'CONFLICT',
  /** 未认证 */
  UNAUTHORIZED: 'UNAUTHORIZED',
  /** 无权限 */
  FORBIDDEN: 'FORBIDDEN',
} as const

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode]

/** 前端统一抛出的 API 错误 */
export class ApiError extends Error {
  readonly code: string
  readonly status: number
  readonly fieldErrors: Record<string, string>

  constructor(options: {
    code: string
    message: string
    status?: number | undefined
    fieldErrors?: Record<string, string> | undefined
  }) {
    super(options.message)
    this.name = 'ApiError'
    this.code = options.code
    this.status = options.status ?? 0
    this.fieldErrors = options.fieldErrors ?? {}
  }
}

/** 统一处理 401、403、409，其他状态按 code 兜底 */
function codeFromStatus(status: number): string {
  switch (status) {
    case 400:
      return ErrorCode.VALIDATION_FAILED
    case 401:
      return ErrorCode.UNAUTHORIZED
    case 403:
      return ErrorCode.FORBIDDEN
    case 404:
      return ErrorCode.NOT_FOUND
    case 409:
      return ErrorCode.CONFLICT
    default:
      return ErrorCode.REQUEST_FAILED
  }
}

const DEFAULT_ERROR_MESSAGE = '请求失败，请稍后重试'

/** 把任意异常归一化为 ApiError，便于页面统一展示与重试 */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) {
    return error
  }
  if (error instanceof DOMException && error.name === 'AbortError') {
    return new ApiError({ code: ErrorCode.REQUEST_FAILED, message: '请求已取消' })
  }
  return new ApiError({ code: ErrorCode.REQUEST_FAILED, message: DEFAULT_ERROR_MESSAGE })
}

function isApiErrorBody(value: unknown): value is ApiErrorBody {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as ApiErrorBody).code === 'string' &&
    typeof (value as ApiErrorBody).message === 'string'
  )
}

export interface RequestOptions {
  method?: 'GET' | 'POST'
  query?: Record<string, string | number | undefined> | undefined
  signal?: AbortSignal | undefined
}

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? '/api/v1'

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

/**
 * 发起 JSON 请求并解析响应。
 * 网络异常、非 2xx 响应统一抛出 ApiError，页面据此展示失败态与重试入口。
 */
export async function requestJson<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', query, signal } = options

  let response: Response
  try {
    response = await fetch(buildUrl(path, query), {
      method,
      headers: { Accept: 'application/json' },
      signal: signal ?? null,
    })
  } catch (error) {
    throw toApiError(error)
  }

  let body: unknown = null
  try {
    body = await response.json()
  } catch {
    body = null
  }

  if (!response.ok) {
    if (isApiErrorBody(body)) {
      throw new ApiError({
        code: body.code,
        message: body.message,
        status: response.status,
        fieldErrors: body.fieldErrors,
      })
    }
    throw new ApiError({
      code: codeFromStatus(response.status),
      message: DEFAULT_ERROR_MESSAGE,
      status: response.status,
    })
  }

  return body as T
}
