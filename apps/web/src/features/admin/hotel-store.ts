/**
 * 门店上下文（全局单例）。
 *
 * 契约（`apps/api/API.md`「数据范围与酒店参数」）：
 * - 管理接口统一接受可选查询参数 `hotelId`：`ops_admin` 用它切换门店，其他角色传入会被忽略；
 * - `GET /admin/hotels` 对普通员工只返回所属门店，对 `ops_admin` 返回全部；
 * - 普通员工只有一家门店，`ops_admin` 有多家，默认取 `session.user.hotelId`。
 *
 * 本 store 只保存「当前选中的门店」，真正的隔离由服务端完成：
 * `admin-api` 会把它注入到每个业务请求的查询串里（见 `withHotelId`）。
 */

/*
 * 模块补充说明（admin/hotel-store.ts）：
 * 1. 维护模块级响应式单例：可选门店列表、当前门店 ID、加载态与错误信息；
 * 2. currentHotelId 采用「用户选择 → 会话所属门店」的回退链，保证首屏请求也带对 hotelId；
 * 3. loadHotels 兼容数组与 { items } 两种响应形状，并过滤脏数据，失败不阻断页面；
 * 4. setCurrentHotel 拒绝切换到未授权门店，防止越权访问别家数据；
 * 5. watchCurrentHotel 让各列表页一行代码实现「切店即刷新」。
 */
// 引入 reactive 建立响应式状态，watch 监听门店切换以触发各页面重新加载
import { reactive, watch } from 'vue'

// 请求与错误归一化：门店列表加载复用统一客户端，错误统一转 ApiError 取可读文案
import { requestJson, toApiError } from '@/shared/api-client'
// 读取当前登录用户：会话里带有员工所属门店，用于默认门店兜底
import { currentUser } from '@/features/auth/session'
// 门店实体类型：与后端 /admin/hotels 返回结构一致
import type { Hotel } from './api/types'

// 状态结构：对外只读，写操作统一通过下方导出的函数完成
interface HotelState {
  /** 可选门店；普通员工只有一家 */
  // ops_admin 拥有全部门店，可在此切换；其他角色通常只有一条
  hotels: Hotel[]
  /** 当前门店；`null` 表示尚未确定，此时按会话所属门店兜底 */
  // 保持 null 语义而非空字符串，便于用 ?? 做回退链
  currentHotelId: string | null
  // 是否正在请求门店列表：驱动加载指示并防止并发重复请求
  loading: boolean
  // 最近一次加载失败的可读文案；null 表示无错误
  error: string | null
  /** 是否已成功加载过一次，用于并发/重复请求去重 */
  // 与 loading 配合实现「已加载则复用缓存」
  loaded: boolean
}

// 模块级单例：整个后台共享同一份门店上下文，切换后各页面感知一致
const state = reactive<HotelState>({
  // 初始无门店数据，等待 loadHotels 填充
  hotels: [],
  // 初始未确定当前门店，此时 currentHotelId() 会回落到会话所属门店
  currentHotelId: null,
  // 初始不在加载中
  loading: false,
  // 初始无错误
  error: null,
  // 初始未加载
  loaded: false,
})

/** 只读快照，供组件在模板中直接绑定 */
// 返回 Readonly 视图：约束调用方不要绕过写函数直接改状态
export function useHotelStore(): Readonly<HotelState> {
  // 直接返回响应式单例，组件读取即建立依赖
  return state
}

/**
 * 当前门店 ID。
 * 优先取用户切换后的选择，其次回落到会话所属门店——这样首屏（门店列表还没回来时）
 * 发出的业务请求也已经带上正确的 `hotelId`。都取不到时返回 `null`，让服务端按本店处理。
 */
// 返回字符串 ID 或 null；调用方据此决定是否在查询串中带 hotelId
export function currentHotelId(): string | null {
  // ?? 链：先用户选择，再会话兜底；两者都为空时返回 null 交给服务端判定
  return state.currentHotelId ?? currentUser()?.hotelId ?? null
}

/** 当前门店实体；门店列表尚未加载或本店不在列表内时为 `null` */
// 返回门店对象或 null，供顶栏展示门店名称等
export function currentHotel(): Hotel | null {
  // 先取当前生效的门店 ID
  const id = currentHotelId()
  // 在已加载列表中查找；未找到时用 null 表示（列表可能尚未加载完成）
  return state.hotels.find((hotel) => hotel.id === id) ?? null
}

/**
 * 从响应体读取门店列表。
 * 契约未明确列表是否分页，因此同时接受 `Hotel[]` 与 `{ items: Hotel[] }` 两种形状，
 * 并过滤掉缺少 `id`/`name` 的脏数据，避免顶栏选择器渲染出空选项。
 */
