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
import { reactive, watch } from 'vue'

import { requestJson, toApiError } from '@/shared/api-client'
import { currentUser } from '@/features/auth/session'
import type { Hotel } from './api/types'

interface HotelState {
  /** 可选门店；普通员工只有一家 */
  hotels: Hotel[]
  /** 当前门店；`null` 表示尚未确定，此时按会话所属门店兜底 */
  currentHotelId: string | null
  loading: boolean
  error: string | null
  /** 是否已成功加载过一次，用于并发/重复请求去重 */
  loaded: boolean
}

const state = reactive<HotelState>({
  hotels: [],
  currentHotelId: null,
  loading: false,
  error: null,
  loaded: false,
})

/** 只读快照，供组件在模板中直接绑定 */
export function useHotelStore(): Readonly<HotelState> {
  return state
}

/**
 * 当前门店 ID。
 * 优先取用户切换后的选择，其次回落到会话所属门店——这样首屏（门店列表还没回来时）
 * 发出的业务请求也已经带上正确的 `hotelId`。都取不到时返回 `null`，让服务端按本店处理。
 */
export function currentHotelId(): string | null {
  return state.currentHotelId ?? currentUser()?.hotelId ?? null
}

/** 当前门店实体；门店列表尚未加载或本店不在列表内时为 `null` */
export function currentHotel(): Hotel | null {
  const id = currentHotelId()
  return state.hotels.find((hotel) => hotel.id === id) ?? null
}

/**
 * 从响应体读取门店列表。
 * 契约未明确列表是否分页，因此同时接受 `Hotel[]` 与 `{ items: Hotel[] }` 两种形状，
 * 并过滤掉缺少 `id`/`name` 的脏数据，避免顶栏选择器渲染出空选项。
 */
function readHotels(body: unknown): Hotel[] {
  const list = Array.isArray(body)
    ? body
    : Array.isArray((body as { items?: unknown } | null)?.items)
      ? ((body as { items: unknown[] }).items ?? [])
      : []
  return list.filter(
    (item): item is Hotel =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as Hotel).id === 'string' &&
      (item as Hotel).id.length > 0 &&
      typeof (item as Hotel).name === 'string',
  )
}

/**
 * 加载可选门店。
 * 已加载且未要求强制刷新时直接复用，避免每个页面重复请求。
 * 失败只记录到 `state.error` 并保留旧列表——门店上下文是「背景状态」，
 * 不应阻断导航或页面自身的加载流程。
 */
export async function loadHotels(force = false): Promise<void> {
  if (state.loading) {
    return
  }
  if (state.loaded && !force) {
    return
  }
  state.loading = true
  state.error = null
  try {
    const body = await requestJson<unknown>('/admin/hotels')
    const hotels = readHotels(body)
    state.hotels = hotels
    state.loaded = true

    // 保留已有选择；失效或首次加载时回落到会话所属门店，再回落到第一家
    const preferred = state.currentHotelId ?? currentUser()?.hotelId ?? null
    const matched = hotels.find((hotel) => hotel.id === preferred)
    state.currentHotelId = matched?.id ?? hotels[0]?.id ?? preferred
  } catch (error) {
    state.error = toApiError(error).message || '门店列表加载失败，请稍后重试'
  } finally {
    state.loading = false
  }
}

/**
 * 切换当前门店。
 * 传入不在可选列表内的 ID 时拒绝切换（防止越权访问别家门店），
 * 列表尚未加载时允许直接设置，便于首屏与测试。
 */
export function setCurrentHotel(id: string): boolean {
  const next = id.trim()
  if (!next) {
    return false
  }
  if (state.hotels.length > 0 && !state.hotels.some((hotel) => hotel.id === next)) {
    return false
  }
  state.currentHotelId = next
  return true
}

/**
 * 监听门店切换，在回调里重载当前页数据。
 * 在组件 `setup` 中同步调用时会随组件卸载自动停止监听，
 * 因此各列表页只需一行 `watchCurrentHotel(...)` 即可保持「切店即刷新」的一致行为。
 */
export function watchCurrentHotel(onChange: (hotelId: string | null) => void): void {
  watch(
    () => state.currentHotelId,
    (next, previous) => {
      if (next !== previous) {
        onChange(next)
      }
    },
  )
}

/** 退出登录或测试隔离时重置 */
export function resetHotelStore(): void {
  state.hotels = []
  state.currentHotelId = null
  state.loading = false
  state.error = null
  state.loaded = false
}
