/*
 * 测试基础设施（support.ts）——全部 API 集成测试的公共底座。
 *
 * 测试目标：
 *   1. 为每个测试文件准备一个**隔离的临时 SQLite 数据库**，避免测试之间共享数据、
 *      也避免污染开发库；测试结束后可整目录删除。
 *   2. 通过 `prepareEnv()` 注入 `SEED_*` 凭据等环境变量，让应用启动时能自动播种
 *      manager / frontdesk / housekeeping / attendant / ops 五种角色的账号，
 *      供权限与登录相关用例直接使用。
 *   3. 启动**真实 HTTP 服务**（随机端口）而非直接调用内部 handler，
 *      以便覆盖中间件链：Cookie 会话、CSRF 校验、Origin 白名单、幂等键、路由与状态码。
 *   4. 提供模拟浏览器的轻量客户端：自动保存/回放会话 Cookie、自动附加 CSRF 头、
 *      支持幂等键与查询串，并提供 `requestRaw` 以便校验 CSV 的 BOM 与换行风格。
 *
 * 覆盖场景：环境准备与清理、服务生命周期、会话 Cookie 提取、请求头规则、
 *          JSON 响应解析、原始字节响应（CSV 导出）、登录辅助与幂等键生成。
 */

/**
 * 测试辅助：临时数据库、真实 HTTP 服务与带会话/CSRF 的请求封装。
 *
 * 关键约束：`process.env` 必须在动态 import 应用模块之前设置，
 * 因为 `src/config.ts` 在模块加载时即读取并固化配置。
 */
// 文件系统操作：mkdtempSync 创建唯一临时目录，rmSync 递归清理
import { mkdtempSync, rmSync } from 'node:fs'
// 仅作为类型引入 Node HTTP Server，用于 startServer 的返回值标注
import type { Server } from 'node:http'
// 操作系统临时目录路径（Windows 下通常为 %TEMP%）
import { tmpdir } from 'node:os'
// 路径拼接，跨平台安全
import { join } from 'node:path'

/**
 * 统一封装一次 HTTP 调用的结果，测试里普遍用 `await client.request(...)` 后
 * 断言 `status` 与 `body`。
 * - status：HTTP 状态码，是接口契约的主要断言点（如 200/201/400/403/409）
 * - headers：原始响应头，用于校验 Cookie、Content-Disposition 等
 * - body：已解析的 JSON（空响应体时为 undefined）
 */
export interface ApiResponse<T = unknown> {
  status: number
  headers: Headers
  body: T
}

/**
 * 测试上下文：一个已启动的服务地址 + 其绑定的数据库文件路径。
 * 用例通常只用到 baseUrl；databaseFile 在需要直接读库校验落库结果的场景使用。
 */
export interface TestContext {
  baseUrl: string
  databaseFile: string
}

