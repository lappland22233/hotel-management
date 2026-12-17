/**
 * 模块职责（http/errors.ts）：统一错误模型 + 统一错误响应。
 *
 * 设计目标：
 * 1. 稳定错误码：ErrorCode 的每个值与 API.md 的错误响应表一一对应。前端按 code 分支，
 *    绝不依赖中文文案（文案可以改，code 不可改，否则会破坏客户端契约）。
 * 2. 单一出口：所有业务失败都 throw ApiError，由 errorHandler 统一转成
 *    { code, message, fieldErrors? } 的 JSON，路由代码里不再出现 res.status().json() 的错误分支。
 * 3. 安全兜底：非 ApiError 的未知异常只写服务端日志，对外统一 500 + 通用文案，
 *    绝不泄露堆栈、SQL 语句或表结构。
 * 4. 协议细节：限流错误自动补标准 Retry-After 响应头；JSON 解析失败映射为 400 而不是 500。
 *
 * 中间件注册顺序（见 app.ts）：所有路由 → notFoundHandler → errorHandler。
 */
// 只引类型：ErrorRequestHandler 是四参数错误中间件签名，RequestHandler 是普通中间件签名。
import type { ErrorRequestHandler, RequestHandler } from 'express'

/** 稳定错误码，与 API.md 的错误响应表一致。 */
// 用 as const 的对象字面量而非 enum：既能当值使用（ErrorCode.NOT_FOUND），
// 又能用 (typeof ErrorCode)[keyof typeof ErrorCode] 反推出联合类型，且编译产物是普通对象，无 enum 的额外运行时代码。
export const ErrorCode = {
  // 400：body / query 未通过 Zod 校验，通常附带 fieldErrors 指明具体字段。
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  // 401：登录时账号或密码错误（与 UNAUTHENTICATED 分开，前端可提示「密码错误」而不是直接跳登录页）。
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  // 401：没有有效会话（未登录 / 会话过期 / 员工已被停用）。
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  // 403：已登录但角色或权限点不足（RBAC 拦截）。
  FORBIDDEN: 'FORBIDDEN',
  // 403：Origin 非同源 或 X-CSRF-Token 不匹配（CSRF 防护命中）。
  CSRF_INVALID: 'CSRF_INVALID',
  // 404：资源不存在；跨门店访问同样用它，避免泄露其他门店的数据是否存在。
  NOT_FOUND: 'NOT_FOUND',
  // 409：房型库存在所选区间不足（防超卖，常出现在下单 / 改单）。
  INVENTORY_CONFLICT: 'INVENTORY_CONFLICT',
  // 409：房间当前状态不允许本次操作（未打扫、已占用、维修中等）。
  ROOM_UNAVAILABLE: 'ROOM_UNAVAILABLE',
  // 409：资源状态机不允许该迁移（如已退房再退房、已取消再确认）。
  INVALID_STATE: 'INVALID_STATE',
  // 409：唯一约束冲突（重复用户名、重复房号、同门店同名房型等）。
  DUPLICATE_RESOURCE: 'DUPLICATE_RESOURCE',
  // 409：同一个 Idempotency-Key 被用于不同的请求内容（见 http/idempotency.ts）。
  IDEMPOTENCY_CONFLICT: 'IDEMPOTENCY_CONFLICT',
  // 429：触发限流（登录 / 找回密码连续失败），配合 Retry-After 让客户端退避。
  RATE_LIMITED: 'RATE_LIMITED',
  // 500：未预期的服务端异常，对外只给通用文案。
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const

// 由常量对象反推出的字符串字面量联合类型（即全部合法错误码），用于约束 ApiError.code 的取值。
export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode]

