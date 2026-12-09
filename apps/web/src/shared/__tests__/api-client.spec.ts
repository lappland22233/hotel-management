import { afterEach, describe, expect, it, vi } from 'vitest'

import { ErrorCode, requestJson } from '../api-client'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('requestJson', () => {
  it('保留后端的 409 业务码', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          Response.json(
            { code: ErrorCode.ROOM_UNAVAILABLE, message: '房间待清洁' },
            { status: 409 },
          ),
        ),
    )

    await expect(requestJson('/admin/reservations/example/check-in')).rejects.toMatchObject({
      status: 409,
      code: ErrorCode.ROOM_UNAVAILABLE,
    })
  })

  it('429 缺少 JSON 错误体时仍保留等待时间', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(null, {
          status: 429,
          headers: { 'Retry-After': '30' },
        }),
      ),
    )

    await expect(requestJson('/public/room-types')).rejects.toMatchObject({
      code: ErrorCode.RATE_LIMITED,
      message: expect.stringContaining('30 秒'),
      retryAfterSeconds: 30,
      status: 429,
    })
  })

  it('解析 Retry-After 的 HTTP 日期', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2027-01-08T10:00:00Z'))
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          Response.json(
            { code: ErrorCode.RATE_LIMITED, message: '请求频繁' },
            { status: 429, headers: { 'Retry-After': 'Fri, 08 Jan 2027 10:00:15 GMT' } },
          ),
        ),
    )

    await expect(requestJson('/auth/login')).rejects.toMatchObject({
      code: ErrorCode.RATE_LIMITED,
      message: expect.stringContaining('15 秒'),
      retryAfterSeconds: 15,
    })
  })

  it('支持带 CSRF 令牌的 JSON 写请求和 204 响应', async () => {
    const fetchStub = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchStub)

    await expect(
      requestJson<void>('/auth/logout', {
        method: 'POST',
        headers: { 'X-CSRF-Token': 'example-csrf-token' },
      }),
    ).resolves.toBeUndefined()
    const [request] = fetchStub.mock.calls
    expect(request?.[1]).toMatchObject({ method: 'POST', credentials: 'same-origin', body: null })
    expect(request?.[1].headers.get('X-CSRF-Token')).toBe('example-csrf-token')

    await requestJson('/auth/login', {
      method: 'POST',
      body: { username: 'demo', password: 'example-password' },
    })
    const [, loginRequest] = fetchStub.mock.calls
    expect(loginRequest?.[1].headers.get('Content-Type')).toBe('application/json')
    expect(JSON.parse(loginRequest?.[1].body)).toEqual({
      username: 'demo',
      password: 'example-password',
    })
  })
})