/** 为测试进程设置唯一临时库与全部 SEED_* 凭据，返回需要清理的目录。 */
// 返回创建的临时目录路径；调用方在 afterAll 里交给 removeEnvDir 清理
export function prepareEnv(): string {
  // 生成唯一临时目录（形如 hotel-api-test-XXXXXX），保证同一进程内多个测试文件互不干扰；
  // 因为在 Windows 上无法可靠地复用同名 SQLite 文件，每次新建目录最稳妥。
  const dir = mkdtempSync(join(tmpdir(), 'hotel-api-test-'))
  // 指向该目录下的独立 SQLite 文件，应用初始化建表/迁移都会写在这里
  process.env.DATABASE_FILE = join(dir, 'hotel-test.sqlite')
  // 会话有效期 8 小时：足够长，避免长用例中途过期导致 401 抖动
  process.env.SESSION_TTL_HOURS = '8'
  // 关闭 Secure 标记：测试走 http://127.0.0.1，带 Secure 的 Cookie 不会被回传
  process.env.COOKIE_SECURE = 'false'
  // 不信任反向代理，直接用直连的 socket 地址判断客户端 IP
  process.env.TRUST_PROXY = 'false'
  // 固定业务时区，使入住日期/报表等依赖"今天"的断言可复现
  process.env.HOTEL_TIME_ZONE = 'Asia/Shanghai'
  // 可信来源白名单：模拟 Vite 开发代理保留的浏览器 Origin
  process.env.TRUSTED_ORIGINS = 'http://localhost:5173,http://127.0.0.1:5173'
  // 播种经理账号：拥有跨酒店管理权限，用于管理端接口与报表类用例
  process.env.SEED_MANAGER_USERNAME = 'manager'
  process.env.SEED_MANAGER_PASSWORD = 'Manager@2026'
  process.env.SEED_MANAGER_NAME = '李经理'
  // 播种前台账号：预订、入住、房态等一线操作的主要身份
  process.env.SEED_FRONT_DESK_USERNAME = 'frontdesk'
  process.env.SEED_FRONT_DESK_PASSWORD = 'FrontDesk@2026'
  process.env.SEED_FRONT_DESK_NAME = '王前台'
  // 播种客房清洁账号：用于验证"无权限角色"被 403 拒绝的分支
  process.env.SEED_HOUSEKEEPING_USERNAME = 'housekeeping'
  process.env.SEED_HOUSEKEEPING_PASSWORD = 'HouseKeeping@2026'
  process.env.SEED_HOUSEKEEPING_NAME = '张保洁'
  // 播种楼层服务员账号：另一个受限角色，用于细粒度权限矩阵用例
  process.env.SEED_ATTENDANT_USERNAME = 'attendant'
  process.env.SEED_ATTENDANT_PASSWORD = 'Attendant@2026'
  process.env.SEED_ATTENDANT_NAME = '刘楼层'
  // 播种运维账号：具备系统级（跨酒店/迁移/审计）权限的超级角色
  process.env.SEED_OPS_USERNAME = 'ops'
  process.env.SEED_OPS_PASSWORD = 'OpsAdmin@2026'
  process.env.SEED_OPS_NAME = '运维值班'
  // 把目录交回调用方，便于 afterAll 中删除（否则临时库会在磁盘上不断堆积）
  return dir
}

// 递归强制删除临时目录及其中的 SQLite 文件（含 -wal/-shm 附属文件）；
// force:true 保证目录已被移走时不抛错，避免清理阶段让测试变红。
export function removeEnvDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true })
}

/** 在随机端口启动真实 HTTP 服务，返回基地址与关闭函数。 */
// 入参只要求 listen 能力，故用结构类型描述 Express app，避免测试依赖具体类型
export async function startServer(app: {
  listen: (port: number, host: string) => Server
}): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  // 端口传 0 让内核分配空闲端口，避免并发测试争抢固定端口；
  // 绑定 127.0.0.1 保证不对外暴露测试服务。
  const server = app.listen(0, '127.0.0.1')
  // 等待监听真正就绪：listen 是异步的，必须等 listening 事件后才能发请求
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve)
    // 端口占用等启动错误直接失败，而不是让后续 fetch 抛 ECONNREFUSED 掩盖原因
    server.once('error', reject)
  })
  // 读取内核实际分配的地址信息
  const address = server.address()
  // 防御性校验：null 表示未监听，string 表示 Unix socket 路径，均无法拼出 HTTP 地址
  if (address === null || typeof address === 'string') {
    throw new Error('无法获取测试服务的监听端口')
  }
  return {
    // 统一带上 /api/v1 前缀，使测试中的 path 只写业务路径（如 '/auth/login'）
    baseUrl: `http://127.0.0.1:${address.port}/api/v1`,
    // 返回 Promise 化的 close，便于在 afterAll 中 await，确保端口释放后再结束进程
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      }),
  }
}

