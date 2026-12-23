/*
 * 【测试目标详述】前端会话状态机（auth/session.ts）的完整契约，是路由守卫与权限体系的底座：
 * 1) restoreSession：从服务端恢复会话；并发调用只发一次请求（promise 去重）；已认证则短路不再请求；
 *    401 视为匿名且不留错误；网络失败标记 errorKind=network；服务端 5xx 标记 errorKind=server（两者语义不同）；
 * 2) login：成功后写入用户与内存 CSRF 令牌；凭据错误抛 INVALID_CREDENTIALS；按需携带 hotelId；
 * 3) requestPasswordReset：dev-token / unavailable 两种交付方式，空正文也要安全降级；
 * 4) logout：只有服务端确认（204 或 401）才 remoteRevoked=true，网络/5xx 时 false，但本地状态一律清空；
 * 5) CSRF 令牌只驻留内存，绝不写入 localStorage / sessionStorage；
 * 6) 会话代次（generation）：作废的旧恢复请求不得覆盖新会话、不得污染错误状态、不得清掉新请求的去重登记。
 */
/**
 * 会话状态测试。
 * 覆盖并发去重、只恢复一次、网络失败与服务端失败的可区分归类、
 * 登出结果（服务端是否确认注销）与本地状态清空，以及 CSRF 令牌不写入持久化存储。
 */
// 引入 vitest 原语与 vi（打桩 fetch、构造可控 promise）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 导入统一错误码枚举，用于构造 401 / 500 等响应体
import { ErrorCode } from '@/shared/api-client'
// 导入被测会话模块的对外接口
import {
  // currentCsrfToken：读内存中的 CSRF 令牌
  currentCsrfToken,
  // currentUser：读当前登录用户
  currentUser,
  // login：账号密码登录
  login,
  // logout：退出登录（返回服务端是否确认注销）
  logout,
  // requestPasswordReset：发起重置密码请求
  requestPasswordReset,
  // resetSession：重置会话状态（用例隔离、会话代次递增）
  resetSession,
  // restoreSession：从服务端恢复会话
  restoreSession,
  // useSession：读响应式会话状态（status / errorKind / errorMessage）
  useSession,
  // 结束导入
} from './session'

// 构造最小假 Response：只实现被测代码用到的字段
function jsonResponse(body: unknown, status = 200): Response {
  // 返回对象字面量
  return {
    // ok 由状态码推导
    ok: status >= 200 && status < 300,
    // 保留状态码（401/500 的分支依赖它）
    status,
    // 空响应头
    headers: new Headers(),
    // json 返回预设 body
    json: async () => body,
    // 类型断言为 Response
  } as unknown as Response
}

// 标准登录/恢复成功响应体
const sessionBody = {
  // 用户信息：前台角色，便于与后文的经理会话区分
  user: { id: 's1', username: 'front', displayName: '李前台', role: 'front_desk' },
  // CSRF 令牌（同时用于验证「不落盘」）
  csrfToken: 'csrf-abc',
}

/** 记录登录请求体的 fetch 桩：用于断言 `hotelId` 是否随请求发送 */
// 返回收集到的请求体数组
function stubLoginCapture(): { bodies: Array<Record<string, unknown>> } {
  // 请求体收集容器
  const bodies: Array<Record<string, unknown>> = []
  // 替换全局 fetch
  vi.stubGlobal(
    // 指定替换的全局名
    'fetch',
    // 桩函数：解析请求体并记录，然后返回登录成功响应
    vi.fn(async (input: string, init?: RequestInit) => {
      // 显式忽略 input，表明本桩不区分 URL
      void input
      // 把请求体解析成对象后收集，便于断言字段存在性
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      // 统一返回标准会话响应
      return jsonResponse(sessionBody)
      // 结束桩函数
    }),
    // 结束 stubGlobal
  )
  // 返回收集器
  return { bodies }
  // 结束 stubLoginCapture
}

// 每个用例前重置会话，保证 status 从 unknown 开始、令牌为空
beforeEach(() => {
  // 重置会话并递增代次（旧请求因此失去回写资格）
  resetSession()
  // 结束 beforeEach
})