// ApiErrorOptions：构造 ApiError 的入参，字段与错误响应契约一一对应。
export interface ApiErrorOptions {
  // HTTP 状态码（400/401/403/404/409/429/500），决定客户端与网关的通用处理路径。
  status: number
  // 稳定错误码，前端据此做分支判断。
  code: ErrorCodeValue
  // 面向终端用户的中文文案，直接展示，不含任何技术细节。
  message: string
  // 可选：字段级错误，键为表单字段路径（如 'roomTypeId' 或 'guests.0.name'）。
  fieldErrors?: Record<string, string>
  // 可选：仅限流场景使用，用于生成 Retry-After 响应头，告诉客户端多久后可以重试。
  retryAfterSeconds?: number
}

/** 可被统一错误中间件识别的业务错误。message 直接对用户展示。 */
// 继承内置 Error：既能被 throw / catch，又能被 express 错误中间件按 instanceof 精确识别。
// 约定：字段全部 readonly，错误对象创建后不可变，避免在中间件链中被意外改写导致状态码与错误码错配。
export class ApiError extends Error {
  // HTTP 状态码，errorHandler 用它设置响应状态行。
  readonly status: number
  // 稳定错误码，写入响应体的 code 字段。
  readonly code: ErrorCodeValue
  // 字段级错误；缺失时为 undefined（此时响应体里不出现该键）。
  readonly fieldErrors: Record<string, string> | undefined
  // 限流剩余秒数；缺失说明这不是限流错误。
  readonly retryAfterSeconds: number | undefined

  // 构造器：把 options 摊平到实例上；不直接持有 options 对象，减少外部通过引用改写字段的可能。
  constructor(options: ApiErrorOptions) {
    // 调用 Error 构造器：设置 this.message 并生成堆栈（便于服务端排查问题）。
    super(options.message)
    // 覆盖 name，日志里一眼能看出这是业务错误，而不是意外抛出的异常。
    this.name = 'ApiError'
    // 以下四个字段在构造时固化（readonly），之后只读。
    // 状态码：错误中间件据此写响应状态行。
    this.status = options.status
    // 错误码：写进响应体，前端据此分支。
    this.code = options.code
    // 字段级错误：透传给前端做表单高亮。
    this.fieldErrors = options.fieldErrors
    // 限流剩余秒数：透传给 Retry-After 响应头。
    this.retryAfterSeconds = options.retryAfterSeconds
  }
}

