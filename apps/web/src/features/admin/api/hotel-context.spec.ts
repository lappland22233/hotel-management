/**
 * `admin-api` 的门店参数注入测试。
 * 断言业务请求会自动带上 `hotelId`（GET 与写请求都放查询串），
 * 门店未解析时则省略该参数，交由服务端按本店处理。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { login, resetSession } from '@/features/auth/session'
import { resetHotelStore, setCurrentHotel } from '../hotel-store'
import { createRoomType, fetchRoomStatus, fetchRoomTypes, markRoomClean } from './admin-api'

interface FetchCall {
  url: string
  init: RequestInit | undefined
}

const calls: FetchCall[] = []

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => body,
  } as unknown as Response
}

function stubFetch(): void {
  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init })
    return jsonResponse({ items: [], total: 0, page: 1, pageSize: 20 })
  })
  vi.stubGlobal('fetch', fetchMock)
}

function urlOf(index: number): URL {
  const call = calls[index]
  expect(call).toBeDefined()
  return new URL(call!.url, 'http://localhost')
}

/** 建立已认证会话（含 CSRF 令牌与所属门店） */
async function loginAs(hotelId: string): Promise<void> {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      jsonResponse({
        user: { id: 's1', username: 'ops', displayName: '运维', role: 'ops_admin', hotelId },
        csrfToken: 'csrf-token-1',
      }),
    ),
  )
  await login('ops', 'secret')
  calls.length = 0
}

beforeEach(() => {
  resetSession()
  resetHotelStore()
  calls.length = 0
})

afterEach(() => {
  vi.unstubAllGlobals()
  resetSession()
  resetHotelStore()
})

describe('hotelId 自动注入', () => {
  it('GET 请求带上当前门店，且不影响原有筛选参数', async () => {
    await loginAs('hotel-a')
    stubFetch()

    await fetchRoomStatus({ date: '2027-01-08', status: 'available' })

    const url = urlOf(0)
    expect(url.pathname).toBe('/api/v1/admin/room-status')
    expect(url.searchParams.get('hotelId')).toBe('hotel-a')
    expect(url.searchParams.get('date')).toBe('2027-01-08')
    expect(url.searchParams.get('status')).toBe('available')
  })

  it('切换门店后，写请求也把 hotelId 放查询串并保留 CSRF 头', async () => {
    await loginAs('hotel-a')
    setCurrentHotel('hotel-b')
    stubFetch()

    await createRoomType({
      name: '高级大床房',
      bedType: '1 张大床',
      capacity: 2,
      nightlyRateCents: 68000,
      currency: 'CNY',
      enabled: true,
    })

    const url = urlOf(0)
    expect(calls[0]!.init?.method).toBe('POST')
    expect(url.searchParams.get('hotelId')).toBe('hotel-b')
    expect(new Headers(calls[0]!.init?.headers).get('X-CSRF-Token')).toBe('csrf-token-1')
  })

  it('无请求体的写请求同样带 hotelId', async () => {
    await loginAs('hotel-a')
    stubFetch()

    await markRoomClean('room-1')

    expect(urlOf(0).searchParams.get('hotelId')).toBe('hotel-a')
  })

  it('门店未解析时省略 hotelId，不拼接查询串', async () => {
    // 未登录、未加载门店：门店上下文为空
    stubFetch()

    await fetchRoomTypes()

    expect(calls[0]!.url).toBe('/api/v1/admin/room-types')
    expect(calls[0]!.url).not.toContain('?')
  })
})
