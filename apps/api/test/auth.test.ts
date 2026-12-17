/*
 * 测试文件：apps/api/test/auth.test.ts
 * 测试目标：覆盖员工认证链路的全部安全语义——失败与成功登录、会话恢复、CSRF 双提交校验、
 *          Origin 同源/白名单校验、退出后会话失效、以及登录失败限流。
 * 覆盖场景：
 *   1) 错误凭据 -> 401 INVALID_CREDENTIALS，且不区分「账号不存在 / 密码错误」以防账号枚举；
 *   2) 登录成功 -> 200，下发 csrfToken，会话 Cookie 带 HttpOnly，响应带 Cache-Control: no-store；
 *   3) 持有会话 Cookie 时 GET /auth/session 可恢复登录态（刷新页面场景）；
 *   4) 写请求缺 CSRF 令牌 -> 403 CSRF_INVALID；补上令牌即放行，证明拒绝原因只是缺令牌；
 *   5) Origin 校验：无 Origin 放行、严格同源放行、开发代理白名单放行、恶意 Origin 拒绝；
 *   6) 退出 -> 204 且无响应体，旧 Cookie 立即失效（401 UNAUTHENTICATED）；
 *   7) 连续 5 次失败后第 6 次 -> 429 RATE_LIMITED 且带 Retry-After；超限期间正确密码也不放行；清空计数后可重登。
 * 约定：本文件仅补充中文注释，未改动任何测试代码、断言值与用例名称。
 */
// 引入 Node 内置断言（strict 变体：equal 为全等比较，避免宽松相等带来的隐式转换误判）
import assert from 'node:assert/strict'
// 引入 node:test 的钩子与用例声明：before/after 负责起停服务与清理临时环境，test 声明单条用例
import { after, before, describe, test } from 'node:test'

// 引入测试支撑工具：createClient 构造带独立 Cookie 罐的请求客户端；login 封装登录并在内部保存会话与 CSRF；
// prepareEnv 为本次测试生成独立的临时数据目录并注入环境变量（数据库文件、会话密钥等），实现用例间数据隔离；
// removeEnvDir 在结束时递归删除该目录；startServer 在随机端口启动真实 HTTP 服务并返回 baseUrl 与 close。
import { createClient, login, prepareEnv, removeEnvDir, startServer } from './support.ts'

// 下面这行块注释是对本测试组范围的概述（原文保留，此处补一行说明其作用）
/**
 * 员工认证：失败、成功、会话恢复、CSRF、退出与限流。
 */