// 每个用例后清理全局打桩并再次重置
afterEach(() => {
  // 还原 fetch 等全局替换
  vi.unstubAllGlobals()
  // 重置会话
  resetSession()
  // 结束 afterEach
})

// 分组：restoreSession 的恢复、并发去重与失败归类
describe('restoreSession', () => {
  // 用例：恢复成功时写入用户、状态置 authenticated 并缓存 CSRF 令牌
  it('成功时写入员工与内存中的 CSRF 令牌', async () => {
    // 替换全局 fetch
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 恢复会话接口直接返回标准会话
      vi.fn(async () => jsonResponse(sessionBody)),
      // 结束 stubGlobal
    )
    // 调用恢复，拿到用户对象
    const user = await restoreSession()

    // 断言：用户名为 front，说明响应体被正确解析
    expect(user?.username).toBe('front')
    // 断言：会话状态为 authenticated，路由守卫据此放行
    expect(useSession().status).toBe('authenticated')
    // 断言：CSRF 令牌进入内存，后续写请求要用
    expect(currentCsrfToken()).toBe('csrf-abc')
    // 断言：角色为 front_desk，权限判定依赖它
    expect(currentUser()?.role).toBe('front_desk')
  })

  // 用例：并发调用只发起一次请求（避免应用启动时重复打会话接口）
  it('并发调用只发起一次请求', async () => {
    // 桩函数只创建一次，便于断言调用次数
    const fetchMock = vi.fn(async () => jsonResponse(sessionBody))
    // 安装桩函数
    vi.stubGlobal('fetch', fetchMock)

    // 同时发起三次恢复，模拟多组件同时请求会话
    const [first, second, third] = await Promise.all([
      // 第一次
      restoreSession(),
      // 第二次
      restoreSession(),
      // 第三次
      restoreSession(),
      // 结束 Promise.all
    ])

    // 断言：网络请求只有 1 次，说明去重复用了同一个 promise
    expect(fetchMock).toHaveBeenCalledTimes(1)
    // 断言：第一次拿到的用户正确
    expect(first?.id).toBe('s1')
    // 断言：第二次拿到的也是同一个用户（共享结果）
    expect(second?.id).toBe('s1')
    // 断言：第三次同样拿到结果
    expect(third?.id).toBe('s1')
  })

  // 用例：已认证后不再重复恢复（短路命中内存会话）
  it('已认证后不再重复恢复', async () => {
    // 桩函数统计调用次数
    const fetchMock = vi.fn(async () => jsonResponse(sessionBody))
    // 安装桩函数
    vi.stubGlobal('fetch', fetchMock)

    // 第一次恢复：真正请求服务端
    await restoreSession()
    // 第二次恢复：应命中已认证短路
    await restoreSession()
    // 断言：只请求了 1 次，避免每次路由切换都打接口
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  // 用例：401 表示未登录，应视为匿名且不留下错误提示
  it('401 视为匿名，不保留错误', async () => {
    // 替换全局 fetch
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 桩函数返回 401
      vi.fn(
        async () =>
          // 错误体为 UNAUTHENTICATED，提示「请先登录」
          jsonResponse({ code: ErrorCode.UNAUTHENTICATED, message: '请先登录' }, 401),
        // 结束 jsonResponse 参数
      ),
      // 结束 stubGlobal
    )

    // 调用恢复
    const user = await restoreSession()
    // 断言：返回 null，表示没有会话
    expect(user).toBeNull()
    // 断言：状态为 anonymous，路由守卫据此跳登录页
    expect(useSession().status).toBe('anonymous')
    // 断言：不保留错误信息，401 是正常业务状态而非异常
    expect(useSession().errorMessage).toBeNull()
  })

  // 用例：网络失败要标记为 error + errorKind=network，并且可以重试
  it('网络失败置 error 并标记 errorKind=network，保留可重试', async () => {
    // 替换全局 fetch
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 桩函数抛网络异常
      vi.fn(async () => {
        // TypeError 对应浏览器断网 / DNS 失败
        throw new TypeError('Failed to fetch')
        // 结束桩函数
      }),
      // 结束 stubGlobal
    )

    // 调用恢复（预期失败但不应抛出）
    const user = await restoreSession()
    // 断言：没有恢复出用户
    expect(user).toBeNull()
    // 断言：状态为 error，以便登录页提示「无法连接服务」
    expect(useSession().status).toBe('error')
    // 断言：错误信息有值，可直接展示
    expect(useSession().errorMessage).toBeTruthy()
    // 断言：errorKind=network，与 server 区分（排障方向不同）
    expect(useSession().errorKind).toBe('network')

    // 恢复重试：第二次成功后转为 authenticated
    // 替换成正常的会话响应
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 恢复成功
      vi.fn(async () => jsonResponse(sessionBody)),
      // 结束 stubGlobal
    )
    // 再次调用恢复（重试）
    const retried = await restoreSession()
    // 断言：重试成功拿到用户
    expect(retried?.id).toBe('s1')
    // 断言：状态转为 authenticated
    expect(useSession().status).toBe('authenticated')
    // 断言：错误归类被清空，避免残留误导
    expect(useSession().errorKind).toBeNull()
  })

  // 用例：服务端 500 要标记为 errorKind=server，与网络不可用区分开
  it('服务端 500 置 error 并标记 errorKind=server', async () => {
    // 替换全局 fetch
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 返回 500 内部错误
      vi.fn(async () => jsonResponse({ code: ErrorCode.INTERNAL_ERROR, message: '内部错误' }, 500)),
      // 结束 stubGlobal
    )

    // 调用恢复
    const user = await restoreSession()
    // 断言：没有恢复出用户
    expect(user).toBeNull()
    // 断言：状态为 error
    expect(useSession().status).toBe('error')
    // 拿到了 HTTP 响应但服务端失败，不能归为网络不可用
    // 断言：errorKind=server，登录页据此提示「服务暂时不可用」
    expect(useSession().errorKind).toBe('server')

    // 重试后服务端恢复正常但会话已失效（401）：转为匿名，错误归类清空
    // 替换成 401 响应
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 桩函数返回 401
      vi.fn(
        async () =>
          // 会话已失效
          jsonResponse({ code: ErrorCode.UNAUTHENTICATED, message: '请先登录' }, 401),
        // 结束 jsonResponse 参数
      ),
      // 结束 stubGlobal
    )
    // 再次恢复：应判定为匿名
    expect(await restoreSession()).toBeNull()
    // 断言：状态转为 anonymous
    expect(useSession().status).toBe('anonymous')
    // 断言：errorKind 清空，说明状态迁移是干净的
    expect(useSession().errorKind).toBeNull()
  })
})

