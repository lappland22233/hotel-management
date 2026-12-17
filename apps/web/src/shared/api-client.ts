/**
 * 统一 API 响应与错误契约。
 * 分页列表统一返回 { items, total, page, pageSize }。
 * 错误响应包含稳定的 code 和可展示的 message，字段校验错误可附 fieldErrors。
 */

/*
 * 模块补充说明（shared/api-client.ts）：
 * 1. 定义全站共享的接口类型：分页结果 PaginatedResult、错误体 ApiErrorBody、请求配置 RequestOptions；
 * 2. 定义统一错误类 ApiError 与错误码常量表 ErrorCode，让页面能按 code 做分支处理；
 * 3. 提供 requestJson / requestText 两个请求入口：前者解析 JSON，后者用于 CSV 等文本响应；
 * 4. 把网络异常、非 2xx 响应、无法解析的响应体统一归一化为 ApiError，页面只需处理一种错误形态；
 * 5. 负责拼接带查询参数的请求地址，并默认携带同源 Cookie（会话鉴权依赖 Cookie）。
 */

/** 分页列表响应 */
// 泛型接口：T 为列表元素类型；后端所有分页接口都返回这个形状，前端可复用同一套渲染与翻页逻辑
export interface PaginatedResult<T> {
  // 当前页数据集合
  items: T[]
  // 满足查询条件的总条数，用于计算总页数与展示「共 N 条」
  total: number
  // 当前页码（从 1 开始）
  page: number
  // 每页条数，与请求参数保持一致，便于前端做页码校验
  pageSize: number
}

/** 错误响应体 */
// 后端约定的错误响应结构，前端按此解析后包装成 ApiError
export interface ApiErrorBody {
  /** 稳定的错误码，供前端按码分支处理 */
  // 例如 VALIDATION_ERROR / FORBIDDEN，值是稳定的字符串，便于与后端约定对齐
  code: string
  /** 可直接展示给用户的中文文案 */
  // 后端已本地化的提示语，前端可直接放入提示条，无需再维护错误码文案表
  message: string
  /** 字段校验错误，键为字段名 */
  // 表单校验失败时返回，形如 { roomNo: '房间号已存在' }，供表单逐字段标红
  fieldErrors?: Record<string, string>
}

/** 错误码常量 */
// 用 as const 冻结字面量类型，使 ErrorCodeValue 能得到精确的联合类型而非 string
export const ErrorCode = {
  // 参数/表单校验失败（通常对应 HTTP 400）
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  // 登录凭证错误（用户名或密码不正确）
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  // 未认证：未登录或会话已过期（对应 HTTP 401）
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  // 已认证但权限不足（对应 HTTP 403）
  FORBIDDEN: 'FORBIDDEN',
  // CSRF 令牌校验失败，需刷新页面重新获取令牌后重试
  CSRF_INVALID: 'CSRF_INVALID',
  // 资源不存在（对应 HTTP 404）
  NOT_FOUND: 'NOT_FOUND',
  // 库存冲突：可售房量不足以支撑本次操作（超卖保护）
  INVENTORY_CONFLICT: 'INVENTORY_CONFLICT',
  // 房间不可用：房间处于维修、停用或被占用等状态
  ROOM_UNAVAILABLE: 'ROOM_UNAVAILABLE',
  // 状态非法：当前订单/房态不允许执行该动作（状态机校验失败）
  INVALID_STATE: 'INVALID_STATE',
  // 资源重复：如重复创建同一编号的房间/房型
  DUPLICATE_RESOURCE: 'DUPLICATE_RESOURCE',
  // 幂等键冲突：同一幂等键携带了不同的请求内容
  IDEMPOTENCY_CONFLICT: 'IDEMPOTENCY_CONFLICT',
  // 触发限流（对应 HTTP 429），通常附带 Retry-After
  RATE_LIMITED: 'RATE_LIMITED',
  // 服务端内部错误（对应 5xx）
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  // 网络层错误：请求未能到达服务端（断网、DNS 失败、后端未启动）
  NETWORK_ERROR: 'NETWORK_ERROR',
  // 请求被主动取消（AbortController 触发）
  REQUEST_ABORTED: 'REQUEST_ABORTED',
  // 响应无法解析：返回内容不符合约定的 JSON 结构
  INVALID_RESPONSE: 'INVALID_RESPONSE',
  // 其他 HTTP 错误：状态码无法映射到更具体的语义时使用
  HTTP_ERROR: 'HTTP_ERROR',
} as const

