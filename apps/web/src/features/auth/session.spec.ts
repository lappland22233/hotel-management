/**
 * 会话状态测试。
 * 覆盖并发去重、只恢复一次、网络失败与服务端失败的可区分归类、
 * 登出结果（服务端是否确认注销）与本地状态清空，以及 CSRF 令牌不写入持久化存储。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ErrorCode } from '@/shared/api-client'
import {
  currentCsrfToken,
  currentUser,
  login,
  logout,
  requestPasswordReset,
  resetSession,
  restoreSession,
  useSession,
} from './session'

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => body,
  } as unknown as Response
}

const sessionBody = {
  user: { id: 's1', username: 'front', displayName: '李前台', role: 'front_desk' },
  csrfToken: 'csrf-abc',
}

/** 记录登录请求体的 fetch 桩：用于断言 `hotelId` 是否随请求发送 */
function stubLoginCapture(): { bodies: Array<Record<string, unknown>> } {
  const bodies: Array<Record<string, unknown>> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      void input
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      return jsonResponse(sessionBody)
    }),
  )
  return { bodies }
}

beforeEach(() => {
  resetSession()
})

afterEach(() => {
  vi.unstubAllGlobals()
  resetSession()
})

describe('restoreSession', () => {
  it('成功时写入员工与内存中的 CSRF 令牌', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(sessionBody)),
    )
    const user = await restoreSession()

    expect(user?.username).toBe('front')
    expect(useSession().status).toBe('authenticated')
    expect(currentCsrfToken()).toBe('csrf-abc')
    expect(currentUser()?.role).toBe('front_desk')
  })

  it('并发调用只发起一次请求', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(sessionBody))
    vi.stubGlobal('fetch', fetchMock)

    const [first, second, third] = await Promise.all([
      restoreSession(),
      restoreSession(),
      restoreSession(),
    ])

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(first?.id).toBe('s1')
    expect(second?.id).toBe('s1')
    expect(third?.id).toBe('s1')
  })

  it('已认证后不再重复恢复', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(sessionBody))
    vi.stubGlobal('fetch', fetchMock)

    await restoreSession()
    await restoreSession()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('401 视为匿名，不保留错误', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ code: ErrorCode.UNAUTHENTICATED, message: '请先登录' }, 401),
      ),
    )

    const user = await restoreSession()
    expect(user).toBeNull()
    expect(useSession().status).toBe('anonymous')
    expect(useSession().errorMessage).toBeNull()
  })

  it('网络失败置 error 并标记 errorKind=network，保留可重试', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )

    const user = await restoreSession()
    expect(user).toBeNull()
    expect(useSession().status).toBe('error')
    expect(useSession().errorMessage).toBeTruthy()
    expect(useSession().errorKind).toBe('network')

    // 恢复重试：第二次成功后转为 authenticated
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(sessionBody)),
    )
    const retried = await restoreSession()
    expect(retried?.id).toBe('s1')
    expect(useSession().status).toBe('authenticated')
    expect(useSession().errorKind).toBeNull()
  })

  it('服务端 500 置 error 并标记 errorKind=server', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ code: ErrorCode.INTERNAL_ERROR, message: '内部错误' }, 500)),
    )

    const user = await restoreSession()
    expect(user).toBeNull()
    expect(useSession().status).toBe('error')
    // 拿到了 HTTP 响应但服务端失败，不能归为网络不可用
    expect(useSession().errorKind).toBe('server')

    // 重试后服务端恢复正常但会话已失效（401）：转为匿名，错误归类清空
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ code: ErrorCode.UNAUTHENTICATED, message: '请先登录' }, 401),
      ),
    )
    expect(await restoreSession()).toBeNull()
    expect(useSession().status).toBe('anonymous')
    expect(useSession().errorKind).toBeNull()
  })
})

describe('login', () => {
  it('成功后写入会话', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(sessionBody)),
    )
    const user = await login('front', 'secret')

    expect(user.username).toBe('front')
    expect(useSession().status).toBe('authenticated')
    expect(currentCsrfToken()).toBe('csrf-abc')
  })

  it('凭据错误抛出 INVALID_CREDENTIALS', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ code: ErrorCode.INVALID_CREDENTIALS, message: '账号或密码错误' }, 401),
      ),
    )

    await expect(login('front', 'wrong')).rejects.toMatchObject({
      code: ErrorCode.INVALID_CREDENTIALS,
    })
    expect(useSession().status).not.toBe('authenticated')
  })

  it('指定门店时随请求体发送 hotelId', async () => {
    const { bodies } = stubLoginCapture()

    await login('front', 'secret', 'h1')

    expect(bodies).toEqual([{ username: 'front', password: 'secret', hotelId: 'h1' }])
  })

  it('未指定门店时不发送 hotelId，交给服务端按唯一账号处理', async () => {
    const { bodies } = stubLoginCapture()

    await login('front', 'secret')

    expect(bodies).toEqual([{ username: 'front', password: 'secret' }])
  })
})

