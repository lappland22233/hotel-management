/**
 * 管理后台接口封装测试。
 * 断言：写请求带 X-CSRF-Token、四个业务动作带 Idempotency-Key、查询参数编码、错误映射为 ApiError。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError, ErrorCode } from '@/shared/api-client'
import { login, resetSession } from '@/features/auth/session'
import {
  cancelReservation,
  checkInReservation,
  checkOutReservation,
  createReservation,
  createRoomType,
  fetchAuditLogs,
  fetchReservation,
  fetchReservations,
  fetchRoomStatus,
  fetchRoomTypes,
  markRoomClean,
  updateRoomType,
  updateStaff,
} from './admin-api'

interface FetchCall {
  url: string
  init: RequestInit | undefined
}

const calls: FetchCall[] = []

function headerOf(call: FetchCall, name: string): string | null {
  const headers = new Headers(call.init?.headers)
  return headers.get(name)
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => body,
  } as unknown as Response
}

/** 安装 fetch stub；按顺序返回给定响应，默认返回空分页 */
function stubFetch(handlers: Array<(call: FetchCall) => Response | Promise<Response>> = []): void {
  const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const call: FetchCall = { url: String(input), init }
    calls.push(call)
    const handler = handlers.shift()
    if (handler) {
      return handler(call)
    }
    return jsonResponse({ items: [], total: 0, page: 1, pageSize: 20 })
  })
  vi.stubGlobal('fetch', fetchMock)
}

/** 建立已认证会话，写入内存 CSRF 令牌 */
async function loginAs(): Promise<void> {
  stubFetch([
    () =>
      jsonResponse({
        user: { id: 's1', username: 'manager', displayName: '张经理', role: 'manager' },
        csrfToken: 'csrf-token-1',
      }),
  ])
  await login('manager', 'secret')
  calls.length = 0
}

beforeEach(() => {
  resetSession()
  calls.length = 0
})

afterEach(() => {
  vi.unstubAllGlobals()
  resetSession()
})

describe('fetchRoomStatus', () => {
  it('把必填日期与可选筛选拼成查询参数，省略空值', async () => {
    await loginAs()
    stubFetch()
    await fetchRoomStatus({
      date: '2027-01-08',
      roomTypeId: 'deluxe-king',
      floor: undefined,
      status: 'available',
      page: 2,
      pageSize: 10,
    })

    const call = calls[0]
    expect(call).toBeDefined()
    const url = new URL(call!.url, 'http://localhost')
    expect(url.pathname).toBe('/api/v1/admin/room-status')
    expect(url.searchParams.get('date')).toBe('2027-01-08')
    expect(url.searchParams.get('roomTypeId')).toBe('deluxe-king')
    expect(url.searchParams.get('status')).toBe('available')
    expect(url.searchParams.get('page')).toBe('2')
    expect(url.searchParams.get('pageSize')).toBe('10')
    expect(url.searchParams.has('floor')).toBe(false)
  })

  it('GET 请求不发送 CSRF 头', async () => {
    await loginAs()
    stubFetch()
    await fetchRoomStatus({ date: '2027-01-08' })
    expect(headerOf(calls[0]!, 'X-CSRF-Token')).toBeNull()
  })
})

describe('写请求 CSRF 头', () => {
  it('createRoomType 携带当前会话的 X-CSRF-Token', async () => {
    await loginAs()
    stubFetch([() => jsonResponse({ id: 'rt1' }, 201)])
    await createRoomType({
      name: '高级大床房',
      bedType: '1 张大床',
      capacity: 2,
      nightlyRateCents: 68000,
      currency: 'CNY',
      enabled: true,
    })

    expect(headerOf(calls[0]!, 'X-CSRF-Token')).toBe('csrf-token-1')
    expect(calls[0]!.init?.method).toBe('POST')
    expect(headerOf(calls[0]!, 'Idempotency-Key')).toBeNull()
  })

  it('updateRoomType 使用 PATCH 并编码路径 ID', async () => {
    await loginAs()
    stubFetch([() => jsonResponse({ id: 'rt/1' })])
    await updateRoomType('rt/1', { enabled: false })

    expect(new URL(calls[0]!.url, 'http://localhost').pathname).toBe(
      '/api/v1/admin/room-types/rt%2F1',
    )
    expect(calls[0]!.init?.method).toBe('PATCH')
    expect(headerOf(calls[0]!, 'X-CSRF-Token')).toBe('csrf-token-1')
  })

  it('markRoomClean 与 updateStaff 同样带 CSRF 头', async () => {
    await loginAs()
    stubFetch([() => jsonResponse({ id: 'r1' }), () => jsonResponse({ id: 's1' })])
    await markRoomClean('r1')
    await updateStaff('s1', { enabled: false })

    expect(headerOf(calls[0]!, 'X-CSRF-Token')).toBe('csrf-token-1')
    expect(headerOf(calls[1]!, 'X-CSRF-Token')).toBe('csrf-token-1')
  })

  it('未登录时直接抛 UNAUTHENTICATED，不发起请求', async () => {
    stubFetch()
    await expect(updateRoomType('rt1', { enabled: false })).rejects.toMatchObject({
      code: ErrorCode.UNAUTHENTICATED,
    })
    expect(calls).toHaveLength(0)
  })
})