/** 从 Set-Cookie 中取出会话 Cookie 的 `name=value`，供后续请求携带。 */
// 默认 Cookie 名为 hotel_session；个别用例（如旧版本兼容）可传其它名称
export function sessionCookieFrom(headers: Headers, cookieName = 'hotel_session'): string {
  // getSetCookie() 返回所有 Set-Cookie 原始串，避免 get() 合并后无法解析
  for (const raw of headers.getSetCookie()) {
    // 只取分号前的 name=value，丢弃 Path/HttpOnly/SameSite 等属性
    const [pair] = raw.split(';')
    // 精确匹配前缀，防止把 hotel_session_old 之类的其它 Cookie 误认
    if (pair && pair.startsWith(`${cookieName}=`)) {
      return pair
    }
  }
  // 没找到说明服务端没有下发会话（登录失败或中间件异常），直接报错便于定位
  throw new Error('响应未设置会话 Cookie')
}

/** 单个请求的可选项：请求体、幂等键、是否带 CSRF、附加查询串、Origin 头。 */
export interface RequestOptions {
  // 任意可 JSON 序列化的请求体；undefined 表示无 body（GET/DELETE 常用）
  body?: unknown
  // 幂等键：写操作携带后，重复提交应返回首次结果而不是重复落库
  idempotencyKey?: string
  // 置为 false 可跳过 CSRF 头，用于登录/无会话等场景或验证 CSRF 缺失被拒
  csrf?: boolean
  // 查询串（不含 '?'），便于在同一路径上构造过滤/分页场景
  query?: string
  /** 模拟浏览器发出的 Origin 头；缺省表示不发送（如服务端调用、curl）。 */
  // 用于验证 Origin 白名单校验：跨站来源应被拒绝
  origin?: string
}

/**
 * 客户端契约：持有会话状态（Cookie + CSRF），并提供 JSON 与原始字节两种请求方式。
 * 状态保存在 client 上，因此"登录一次、后续请求自动带会话"非常自然。
 */
export interface Client {
  // 当前会话 Cookie 的 `name=value`；登录成功后由响应自动写入
  cookie: string | undefined
  // CSRF 令牌；登录响应体返回后写入，后续非 GET 请求自动附加
  csrfToken: string | undefined
  // 返回解析后的 JSON 响应，适合绝大多数业务断言
  request: <T = unknown>(
    method: string,
    path: string,
    options?: RequestOptions,
  ) => Promise<ApiResponse<T>>
  /** 原样返回响应体字节，用于校验 CSV 的 BOM 与换行（`text()` 会吞掉 BOM）。 */
  // CSV 导出用例需要逐字节检查 UTF-8 BOM(EF BB BF) 与 CRLF，故单独提供此方法
  requestRaw: (
    method: string,
    path: string,
    options?: RequestOptions,
  ) => Promise<RawResponse>
}

