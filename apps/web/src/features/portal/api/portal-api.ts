/**
 * 门户公开查询接口调用。
 *
 * 数据来源由 `VITE_PORTAL_DATA_SOURCE` 决定：
 * - `mock`（默认）：使用符合契约的模拟数据，接口未就绪时开发与演示
 * - `api`：调用真实后端 `/api/v1/public`
 *
 * 服务端由管理后台组实现，字段变更需先对齐契约再联调。
 */

/*
 * 模块补充说明（portal/api/portal-api.ts）：
 * 1. 对外只暴露两个查询：房型列表与房型详情，内部按 USE_MOCK 分流到模拟数据或真实后端；
 * 2. 入口统一做三件事：校验门户配置、校验查询参数（日期成对有序、人数/分页合法）、
 *    把非法输入转成带 fieldErrors 的 ApiError，让页面能逐字段提示；
 * 3. 模拟模式做了三件「像真接口」的事：人为延迟（演示加载态）、可选的失败模拟（?mockError=1）、
 *    按日期计算可售性（周五/周六演示售罄）；
 * 4. 用 AbortSignal 支持请求取消，页面切换或参数变化时可中断旧请求，避免结果错乱。
 */
// 引入统一客户端：ApiError/ErrorCode 用于本地校验失败，requestJson 走真实后端，toApiError 做错误归一
import { ApiError, ErrorCode, requestJson, toApiError } from '@/shared/api-client'
// 仅类型引入分页结果结构，保证返回值与后端分页契约一致
import type { PaginatedResult } from '@/shared/api-client'
// 日期工具：countNights 计算房晚数，isCalendarDate 校验 YYYY-MM-DD 合法性
import { countNights, isCalendarDate } from '@/shared/hotel-date'

// 门户配置：hotelProfile 提供门店 ID，portalConfigError 表示配置缺失时的错误文案
import { hotelProfile, portalConfigError } from '../hotel-profile'
// 模拟数据：结构符合契约，mock 模式下作为数据源
import { mockRoomTypes } from './mock-data'
// 门户契约类型：房型、筛选条件与查询参数
import type { RoomType, RoomTypeFilters, RoomTypeQuery } from './types'

// 数据源开关：只有显式配置为 'api' 才走真实后端，默认（含未配置）使用模拟数据，便于离线开发
const USE_MOCK = import.meta.env.VITE_PORTAL_DATA_SOURCE !== 'api'

/** 模拟请求耗时，便于演示加载态 */
// 300ms 足以让骨架屏/加载指示器可见，又不会让演示显得迟钝
const MOCK_DELAY_MS = 300

/** 配置缺失时直接失败，避免用空门店或默认门店发出请求 */
// 内部守卫：门户必须有绑定门店，否则查到的数据可能来自错误门店
function assertPortalConfigured(): void {
  // portalConfigError 非 null 表示配置不完整（缺少门店 ID 等）
  if (portalConfigError !== null) {
    // 以 500 语义抛出：属于部署配置问题，不是用户输入问题
    throw new ApiError({
      // 内部错误码：页面会展示为「服务异常」而非「参数错误」
      code: ErrorCode.INTERNAL_ERROR,
      // 直接使用配置模块给出的可读文案，便于运维据此修正环境变量
      message: portalConfigError,
      // 语义上等价于服务端不可用
      status: 500,
    })
  }
}

// 模拟延迟：让 mock 模式也具备真实网络的异步特征，并支持被 AbortSignal 取消
function delay(ms: number, signal?: AbortSignal): Promise<void> {
  // 手写 Promise 以便同时处理「到点完成」与「提前取消」两种结局
  return new Promise((resolve, reject) => {
    // 启动定时器，到点后 resolve 让请求继续
    const timer = setTimeout(resolve, ms)
    // 若调用方传了取消信号，则监听一次 abort 事件
    signal?.addEventListener(
      // 事件名固定为 abort
      'abort',
      () => {
        // 取消时清理定时器，避免无意义的后续回调
        clearTimeout(timer)
        // 抛出与 fetch 取消一致的 AbortError，使上层可用同一套逻辑识别取消
        reject(new DOMException('Aborted', 'AbortError'))
      },
      // once: true 确保监听器只执行一次，避免重复触发与内存泄漏
      { once: true },
    )
  })
}

/**
 * 仅开发演示用：URL 带 `?mockError=1` 时模拟请求失败，
 * 用于验证门户的失败态与重试入口。真实 API 模式不受影响。
 */
// 内部判断：是否应当人为制造一次失败
function shouldSimulateFailure(): boolean {
  // 真实 API 模式或非浏览器环境（如单元测试）一律不模拟
  if (!USE_MOCK || typeof window === 'undefined') {
    // 不模拟
    return false
  }
  // 读取查询参数 mockError，约定值 '1' 表示开启失败模拟
  return new URLSearchParams(window.location.search).get('mockError') === '1'
}