// 由常量对象反推所有错误码字面量的联合类型，供函数签名与类型收窄使用
export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode]

/** 前端统一抛出的 API 错误 */
// 继承原生 Error 以便 try/catch 与堆栈信息可用；额外携带 code/status/fieldErrors/retryAfterSeconds
export class ApiError extends Error {
  // 稳定错误码，页面用它做分支判断（如 UNAUTHENTICATED 时跳登录）
  readonly code: string
  // HTTP 状态码；网络层失败时为 0，便于区分「没收到响应」与「收到了错误响应」
  readonly status: number
  // 字段级校验错误映射，键为字段名，值为可直接展示的提示文案
  readonly fieldErrors: Record<string, string>
  // 限流场景下的建议等待秒数；其他场景为 undefined，页面据此决定是否展示倒计时
  readonly retryAfterSeconds: number | undefined

  // 构造函数：统一收口所有错误字段，避免各调用点各自拼装
  constructor(options: {
    // 错误码（建议取 ErrorCode 中的值）
    code: string
    // 可直接展示给用户的中文文案
    message: string
    // HTTP 状态码，可省略，省略时按 0（网络层失败）处理
    status?: number | undefined
    // 字段校验错误映射，可省略
    fieldErrors?: Record<string, string> | undefined
    // 建议重试等待秒数，可省略
    retryAfterSeconds?: number | undefined
  }) {
    // 把文案交给父类，使 error.message 与常规 Error 行为一致
    super(options.message)
    // 指定 name 便于日志/调试时识别错误类型（压缩后 instanceof 可能失效时仍有线索）
    this.name = 'ApiError'
    // 保存错误码
    this.code = options.code
    // 保存状态码：未提供时置 0，表示没有拿到 HTTP 响应
    this.status = options.status ?? 0
    // 保存字段错误：未提供时给空对象，调用方可直接展开使用而不必判空
    this.fieldErrors = options.fieldErrors ?? {}
    // 保存限流等待时间（可能为 undefined）
    this.retryAfterSeconds = options.retryAfterSeconds
  }
}

// 根据 HTTP 状态码推导错误码：后端未返回错误体时的兜底映射，保证前端始终有稳定 code 可用
function codeFromStatus(status: number): string {
  // 逐种常见状态码映射到业务错误码
  switch (status) {
    // 400：请求参数/校验问题
    case 400:
      // 归入校验错误，便于复用表单错误展示逻辑
      return ErrorCode.VALIDATION_ERROR
    // 401：未认证（未登录或会话失效）
    case 401:
      // 归入未认证，触发登录跳转
      return ErrorCode.UNAUTHENTICATED
    // 403：权限不足
    case 403:
      // 归入无权限，跳 403 页面
      return ErrorCode.FORBIDDEN
    // 404：资源不存在
    case 404:
      // 归入未找到，页面展示空态
      return ErrorCode.NOT_FOUND
    // 429：触发限流
    case 429:
      // 归入限流，提示稍后重试
      return ErrorCode.RATE_LIMITED
    // 其他状态码
    default:
      // 5xx 视为服务端内部错误，其余视为通用 HTTP 错误
      return status >= 500 ? ErrorCode.INTERNAL_ERROR : ErrorCode.HTTP_ERROR
  }
}

// 默认错误文案：没有任何可用提示时兜底，避免向用户展示空消息
const DEFAULT_ERROR_MESSAGE = '请求失败，请稍后重试'