describe('requestPasswordReset 交付方式', () => {
  it('返回可用令牌时为 dev-token', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ delivery: 'dev-token', devToken: 'tok-1' })),
    )

    await expect(requestPasswordReset('front')).resolves.toEqual({
      delivery: 'dev-token',
      devToken: 'tok-1',
    })
  })

  it('空正文（无法解析）按 unavailable 处理', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          ({
            ok: true,
            status: 202,
            headers: new Headers(),
            json: async () => {
              throw new SyntaxError('Unexpected end of JSON input')
            },
          }) as unknown as Response,
      ),
    )

    await expect(requestPasswordReset('front')).resolves.toEqual({ delivery: 'unavailable' })
  })

  it('响应缺少可用令牌时按 unavailable 处理', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ delivery: 'unavailable' })),
    )

    await expect(requestPasswordReset('front')).resolves.toEqual({ delivery: 'unavailable' })
  })
})

describe('logout', () => {
  it('204 确认注销：remoteRevoked 为 true 且清空内存会话', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(sessionBody)),
    )
    await restoreSession()

    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      void input
      void init
      return jsonResponse(null, 204)
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await logout()

    expect(result).toEqual({ remoteRevoked: true })
    expect(useSession().status).toBe('anonymous')
    expect(currentUser()).toBeNull()
    expect(currentCsrfToken()).toBeNull()
    // 退出请求必须携带 CSRF 令牌
    const init = fetchMock.mock.calls[0]?.[1]
    expect(new Headers(init?.headers).get('X-CSRF-Token')).toBe('csrf-abc')
  })

  it('401 说明会话本就失效：remoteRevoked 仍为 true', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(sessionBody)),
    )
    await restoreSession()

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ code: ErrorCode.UNAUTHENTICATED, message: '请先登录' }, 401),
      ),
    )

    const result = await logout()

    expect(result).toEqual({ remoteRevoked: true })
    expect(useSession().status).toBe('anonymous')
    expect(currentCsrfToken()).toBeNull()
  })

  it('网络失败：remoteRevoked 为 false，但仍清空本地状态', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(sessionBody)),
    )
    await restoreSession()

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )

    const result = await logout()

    // 服务端会话可能仍然有效，调用方必须据此提示用户
    expect(result).toEqual({ remoteRevoked: false })
    expect(useSession().status).toBe('anonymous')
    expect(currentUser()).toBeNull()
    expect(currentCsrfToken()).toBeNull()
  })

  it('服务端 5xx：remoteRevoked 为 false，但仍清空本地状态', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(sessionBody)),
    )
    await restoreSession()

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ code: ErrorCode.INTERNAL_ERROR, message: '内部错误' }, 500)),
    )

    const result = await logout()

    expect(result).toEqual({ remoteRevoked: false })
    expect(useSession().status).toBe('anonymous')
    expect(currentCsrfToken()).toBeNull()
  })
})

describe('CSRF 令牌不落盘', () => {
  it('不写入 localStorage 与 sessionStorage', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(sessionBody)),
    )
    await restoreSession()

    expect(JSON.stringify(window.localStorage)).not.toContain('csrf-abc')
    expect(JSON.stringify(window.sessionStorage)).not.toContain('csrf-abc')
  })
})