// 抛出模拟失败：用于演示门户的失败态 UI 与重试入口
function throwSimulatedFailure(): never {
  // 用 503 语义表示「服务暂时不可用」，页面会展示可重试的错误提示
  throw new ApiError({
    // 内部错误码：属于服务端不可用而非用户输入问题
    code: ErrorCode.INTERNAL_ERROR,
    // 面向客人的可读文案
    message: '查询失败，请稍后重试',
    // 服务不可用状态码
    status: 503,
  })
}

// 查询参数校验：把所有非法输入汇总成 fieldErrors 一次性抛出，避免用户逐项试错
function validateQuery(query: RoomTypeQuery): void {
  // 解构出需要校验的字段
  const { checkinDate, checkoutDate, guestCount, page, pageSize } = query
  // 字段错误容器：键为字段名，值为可展示文案
  const fieldErrors: Record<string, string> = {}

  // 日期校验：只在用户填了其中任一日期时才校验成对性与合法性
  if (checkinDate !== undefined || checkoutDate !== undefined) {
    // 入住日必须存在且是合法日历日
    if (checkinDate === undefined || !isCalendarDate(checkinDate)) {
      // 记录入住日错误
      fieldErrors.checkinDate = '请选择有效的入住日'
    }
    // 离店日必须存在且是合法日历日
    if (checkoutDate === undefined || !isCalendarDate(checkoutDate)) {
      // 记录离店日错误
      fieldErrors.checkoutDate = '请选择有效的离店日'
    }
    // 两个日期都合法时才校验先后顺序，避免在已有格式错误时叠加顺序错误
    if (
      // 入住日存在
      checkinDate &&
      // 离店日存在
      checkoutDate &&
      // 入住日本身没有格式错误
      !fieldErrors.checkinDate &&
      // 离店日本身没有格式错误
      !fieldErrors.checkoutDate &&
      // 房晚数必须大于 0，即离店日晚于入住日
      countNights(checkinDate, checkoutDate) <= 0
    ) {
      // 顺序错误归到离店日字段上，提示更直观
      fieldErrors.checkoutDate = '离店日必须晚于入住日'
    }
  }
  // 人数校验：必须是大于 0 的整数（小数或 0 都会导致容量过滤失真）
  if (guestCount !== undefined && (!Number.isInteger(guestCount) || guestCount < 1)) {
    // 记录人数错误
    fieldErrors.guestCount = '入住人数必须为正整数'
  }
  // 页码校验：必须是正整数，避免出现第 0 页或小数页
  if (page !== undefined && (!Number.isInteger(page) || page < 1)) {
    // 记录页码错误
    fieldErrors.page = '页码必须为正整数'
  }
  // 每页数量校验：1~100，限制上限避免一次拉取过多数据
  if (pageSize !== undefined && (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100)) {
    // 记录每页数量错误
    fieldErrors.pageSize = '每页数量必须为 1 至 100 的整数'
  }
  // 存在任一字段错误时统一抛出，携带完整 fieldErrors 供表单逐字段标红
  if (Object.keys(fieldErrors).length > 0) {
    // 校验错误语义：400 + VALIDATION_ERROR
    throw new ApiError({
      // 校验失败错误码
      code: ErrorCode.VALIDATION_ERROR,
      // 整体提示文案
      message: '查询条件有误，请检查后重试',
      // HTTP 400 语义
      status: 400,
      // 逐字段错误，页面据此把提示挂到对应输入框
      fieldErrors,
    })
  }
}

/** 模拟房型是否在所选区间的每晚均有房。周五和周六用于演示售罄。 */
// 入参：房型与日期区间；返回：带 available 标记的房型副本（不改原对象）
function withMockAvailability(
  // 待判断的房型
  room: RoomType,
  // 只用到日期两个字段
  { checkinDate, checkoutDate }: RoomTypeFilters,
): RoomType {
  // 未带日期时不做可售判断，available 保持缺省
  if (!checkinDate || !checkoutDate) {
    // 原样返回，表示「未判断可售性」
    return room
  }
  // 第一晚的时间戳（UTC 零点），作为逐晚遍历的起点
  const firstNight = Date.parse(checkinDate)
  // 房晚数（左闭右开区间的天数）
  const nights = countNights(checkinDate, checkoutDate)
  // 逐晚检查：任一晚无房即整体不可售
  for (let index = 0; index < nights; index += 1) {
    // 计算第 index 晚的日期（用毫秒偏移避免夏令时干扰）
    const date = new Date(firstNight + index * 86_400_000)
    // 取星期几（0=周日 … 5=周五 6=周六），UTC 取值与日历日字符串口径一致
    const weekday = date.getUTCDay()
    // 构造稳定的种子：房型 ID + 日期，保证同一房型同一天结果始终一致（可复现）
    const seed = `${room.id}:${date.toISOString().slice(0, 10)}`
    // 简单字符串哈希初值
    let hash = 0
    // 逐字符滚动哈希：乘 31 累加后取模，得到稳定的伪随机分布
    for (const character of seed) {
      // 取模 9973（质数）让分布更均匀，同时避免溢出
      hash = (hash * 31 + character.charCodeAt(0)) % 9973
    }
    // 周五/周六固定演示售罄；其他日期约 1/6 概率售罄，用于演示部分不可售场景
    if (weekday === 5 || weekday === 6 || hash % 6 === 0) {
      // 返回不可售副本（不改动 mock 原始数据）
      return { ...room, available: false }
    }
  }
  // 全部房晚都有房
  return { ...room, available: true }
}

