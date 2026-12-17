/*
 * 【测试目标详述】统一 HTTP 客户端 requestJson 的错误归一与请求构造契约：
 * 1) 后端返回的 409 业务码（如房态不可用）必须原样保留，供上层做业务分支；
 * 2) 429 即使没有 JSON 错误体，也要从 Retry-After 头解析出等待秒数并体现在提示文案里；
 * 3) Retry-After 支持 HTTP 日期格式，需按当前时间换算出剩余秒数（这里用假时钟固定 now）；
 * 4) 写请求默认带 same-origin 凭据、JSON Content-Type、按需附加 CSRF 头，204 空响应返回 undefined。
 * 每个用例都通过 vi.stubGlobal 替换全局 fetch，测试不触网。
 */
// 引入 vitest 原语与 vi（打桩全局 fetch、伪造时钟、清理 mock）
import { afterEach, describe, expect, it, vi } from 'vitest'

// 导入统一错误码枚举与被测的请求函数
import { ErrorCode, requestJson } from './api-client'

// 每个用例后清理全局打桩与 spy，避免跨用例污染
afterEach(() => {
  // 卸载所有 vi.stubGlobal 的替换实现（把 fetch 还原成真实实现）
  vi.unstubAllGlobals()
  // 还原所有 spy / mock（例如伪造的 Date.now）
  vi.restoreAllMocks()
})

// 分组：requestJson 的错误归一与请求构造行为
describe('requestJson', () => {
  // 用例：后端 409 业务码要原样透出，不能退化成通用错误
  it('保留后端的 409 业务码', async () => {
    // 把全局 fetch 替换成桩函数，测试不发出真实网络请求
    vi.stubGlobal(
      // vi.fn 记录调用并返回预设响应
      'fetch',
      // 该响应为固定值（mockResolvedValue）
      vi
        .fn()
        // 构造一个 JSON 错误体响应
        .mockResolvedValue(
          // body 携带后端业务码 ROOM_UNAVAILABLE 与中文提示
          Response.json(
            // HTTP 状态 409，模拟房态冲突
            { code: ErrorCode.ROOM_UNAVAILABLE, message: '房间待清洁' },
            // 结束 Response.json 的参数
            { status: 409 },
          // 结束 mockResolvedValue
          ),
        // 结束 vi.fn 调用链
        ),
    // 结束 stubGlobal（此后 window.fetch 即桩函数）
    )

    // 断言：requestJson 以 rejection 形式抛出错误对象
    await expect(requestJson('/admin/reservations/example/check-in')).rejects.toMatchObject({
      // HTTP 状态被保留，便于上层区分冲突与网络错误
      status: 409,
      // 业务码被保留，让调用方能精确展示「房间待清洁」之类的提示
      code: ErrorCode.ROOM_UNAVAILABLE,
    })
  })

  // 用例：429 限流且没有 JSON 错误体时，仍要给出可用的等待时间
  it('429 缺少 JSON 错误体时仍保留等待时间', async () => {
    // 替换全局 fetch
    vi.stubGlobal(
      // 构造桩函数
      'fetch',
      // 返回一个空 body 的响应（模拟网关只给状态码与头，不给 JSON）
      vi.fn().mockResolvedValue(
        // body 为 null，状态 429
        new Response(null, {
          status: 429,
          // Retry-After: 30 表示 30 秒后可重试，客户端应据此生成提示
          headers: { 'Retry-After': '30' },
        }),
      ),
    )

    // 断言：抛出限流错误
    await expect(requestJson('/public/room-types')).rejects.toMatchObject({
      // 错误码归一为 RATE_LIMITED，即使后端没给错误体
      code: ErrorCode.RATE_LIMITED,
      // 断言：提示文案包含「30 秒」，说明等待时间被拼进用户可见信息
      message: expect.stringContaining('30 秒'),
      // 断言：retryAfterSeconds 结构化暴露为 30，供页面做倒计时禁用按钮
      retryAfterSeconds: 30,
      // 断言：HTTP 状态保留 429
      status: 429,
    })
  })

  // 用例：Retry-After 可能是 HTTP 日期格式，需要换算成剩余秒数
  it('解析 Retry-After 的 HTTP 日期', async () => {
    // 伪造当前时间，让 HTTP 日期与 now 的差值稳定为 15 秒
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2027-01-08T10:00:00Z'))
    // 替换全局 fetch
    vi.stubGlobal(
      // 构造桩函数
      'fetch',
      // 固定返回同一个 429 响应
      vi
        .fn()
        .mockResolvedValue(
          // 构造 429 JSON 错误体
          Response.json(
            // 错误体给出限流业务码与简要提示
            { code: ErrorCode.RATE_LIMITED, message: '请求频繁' },
            // 响应头用 HTTP 日期格式（Fri, 08 Jan 2027 10:00:15 GMT），比 now 晚 15 秒
            { status: 429, headers: { 'Retry-After': 'Fri, 08 Jan 2027 10:00:15 GMT' } },
          ),
        ),
    )

    // 断言：抛出限流错误
    await expect(requestJson('/auth/login')).rejects.toMatchObject({
      // 错误码归一为 RATE_LIMITED
      code: ErrorCode.RATE_LIMITED,
      // 断言：提示里是「15 秒」，证明按日期差值换算而非直接读取数字
      message: expect.stringContaining('15 秒'),
      // 断言：结构化等待秒数为 15
      retryAfterSeconds: 15,
    })
  })

  // 用例：写请求需带上凭据与 CSRF 头，204 空响应要返回 undefined 而不是解析报错
  it('支持带 CSRF 令牌的 JSON 写请求和 204 响应', async () => {
    // 桩函数固定返回 204 无内容响应，模拟登出成功
    const fetchStub = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
    // 替换全局 fetch
    vi.stubGlobal('fetch', fetchStub)

    // 断言：调用应正常 resolve
    await expect(
      // requestJson<void> 表示调用方不关心响应体
      requestJson<void>('/auth/logout', {
        // POST 登出请求
        method: 'POST',
        // 按接口约定附加 CSRF 令牌头，防止跨站请求伪造
        headers: { 'X-CSRF-Token': 'example-csrf-token' },
      // 结束参数对象
      }),
    // 断言：resolve 值为 undefined，说明 204 不会被当成 JSON 解析失败
    ).resolves.toBeUndefined()
    // 取出桩函数收到的第一个请求参数元组 [url, init]
    const [request] = fetchStub.mock.calls
    // 断言：方法为 POST、credentials 为 same-origin（带上会话 Cookie）、无 body 时为 null
    expect(request?.[1]).toMatchObject({ method: 'POST', credentials: 'same-origin', body: null })
    // 断言：X-CSRF-Token 原样透传，服务端可据此校验写请求来源
    expect(request?.[1].headers.get('X-CSRF-Token')).toBe('example-csrf-token')

    // 发起第二个请求：登录，带 JSON body
    await requestJson('/auth/login', {
      // 同样是 POST
      method: 'POST',
      // body 传对象，客户端应自动序列化并设置 Content-Type
      body: { username: 'demo', password: 'example-password' },
    // 结束参数对象
    })
    // 取出第二次请求的 init
    const [, loginRequest] = fetchStub.mock.calls
    // 断言：自动设置为 application/json，后端据此解析 body
    expect(loginRequest?.[1].headers.get('Content-Type')).toBe('application/json')
    // 断言：body 被序列化成 JSON 字符串
    expect(JSON.parse(loginRequest?.[1].body)).toEqual({
      // 用户名原样写回
      username: 'demo',
      // 密码原样写回（测试用假凭据）
      password: 'example-password',
    })
  })
})