describe('会话代次：旧的恢复请求不得覆盖新会话', () => {
  /** 刚登录的管理员会话：与 `sessionBody`（李前台）故意不同，便于断言到底谁写入了状态 */
  const loggedInBody = {
    user: { id: 'm1', username: 'manager', displayName: '王经理', role: 'manager' },
    csrfToken: 'csrf-manager',
  }

  /**
   * 一个可由用例控制何时返回的 promise，用来模拟「恢复请求还在飞行中」。
   * 只有把 401/网络错误推迟到登录之后才返回，才能真正复现缺陷现场。
   */
  function deferredResponse(): {
    promise: Promise<Response>
    resolve: (value: Response) => void
    reject: (reason: unknown) => void
  } {
    let resolve!: (value: Response) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<Response>((res, rej) => {
      resolve = res
      reject = rej
    })
    return { promise, resolve, reject }
  }

  function unauthorizedResponse(): Response {
    return jsonResponse({ code: ErrorCode.UNAUTHENTICATED, message: '请先登录' }, 401)
  }

  /** `/auth/session` 交给用例控制，其余（登录）立即成功，便于在恢复未完成时抢先登录 */
  function stubSlowedRestore(gate: Promise<Response>): ReturnType<typeof vi.fn> {
    const fetchMock = vi.fn((input: string) =>
      String(input).endsWith('/auth/session') ? gate : Promise.resolve(jsonResponse(loggedInBody)),
    )
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  it('旧的恢复请求返回 401 时不清掉刚完成的登录', async () => {
    const gate = deferredResponse()
    stubSlowedRestore(gate.promise)

    // 恢复请求先发出（不 await），用户随即登录成功
    const restoring = restoreSession()
    await login('manager', 'secret')
    expect(useSession().status).toBe('authenticated')

    // 迟到的 401 不能把刚写入的会话清空
    gate.resolve(unauthorizedResponse())
    await restoring

    expect(useSession().status).toBe('authenticated')
    expect(currentUser()?.username).toBe('manager')
    expect(currentCsrfToken()).toBe('csrf-manager')
    expect(useSession().errorMessage).toBeNull()
    expect(useSession().errorKind).toBeNull()
  })

  it('旧的恢复请求网络失败时不清空已登录状态，也不置为 error', async () => {
    const gate = deferredResponse()
    stubSlowedRestore(gate.promise)

    const restoring = restoreSession()
    await login('manager', 'secret')

    gate.reject(new TypeError('Failed to fetch'))
    await restoring

    expect(useSession().status).toBe('authenticated')
    expect(currentUser()?.username).toBe('manager')
    expect(currentCsrfToken()).toBe('csrf-manager')
    // 旧请求的失败原因不得残留，否则登录页会误报「连不上服务」
    expect(useSession().errorKind).toBeNull()
    expect(useSession().errorMessage).toBeNull()
  })

  it('旧的恢复请求成功返回时也不覆盖更新的登录会话', async () => {
    const gate = deferredResponse()
    stubSlowedRestore(gate.promise)

    const restoring = restoreSession()
    await login('manager', 'secret')

    // 服务端在登录之前就判定过会话（此处以 200 的李前台会话模拟）：不得回写
    gate.resolve(jsonResponse(sessionBody))
    await restoring

    expect(currentUser()?.username).toBe('manager')
    expect(currentCsrfToken()).toBe('csrf-manager')
    expect(useSession().status).toBe('authenticated')
  })

  it('旧请求结束不会清掉新恢复请求的并发登记', async () => {
    const staleGate = deferredResponse()
    const freshGate = deferredResponse()
    let sessionCalls = 0
    const fetchMock = vi.fn((input: string) => {
      if (!String(input).endsWith('/auth/session')) {
        return Promise.resolve(jsonResponse(loggedInBody))
      }
      sessionCalls += 1
      // 第一次（会被作废）与第二次（当前有效）各走一个可控 promise
      return sessionCalls === 1 ? staleGate.promise : freshGate.promise
    })
    vi.stubGlobal('fetch', fetchMock)

    const stale = restoreSession()
    // 重置让旧请求出局，随后发起新一轮恢复并与它并发共享
    resetSession()
    const fresh = restoreSession()
    const shared = restoreSession()
    expect(sessionCalls).toBe(2)

    // 旧请求此刻才返回 401：状态与去重登记都必须保持不动
    staleGate.resolve(unauthorizedResponse())
    await stale
    expect(useSession().status).toBe('unknown')

    // 仍能复用第二次的请求 → 旧请求没有把新请求的 promise 引用清掉
    const stillShared = restoreSession()
    expect(sessionCalls).toBe(2)

    freshGate.resolve(jsonResponse(sessionBody))
    await Promise.all([fresh, shared, stillShared])

    expect(useSession().status).toBe('authenticated')
    expect(currentUser()?.username).toBe('front')
    expect(currentCsrfToken()).toBe('csrf-abc')
    expect(sessionCalls).toBe(2)
  })

  it('登录后再次 restoreSession 不再发起请求', async () => {
    const gate = deferredResponse()
    const fetchMock = stubSlowedRestore(gate.promise)

    const restoring = restoreSession()
    await login('manager', 'secret')

    // 已认证时短路，复用内存会话
    await expect(restoreSession()).resolves.toMatchObject({ username: 'manager' })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    gate.resolve(unauthorizedResponse())
    await restoring
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('resetSession 之后旧代次的返回不影响新流程', async () => {
    const staleGate = deferredResponse()
    stubSlowedRestore(staleGate.promise)
    const stale = restoreSession()

    // 重置（等价于「登出后重新进入应用」）：旧请求立刻失去回写资格
    resetSession()
    expect(useSession().status).toBe('unknown')

    // 新的恢复流程正常走完
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(sessionBody)),
    )
    expect(await restoreSession()).toMatchObject({ id: 's1' })
    expect(useSession().status).toBe('authenticated')

    // 旧请求迟到的 401 与新流程无关
    staleGate.resolve(unauthorizedResponse())
    await stale

    expect(useSession().status).toBe('authenticated')
    expect(currentUser()?.id).toBe('s1')
    expect(currentCsrfToken()).toBe('csrf-abc')
  })
})