// 查询房型列表：mock 模式下从本地数据分页过滤，api 模式下请求真实后端
export async function fetchRoomTypes(
  // 查询参数：日期、人数、分页
  query: RoomTypeQuery = {},
  // 可选的取消信号
  signal?: AbortSignal,
): Promise<PaginatedResult<RoomType>> {
  // 先校验门户配置，缺少门店 ID 时不发请求
  assertPortalConfigured()
  // 再校验查询参数，非法输入直接以 fieldErrors 抛错
  validateQuery(query)
  // 解构参数并给分页默认值：第 1 页、每页 20 条
  const { checkinDate, checkoutDate, guestCount, page = 1, pageSize = 20 } = query
  // 真实 API 模式：直接请求后端公开接口
  if (!USE_MOCK) {
    // GET /public/room-types；hotelId 必带，保证查询落到门户绑定门店
    return requestJson<PaginatedResult<RoomType>>('/public/room-types', {
      // 查询参数：可选字段为 undefined 时会被客户端自动跳过
      query: { hotelId: hotelProfile.id, checkinDate, checkoutDate, guestCount, page, pageSize },
      // 透传取消信号，支持页面切换时中断请求
      signal,
    })
  }
  // 模拟模式：先制造异步延迟，让加载态真实可见
  await delay(MOCK_DELAY_MS, signal)
  // 开发演示用的失败模拟（?mockError=1）
  if (shouldSimulateFailure()) {
    // 抛出可重试错误，验证页面失败态
    throwSimulatedFailure()
  }

  // 按人数过滤：未传人数时按 1 人处理，保证默认返回全部房型
  const matched = mockRoomTypes.filter((room) => room.capacity >= (guestCount ?? 1))
  // 计算分页起点：页码从 1 开始，故用 (page - 1) * pageSize
  const start = (page - 1) * pageSize
  // 返回与后端同构的分页结果
  return {
    // 当前页数据：切片后逐项计算可售性
    items: matched.slice(start, start + pageSize).map((room) => withMockAvailability(room, query)),
    // 总条数取过滤后的长度（不是当前页条数）
    total: matched.length,
    // 回显页码，便于页面校验
    page,
    // 回显每页条数
    pageSize,
  }
}

// 查询房型详情：用于详情页展示与预订前确认可售性
export async function fetchRoomTypeDetail(
  // 房型 ID，路径参数会做 URL 转义
  roomTypeId: string,
  // 筛选条件：带日期时会判断该房型是否可覆盖所选房晚
  query: RoomTypeFilters = {},
  // 可选的取消信号
  signal?: AbortSignal,
): Promise<RoomType> {
  // 门户配置校验（缺少门店时直接失败）
  assertPortalConfigured()
  // 参数校验（日期成对、人数合法等）
  validateQuery(query)
  // 详情只需要这三个参数，不含分页
  const { checkinDate, checkoutDate, guestCount } = query
  // 真实 API 模式：请求后端详情接口
  if (!USE_MOCK) {
    // GET /public/room-types/{id}；路径参数做 encodeURIComponent 防止特殊字符破坏 URL
    return requestJson<RoomType>(`/public/room-types/${encodeURIComponent(roomTypeId)}`, {
      // 门店 ID 必带，其余参数可选
      query: { hotelId: hotelProfile.id, checkinDate, checkoutDate, guestCount },
      // 透传取消信号
      signal,
    })
  }
  // 模拟延迟，保持与真实网络相同的异步特征
  await delay(MOCK_DELAY_MS, signal)
  // 失败模拟（开发演示）
  if (shouldSimulateFailure()) {
    // 抛出可重试错误
    throwSimulatedFailure()
  }

  // 在模拟数据中查找：ID 匹配且容量满足人数要求（与列表的过滤口径保持一致）
  const detail = mockRoomTypes.find(
    (room) => room.id === roomTypeId && room.capacity >= (guestCount ?? 1),
  )
  // 未命中时返回 404 语义，页面据此展示「房型不存在」空态
  if (!detail) {
    // 明确 404：找不到该房型（或人数超出容量）
    throw new ApiError({ code: ErrorCode.NOT_FOUND, message: '未找到该房型', status: 404 })
  }
  // 返回详情，并按日期补上可售标记
  return withMockAvailability(detail, query)
}

// 再导出错误相关能力：门户页面从本模块即可拿到 ApiError/ErrorCode/toApiError，无需再引 api-client
export { ApiError, ErrorCode, toApiError }
