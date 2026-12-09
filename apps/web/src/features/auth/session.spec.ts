/**
 * 会话状态测试。
 * 覆盖并发去重、只恢复一次、网络失败保留可重试状态、登出失败仍清本地状态、
 * 以及 CSRF 令牌不写入持久化存储。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ErrorCode } from '@/shared/api-client'
import {
  currentCsrfToken,
  currentUser,
  login,
  logout,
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

  it('网络失败置 error 并保留可重试', async () => {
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

    // 恢复重试：第二次成功后转为 authenticated
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(sessionBody)),
    )
    const retried = await restoreSession()
    expect(retried?.id).toBe('s1')
    expect(useSession().status).toBe('authenticated')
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
})

describe('logout', () => {
  it('注销成功后清空内存会话', async () => {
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

    await logout()

    expect(useSession().status).toBe('anonymous')
    expect(currentUser()).toBeNull()
    expect(currentCsrfToken()).toBeNull()
    // 退出请求必须携带 CSRF 令牌
    const init = fetchMock.mock.calls[0]?.[1]
    expect(new Headers(init?.headers).get('X-CSRF-Token')).toBe('csrf-abc')
  })

  it('注销失败也清空本地状态', async () => {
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

    await logout()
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