// 分组：login 的会话写入与凭据传递
describe('login', () => {
  // 用例：登录成功后写入会话与 CSRF 令牌
  it('成功后写入会话', async () => {
    // 替换全局 fetch
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 登录接口返回标准会话
      vi.fn(async () => jsonResponse(sessionBody)),
      // 结束 stubGlobal
    )
    // 调用登录
    const user = await login('front', 'secret')

    // 断言：返回的用户名与提交一致
    expect(user.username).toBe('front')
    // 断言：状态为 authenticated
    expect(useSession().status).toBe('authenticated')
    // 断言：CSRF 令牌已缓存
    expect(currentCsrfToken()).toBe('csrf-abc')
  })

  // 用例：凭据错误要抛出 INVALID_CREDENTIALS，供表单展示「账号或密码错误」
  it('凭据错误抛出 INVALID_CREDENTIALS', async () => {
    // 替换全局 fetch
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 返回 401
      vi.fn(
        async () =>
          // 错误体为 INVALID_CREDENTIALS
          jsonResponse({ code: ErrorCode.INVALID_CREDENTIALS, message: '账号或密码错误' }, 401),
        // 结束 jsonResponse 参数
      ),
      // 结束 stubGlobal
    )

    // 断言：登录以 ApiError 拒绝
    await expect(login('front', 'wrong')).rejects.toMatchObject({
      // 错误码为 INVALID_CREDENTIALS
      code: ErrorCode.INVALID_CREDENTIALS,
      // 结束断言
    })
    // 断言：会话没有进入已认证状态，避免错误凭据留下半登录状态
    expect(useSession().status).not.toBe('authenticated')
  })

  // 用例：多门店场景下，指定门店时要把 hotelId 放进登录请求体
  it('指定门店时随请求体发送 hotelId', async () => {
    // 安装会记录请求体的桩
    const { bodies } = stubLoginCapture()

    // 带第三个参数 h1 登录，表示指定门店
    await login('front', 'secret', 'h1')

    // 断言：请求体包含 username / password / hotelId 三个字段且值正确
    expect(bodies).toEqual([{ username: 'front', password: 'secret', hotelId: 'h1' }])
  })

  // 用例：未指定门店时不发送 hotelId，交给服务端按唯一账号解析门店
  it('未指定门店时不发送 hotelId，交给服务端按唯一账号处理', async () => {
    // 安装会记录请求体的桩
    const { bodies } = stubLoginCapture()

    // 不带门店登录
    await login('front', 'secret')

    // 断言：请求体只有账号密码，没有多余的 hotelId 字段
    expect(bodies).toEqual([{ username: 'front', password: 'secret' }])
  })
})