/** 把任意异常归一化为 ApiError，便于页面统一展示与重试 */
// 入参：catch 到的 unknown；返回：必定是 ApiError 实例，页面无需再做类型判断
export function toApiError(error: unknown): ApiError {
  // 已经是 ApiError 时原样返回，避免重复包装丢失原始状态码与字段错误
  if (error instanceof ApiError) {
    // 直接复用
    return error
  }
  // 请求被 AbortController 取消：单独归类，页面通常静默处理而不是弹错误
  if (error instanceof DOMException && error.name === 'AbortError') {
    // 返回取消错误，code 便于调用方区分「用户主动取消」
    return new ApiError({ code: ErrorCode.REQUEST_ABORTED, message: '请求已取消' })
  }
  // 其余情况（断网、DNS 失败、后端未启动、fetch 抛错）统一视为网络层失败
  return new ApiError({ code: ErrorCode.NETWORK_ERROR, message: DEFAULT_ERROR_MESSAGE })
}

// 类型守卫：判断任意值是否符合后端错误体的最小结构（至少含字符串 code 与 message）
function isApiErrorBody(
  value: unknown,
): value is Pick<ApiErrorBody, 'code' | 'message'> & { fieldErrors?: unknown } {
  // 必须是非 null 对象，且 code/message 均为字符串，才认为可安全读取
  return (
    // 排除原始类型与 null
    typeof value === 'object' &&
    // 排除 null（typeof null === 'object'）
    value !== null &&
    // code 必须是字符串
    typeof (value as ApiErrorBody).code === 'string' &&
    // message 必须是字符串
    typeof (value as ApiErrorBody).message === 'string'
  )
}

// 类型守卫：判断 fieldErrors 是否为「值为字符串」的普通对象，防止脏数据进入表单展示
function validFieldErrors(value: unknown): value is Record<string, string> {
  // 非 null 对象、非数组，且所有值都是字符串，才接受
  return (
    // 必须是对象
    typeof value === 'object' &&
    // 排除 null
    value !== null &&
    // 数组不符合键值映射语义，排除
    !Array.isArray(value) &&
    // 逐项校验值类型，确保表单可直接渲染
    Object.values(value).every((entry) => typeof entry === 'string')
  )
}

// 解析 Retry-After 响应头：HTTP 规范允许「秒数」或「HTTP 日期」两种格式，需都支持
function parseRetryAfter(value: string | null): number | undefined {
  // 头不存在或为空字符串时无法解析
  if (!value) {
    // 返回 undefined 表示没有可用等待时间
    return undefined
  }
  // 纯数字形式：直接表示需等待的秒数
  if (/^\d+$/.test(value)) {
    // 转成数字
    const seconds = Number(value)
    // 仅接受安全整数，避免超大数值导致后续展示异常
    return Number.isSafeInteger(seconds) ? seconds : undefined
  }
  // HTTP 日期形式（如 Wed, 21 Oct 2015 07:28:00 GMT），粗略用前三个字母加逗号识别
  if (/^[A-Za-z]{3}, /.test(value)) {
    // 解析为时间戳（毫秒）
    const timestamp = Date.parse(value)
    // 解析成功才继续换算
    if (Number.isFinite(timestamp)) {
      // 算出与当前时间的差值并向上取整为秒，负数按 0 处理（时间已过则无需等待）
      return Math.max(0, Math.ceil((timestamp - Date.now()) / 1000))
    }
  }
  // 其他无法识别的格式，忽略该头
  return undefined
}

// 请求可选配置：统一业务层调用方式，减少各处重复拼装 fetch 参数
export interface RequestOptions {
  // HTTP 方法，仅允许项目实际用到的四种；默认 GET
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT'
  // 查询参数：值为 undefined 的键会被跳过，便于按需传可选筛选条件
  query?: Record<string, string | number | undefined> | undefined
  // 请求体对象：存在时序列化为 JSON 并自动补 Content-Type
  body?: unknown
  // 自定义请求头（如 CSRF token、幂等键），会与默认头合并
  headers?: HeadersInit
  // 取消信号：页面卸载或用户取消时中断请求，避免竞态与资源浪费
  signal?: AbortSignal | undefined
  /** 期望的响应类型，用于 CSV 等非 JSON 响应；默认 `application/json` */
  // 写入 Accept 头，让后端据此决定返回格式（如导出接口返回 text/csv）
  accept?: string
}

