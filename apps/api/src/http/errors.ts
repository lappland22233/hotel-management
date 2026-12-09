import type { ErrorRequestHandler, RequestHandler } from 'express'

/** 稳定错误码，与 API.md 的错误响应表一致。 */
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
} as const

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode]

export interface ApiErrorOptions {
  status: number
  code: ErrorCodeValue
  message: string
  fieldErrors?: Record<string, string>
  retryAfterSeconds?: number
}

/** 可被统一错误中间件识别的业务错误。message 直接对用户展示。 */
export class ApiError extends Error {
  readonly status: number
  readonly code: ErrorCodeValue
  readonly fieldErrors: Record<string, string> | undefined
  readonly retryAfterSeconds: number | undefined

  constructor(options: ApiErrorOptions) {
    super(options.message)
    this.name = 'ApiError'
    this.status = options.status
    this.code = options.code
    this.fieldErrors = options.fieldErrors
    this.retryAfterSeconds = options.retryAfterSeconds
  }
}

/** 常用错误的构造入口，避免各处重复拼装状态码与文案。 */
export const errors = {
  validation(message: string, fieldErrors?: Record<string, string>): ApiError {
    return new ApiError({ status: 400, code: ErrorCode.VALIDATION_ERROR, message, fieldErrors })
  },
  invalidCredentials(): ApiError {
    return new ApiError({
      status: 401,
      code: ErrorCode.INVALID_CREDENTIALS,
      message: '账号或密码错误',
    })
  },
  unauthenticated(): ApiError {
    return new ApiError({ status: 401, code: ErrorCode.UNAUTHENTICATED, message: '请先登录' })
  },
  forbidden(message = '当前账号无权执行此操作'): ApiError {
    return new ApiError({ status: 403, code: ErrorCode.FORBIDDEN, message })
  },
  csrfInvalid(): ApiError {
    return new ApiError({
      status: 403,
      code: ErrorCode.CSRF_INVALID,
      message: '请求来源或安全令牌校验失败，请刷新后重试',
    })
  },
  notFound(message = '未找到对应资源'): ApiError {
    return new ApiError({ status: 404, code: ErrorCode.NOT_FOUND, message })
  },
  inventoryConflict(message = '所选房型在该区间已无可用库存'): ApiError {
    return new ApiError({ status: 409, code: ErrorCode.INVENTORY_CONFLICT, message })
  },
  roomUnavailable(message = '该房间当前不可办理入住'): ApiError {
    return new ApiError({ status: 409, code: ErrorCode.ROOM_UNAVAILABLE, message })
  },
  invalidState(message: string): ApiError {
    return new ApiError({ status: 409, code: ErrorCode.INVALID_STATE, message })
  },
  duplicateResource(message: string): ApiError {
    return new ApiError({ status: 409, code: ErrorCode.DUPLICATE_RESOURCE, message })
  },
  idempotencyConflict(): ApiError {
    return new ApiError({
      status: 409,
      code: ErrorCode.IDEMPOTENCY_CONFLICT,
      message: '该幂等键已用于不同的请求内容',
    })
  },
  rateLimited(retryAfterSeconds: number): ApiError {
    return new ApiError({
      status: 429,
      code: ErrorCode.RATE_LIMITED,
      message: '尝试过于频繁，请稍后再试',
      retryAfterSeconds,
    })
  },
} as const

export function errorBody(error: ApiError): Record<string, unknown> {
  return {
    code: error.code,
    message: error.message,
    ...(error.fieldErrors ? { fieldErrors: error.fieldErrors } : {}),
  }
}

/** 未匹配到的 /api 路径统一返回 404。 */
export const notFoundHandler: RequestHandler = (_req, res) => {
  res.status(404).json({ code: ErrorCode.NOT_FOUND, message: '接口不存在' })
}

/** 统一错误响应；未知异常不向客户端泄露堆栈或数据库细节。 */
export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (res.headersSent) {
    return
  }

  if (error instanceof ApiError) {
    if (error.retryAfterSeconds !== undefined) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil(error.retryAfterSeconds))))
    }
    res.status(error.status).json(errorBody(error))
    return
  }

  if (error instanceof SyntaxError && 'body' in error) {
    res.status(400).json({
      code: ErrorCode.VALIDATION_ERROR,
      message: '请求体不是合法的 JSON',
    })
    return
  }

  console.error('未处理的服务端错误：', error)
  res.status(500).json({ code: ErrorCode.INTERNAL_ERROR, message: '服务暂时不可用，请稍后重试' })
}