// 入参：接口原始响应体（unknown）；返回：已清洗的门店数组
function readHotels(body: unknown): Hotel[] {
  // 三态归一：直接是数组就用它；是 { items } 形状就取 items；否则空数组
  const list = Array.isArray(body)
    ? body
    : Array.isArray((body as { items?: unknown } | null)?.items)
      ? ((body as { items: unknown[] }).items ?? [])
      : []
  // 只保留结构合法的项：必须是对象且 id 为非空字符串、name 为字符串，保证 UI 可用
  return list.filter(
    (item): item is Hotel =>
      // 必须是对象
      typeof item === 'object' &&
      // 排除 null（typeof null === 'object'）
      item !== null &&
      // id 必须是字符串
      typeof (item as Hotel).id === 'string' &&
      // id 不能为空串，避免出现无法定位的门店
      (item as Hotel).id.length > 0 &&
      // name 必须是字符串，保证顶栏有可展示文案
      typeof (item as Hotel).name === 'string',
  )
}

/**
 * 加载可选门店。
 * 已加载且未要求强制刷新时直接复用，避免每个页面重复请求。
 * 失败只记录到 `state.error` 并保留旧列表——门店上下文是「背景状态」，
 * 不应阻断导航或页面自身的加载流程。
 */
// 入参 force：为 true 时忽略缓存强制重新拉取（如切换账号后手动刷新）
export async function loadHotels(force = false): Promise<void> {
  // 正在请求中：直接返回，避免并发重复请求（也保证后面的选择逻辑不被打断）
  if (state.loading) {
    // 复用进行中的请求
    return
  }
  // 已成功加载过且未要求刷新：复用缓存，避免每次进后台都请求
  if (state.loaded && !force) {
    // 使用现有数据
    return
  }
  // 标记加载中，驱动加载指示并阻止重入
  state.loading = true
  // 清空上一次错误，避免加载期间仍展示旧错误
  state.error = null
  // try/finally 保证 loading 一定复位
  try {
    // 请求门店列表；用 unknown 接收，由 readHotels 做结构归一化
    const body = await requestJson<unknown>('/admin/hotels')
    // 归一化为干净的门店数组
    const hotels = readHotels(body)
    // 写入门店列表
    state.hotels = hotels
    // 标记已成功加载，供后续缓存判断
    state.loaded = true

    // 保留已有选择；失效或首次加载时回落到会话所属门店，再回落到第一家
    // 计算优先门店：当前选中 > 会话所属门店 > null
    const preferred = state.currentHotelId ?? currentUser()?.hotelId ?? null
    // 检查优先门店是否仍在可选列表中（可能已被停用或无权限）
    const matched = hotels.find((hotel) => hotel.id === preferred)
    // 依次回退：命中的门店 > 列表第一家 > 原优先值（可能是 null，交给服务端按本店处理）
    state.currentHotelId = matched?.id ?? hotels[0]?.id ?? preferred
  } catch (error) {
    // 失败只记录文案，不抛出：门店上下文是背景状态，不应阻断页面自身的加载
    state.error = toApiError(error).message || '门店列表加载失败，请稍后重试'
  } finally {
    // 无论成功失败都复位加载态
    state.loading = false
  }
}

/**
 * 切换当前门店。
 * 传入不在可选列表内的 ID 时拒绝切换（防止越权访问别家门店），
 * 列表尚未加载时允许直接设置，便于首屏与测试。
 */
// 入参：目标门店 ID；返回是否切换成功（false 表示空值或不在授权列表内）
export function setCurrentHotel(id: string): boolean {
  // 去除首尾空白，避免「有空格但不为空」的无效 ID 被接受
  const next = id.trim()
  // 空串无法定位门店，拒绝切换
  if (!next) {
    // 切换失败
    return false
  }
  // 列表已加载时做白名单校验：只允许切到自己的可选门店，防止越权
  if (state.hotels.length > 0 && !state.hotels.some((hotel) => hotel.id === next)) {
    // 不在列表内，拒绝
    return false
  }
  // 通过校验，写入当前门店
  state.currentHotelId = next
  // 切换成功
  return true
}

/**
 * 监听门店切换，在回调里重载当前页数据。
 * 在组件 `setup` 中同步调用时会随组件卸载自动停止监听，
 * 因此各列表页只需一行 `watchCurrentHotel(...)` 即可保持「切店即刷新」的一致行为。
 */
// 入参：门店变化时的回调，参数为新的门店 ID（可能为 null）
export function watchCurrentHotel(onChange: (hotelId: string | null) => void): void {
  // 监听 store 中的 currentHotelId：用 getter 形式包裹，watch 才能追踪响应式依赖
  watch(
    // 依赖源：当前门店 ID
    () => state.currentHotelId,
    // 变化回调：next 为新值，previous 为旧值
    (next, previous) => {
      // 仅在真正变化时通知，避免写入相同值时触发无意义的重新加载
      if (next !== previous) {
        // 通知调用方（通常是列表页重新请求数据）
        onChange(next)
      }
    },
  )
}

/** 退出登录或测试隔离时重置 */
// 清空全部门店上下文，防止跨账号/跨测试残留状态
export function resetHotelStore(): void {
  // 清空门店列表
  state.hotels = []
  // 清空当前门店选择，下次会重新回落到会话所属门店
  state.currentHotelId = null
  // 复位加载态，避免卡在 loading 导致后续请求被短路
  state.loading = false
  // 清空错误信息
  state.error = null
  // 复位已加载标记，下次进入后台会重新拉取
  state.loaded = false
}