// 接口基地址：优先读取环境变量，未配置时回落到开发代理路径 /api/v1（与 vite 代理规则一致）
const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api/v1'

// 拼接最终请求地址：基地址 + 业务路径 + 序列化后的查询串
function buildUrl(path: string, query?: RequestOptions['query']): string {
  // 先拼基地址与路径，业务层只传形如 '/rooms/123' 的相对路径
  const url = `${API_BASE_URL}${path}`
  // 无查询参数时直接返回，避免产生多余的 '?'
  if (!query) {
    // 返回不带查询串的地址
    return url
  }
  // 使用 URLSearchParams 负责转义特殊字符（中文、空格等）
  const search = new URLSearchParams()
  // 遍历查询参数表
  for (const [key, value] of Object.entries(query)) {
    // 跳过未赋值的可选参数，保证「不传」与「传 undefined」语义一致
    if (value !== undefined) {
      // 统一转字符串后追加，数字类型参数也能正确序列化
      search.append(key, String(value))
    }
  }
  // 得到已编码的查询串
  const queryString = search.toString()
  // 有内容才拼接 '?'，否则保持地址干净
  return queryString ? `${url}?${queryString}` : url
}

/** 统一发起请求；网络异常归一化为 ApiError，权限与限流交由调用方按码处理 */
// 入参：业务路径与可选请求配置；返回：原始 Response，由上层决定如何解析
async function sendRequest(path: string, options: RequestOptions = {}): Promise<Response> {
  // 解构出常用配置并给 method 设默认值；body 重命名以避开全局同名对象
  const { method = 'GET', query, signal, body: requestBody } = options
  // 基于调用方传入的头构造 Headers 实例，便于后续安全地增删改
  const headers = new Headers(options.headers)
  // 设置 Accept：默认要 JSON，导出接口可显式要求 text/csv
  headers.set('Accept', options.accept ?? 'application/json')
  // 仅在确实有请求体时才声明 JSON 内容类型，避免 GET 请求带无意义的 Content-Type
  if (requestBody !== undefined) {
    // 告知后端按 JSON 解析请求体
    headers.set('Content-Type', 'application/json')
  }

  // 包一层 try/catch：把 fetch 抛出的底层异常转成项目统一的 ApiError
  try {
    // 发起请求并返回原始 Response（不在此处判断状态码，交给上层按场景处理）
    return await fetch(buildUrl(path, query), {
      // 请求方法
      method,
      // 同源携带 Cookie：会话鉴权基于 Cookie，跨源请求不带凭证可减少 CSRF 面
      credentials: 'same-origin',
      // 合并后的请求头
      headers,
      // 无请求体时显式传 null，避免把 undefined 序列化进请求
      body: requestBody === undefined ? null : JSON.stringify(requestBody),
      // 取消信号：未提供时置 null，保持 fetch 参数形态稳定
      signal: signal ?? null,
    })
  } catch (error) {
    // 归一化为 ApiError 后抛出，调用方只需处理一种错误类型
    throw toApiError(error)
  }
}