/**
 * 原始响应：既保留 bytes 也提供已解码的 text。
 * 注意 `fetch().text()` 会在解码时丢弃 BOM，因此这里必须自己保存字节。
 */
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
// 传入服务基地址（形如 http://127.0.0.1:PORT/api/v1），返回有状态的 Client
export function createClient(baseUrl: string): Client {
  /** 组装请求头：Cookie、CSRF 与幂等键的规则在 request 与 requestRaw 间共用。 */
  // method 参与判断（GET 不带 CSRF，因为 CSRF 只保护状态变更请求）
  function buildHeaders(method: string, options: RequestOptions): Headers {
    // 默认声明接受的响应类型；CSV 导出接口会返回 text/csv
    const headers = new Headers({ Accept: 'application/json, text/csv' })
    // 已登录则回放会话 Cookie，服务端据此识别用户与所属酒店
    if (client.cookie) {
      headers.set('Cookie', client.cookie)
    }
    // 只有带 body 才声明 JSON，避免 GET 请求携带无意义的 Content-Type
    if (options.body !== undefined) {
      headers.set('Content-Type', 'application/json')
    }
    // CSRF 双重提交：非 GET 且已有令牌时附加；options.csrf === false 用于验证被拒的分支
    if (options.csrf !== false && client.csrfToken && method !== 'GET') {
      headers.set('X-CSRF-Token', client.csrfToken)
    }
    // 幂等键透传：服务端用它去重，重复请求应返回同一结果
    if (options.idempotencyKey !== undefined) {
      headers.set('Idempotency-Key', options.idempotencyKey)
    }
    // 仅当用例显式指定时才发送 Origin，便于对比"有/无/跨站"三种情况
    if (options.origin !== undefined) {
      headers.set('Origin', options.origin)
    }
    return headers
  }

  // 拼接完整 URL：query 已由调用方去掉 '?'，这里统一补上分隔符
  function urlFor(path: string, query: string | undefined): string {
    return `${baseUrl}${path}${query ? `?${query}` : ''}`
  }

  // 客户端对象本身持有会话状态；下面的方法闭包引用它，实现"响应写入 → 请求读取"
  const client: Client = {
    // 初始未登录
    cookie: undefined,
    csrfToken: undefined,
    // 泛型 T 描述期望的响应体结构，方便在断言处获得类型提示
    async request<T>(
      method: string,
      path: string,
      options: RequestOptions = {},
    ): Promise<ApiResponse<T>> {
      // 发起真实网络请求，走完整中间件链（认证、CSRF、Origin、限流、路由）
      const response = await fetch(urlFor(path, options.query), {
        method,
        headers: buildHeaders(method, options),
        // 仅在有 body 时序列化，避免 GET 带 "undefined" 字符串
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      })
      // 登录/刷新会话时服务端会下发新 Cookie，这里自动接管，后续请求无需手工传
      if (response.headers.getSetCookie().length > 0) {
        client.cookie = sessionCookieFrom(response.headers)
      }
      // 先按文本读取，再按需解析：空响应体（如 204）不能 JSON.parse
      const text = await response.text()
      // 空串映射为 undefined，让断言可以写 body === undefined
      const body = text === '' ? (undefined as T) : (JSON.parse(text) as T)
      return { status: response.status, headers: response.headers, body }
    },
    // 与 request 逻辑一致，但保留原始字节，供 CSV 的 BOM/换行断言使用
    async requestRaw(
      method: string,
      path: string,
      options: RequestOptions = {},
    ): Promise<RawResponse> {
      // 同样走真实 HTTP，确保导出的 Content-Type 与编码由服务端决定
      const response = await fetch(urlFor(path, options.query), {
        method,
        headers: buildHeaders(method, options),
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      })
      // 保持与 request 相同的行为：有 Set-Cookie 就更新会话
      if (response.headers.getSetCookie().length > 0) {
        client.cookie = sessionCookieFrom(response.headers)
      }
      // arrayBuffer 不会被文本解码器处理，BOM 字节原样保留
      const bytes = new Uint8Array(await response.arrayBuffer())
      return {
        status: response.status,
        headers: response.headers,
        bytes,
        // 用 Buffer 解码（不做 BOM 剥离），使 text 以 \uFEFF 开头便于断言
        text: Buffer.from(bytes).toString('utf8'),
      }
    },
  }
  return client
}

/** 登录并把 Cookie 与 CSRF 令牌保存到客户端。 */
// 登录成功（200）后把 csrfToken 存到 client，后续写请求可自动带上；
// 登录失败时保持 client 未登录状态，便于用例继续断言 401/403。
export async function login(
  client: Client,
  username: string,
  password: string,
): Promise<ApiResponse<{ csrfToken: string; user: { id: string; role: string; hotelId: string } }>> {
  // 登录本身无需 CSRF（此时还没有令牌），故显式 csrf: false
  const response = await client.request<{
    csrfToken: string
    user: { id: string; role: string; hotelId: string }
  }>('POST', '/auth/login', { body: { username, password }, csrf: false })
  // 仅成功时记录令牌：失败响应（如 401）没有 csrfToken，写入会是 undefined
  if (response.status === 200) {
    client.csrfToken = response.body.csrfToken
  }
  return response
}

/** 唯一幂等键，避免测试之间互相干扰。 */
// 进程内计数器：即便同一毫秒内多次调用，键也不会重复
let idempotencyCounter = 0
// 时间戳 + 自增序号保证跨用例唯一；prefix 便于在日志中区分来源场景
export function nextIdempotencyKey(prefix = 'test'): string {
  idempotencyCounter += 1
  return `${prefix}-${Date.now()}-${idempotencyCounter}`
}
