/**
 * 门户公开查询接口调用。
 *
 * 数据来源由 `VITE_PORTAL_DATA_SOURCE` 决定：
 * - `mock`（默认）：使用符合契约的模拟数据，接口未就绪时开发与演示
 * - `api`：调用真实后端 `/api/v1/public`
 *
 * 服务端由管理后台组实现，字段变更需先对齐契约再联调。
 */

import { ApiError, ErrorCode, requestJson, toApiError } from '@/shared/api-client'
import type { PaginatedResult } from '@/shared/api-client'
import { countNights, isCalendarDate } from '@/shared/hotel-date'

import { hotelProfile, portalConfigError } from '../hotel-profile'
import { mockRoomTypes } from './mock-data'
import type { RoomType, RoomTypeFilters, RoomTypeQuery } from './types'

const USE_MOCK = import.meta.env.VITE_PORTAL_DATA_SOURCE !== 'api'

/** 模拟请求耗时，便于演示加载态 */
const MOCK_DELAY_MS = 300

/** 配置缺失时直接失败，避免用空门店或默认门店发出请求 */
function assertPortalConfigured(): void {
  if (portalConfigError !== null) {
    throw new ApiError({
      code: ErrorCode.INTERNAL_ERROR,
      message: portalConfigError,
      status: 500,
    })
  }
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(new DOMException('Aborted', 'AbortError'))
      },
      { once: true },
    )
  })
}

/**
 * 仅开发演示用：URL 带 `?mockError=1` 时模拟请求失败，
 * 用于验证门户的失败态与重试入口。真实 API 模式不受影响。
 */
function shouldSimulateFailure(): boolean {
  if (!USE_MOCK || typeof window === 'undefined') {
    return false
  }
  return new URLSearchParams(window.location.search).get('mockError') === '1'
}

function throwSimulatedFailure(): never {
  throw new ApiError({
    code: ErrorCode.INTERNAL_ERROR,
    message: '查询失败，请稍后重试',
    status: 503,
  })
}

function validateQuery(query: RoomTypeQuery): void {
  const { checkinDate, checkoutDate, guestCount, page, pageSize } = query
  const fieldErrors: Record<string, string> = {}

  if (checkinDate !== undefined || checkoutDate !== undefined) {
    if (checkinDate === undefined || !isCalendarDate(checkinDate)) {
      fieldErrors.checkinDate = '请选择有效的入住日'
    }
    if (checkoutDate === undefined || !isCalendarDate(checkoutDate)) {
      fieldErrors.checkoutDate = '请选择有效的离店日'
    }
    if (
      checkinDate &&
      checkoutDate &&
      !fieldErrors.checkinDate &&
      !fieldErrors.checkoutDate &&
      countNights(checkinDate, checkoutDate) <= 0
    ) {
      fieldErrors.checkoutDate = '离店日必须晚于入住日'
    }
  }
  if (guestCount !== undefined && (!Number.isInteger(guestCount) || guestCount < 1)) {
    fieldErrors.guestCount = '入住人数必须为正整数'
  }
  if (page !== undefined && (!Number.isInteger(page) || page < 1)) {
    fieldErrors.page = '页码必须为正整数'
  }
  if (pageSize !== undefined && (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100)) {
    fieldErrors.pageSize = '每页数量必须为 1 至 100 的整数'
  }
  if (Object.keys(fieldErrors).length > 0) {
    throw new ApiError({
      code: ErrorCode.VALIDATION_ERROR,
      message: '查询条件有误，请检查后重试',
      status: 400,
      fieldErrors,
    })
  }
}

/** 模拟房型是否在所选区间的每晚均有房。周五和周六用于演示售罄。 */
function withMockAvailability(
  room: RoomType,
  { checkinDate, checkoutDate }: RoomTypeFilters,
): RoomType {
  if (!checkinDate || !checkoutDate) {
    return room
  }
  const firstNight = Date.parse(checkinDate)
  const nights = countNights(checkinDate, checkoutDate)
  for (let index = 0; index < nights; index += 1) {
    const date = new Date(firstNight + index * 86_400_000)
    const weekday = date.getUTCDay()
    const seed = `${room.id}:${date.toISOString().slice(0, 10)}`
    let hash = 0
    for (const character of seed) {
      hash = (hash * 31 + character.charCodeAt(0)) % 9973
    }
    if (weekday === 5 || weekday === 6 || hash % 6 === 0) {
      return { ...room, available: false }
    }
  }
  return { ...room, available: true }
}

export async function fetchRoomTypes(
  query: RoomTypeQuery = {},
  signal?: AbortSignal,
): Promise<PaginatedResult<RoomType>> {
  assertPortalConfigured()
  validateQuery(query)
  const { checkinDate, checkoutDate, guestCount, page = 1, pageSize = 20 } = query
  if (!USE_MOCK) {
    return requestJson<PaginatedResult<RoomType>>('/public/room-types', {
      query: { hotelId: hotelProfile.id, checkinDate, checkoutDate, guestCount, page, pageSize },
      signal,
    })
  }
  await delay(MOCK_DELAY_MS, signal)
  if (shouldSimulateFailure()) {
    throwSimulatedFailure()
  }

  const matched = mockRoomTypes.filter((room) => room.capacity >= (guestCount ?? 1))
  const start = (page - 1) * pageSize
  return {
    items: matched.slice(start, start + pageSize).map((room) => withMockAvailability(room, query)),
    total: matched.length,
    page,
    pageSize,
  }
}

export async function fetchRoomTypeDetail(
  roomTypeId: string,
  query: RoomTypeFilters = {},
  signal?: AbortSignal,
): Promise<RoomType> {
  assertPortalConfigured()
  validateQuery(query)
  const { checkinDate, checkoutDate, guestCount } = query
  if (!USE_MOCK) {
    return requestJson<RoomType>(`/public/room-types/${encodeURIComponent(roomTypeId)}`, {
      query: { hotelId: hotelProfile.id, checkinDate, checkoutDate, guestCount },
      signal,
    })
  }
  await delay(MOCK_DELAY_MS, signal)
  if (shouldSimulateFailure()) {
    throwSimulatedFailure()
  }

  const detail = mockRoomTypes.find(
    (room) => room.id === roomTypeId && room.capacity >= (guestCount ?? 1),
  )
  if (!detail) {
    throw new ApiError({ code: ErrorCode.NOT_FOUND, message: '未找到该房型', status: 404 })
  }
  return withMockAvailability(detail, query)
}

export { ApiError, ErrorCode, toApiError }