/** 把非 2xx 响应（已解析的错误体）转换为 ApiError */
// 入参：原始响应与已尝试解析的响应体；返回：填充了 code/status/字段错误/限流信息的 ApiError
function toResponseError(response: Response, body: unknown): ApiError {
  // 只有结构合法时才按后端错误体读取，否则走状态码兜底映射
  const errorBody = isApiErrorBody(body) ? body : undefined
  // 是否被限流（429），限流需要额外解析 Retry-After 并提示等待时间
  const limited = response.status === 429
  // 限流时解析 Retry-After 头，非限流场景不必解析
  const retryAfterSeconds = limited
    ? parseRetryAfter(response.headers.get('Retry-After'))
    : undefined
  // 文案优先级：后端 message > 限流专用提示 > 默认兜底文案，保证用户总能看到可读信息
  const message =
    errorBody?.message ?? (limited ? '请求过于频繁，请稍后重试' : DEFAULT_ERROR_MESSAGE)
  // 构造统一错误对象
  return new ApiError({
    // 错误码：优先用后端返回的，缺失时按状态码推导
    code: errorBody?.code ?? codeFromStatus(response.status),
    // 有等待秒数时把秒数拼进文案，让用户明确知道要等多久
    message: retryAfterSeconds ? `${message}（请等待 ${retryAfterSeconds} 秒）` : message,
    // 保留原始状态码，供调用方按 401/403/429 做差异化处理
    status: response.status,
    // 字段校验错误仅在格式合法时透传，避免脏数据破坏表单渲染
    fieldErrors: validFieldErrors(errorBody?.fieldErrors) ? errorBody.fieldErrors : undefined,
    // 透出限流等待时间，页面可用于倒计时禁用按钮
    retryAfterSeconds,
  })
}

/**
 * 发起 JSON 请求并解析响应。
 * 网络异常、非 2xx 响应统一抛出 ApiError，页面据此展示失败态与重试入口。
 */
// 泛型 T 为期望的响应体类型，由调用方按接口契约声明
export async function requestJson<T>(path: string, options: RequestOptions = {}): Promise<T> {
  // 先发送请求，拿到原始响应
  const response = await sendRequest(path, options)

  // 204 No Content：表示成功但没有响应体（如删除成功），直接返回 undefined
  if (response.status === 204) {
    // 用 as T 断言以满足泛型签名，调用方对无返回体接口应声明为 void
    return undefined as T
  }

  // 预置 null：解析失败且不是 ok 响应时，错误体为空，后续按状态码兜底
  let body: unknown = null
  // 解析 JSON 可能因空响应、HTML 错误页等失败，需要单独兜住
  try {
    // 读取并解析响应体
    body = await response.json()
  } catch {
    // 响应成功但内容无法解析：属于契约破坏，抛出可诊断的错误而不是静默返回 null
    if (response.ok) {
      // 明确提示「服务返回的数据无法解析」，便于用户重试与开发排查
      throw new ApiError({
        // 专用错误码，调用方可与网络错误区分
        code: ErrorCode.INVALID_RESPONSE,
        // 面向用户的可读提示
        message: '服务返回的数据无法解析，请稍后重试',
        // 保留状态码（通常是 200/2xx）
        status: response.status,
      })
    }
  }

  // 非 2xx：统一转换并抛出 ApiError，包括 401/403/429/5xx 等
  if (!response.ok) {
    // body 可能为 null（解析失败），toResponseError 会按状态码兜底映射
    throw toResponseError(response, body)
  }

  // 成功分支：按调用方声明的类型返回解析结果
  return body as T
}

/**
 * 发起请求并读取文本响应，用于 CSV 导出。
 * 失败分支与 `requestJson` 保持一致（错误体仍按 JSON 解析），便于页面统一提示。
 */
// 入参同 requestJson；返回原始文本（CSV 内容），由调用方负责下载或解析
export async function requestText(path: string, options: RequestOptions = {}): Promise<string> {
  // 默认声明接受 text/csv；放在前面以便调用方可用 options 覆盖
  const response = await sendRequest(path, { accept: 'text/csv', ...options })

  // 失败响应：后端通常返回 JSON 错误体，因此仍按 JSON 解析以复用统一提示
  if (!response.ok) {
    // 预置 null，解析失败时按状态码兜底
    let body: unknown = null
    // 错误体可能不是 JSON（如网关返回 HTML），解析失败不应再抛出二次异常
    try {
      // 尝试解析错误体
      body = await response.json()
    } catch {
      // 非 JSON 错误体：沿用状态码推导文案
    }
    // 统一转换为 ApiError 并抛出
    throw toResponseError(response, body)
  }

  // 204：成功但无内容，返回空字符串，避免调用方处理 null 文本
  if (response.status === 204) {
    // 返回空 CSV 文本
    return ''
  }
  // 正常读取文本响应（CSV 内容）
  return response.text()
}