// 员工认证主测试组：组内所有用例共享同一进程、同一数据库与同一服务实例，
// 因此会话隔离靠每个用例自己的 client，限流用例还需主动清空全局计数器。
describe('员工认证', () => {
  // dir：prepareEnv 生成的临时环境目录，after 钩子据此清理，避免脏数据影响下次运行
  let dir = ''
  // close：HTTP 服务的关闭函数，after 里调用以释放监听端口与在途连接
  let close: () => Promise<void>
  // baseUrl：随机端口服务的根地址，所有请求都基于它拼绝对 URL
  let baseUrl = ''

  // before：整个测试组只跑一次的环境准备（建表 -> 灌种子数据 -> 起服务）
  before(async () => {
    // 生成隔离的临时目录并写入环境变量：数据库落在临时目录，测试不会污染开发/生产库
    dir = prepareEnv()
    // 并行动态导入三个模块：数据库路径来自环境变量，只能在运行时确定，故不用顶层 import；并行可缩短准备时间
    const [{ createApp }, { runMigrations }, { seedDemoData }] = await Promise.all([
      // createApp：装配中间件（CSRF/Origin 校验、限流、鉴权）与全部路由的应用工厂
      import('../src/app.ts'),
      // runMigrations：按 migrations 目录顺序建表加索引，保证 schema 与用例假设（多酒店、幂等、审计）一致
      import('../src/db/migrate.ts'),
      // seedDemoData：写入演示酒店、房型、房间以及 manager/frontdesk/housekeeping/attendant 等预置账号
      import('../src/db/seed.ts'),
    ])
    // 执行数据库迁移：建表、约束与索引
    runMigrations()
    // 灌入种子数据：下文登录用例依赖这些固定账号与初始密码
    seedDemoData()
    // 启动真实 HTTP 服务（随机端口）：只有走完整网络栈才能验证 Set-Cookie、Cache-Control、Retry-After 等响应头
    const server = await startServer(createApp())
    // 保存关闭函数；漏掉这一步 Node 进程会因监听句柄不释放而无法退出
    close = server.close
    // 保存根地址，供后续 createClient(baseUrl) 使用
    baseUrl = server.baseUrl
  })

  // after：全部用例结束后逆序释放资源，防止端口占用与临时目录堆积
  after(async () => {
    // 先关闭 HTTP 服务：停止接受新连接并等待在途请求结束
    await close()
    // 动态导入数据库模块以取得 closeDb
    const { closeDb } = await import('../src/db/index.ts')
    // 关闭底层 SQLite 连接：Windows 上句柄未释放会导致临时目录删不掉
    closeDb()
    // 递归删除本次测试的临时目录，保证下次运行从干净状态开始
    removeEnvDir(dir)
  })

  // 用例 1：账号存在但密码错误 -> 401 INVALID_CREDENTIALS，且文案固定，不泄露账号是否存在（防枚举）
  test('错误凭据返回 401 INVALID_CREDENTIALS', async () => {
    // 新建独立客户端：每个用例一个 Cookie 罐，避免前面用例的会话影响本用例的「未认证」前提
    const client = createClient(baseUrl)
    // 发起登录请求，泛型声明错误响应形状（code + message），便于后续断言强类型字段
    const response = await client.request<{ code: string; message: string }>(
      // HTTP 方法：登录是 POST
      'POST',
      // 请求路径：认证模块的登录入口
      '/auth/login',
      // 请求体：用户名存在但密码故意写错；csrf: false 表示不带 CSRF 令牌（登录是建立会话的入口，不要求双提交令牌）
      { body: { username: 'manager', password: '错误密码' }, csrf: false },
    )
    // 断言状态码 401：认证失败统一用 401，而非 400（参数错）或 403（权限不足）
    assert.equal(response.status, 401)
    // 断言业务错误码为 INVALID_CREDENTIALS：前端据此提示「账号或密码错误」
    assert.equal(response.body.code, 'INVALID_CREDENTIALS')
    // 断言错误文案固定为「账号或密码错误」：不能回显「用户不存在」等信息，否则可被用来枚举账号
    assert.equal(response.body.message, '账号或密码错误')
  })

  // 用例 2：正确凭据登录成功 -> 200，返回高熵 csrfToken，会话 Cookie 为 HttpOnly，响应禁止缓存
  test('登录成功返回 CSRF 令牌且 Cookie 为 HttpOnly', async () => {
    // 独立客户端：会记录本次登录返回的 Set-Cookie，后续请求自动携带
    const client = createClient(baseUrl)
    // 通过 login 辅助函数登录 manager（酒店管理员）账号
    const response = await login(client, 'manager', 'Manager@2026')
    // 断言登录成功 200
    assert.equal(response.status, 200)
    // 断言 csrfToken 长度 > 20：令牌必须有足够熵，不能是空串或短常量，否则可被猜测绕过 CSRF 防护
    assert.ok(response.body.csrfToken.length > 20)
    // 断言会话中的角色为 manager：角色必须由服务端按账号查出，不能被请求参数影响
    assert.equal(response.body.user.role, 'manager')
    // 断言 Cache-Control: no-store：登录响应携带会话凭据，不能被代理或浏览器缓存（共享终端串号风险）
    assert.equal(response.headers.get('cache-control'), 'no-store')

    // 汇总所有 Set-Cookie 头（会话与 CSRF 可能各一条），拼成一个字符串便于正则匹配
    const rawCookie = response.headers.getSetCookie().join(';')
    // 断言下发了 hotel_session 会话 Cookie：名称必须与服务端读取的名称一致，否则会话恢复必然失败
    assert.match(rawCookie, /hotel_session=/)
    // 断言该 Cookie 带 HttpOnly：禁止 JS 读取，降低 XSS 窃取会话的风险
    assert.match(rawCookie, /HttpOnly/i)
    // 断言客户端 Cookie 罐已保存 hotel_session= 开头的值：这是后续请求带会话的前提
    assert.ok(client.cookie?.startsWith('hotel_session='))
  })

  // 用例 3：已持有会话 Cookie 时，GET /auth/session 应回显当前用户与可复用 csrfToken（页面刷新恢复登录态）
  test('携带会话可读取 GET /auth/session', async () => {
    // 独立客户端
    const client = createClient(baseUrl)
    // 以前台（front_desk）账号登录，验证非管理员角色同样能恢复会话
    await login(client, 'frontdesk', 'FrontDesk@2026')
    // 请求会话信息，泛型限定返回结构：user 基本信息 + csrfToken
    const response = await client.request<{
      // 响应体 user.username：登录名，前端用于展示当前登录人
      user: { username: string; role: string; displayName: string }
      // 响应体 user.role：内部角色码，决定前端菜单与后端鉴权
      csrfToken: string
    // 响应体 user.displayName：中文显示名
    }>('GET', '/auth/session')
    // 断言恢复成功 200：说明 Cookie 会话被正确识别
    assert.equal(response.status, 200)
    // 断言用户名与登录时一致，确认会话归属正确
    assert.equal(response.body.user.username, 'frontdesk')
    // 断言返回内部角色码 front_desk（下划线风格），与种子账号的前台角色一致
    assert.equal(response.body.user.role, 'front_desk')
    // 再次确认 no-store：会话响应也不能被缓存，否则退出后仍可从缓存读到用户信息
    assert.equal(response.headers.get('cache-control'), 'no-store')
    // 断言随会话返回的 csrfToken 仍可用（刷新页面后写请求需要令牌）
    assert.ok(response.body.csrfToken.length > 20)
  })

  // 用例 4：CSRF 双提交校验——写请求必须携带与 Cookie 匹配的令牌，缺失即 403；补上令牌应放行
  test('无 CSRF 令牌的写请求返回 403 CSRF_INVALID', async () => {
    // 独立客户端
    const client = createClient(baseUrl)
    // 登录后 Cookie 罐里同时有会话 Cookie 与 CSRF Cookie
    await login(client, 'manager', 'Manager@2026')
    // 故意不带 CSRF 令牌调用写接口，复现「攻击者借用户 Cookie 伪造请求」的场景
    const response = await client.request<{ code: string }>(
      // HTTP 方法：POST（受 CSRF 保护的写动词）
      'POST',
      // 请求路径：把 room-201 标记为已清洁，是典型的房间状态写操作
      '/admin/rooms/room-201/mark-clean',
      // csrf: false 显式关闭令牌注入，制造缺失令牌的请求
      { csrf: false },
    )
    // 断言 403：身份合法但请求来源不可信，用 403 而非 401
    assert.equal(response.status, 403)
    // 断言错误码 CSRF_INVALID，前端可据此自动刷新令牌后重试
    assert.equal(response.body.code, 'CSRF_INVALID')

    // 同一客户端再发一次，csrf 默认为 true，客户端会从 Cookie 取值放入请求头
    const withCsrf = await client.request('POST', '/admin/rooms/room-201/mark-clean')
    // 断言 200：证明上一步 403 的唯一成因是缺令牌，而不是权限不足或路径错误
    assert.equal(withCsrf.status, 200)
  })

  // 用例 5（回归）：curl、服务间调用等非浏览器场景不带 Origin 头，不能因为 Origin 校验被误拦
  test('不发送 Origin 的登录请求照常放行（回归）', async () => {
    // 独立客户端
    const client = createClient(baseUrl)
    // 复用 login 辅助函数（内部 POST /auth/login，且不设置 Origin 头）
    const response = await login(client, 'manager', 'Manager@2026')
    // 断言 200：无 Origin 视为非浏览器发起，由 CSRF 令牌机制兜底，因此直接放行
    assert.equal(response.status, 200)
  })

  // 用例 6：浏览器发起且 Origin 与请求 Host 严格同源时，属于正常前端调用，应放行
  test('Origin 与 Host 严格同源的登录请求放行', async () => {
    // 独立客户端
    const client = createClient(baseUrl)
    // 直接构造登录请求，手动指定 origin 头，检验同源判定逻辑
    const response = await client.request('POST', '/auth/login', {
      // 请求体：正确凭据
      body: { username: 'manager', password: 'Manager@2026' },
      // 登录时尚无会话，故不携带 CSRF 令牌
      csrf: false,
      // 取服务自身 origin（协议+主机+端口）作为 Origin，构造严格同源请求
      origin: new URL(baseUrl).origin,
    })
    // 断言 200：同源请求不被 Origin 白名单拦截，避免把正常前端也拦掉
    assert.equal(response.status, 200)
  })

  // 用例 7：本地开发时前端 Vite dev server（localhost:5173）与 API 端口不同，需通过白名单放行代理请求
  test('可信白名单 Origin（开发代理）的登录请求放行', async () => {
    // 独立客户端
    const client = createClient(baseUrl)
    // 登录请求，泛型声明返回结构以便校验角色与令牌
    const response = await client.request<{ user: { role: string }; csrfToken: string }>(
      // HTTP 方法：POST
      'POST',
      // 请求路径：登录
      '/auth/login',
      // 请求体：正确凭据
      {
        // 登录不要求预先的 CSRF 令牌
        body: { username: 'manager', password: 'Manager@2026' },
        // 模拟开发代理来源：白名单内的 http://localhost:5173
        csrf: false,
        origin: 'http://localhost:5173',
      },
    )
    // 断言 200：白名单内 Origin 允许跨源登录
    assert.equal(response.status, 200)
    // 断言角色正确：说明放行后业务逻辑确实执行，而不是返回了空壳 200
    assert.equal(response.body.user.role, 'manager')
    // 断言仍下发 csrfToken：跨源放行不等于降低防护，后续写请求依然要令牌
    assert.ok(response.body.csrfToken.length > 20)
  })

  // 用例 8：Origin 不在白名单（攻击者站点）时，即使凭据正确也必须拒绝，防登录 CSRF / 跨站钓鱼
  test('不在白名单的 Origin 登录返回 403 CSRF_INVALID', async () => {
    // 独立客户端
    const client = createClient(baseUrl)
    // 伪造恶意 Origin 的登录请求
    const response = await client.request<{ code: string }>('POST', '/auth/login', {
      // 正确凭据：证明拦截来自 Origin 校验，而非密码错误
      body: { username: 'manager', password: 'Manager@2026' },
      // 攻击者拿不到 CSRF 令牌，故不带
      csrf: false,
      // 恶意站点来源，不在可信白名单中
      origin: 'http://evil.example',
    })
    // 断言 403：来源不可信一律拒绝
    assert.equal(response.status, 403)
    // 断言错误码 CSRF_INVALID：与「缺令牌」同码，统一表示来源校验失败
    assert.equal(response.body.code, 'CSRF_INVALID')
  })

  // 用例 9：退出登录需销毁服务端会话，使旧 Cookie 立即失效（而非仅前端删 Cookie）
  test('退出返回 204，之后读取会话为 401', async () => {
    // 独立客户端
    const client = createClient(baseUrl)
    // 以客房部（housekeeping）账号登录
    await login(client, 'housekeeping', 'HouseKeeping@2026')

    // 调用退出接口：POST 属写请求，客户端会自动带 CSRF 令牌以通过校验
    const logout = await client.request('POST', '/auth/logout')
    // 断言 204 No Content：退出成功且约定无响应体
    assert.equal(logout.status, 204)
    // 断言 body 为 undefined：204 语义要求无消息体，前端按无内容处理，避免 JSON 解析报错
    assert.equal(logout.body, undefined)

    // 退出后再用同一个（已失效的）会话 Cookie 请求会话接口
    const after = await client.request<{ code: string }>('GET', '/auth/session')
    // 断言 401：服务端会话已销毁，不能靠重放旧 Cookie 复活登录态
    assert.equal(after.status, 401)
    // 断言错误码 UNAUTHENTICATED，前端据此跳转登录页
    assert.equal(after.body.code, 'UNAUTHENTICATED')
  })

  // 用例 10：登录失败限流——连续失败达到阈值后返回 429，并带 Retry-After 告知冷却时长
  test('连续失败 6 次触发 429 且带 Retry-After', async () => {
    // 动态导入限流器：需直接操作全局单例计数器（跨用例共享，可能已有历史计数）
    const { loginRateLimiter } = await import('../src/http/rate-limit.ts')
    // 清空计数，保证本用例从 0 开始，避免前序用例的失败次数导致提前触发 429 而误判
    loginRateLimiter.clear()

    // 独立客户端：同一来源反复尝试，模拟暴力破解/撞库
    const client = createClient(baseUrl)
    // 前 5 次失败：阈值以内仍应是正常 401（限流会计数但不拦截）
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      // 每次换一个错误密码，模拟攻击者逐个试密码
      const response = await client.request<{ code: string }>('POST', '/auth/login', {
        // 用户名真实存在，仅密码错误
        body: { username: 'attendant', password: `错误${attempt}` },
        // 登录接口不需要 CSRF 令牌
        csrf: false,
      })
      // 断言单次失败仍是 401：未到阈值不触发限流，避免正常用户误伤
      assert.equal(response.status, 401)
      // 断言错误码仍是 INVALID_CREDENTIALS，响应语义与正常失败保持一致
      assert.equal(response.body.code, 'INVALID_CREDENTIALS')
    }

    // 第 6 次尝试：失败计数已到阈值，应被限流中间件直接拦截
    const limited = await client.request<{ code: string }>('POST', '/auth/login', {
      // 密码随意，本次请求不会走到密码校验逻辑
      body: { username: 'attendant', password: '再来一次' },
      // 登录不需要 CSRF 令牌
      csrf: false,
    })
    // 断言 429 Too Many Requests：超阈值后由限流器拦截，用于抵御暴力破解
    assert.equal(limited.status, 429)
    // 断言错误码 RATE_LIMITED，与 INVALID_CREDENTIALS 区分，前端可提示「请稍后重试」
    assert.equal(limited.body.code, 'RATE_LIMITED')
    // 读取 Retry-After 响应头：告诉客户端还需等待多久
    const retryAfter = limited.headers.get('retry-after')
    // 断言该头存在：缺少时客户端无法得知冷却时间，只能盲目重试
    assert.ok(retryAfter !== null)
    // 断言为正数：保证是可解析的有效时长，而不是 0 或非法字符串
    assert.ok(Number(retryAfter) > 0)

    // 超限期间即使凭据正确也不放行
    // 冷却窗口内即使密码正确也不校验：避免攻击者靠响应差异（429 vs 200）判断密码是否猜中
    const correctButLimited = await client.request('POST', '/auth/login', {
      // 使用正确密码，仍期望被拦截
      body: { username: 'attendant', password: 'Attendant@2026' },
      // 登录不需要 CSRF 令牌
      csrf: false,
    })
    // 断言仍是 429：限流优先于认证，保护密码校验不被继续试探
    assert.equal(correctButLimited.status, 429)

    // 清空限流计数，模拟冷却时间结束
    loginRateLimiter.clear()
    // 冷却后可正常登录：证明限流是临时闸门，而非永久封禁账号
    const afterReset = await login(client, 'attendant', 'Attendant@2026')
    // 断言恢复 200，说明限流解除后凭据校验正常
    assert.equal(afterReset.status, 200)
  })
})
