/**
 * 测试辅助：临时数据库、真实 HTTP 服务与带会话/CSRF 的请求封装。
 *
 * 关键约束：`process.env` 必须在动态 import 应用模块之前设置，
 * 因为 `src/config.ts` 在模块加载时即读取并固化配置。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export interface ApiResponse<T = unknown> {
  status: number
  headers: Headers
  body: T
}

export interface TestContext {
  baseUrl: string
  databaseFile: string
}

/** 为测试进程设置唯一临时库与全部 SEED_* 凭据，返回需要清理的目录。 */
export function prepareEnv(): string {
  const dir = mkdtempSync(join(tmpdir(), 'hotel-api-test-'))
  process.env.DATABASE_FILE = join(dir, 'hotel-test.sqlite')
  process.env.SESSION_TTL_HOURS = '8'
  process.env.COOKIE_SECURE = 'false'
  process.env.TRUST_PROXY = 'false'
  process.env.HOTEL_TIME_ZONE = 'Asia/Shanghai'
  // 可信来源白名单：模拟 Vite 开发代理保留的浏览器 Origin
  process.env.TRUSTED_ORIGINS = 'http://localhost:5173,http://127.0.0.1:5173'
  process.env.SEED_MANAGER_USERNAME = 'manager'
  process.env.SEED_MANAGER_PASSWORD = 'Manager@2026'
  process.env.SEED_MANAGER_NAME = '李经理'
  process.env.SEED_FRONT_DESK_USERNAME = 'frontdesk'
  process.env.SEED_FRONT_DESK_PASSWORD = 'FrontDesk@2026'
  process.env.SEED_FRONT_DESK_NAME = '王前台'
  process.env.SEED_HOUSEKEEPING_USERNAME = 'housekeeping'
  process.env.SEED_HOUSEKEEPING_PASSWORD = 'HouseKeeping@2026'
  process.env.SEED_HOUSEKEEPING_NAME = '张保洁'
  process.env.SEED_ATTENDANT_USERNAME = 'attendant'
  process.env.SEED_ATTENDANT_PASSWORD = 'Attendant@2026'
  process.env.SEED_ATTENDANT_NAME = '刘楼层'
  process.env.SEED_OPS_USERNAME = 'ops'
  process.env.SEED_OPS_PASSWORD = 'OpsAdmin@2026'
  process.env.SEED_OPS_NAME = '运维值班'
  return dir
}

export function removeEnvDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true })
}

/** 在随机端口启动真实 HTTP 服务，返回基地址与关闭函数。 */
export async function startServer(app: {
  listen: (port: number, host: string) => Server
}): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = app.listen(0, '127.0.0.1')
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve)
    server.once('error', reject)
  })
  const address = server.address()
  if (address === null || typeof address === 'string') {
    throw new Error('无法获取测试服务的监听端口')
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}/api/v1`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      }),
  }
}

/** 从 Set-Cookie 中取出会话 Cookie 的 `name=value`，供后续请求携带。 */
export function sessionCookieFrom(headers: Headers, cookieName = 'hotel_session'): string {
  for (const raw of headers.getSetCookie()) {
    const [pair] = raw.split(';')
    if (pair && pair.startsWith(`${cookieName}=`)) {
      return pair
    }
  }
  throw new Error('响应未设置会话 Cookie')
}

/** 单个请求的可选项：请求体、幂等键、是否带 CSRF、附加查询串、Origin 头。 */
export interface RequestOptions {
  body?: unknown
  idempotencyKey?: string
  csrf?: boolean
  query?: string
  /** 模拟浏览器发出的 Origin 头；缺省表示不发送（如服务端调用、curl）。 */
  origin?: string
}

export interface Client {
  cookie: string | undefined
  csrfToken: string | undefined
  request: <T = unknown>(
    method: string,
    path: string,
    options?: RequestOptions,
  ) => Promise<ApiResponse<T>>
  /** 原样返回响应体字节，用于校验 CSV 的 BOM 与换行（`text()` 会吞掉 BOM）。 */
  requestRaw: (
    method: string,
    path: string,
    options?: RequestOptions,
  ) => Promise<RawResponse>
}

export interface RawResponse {
  status: number
  headers: Headers
  /** UTF-8 解码前的原始字节，首三字节可判断 BOM。 */
  bytes: Uint8Array
  /** 用 Buffer 解码，保留开头的 BOM 字符。 */
  text: string
}

/**
 * 带 Cookie 与 CSRF 的轻量客户端，模拟浏览器同源请求。
 * 实现处显式标注参数类型：对象字面量中声明泛型方法会让上下文推断失效，
 * 导致 method/path 隐式 any 且 options 被推断为 `{}`。
 */
export function createClient(baseUrl: string): Client {
  /** 组装请求头：Cookie、CSRF 与幂等键的规则在 request 与 requestRaw 间共用。 */
  function buildHeaders(method: string, options: RequestOptions): Headers {
    const headers = new Headers({ Accept: 'application/json, text/csv' })
    if (client.cookie) {
      headers.set('Cookie', client.cookie)
    }
    if (options.body !== undefined) {
      headers.set('Content-Type', 'application/json')
    }
    if (options.csrf !== false && client.csrfToken && method !== 'GET') {
      headers.set('X-CSRF-Token', client.csrfToken)
    }
    if (options.idempotencyKey !== undefined) {
      headers.set('Idempotency-Key', options.idempotencyKey)
    }
    if (options.origin !== undefined) {
      headers.set('Origin', options.origin)
    }
    return headers
  }

  function urlFor(path: string, query: string | undefined): string {
    return `${baseUrl}${path}${query ? `?${query}` : ''}`
  }

  const client: Client = {
    cookie: undefined,
    csrfToken: undefined,
    async request<T>(
      method: string,
      path: string,
      options: RequestOptions = {},
    ): Promise<ApiResponse<T>> {
      const response = await fetch(urlFor(path, options.query), {
        method,
        headers: buildHeaders(method, options),
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      })
      if (response.headers.getSetCookie().length > 0) {
        client.cookie = sessionCookieFrom(response.headers)
      }
      const text = await response.text()
      const body = text === '' ? (undefined as T) : (JSON.parse(text) as T)
      return { status: response.status, headers: response.headers, body }
    },
    async requestRaw(
      method: string,
      path: string,
      options: RequestOptions = {},
    ): Promise<RawResponse> {
      const response = await fetch(urlFor(path, options.query), {
        method,
        headers: buildHeaders(method, options),
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      })
      if (response.headers.getSetCookie().length > 0) {
        client.cookie = sessionCookieFrom(response.headers)
      }
      const bytes = new Uint8Array(await response.arrayBuffer())
      return {
        status: response.status,
        headers: response.headers,
        bytes,
        text: Buffer.from(bytes).toString('utf8'),
      }
    },
  }
  return client
}

/** 登录并把 Cookie 与 CSRF 令牌保存到客户端。 */
export async function login(
  client: Client,
  username: string,
  password: string,
): Promise<ApiResponse<{ csrfToken: string; user: { id: string; role: string; hotelId: string } }>> {
  const response = await client.request<{
    csrfToken: string
    user: { id: string; role: string; hotelId: string }
  }>('POST', '/auth/login', { body: { username, password }, csrf: false })
  if (response.status === 200) {
    client.csrfToken = response.body.csrfToken
  }
  return response
}

/** 唯一幂等键，避免测试之间互相干扰。 */
let idempotencyCounter = 0
export function nextIdempotencyKey(prefix = 'test'): string {
  idempotencyCounter += 1
  return `${prefix}-${Date.now()}-${idempotencyCounter}`
}