/** 常用错误的构造入口，避免各处重复拼装状态码与文案。 */
// 用工厂集合而不是让各处 new ApiError({...}) 的原因：
// ① 状态码与错误码的搭配只在本文件定义一次，改契约时只改这一处；
// ② 默认中文文案集中管理，业务代码只关心「判断条件」，不关心「怎么拼错误」。
// 每个方法都返回新实例（不共享单例）：ApiError 带堆栈，复用一个实例会丢失真实抛出位置。
export const errors = {
  // 400 参数校验失败：message 是整体提示，fieldErrors 是逐字段提示（通常来自 Zod）。
  validation(message: string, fieldErrors?: Record<string, string>): ApiError {
    // 直接透传；fieldErrors 为 undefined 时，errorBody 会省略该键。
    return new ApiError({ status: 400, code: ErrorCode.VALIDATION_ERROR, message, fieldErrors })
  },
  // 401 登录失败：刻意不区分「账号不存在」与「密码错误」，防止攻击者借此枚举账号。
  invalidCredentials(): ApiError {
    // 使用通用文案，避免通过不同提示反推账号是否存在。
    return new ApiError({
      // HTTP 401：认证失败。
      status: 401,
      // 固定错误码 INVALID_CREDENTIALS：前端据此提示「账号或密码错误」而不是直接跳登录页。
      code: ErrorCode.INVALID_CREDENTIALS,
      // 这句中文会直接展示在登录页；连续失败还会被 rate-limit.ts 计数并最终转为 429。
      message: '账号或密码错误',
    })
  },
  // 401 未登录 / 会话失效：前端收到后应跳转登录页并清空本地状态。
  unauthenticated(): ApiError {
    // 固定 401 + UNAUTHENTICATED，与「密码错误」区分开。
    return new ApiError({ status: 401, code: ErrorCode.UNAUTHENTICATED, message: '请先登录' })
  },
  // 403 权限不足：默认文案通用；特殊场景（如跨门店访问）可传更具体的说明。
  forbidden(message = '当前账号无权执行此操作'): ApiError {
    // 403 + FORBIDDEN。
    return new ApiError({ status: 403, code: ErrorCode.FORBIDDEN, message })
  },
  // 403 CSRF 校验失败：Origin 不同源 或 X-CSRF-Token 不匹配；提示刷新重试（刷新会拿到新令牌）。
  csrfInvalid(): ApiError {
    return new ApiError({
      // 用 403 而不是 401：身份本身有效，被拒绝的是「这次请求的来源 / 令牌」。
      status: 403,
      // 统一错误码 CSRF_INVALID，方便前端区分「需要重新登录」与「需要刷新页面」。
      code: ErrorCode.CSRF_INVALID,
      // 文案不说明具体是哪一项校验失败，避免给攻击者提供反馈。
      message: '请求来源或安全令牌校验失败，请刷新后重试',
    })
  },
  // 404 资源不存在：跨门店访问也用它，隐藏资源是否真实存在。
  notFound(message = '未找到对应资源'): ApiError {
    // 404 + NOT_FOUND；默认文案可被更精确的场景覆盖。
    return new ApiError({ status: 404, code: ErrorCode.NOT_FOUND, message })
  },
  // 409 库存冲突：下单 / 改单时目标房型在区间内可售房量不足（防超卖）。
  inventoryConflict(message = '所选房型在该区间已无可用库存'): ApiError {
    // 409 + INVENTORY_CONFLICT。
    return new ApiError({ status: 409, code: ErrorCode.INVENTORY_CONFLICT, message })
  },
  // 409 房间不可用：房间状态（脏房 / 维修 / 已入住）不允许本次操作。
  roomUnavailable(message = '该房间当前不可办理入住'): ApiError {
    // 409 + ROOM_UNAVAILABLE。
    return new ApiError({ status: 409, code: ErrorCode.ROOM_UNAVAILABLE, message })
  },
  // 409 状态机非法迁移：例如已退房的订单再次退房、已取消的预订再确认。message 需说明当前状态与期望状态。
  invalidState(message: string): ApiError {
    // 409 + INVALID_STATE。
    return new ApiError({ status: 409, code: ErrorCode.INVALID_STATE, message })
  },
  // 409 唯一约束冲突：数据库 UNIQUE 索引命中时的友好包装（用户名、房号、同店同名房型等）。
  duplicateResource(message: string): ApiError {
    // 409 + DUPLICATE_RESOURCE。
    return new ApiError({ status: 409, code: ErrorCode.DUPLICATE_RESOURCE, message })
  },
  // 409 幂等键冲突：同一个 Idempotency-Key 配上不同请求体；必须拒绝而不是猜测意图。
  idempotencyConflict(): ApiError {
    return new ApiError({
      // HTTP 409：与既有幂等记录冲突。
      status: 409,
      // 固定错误码 IDEMPOTENCY_CONFLICT，与 idempotency.ts 里 request_hash 不一致时的判定对应。
      code: ErrorCode.IDEMPOTENCY_CONFLICT,
      // 文案说明「键被复用于不同内容」，便于调用方排查自身重试逻辑。
      message: '该幂等键已用于不同的请求内容',
    })
  },
  // 429 限流：retryAfterSeconds 会被 errorHandler 写进 Retry-After 头，客户端据此退避。
  rateLimited(retryAfterSeconds: number): ApiError {
    return new ApiError({
      // HTTP 429：触发限流。
      status: 429,
      // 固定错误码 RATE_LIMITED（用 429 而非 403：HTTP 语义上表示「稍后重试即可成功」）。
      code: ErrorCode.RATE_LIMITED,
      // 文案不透露剩余尝试次数，也不透露账号是否存在。
      message: '尝试过于频繁，请稍后再试',
      // 透传剩余等待秒数（由 rate-limit.ts 的窗口计算得出）。
      retryAfterSeconds,
    })
  },
} as const