// 分组：requestPasswordReset 的交付方式归一
describe('requestPasswordReset 交付方式', () => {
  // 用例：服务端返回可用令牌时原样透出 dev-token（开发/演示环境用）
  it('返回可用令牌时为 dev-token', async () => {
    // 替换全局 fetch
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 返回 delivery=dev-token 与令牌
      vi.fn(async () => jsonResponse({ delivery: 'dev-token', devToken: 'tok-1' })),
      // 结束 stubGlobal
    )

    // 断言：结果原样透出交付方式
    await expect(requestPasswordReset('front')).resolves.toEqual({
      // delivery 为 dev-token
      delivery: 'dev-token',
      // 令牌为 tok-1
      devToken: 'tok-1',
      // 结束断言
    })
  })

  // 用例：空正文（无法解析 JSON）要降级为 unavailable，不能让页面崩在解析上
  it('空正文（无法解析）按 unavailable 处理', async () => {
    // 替换全局 fetch
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 桩函数返回 202 但 body 为空
      vi.fn(
        // 直接构造假响应对象
        async () =>
          // 对象字面量
          ({
            // ok=true，状态码 202 表示已受理
            ok: true,
            // 状态 202
            status: 202,
            // 空响应头
            headers: new Headers(),
            // json 解析直接抛错，模拟空 body
            json: async () => {
              // 模拟 JSON.parse('') 的报错
              throw new SyntaxError('Unexpected end of JSON input')
              // 结束 json 方法
            },
            // 类型断言为 Response
          }) as unknown as Response,
        // 结束对象字面量
      ),
      // 结束 stubGlobal
    )

    // 断言：按 unavailable 处理，保证调用方拿到确定的交付方式
    await expect(requestPasswordReset('front')).resolves.toEqual({ delivery: 'unavailable' })
  })

  // 用例：响应里没有可用令牌时同样按 unavailable 处理
  it('响应缺少可用令牌时按 unavailable 处理', async () => {
    // 替换全局 fetch
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 服务端明确返回 unavailable
      vi.fn(async () => jsonResponse({ delivery: 'unavailable' })),
      // 结束 stubGlobal
    )

    // 断言：交付方式为 unavailable，页面据此提示「请联系管理员」
    await expect(requestPasswordReset('front')).resolves.toEqual({ delivery: 'unavailable' })
  })
})