describe('业务动作的 Idempotency-Key', () => {
  it('新建预订自动生成幂等键', async () => {
    await loginAs()
    stubFetch([() => jsonResponse({ id: 'v1' }, 201)])
    await createReservation({
      roomTypeId: 'rt1',
      checkinDate: '2027-01-08',
      checkoutDate: '2027-01-10',
      guestCount: 2,
      contactName: '张三',
      contactPhone: '13800000000',
    })

    const key = headerOf(calls[0]!, 'Idempotency-Key')
    expect(key).toBeTruthy()
    expect(key).not.toBe('')
    expect(headerOf(calls[0]!, 'X-CSRF-Token')).toBe('csrf-token-1')
  })

  it('网络重试复用同一幂等键', async () => {
    await loginAs()
    stubFetch([() => jsonResponse({ id: 'v1' }), () => jsonResponse({ id: 'v1' })])
    const key = 'fixed-key-123'
    const input = {
      roomTypeId: 'rt1',
      checkinDate: '2027-01-08',
      checkoutDate: '2027-01-10',
      guestCount: 2,
      contactName: '张三',
      contactPhone: '13800000000',
    }
    await createReservation(input, key)
    await createReservation(input, key)

    expect(headerOf(calls[0]!, 'Idempotency-Key')).toBe(key)
    expect(headerOf(calls[1]!, 'Idempotency-Key')).toBe(key)
  })

  it('取消、入住与退房都带幂等键与 CSRF 头', async () => {
    await loginAs()
    stubFetch([
      () => jsonResponse({ id: 'v1' }),
      () => jsonResponse({ id: 'v1' }),
      () => jsonResponse({ id: 'v1' }),
    ])
    await cancelReservation('v1', 'key-cancel')
    await checkInReservation('v1', 'room-1', 'key-checkin')
    await checkOutReservation('v1', 'key-checkout')

    expect(headerOf(calls[0]!, 'Idempotency-Key')).toBe('key-cancel')
    expect(headerOf(calls[1]!, 'Idempotency-Key')).toBe('key-checkin')
    expect(headerOf(calls[2]!, 'Idempotency-Key')).toBe('key-checkout')
    for (const call of calls) {
      expect(headerOf(call, 'X-CSRF-Token')).toBe('csrf-token-1')
    }

    // 入住带 { roomId }
    expect(calls[1]!.init?.body).toBe(JSON.stringify({ roomId: 'room-1' }))
    expect(new URL(calls[2]!.url, 'http://localhost').pathname).toBe(
      '/api/v1/admin/reservations/v1/check-out',
    )
  })
})

describe('列表与详情查询', () => {
  it('预订列表只发送非空筛选', async () => {
    await loginAs()
    stubFetch()
    const result = await fetchReservations({
      status: 'reserved',
      checkinDateFrom: '2027-01-01',
      checkinDateTo: '',
      page: 1,
      pageSize: 20,
    })

    expect(result).toEqual({ items: [], total: 0, page: 1, pageSize: 20 })
    const url = new URL(calls[0]!.url, 'http://localhost')
    expect(url.searchParams.get('status')).toBe('reserved')
    expect(url.searchParams.get('checkinDateFrom')).toBe('2027-01-01')
    expect(url.searchParams.has('checkinDateTo')).toBe(false)
  })

  it('详情接口不使用查询串', async () => {
    await loginAs()
    stubFetch([() => jsonResponse({ id: 'v1', contactPhone: '13800000000' })])
    const detail = await fetchReservation('v1')
    expect(detail.contactPhone).toBe('13800000000')
    expect(calls[0]!.url).toContain('/api/v1/admin/reservations/v1')
    expect(calls[0]!.url).not.toContain('?')
  })

  it('房型与审计日志走对应路径', async () => {
    await loginAs()
    stubFetch([
      () => jsonResponse({ items: [], total: 0, page: 1, pageSize: 20 }),
      () => jsonResponse({ items: [], total: 0, page: 1, pageSize: 20 }),
    ])
    await fetchRoomTypes({ page: 3, pageSize: 5 })
    await fetchAuditLogs({ dateFrom: '2027-01-01', resourceType: 'room' })

    expect(new URL(calls[0]!.url, 'http://localhost').pathname).toBe('/api/v1/admin/room-types')
    expect(new URL(calls[1]!.url, 'http://localhost').pathname).toBe('/api/v1/admin/audit-logs')
    expect(new URL(calls[1]!.url, 'http://localhost').searchParams.get('resourceType')).toBe('room')
  })
})

describe('错误映射', () => {
  it('把校验错误映射为带 fieldErrors 的 ApiError', async () => {
    await loginAs()
    stubFetch([
      () =>
        jsonResponse(
          {
            code: 'VALIDATION_ERROR',
            message: '请检查填写内容',
            fieldErrors: { checkoutDate: '离店日必须晚于入住日' },
          },
          400,
        ),
    ])

    const error = await fetchRoomTypes().catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).code).toBe(ErrorCode.VALIDATION_ERROR)
    expect((error as ApiError).fieldErrors).toEqual({ checkoutDate: '离店日必须晚于入住日' })
  })

  it('把 429 映射为 RATE_LIMITED 并带等待秒数', async () => {
    await loginAs()
    const fetchMock = vi.fn(async () => {
      return {
        ok: false,
        status: 429,
        headers: new Headers({ 'Retry-After': '30' }),
        json: async () => ({ code: 'RATE_LIMITED', message: '请求过于频繁' }),
      } as unknown as Response
    })
    vi.stubGlobal('fetch', fetchMock)

    const error = (await fetchRoomStatus({ date: '2027-01-08' }).catch(
      (caught: unknown) => caught,
    )) as ApiError
    expect(error.code).toBe(ErrorCode.RATE_LIMITED)
    expect(error.retryAfterSeconds).toBe(30)
    expect(error.message).toContain('30')
  })

  it('网络失败映射为 NETWORK_ERROR', async () => {
    await loginAs()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )

    const error = (await fetchRoomStatus({ date: '2027-01-08' }).catch(
      (caught: unknown) => caught,
    )) as ApiError
    expect(error.code).toBe(ErrorCode.NETWORK_ERROR)
  })
})