// 把 ApiError 序列化为响应体：只保留 code / message / fieldErrors。
// 刻意不输出 status（已在状态行）与 retryAfterSeconds（已在响应头），避免同一信息两处出现。
// 返回 Record<string, unknown> 而不是具体接口，是为了后续新增可选字段时不破坏既有调用方。
export function errorBody(error: ApiError): Record<string, unknown> {
  // 逐字段拼装响应体。
  return {
    // 稳定错误码：前端分支的唯一依据。
    code: error.code,
    // 用户可见文案。
    message: error.message,
    // 条件展开：fieldErrors 为 undefined 时不产生该键，保证响应体干净（不会出现 "fieldErrors": undefined）。
    ...(error.fieldErrors ? { fieldErrors: error.fieldErrors } : {}),
  }
}

/** 未匹配到的 /api 路径统一返回 404。 */
// 挂载在全部 API 路由之后、errorHandler 之前：任何没被路由匹配的路径都落到这里。
// 不用 express 默认的 HTML 404，是为了让前端拿到的始终是 JSON 错误体，处理逻辑统一。
export const notFoundHandler: RequestHandler = (_req, res) => {
  // 返回固定 JSON：保留稳定错误码以便前端统一处理，文案特意区别于 errors.notFound 的默认值（这里强调「路径不存在」）。
  res.status(404).json({ code: ErrorCode.NOT_FOUND, message: '接口不存在' })
}

/** 统一错误响应；未知异常不向客户端泄露堆栈或数据库细节。 */
// express 的错误中间件必须声明 4 个形参才会被识别为错误处理器；_next 未使用但不能省略。
// 处理优先级：ApiError（业务错误）→ JSON 解析语法错误 → 其它未知异常（500）。
export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  // 响应头已发出（如流式响应中途出错）：不能再改状态码或写 body，直接返回交给 express 关闭连接。
  if (res.headersSent) {
    // 提前退出，避免触发 "headers already sent" 的二次写错误。
    return
  }

  // 业务错误：状态码与错误码都由 ApiError 自带，这里只负责输出，不做任何映射。
  if (error instanceof ApiError) {
    // 限流错误：补标准 Retry-After 响应头，网关与客户端可据此自动退避。
    if (error.retryAfterSeconds !== undefined) {
      // 至少 1 秒（ceil 后可能得到 0），因为 Retry-After: 0 会被视为无效值。
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil(error.retryAfterSeconds))))
    }
    // 写状态行 + JSON 响应体；fieldErrors 存在时会一并带出。
    res.status(error.status).json(errorBody(error))
    // 处理完毕。
    return
  }

  // express.json() 在请求体不是合法 JSON 时抛出 SyntaxError（带 body 属性），单独映射为 400。
  if (error instanceof SyntaxError && 'body' in error) {
    // 用 400 VALIDATION_ERROR 而不是 500：这是客户端问题，不该计入服务端故障。
    res.status(400).json({
      // 与错误码表保持一致，前端可统一提示「请求格式错误」。
      code: ErrorCode.VALIDATION_ERROR,
      // 不把原始解析错误文本暴露给客户端（其中可能包含请求片段）。
      message: '请求体不是合法的 JSON',
    })
    // 结束。
    return
  }

  // 未预期异常：只记录到服务端日志，绝不把消息 / 堆栈 / SQL 细节返回给客户端。
  console.error('未处理的服务端错误：', error)
  // 统一 500 + 通用文案，客户端可提示稍后重试；具体原因需查服务端日志。
  res.status(500).json({ code: ErrorCode.INTERNAL_ERROR, message: '服务暂时不可用，请稍后重试' })
}