// 分组：logout 的服务端确认与本地清理
describe('logout', () => {
  // 用例：204 确认注销时 remoteRevoked=true，且内存会话被清空
  it('204 确认注销：remoteRevoked 为 true 且清空内存会话', async () => {
    // 先建立已登录会话
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 返回标准会话
      vi.fn(async () => jsonResponse(sessionBody)),
      // 结束 stubGlobal
    )
    // 恢复会话，让内存里有用户与 CSRF 令牌
    await restoreSession()

    // 再替换成注销响应桩
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      // 忽略入参（本桩不关心具体请求内容）
      void input
      // 显式忽略 init
      void init
      // 204 表示服务端确认注销、无响应体
      return jsonResponse(null, 204)
      // 结束桩函数
    })
    // 安装桩函数
    vi.stubGlobal('fetch', fetchMock)

    // 执行退出登录
    const result = await logout()

    // 断言：服务端确认注销
    expect(result).toEqual({ remoteRevoked: true })
    // 断言：状态回到 anonymous
    expect(useSession().status).toBe('anonymous')
    // 断言：内存中的用户被清空
    expect(currentUser()).toBeNull()
    // 断言：CSRF 令牌失效并被清空
    expect(currentCsrfToken()).toBeNull()
    // 退出请求必须携带 CSRF 令牌
    // 取出注销请求的 init
    const init = fetchMock.mock.calls[0]?.[1]
    // 断言：注销请求带了登录时拿到的 csrf-abc
    expect(new Headers(init?.headers).get('X-CSRF-Token')).toBe('csrf-abc')
  })

  // 用例：401 说明会话本就失效，仍视为注销成功
  it('401 说明会话本就失效：remoteRevoked 仍为 true', async () => {
    // 先建立已登录会话
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 返回标准会话
      vi.fn(async () => jsonResponse(sessionBody)),
      // 结束 stubGlobal
    )
    // 恢复会话
    await restoreSession()

    // 替换注销响应
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 桩函数返回 401
      vi.fn(
        async () =>
          // 会话已失效
          jsonResponse({ code: ErrorCode.UNAUTHENTICATED, message: '请先登录' }, 401),
        // 结束 jsonResponse 参数
      ),
      // 结束 stubGlobal
    )

    // 执行退出登录
    const result = await logout()

    // 断言：remoteRevoked=true，服务端已无有效会话
    expect(result).toEqual({ remoteRevoked: true })
    // 断言：状态为 anonymous
    expect(useSession().status).toBe('anonymous')
    // 断言：令牌被清空
    expect(currentCsrfToken()).toBeNull()
  })

  // 用例：网络失败时 remoteRevoked=false，但本地状态仍必须清空
  it('网络失败：remoteRevoked 为 false，但仍清空本地状态', async () => {
    // 先建立已登录会话
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 返回标准会话
      vi.fn(async () => jsonResponse(sessionBody)),
      // 结束 stubGlobal
    )
    // 恢复会话
    await restoreSession()

    // 替换成失败桩
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 桩函数抛网络异常
      vi.fn(async () => {
        // 断网
        throw new TypeError('Failed to fetch')
        // 结束桩函数
      }),
      // 结束 stubGlobal
    )

    // 执行退出登录
    const result = await logout()

    // 服务端会话可能仍然有效，调用方必须据此提示用户
    // 断言：remoteRevoked=false，界面必须用警告而不是成功提示
    expect(result).toEqual({ remoteRevoked: false })
    // 断言：本地仍回到 anonymous（本地退出不能因为网络失败而卡住）
    expect(useSession().status).toBe('anonymous')
    // 断言：本地用户清空
    expect(currentUser()).toBeNull()
    // 断言：本地令牌清空，避免继续用可能已失效的令牌发请求
    expect(currentCsrfToken()).toBeNull()
  })

  // 用例：服务端 5xx 时同样 remoteRevoked=false，但本地状态清空
  it('服务端 5xx：remoteRevoked 为 false，但仍清空本地状态', async () => {
    // 先建立已登录会话
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 返回标准会话
      vi.fn(async () => jsonResponse(sessionBody)),
      // 结束 stubGlobal
    )
    // 恢复会话
    await restoreSession()

    // 替换成 500 响应
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 服务端内部错误
      vi.fn(async () => jsonResponse({ code: ErrorCode.INTERNAL_ERROR, message: '内部错误' }, 500)),
      // 结束 stubGlobal
    )

    // 执行退出登录
    const result = await logout()

    // 断言：服务端未确认注销
    expect(result).toEqual({ remoteRevoked: false })
    // 断言：状态为 anonymous
    expect(useSession().status).toBe('anonymous')
    // 断言：令牌清空
    expect(currentCsrfToken()).toBeNull()
  })
})

