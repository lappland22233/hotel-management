/**
 * 门户 URL 查询参数解析。
 *
 * 列表页首次加载、站内跳转和详情页返回都使用同一套规则，
 * 保证地址栏是筛选条件与页码的唯一状态源。
 */

/*
 * 模块补充说明（portal/query.ts）：
 * 1. 把「不可信的 URL 查询参数」解析为强类型查询对象，任何非法值都回落到默认值，
 *    因此页面无需到处写防御式判断；
 * 2. vue-router 的 query 值可能是 string | string[] | null，firstQueryValue 统一取第一个可读值；
 * 3. 日期缺省时用「酒店时区下的今天/明天」，而不是浏览器本地时区，避免跨时区用户看到偏差；
 * 4. 兼容 checkInDate/checkOutDate、guests 等历史参数名，保证旧链接仍可正常打开。
 */
// 日期工具：hotelToday 取酒店时区今天，isCalendarDate 校验日历日合法
import { hotelToday, isCalendarDate } from '@/shared/hotel-date'

// 门户日期工具：addDays 由入住日推导默认离店日
import { addDays } from './date'

/** 列表页未指定入住人数时使用的默认值 */
// 双人出行是最常见的预订场景，作为默认值可减少用户输入
export const DEFAULT_GUEST_COUNT = 2

// 列表页查询条件：解析后的强类型结构，作为页面请求参数的唯一来源
export interface RoomSearchQuery {
  // 入住日（日历日）
  checkinDate: string
  // 离店日（日历日，晚于入住日）
  checkoutDate: string
  // 入住人数（至少 1）
  guestCount: number
  // 页码（从 1 开始）
  page: number
}

/** vue-router 的查询值可能是数组，统一取第一个可读值 */
// 内部工具：把 unknown 归一化为字符串或 undefined，供各解析函数复用
function firstQueryValue(value: unknown): string | undefined {
  // 数组（如 ?a=1&a=2）取第一个元素并递归解析
  if (Array.isArray(value)) {
    // 递归取首项，保证多层数组也能处理
    return firstQueryValue(value[0])
  }
  // 字符串可直接使用
  if (typeof value === 'string') {
    // 原样返回（是否合法由调用方判断）
    return value
  }
  // 数字（部分场景 query 会给出数字）转字符串，并排除 NaN/Infinity
  if (typeof value === 'number' && Number.isFinite(value)) {
    // 转成字符串以统一后续解析
    return String(value)
  }
  // null/undefined/对象等一律视为未提供
  return undefined
}

/** 解析日历日；缺失或非法时使用回退值 */
// 入参：原始查询值与回退值；返回：合法日历日字符串
export function parseCalendarDate(value: unknown, fallback: string): string {
  // 先归一化取得字符串形式
  const raw = firstQueryValue(value)
  // 只有存在且为合法日历日才采用，否则用回退值（如酒店时区今天）
  return raw !== undefined && isCalendarDate(raw) ? raw : fallback
}

/** 解析入住人数；只有明确给出正整数时才返回数字 */
// 返回 undefined 表示「URL 未指定人数」，由调用方决定是否使用默认值
export function parseGuestCount(value: unknown): number | undefined {
  // 归一化为字符串
  const raw = firstQueryValue(value)
  // 未提供或纯空白视为未指定
  if (raw === undefined || raw.trim() === '') {
    // 未指定
    return undefined
  }
  // 转数字（Number 会包容 '2abc' 为 NaN，下方整数校验会拦下）
  const parsed = Number(raw)
  // 必须是大于等于 1 的整数，其他情况一律视为非法
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : undefined
}

/** 解析页码；缺失或非法时回到第 1 页 */
// 与 parseGuestCount 不同：页码拥有明确的默认值 1，因此直接返回 number
export function parsePage(value: unknown): number {
  // 归一化为字符串
  const raw = firstQueryValue(value)
  // 未提供或纯空白：默认第 1 页
  if (raw === undefined || raw.trim() === '') {
    // 首页
    return 1
  }
  // 转数字
  const parsed = Number(raw)
  // 必须是大于等于 1 的整数，否则视为非法并回落到第 1 页
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1
}

/** 读取列表页查询条件；缺失字段使用酒店时区下的今天、明天与默认人数 */
// 入参：vue-router 提供的原始查询对象；返回：可直接用于请求的强类型条件
export function readRoomSearchQuery(query: Record<string, unknown>): RoomSearchQuery {
  // 入住日：兼容 checkinDate / checkInDate 两种写法，缺省用酒店时区今天
  const checkinDate = parseCalendarDate(query.checkinDate ?? query.checkInDate, hotelToday())

  // 组装完整查询条件
  return {
    // 入住日（已校验）
    checkinDate,
    // 离店日：兼容两种写法，缺省用入住日 + 1 天，保证房晚数至少为 1
    checkoutDate: parseCalendarDate(
      // 两种参数名取其一
      query.checkoutDate ?? query.checkOutDate,
      // 默认住一晚
      addDays(checkinDate, 1),
    ),
    // 人数：兼容 guestCount / guests，未指定时用默认 2 人
    guestCount: parseGuestCount(query.guestCount ?? query.guests) ?? DEFAULT_GUEST_COUNT,
    // 页码：非法或缺失回落到第 1 页
    page: parsePage(query.page),
  }
}

/** URL 是否显式包含日期或人数筛选（页码不算），用于区分“只翻页”和“清空筛选” */
// 入参：原始查询对象；返回：是否存在任何筛选条件（页码被刻意排除）
export function hasRoomSearchFilters(query: Record<string, unknown>): boolean {
  // 列出所有可能的筛选参数名（含历史别名）
  return [
    // 入住日（新写法）
    query.checkinDate,
    // 入住日（历史写法）
    query.checkInDate,
    // 离店日（新写法）
    query.checkoutDate,
    // 离店日（历史写法）
    query.checkOutDate,
    // 人数（新写法）
    query.guestCount,
    // 人数（历史写法）
    query.guests,
  ].some((value) => {
    // 数组形态：任一非空白字符串即视为存在筛选
    if (Array.isArray(value)) {
      // 任一项有效即返回 true
      return value.some((item) => typeof item === 'string' && item.trim() !== '')
    }
    // 标量形态：必须是非空白字符串（空串等同于未提供）
    return typeof value === 'string' && value.trim() !== ''
  })
}
