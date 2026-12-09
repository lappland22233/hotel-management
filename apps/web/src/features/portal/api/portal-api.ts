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

import { countNights, isValidLocalDate } from './date-price'
import { mockHotelProfile, mockRoomTypes } from './mock-data'
import type {
  HotelProfile,
  LocalDate,
  RoomTypeDetail,
  RoomTypeQuery,
  RoomTypeSummary,
} from './types'

const USE_MOCK = (import.meta.env.VITE_PORTAL_DATA_SOURCE ?? 'mock') === 'mock'

/** 模拟请求耗时，便于演示加载态 */
const MOCK_DELAY_MS = 300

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
    code: ErrorCode.REQUEST_FAILED,
    message: '查询失败，请稍后重试',
    status: 503,
  })
}

/** 校验查询参数：离店日必须晚于入住日 */
function validateQuery(query: RoomTypeQuery): void {
  const fieldErrors: Record<string, string> = {}

  if (!isValidLocalDate(query.checkInDate)) {
    fieldErrors.checkInDate = '请选择入住日'
  }
  if (!isValidLocalDate(query.checkOutDate)) {
    fieldErrors.checkOutDate = '请选择离店日'
  }
  if (!fieldErrors.checkInDate && !fieldErrors.checkOutDate) {
    if (countNights(query.checkInDate, query.checkOutDate) <= 0) {
      fieldErrors.checkOutDate = '离店日必须晚于入住日'
    }
  }
  if (!Number.isInteger(query.guests) || query.guests < 1) {
    fieldErrors.guests = '入住人数至少为 1 人'
  }

  if (Object.keys(fieldErrors).length > 0) {
    throw new ApiError({
      code: ErrorCode.VALIDATION_FAILED,
      message: '查询条件有误，请检查后重试',
      status: 400,
      fieldErrors,
    })
  }
}

/**
 * 模拟可售结果：按房型与入住日生成稳定结果，
 * 保证同一查询重复请求结果一致，便于演示与测试。
 *
 * 规则：
 * - 整日售罄日（入住日为周五或周六）：所有房型无房，用于演示「无房」状态
 * - 其余日期：按房型与日期的稳定哈希给出剩余房量，个别房型可能售罄
 */
function hashSeed(seed: string): number {
  let hash = 0
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) % 9973
  }
  return hash
}

function isFullyBookedDate(checkInDate: LocalDate): boolean {
  const [year, month, day] = checkInDate.split('-').map(Number)
  const weekday = new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1).getDay()
  // 周五、周六为模拟的整日售罄日
  return weekday === 5 || weekday === 6
}

function mockAvailability(roomTypeId: string, checkInDate: LocalDate): number {
  if (isFullyBookedDate(checkInDate)) {
    return 0
  }
  const base = mockRoomTypes.find((item) => item.id === roomTypeId)?.availableCount ?? 0
  const hash = hashSeed(`${roomTypeId}:${checkInDate}`)
  // 约六分之一的日期单个房型售罄
  if (hash % 6 === 0) {
    return 0
  }
  return (hash % base) + 1
}

function toSummary(detail: RoomTypeDetail, checkInDate: LocalDate): RoomTypeSummary {
  const availableCount = mockAvailability(detail.id, checkInDate)
  return {
    id: detail.id,
    name: detail.name,
    summary: detail.summary,
    bedType: detail.bedType,
    maxGuests: detail.maxGuests,
    amenities: detail.amenities,
    coverImage: detail.coverImage,
    price: detail.price,
    availability: availableCount > 0 ? 'available' : 'sold_out',
    availableCount,
  }
}

/**
 * 查询房型列表。
 * 只返回入住人数上限满足条件的房型，门户据此区分「无匹配房型」。
 * 返回项含可售结果，页面据此区分「无房」。
 */
export async function fetchRoomTypes(
  query: RoomTypeQuery,
  signal?: AbortSignal,
): Promise<PaginatedResult<RoomTypeSummary>> {
  validateQuery(query)

  if (!USE_MOCK) {
    return requestJson<PaginatedResult<RoomTypeSummary>>('/public/room-types', {
      query: {
        checkInDate: query.checkInDate,
        checkOutDate: query.checkOutDate,
        guests: query.guests,
        page: query.page ?? 1,
        pageSize: query.pageSize ?? 20,
      },
      signal,
    })
  }

  await delay(MOCK_DELAY_MS, signal)
  if (shouldSimulateFailure()) {
    throwSimulatedFailure()
  }

  const matched = mockRoomTypes.filter((item) => item.maxGuests >= query.guests)
  const items = matched.map((item) => toSummary(item, query.checkInDate))
  const page = query.page ?? 1
  const pageSize = query.pageSize ?? 20
  const start = (page - 1) * pageSize

  return {
    items: items.slice(start, start + pageSize),
    total: items.length,
    page,
    pageSize,
  }
}

/** 查询房型详情 */
export async function fetchRoomTypeDetail(
  roomTypeId: string,
  query: Pick<RoomTypeQuery, 'checkInDate' | 'checkOutDate' | 'guests'>,
  signal?: AbortSignal,
): Promise<RoomTypeDetail> {
  validateQuery({ ...query, page: 1, pageSize: 1 })

  if (!USE_MOCK) {
    return requestJson<RoomTypeDetail>(`/public/room-types/${encodeURIComponent(roomTypeId)}`, {
      query: {
        checkInDate: query.checkInDate,
        checkOutDate: query.checkOutDate,
        guests: query.guests,
      },
      signal,
    })
  }

  await delay(MOCK_DELAY_MS, signal)
  if (shouldSimulateFailure()) {
    throwSimulatedFailure()
  }

  const detail = mockRoomTypes.find((item) => item.id === roomTypeId)
  if (!detail) {
    throw new ApiError({
      code: ErrorCode.NOT_FOUND,
      message: '未找到该房型',
      status: 404,
    })
  }

  const availableCount = mockAvailability(detail.id, query.checkInDate)
  return {
    ...detail,
    availability: availableCount > 0 ? 'available' : 'sold_out',
    availableCount,
  }
}

/** 查询酒店基本信息与联系方式 */
export async function fetchHotelProfile(signal?: AbortSignal): Promise<HotelProfile> {
  if (!USE_MOCK) {
    return requestJson<HotelProfile>('/public/hotel', { signal })
  }

  await delay(MOCK_DELAY_MS, signal)
  if (shouldSimulateFailure()) {
    throwSimulatedFailure()
  }

  return mockHotelProfile
}

export { ApiError, ErrorCode, toApiError }
