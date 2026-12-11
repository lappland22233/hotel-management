/**
 * 门户 URL 查询参数解析。
 *
 * 列表页首次加载、站内跳转和详情页返回都使用同一套规则，
 * 保证地址栏是筛选条件与页码的唯一状态源。
 */
import { hotelToday, isCalendarDate } from '@/shared/hotel-date'

import { addDays } from './date'

/** 列表页未指定入住人数时使用的默认值 */
export const DEFAULT_GUEST_COUNT = 2

export interface RoomSearchQuery {
  checkinDate: string
  checkoutDate: string
  guestCount: number
  page: number
}

/** vue-router 的查询值可能是数组，统一取第一个可读值 */
function firstQueryValue(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    return firstQueryValue(value[0])
  }
  if (typeof value === 'string') {
    return value
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  return undefined
}

/** 解析日历日；缺失或非法时使用回退值 */
export function parseCalendarDate(value: unknown, fallback: string): string {
  const raw = firstQueryValue(value)
  return raw !== undefined && isCalendarDate(raw) ? raw : fallback
}

/** 解析入住人数；只有明确给出正整数时才返回数字 */
export function parseGuestCount(value: unknown): number | undefined {
  const raw = firstQueryValue(value)
  if (raw === undefined || raw.trim() === '') {
    return undefined
  }
  const parsed = Number(raw)
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : undefined
}

/** 解析页码；缺失或非法时回到第 1 页 */
export function parsePage(value: unknown): number {
  const raw = firstQueryValue(value)
  if (raw === undefined || raw.trim() === '') {
    return 1
  }
  const parsed = Number(raw)
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1
}

/** 读取列表页查询条件；缺失字段使用酒店时区下的今天、明天与默认人数 */
export function readRoomSearchQuery(query: Record<string, unknown>): RoomSearchQuery {
  const checkinDate = parseCalendarDate(query.checkinDate ?? query.checkInDate, hotelToday())

  return {
    checkinDate,
    checkoutDate: parseCalendarDate(
      query.checkoutDate ?? query.checkOutDate,
      addDays(checkinDate, 1),
    ),
    guestCount: parseGuestCount(query.guestCount ?? query.guests) ?? DEFAULT_GUEST_COUNT,
    page: parsePage(query.page),
  }
}

/** URL 是否显式包含日期或人数筛选（页码不算），用于区分“只翻页”和“清空筛选” */
export function hasRoomSearchFilters(query: Record<string, unknown>): boolean {
  return [
    query.checkinDate,
    query.checkInDate,
    query.checkoutDate,
    query.checkOutDate,
    query.guestCount,
    query.guests,
  ].some((value) => {
    if (Array.isArray(value)) {
      return value.some((item) => typeof item === 'string' && item.trim() !== '')
    }
    return typeof value === 'string' && value.trim() !== ''
  })
}