// 分组：安全要求 —— CSRF 令牌不得落盘
describe('CSRF 令牌不落盘', () => {
  // 用例：令牌不能出现在 localStorage 与 sessionStorage 中
  it('不写入 localStorage 与 sessionStorage', async () => {
    // 替换全局 fetch
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 恢复会话，让令牌进入内存
      vi.fn(async () => jsonResponse(sessionBody)),
      // 结束 stubGlobal
    )
    // 执行恢复
    await restoreSession()

    // 断言：localStorage 里没有该令牌，防止 XSS 直接读取
    expect(JSON.stringify(window.localStorage)).not.toContain('csrf-abc')
    // 断言：sessionStorage 里也没有，令牌只活在一次 JS 运行期内
    expect(JSON.stringify(window.sessionStorage)).not.toContain('csrf-abc')
  })
})

// 分组：会话代次 —— 作废的旧恢复请求不得覆盖新会话（并发竞态回归）
describe('会话代次：旧的恢复请求不得覆盖新会话', () => {
  /** 刚登录的管理员会话：与 `sessionBody`（李前台）故意不同，便于断言到底谁写入了状态 */
  // 构造经理会话响应体
  const loggedInBody = {
    // 经理用户信息（与前面的李前台区分）
    user: { id: 'm1', username: 'manager', displayName: '王经理', role: 'manager' },
    // 经理会话专属的 CSRF 令牌
    csrfToken: 'csrf-manager',
    // 结束响应体
  }

  /**
   * 一个可由用例控制何时返回的 promise，用来模拟「恢复请求还在飞行中」。
   * 只有把 401/网络错误推迟到登录之后才返回，才能真正复现缺陷现场。
   */
  // 创建可控 deferred
  function deferredResponse(): {
    // promise 是 fetch 的返回值
    promise: Promise<Response>
    // resolve 句柄
    resolve: (value: Response) => void
    // reject 句柄
    reject: (reason: unknown) => void
    // 结束返回类型
  } {
    // 占位声明，稍后在 executor 中赋值
    let resolve!: (value: Response) => void
    // 同上的 reject 占位
    let reject!: (reason: unknown) => void
    // 手动构造 Promise，保留 res/rej 供外部控制
    const promise = new Promise<Response>((res, rej) => {
      // 保存 resolve 句柄
      resolve = res
      // 保存 reject 句柄
      reject = rej
      // 结束 Promise 构造
    })
    // 返回三个句柄
    return { promise, resolve, reject }
    // 结束 deferredResponse
  }

  // 构造 401 未登录响应，复用于多个用例
  function unauthorizedResponse(): Response {
    // 返回 UNAUTHENTICATED 错误体
    return jsonResponse({ code: ErrorCode.UNAUTHENTICATED, message: '请先登录' }, 401)
    // 结束 unauthorizedResponse
  }

  /** `/auth/session` 交给用例控制，其余（登录）立即成功，便于在恢复未完成时抢先登录 */
  // 安装「恢复被拖慢」的 fetch 桩
  function stubSlowedRestore(gate: Promise<Response>): ReturnType<typeof vi.fn> {
    // 按 URL 分流：会话接口走 gate，其余立即返回登录成功
    const fetchMock = vi.fn(
      (input: string) =>
        // 用 gate 控制恢复请求的完成时机，模拟慢速/迟到的响应
        String(input).endsWith('/auth/session')
          ? gate
          : Promise.resolve(jsonResponse(loggedInBody)),
      // 结束桩函数
    )
    // 替换全局 fetch
    vi.stubGlobal('fetch', fetchMock)
    // 返回桩函数以便断言调用次数
    return fetchMock
    // 结束 stubSlowedRestore
  }

  // 用例：旧恢复请求迟到返回 401，不得清掉刚完成的登录
  it('旧的恢复请求返回 401 时不清掉刚完成的登录', async () => {
    // 创建可控 gate
    const gate = deferredResponse()
    // 安装分流桩
    stubSlowedRestore(gate.promise)

    // 恢复请求先发出（不 await），用户随即登录成功
    // 发起恢复但不等待（处于飞行中）
    const restoring = restoreSession()
    // 用户此时成功登录为经理
    await login('manager', 'secret')
    // 断言：会话已进入已认证
    expect(useSession().status).toBe('authenticated')

    // 迟到的 401 不能把刚写入的会话清空
    // 此刻才让旧请求返回 401
    gate.resolve(unauthorizedResponse())
    // 等待旧请求结束
    await restoring

    // 断言：状态仍是 authenticated，旧请求被作废
    expect(useSession().status).toBe('authenticated')
    // 断言：用户仍是刚登录的经理
    expect(currentUser()?.username).toBe('manager')
    // 断言：令牌仍是经理的令牌，没有被 401 逻辑清空
    expect(currentCsrfToken()).toBe('csrf-manager')
    // 断言：没有残留错误信息
    expect(useSession().errorMessage).toBeNull()
    // 断言：errorKind 也没有被写成 server/network
    expect(useSession().errorKind).toBeNull()
  })

  // 用例：旧恢复请求网络失败时，不得清空已登录状态，也不得置为 error
  it('旧的恢复请求网络失败时不清空已登录状态，也不置为 error', async () => {
    // 创建可控 gate
    const gate = deferredResponse()
    // 安装分流桩
    stubSlowedRestore(gate.promise)

    // 发起恢复但不等待
    const restoring = restoreSession()
    // 用户成功登录
    await login('manager', 'secret')

    // 此刻让旧请求以网络异常结束
    gate.reject(new TypeError('Failed to fetch'))
    // 等待旧请求结束
    await restoring

    // 断言：状态仍是 authenticated
    expect(useSession().status).toBe('authenticated')
    // 断言：用户仍是经理
    expect(currentUser()?.username).toBe('manager')
    // 断言：令牌未被清空
    expect(currentCsrfToken()).toBe('csrf-manager')
    // 旧请求的失败原因不得残留，否则登录页会误报「连不上服务」
    // 断言：errorKind 未被污染
    expect(useSession().errorKind).toBeNull()
    // 断言：errorMessage 也为空
    expect(useSession().errorMessage).toBeNull()
  })

  // 用例：旧恢复请求成功返回时也不得覆盖更新的登录会话
  it('旧的恢复请求成功返回时也不覆盖更新的登录会话', async () => {
    // 创建可控 gate
    const gate = deferredResponse()
    // 安装分流桩
    stubSlowedRestore(gate.promise)

    // 发起恢复但不等待
    const restoring = restoreSession()
    // 用户成功登录
    await login('manager', 'secret')

    // 服务端在登录之前就判定过会话（此处以 200 的李前台会话模拟）：不得回写
    // 让旧请求返回 200 的李前台会话
    gate.resolve(jsonResponse(sessionBody))
    // 等待旧请求结束
    await restoring

    // 断言：用户仍是经理，旧响应未覆盖新会话
    expect(currentUser()?.username).toBe('manager')
    // 断言：令牌仍是经理的
    expect(currentCsrfToken()).toBe('csrf-manager')
    // 断言：状态仍是 authenticated
    expect(useSession().status).toBe('authenticated')
  })

  // 用例：旧请求结束不得清掉新恢复请求的并发登记
  it('旧请求结束不会清掉新恢复请求的并发登记', async () => {
    // 旧请求的 gate
    const staleGate = deferredResponse()
    // 新请求的 gate
    const freshGate = deferredResponse()
    // 记录会话接口被调用次数，用于断言去重行为
    let sessionCalls = 0
    // 自定义分流桩：两次会话请求分别对应两个 gate
    const fetchMock = vi.fn((input: string) => {
      // 非会话接口（登录）立即成功
      if (!String(input).endsWith('/auth/session')) {
        // 登录返回经理会话
        return Promise.resolve(jsonResponse(loggedInBody))
        // 结束 if
      }
      // 会话接口计数自增
      sessionCalls += 1
      // 第一次（会被作废）与第二次（当前有效）各走一个可控 promise
      // 第一次返回旧 gate，之后都返回新 gate
      return sessionCalls === 1 ? staleGate.promise : freshGate.promise
      // 结束桩函数
    })
    // 替换全局 fetch
    vi.stubGlobal('fetch', fetchMock)

    // 发起第一次恢复（将因 resetSession 而作废）
    const stale = restoreSession()
    // 重置让旧请求出局，随后发起新一轮恢复并与它并发共享
    // 重置会话，递增代次，使旧请求失去回写资格
    resetSession()
    // 新一轮恢复
    const fresh = restoreSession()
    // 再发一次恢复，应当复用第二次的 promise
    const shared = restoreSession()
    // 断言：只发了 2 次会话请求，说明第 3 次命中去重
    expect(sessionCalls).toBe(2)

    // 旧请求此刻才返回 401：状态与去重登记都必须保持不动
    // 让旧请求返回 401
    staleGate.resolve(unauthorizedResponse())
    // 等待旧请求结束
    await stale
    // 断言：状态仍为 unknown（新请求还没完成），旧请求未写入任何状态
    expect(useSession().status).toBe('unknown')

    // 仍能复用第二次的请求 → 旧请求没有把新请求的 promise 引用清掉
    // 再次发起恢复
    const stillShared = restoreSession()
    // 断言：仍是 2 次请求，说明去重登记仍在
    expect(sessionCalls).toBe(2)

    // 让新请求成功返回会话
    freshGate.resolve(jsonResponse(sessionBody))
    // 等待三个共享同一 promise 的调用全部完成
    await Promise.all([fresh, shared, stillShared])

    // 断言：最终状态为 authenticated
    expect(useSession().status).toBe('authenticated')
    // 断言：用户为会话响应里的李前台
    expect(currentUser()?.username).toBe('front')
    // 断言：令牌为 csrf-abc
    expect(currentCsrfToken()).toBe('csrf-abc')
    // 断言：请求次数仍为 2，全程没有额外请求
    expect(sessionCalls).toBe(2)
  })

  // 用例：登录后再次 restoreSession 不再发起请求（短路复用内存会话）
  it('登录后再次 restoreSession 不再发起请求', async () => {
    // 创建可控 gate
    const gate = deferredResponse()
    // 安装分流桩并保留引用
    const fetchMock = stubSlowedRestore(gate.promise)

    // 发起恢复但不等待
    const restoring = restoreSession()
    // 用户成功登录
    await login('manager', 'secret')

    // 已认证时短路，复用内存会话
    // 断言：直接返回内存中的经理用户
    await expect(restoreSession()).resolves.toMatchObject({ username: 'manager' })
    // 断言：此时总共只有 2 次请求（1 次恢复 + 1 次登录）
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // 让旧恢复请求返回 401
    gate.resolve(unauthorizedResponse())
    // 等待它结束
    await restoring
    // 断言：请求次数没有增加，且旧响应没有触发任何新请求
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  // 用例：resetSession 之后旧代次的返回不影响新流程
  it('resetSession 之后旧代次的返回不影响新流程', async () => {
    // 旧请求的 gate
    const staleGate = deferredResponse()
    // 安装分流桩
    stubSlowedRestore(staleGate.promise)
    // 发起恢复（将因 reset 而作废）
    const stale = restoreSession()

    // 重置（等价于「登出后重新进入应用」）：旧请求立刻失去回写资格
    // 重置会话，递增代次
    resetSession()
    // 断言：状态回到 unknown
    expect(useSession().status).toBe('unknown')

    // 新的恢复流程正常走完
    // 替换成正常响应
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 返回标准会话
      vi.fn(async () => jsonResponse(sessionBody)),
      // 结束 stubGlobal
    )
    // 断言：新流程拿到李前台用户
    expect(await restoreSession()).toMatchObject({ id: 's1' })
    // 断言：状态为 authenticated
    expect(useSession().status).toBe('authenticated')

    // 旧请求迟到的 401 与新流程无关
    // 让旧请求返回 401
    staleGate.resolve(unauthorizedResponse())
    // 等待旧请求结束
    await stale

    // 断言：状态仍为 authenticated，旧代次无法影响新流程
    expect(useSession().status).toBe('authenticated')
    // 断言：用户仍是李前台
    expect(currentUser()?.id).toBe('s1')
    // 断言：令牌仍是 csrf-abc
    expect(currentCsrfToken()).toBe('csrf-abc')
  })
})
