/**
 * 门店上下文测试。
 * 覆盖：普通员工只拿到本店、运维多店并按会话门店默认、切换生效与越权拒绝、
 * 加载失败保留可重试、切换后触发页面刷新回调。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import type { StaffRole } from '@/features/auth/api/types'
import { login, resetSession } from '@/features/auth/session'
import {
  currentHotel,
  currentHotelId,
  loadHotels,
  resetHotelStore,
  setCurrentHotel,
  useHotelStore,
  watchCurrentHotel,
} from './hotel-store'

const hotelA = {
  id: 'hotel-a',
  name: '静安店',
  address: '上海市静安区南京西路 1 号',
  timeZone: 'Asia/Shanghai',
  currency: 'CNY',
  enabled: true,
}

const hotelB = {
  id: 'hotel-b',
  name: '西湖店',
  address: '杭州市西湖区北山街 2 号',
  timeZone: 'Asia/Shanghai',
  currency: 'CNY',
  enabled: true,
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => body,
  } as unknown as Response
}

/** 用一个 fetch stub 同时服务登录与门店列表，返回调用计数 */
function stubFetch(options: { hotels?: unknown; failHotels?: boolean } = {}) {
  return vi.fn(async (input: string | URL) => {
    const url = String(input)
    if (url.includes('/admin/hotels')) {
      if (options.failHotels) {
        throw new TypeError('Failed to fetch')
      }
      return jsonResponse(options.hotels ?? { items: [] })
    }
    throw new Error(`未预期的请求：${url}`)
  })
}

/** 建立会话；`hotelId` 即会话所属门店 */
async function loginAs(role: StaffRole, hotelId: string): Promise<void> {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      jsonResponse({
        user: { id: 's1', username: 'staff', displayName: '员工', role, hotelId },
        csrfToken: 'csrf-1',
      }),
    ),
  )
  await login('staff', 'secret')
}

beforeEach(() => {
  resetSession()
  resetHotelStore()
})

afterEach(() => {
  vi.unstubAllGlobals()
  resetSession()
  resetHotelStore()
})

describe('loadHotels', () => {
  it('普通员工只有所属门店，当前门店即本店', async () => {
    await loginAs('front_desk', hotelA.id)
    vi.stubGlobal('fetch', stubFetch({ hotels: { items: [hotelA] } }))

    await loadHotels()

    const store = useHotelStore()
    expect(store.hotels).toHaveLength(1)
    expect(store.hotels[0]?.id).toBe(hotelA.id)
    expect(currentHotelId()).toBe(hotelA.id)
    expect(store.loaded).toBe(true)
    expect(store.error).toBeNull()
  })

  it('运维管理员拿到多家门店，默认取会话所属门店', async () => {
    await loginAs('ops_admin', hotelB.id)
    vi.stubGlobal('fetch', stubFetch({ hotels: { items: [hotelA, hotelB] } }))

    await loadHotels()

    expect(useHotelStore().hotels).toHaveLength(2)
    expect(currentHotelId()).toBe(hotelB.id)
    expect(currentHotel()?.name).toBe(hotelB.name)
  })

  it('也接受不带分页包装的门店数组，并跳过脏数据', async () => {
    await loginAs('ops_admin', hotelA.id)
    vi.stubGlobal('fetch', stubFetch({ hotels: [hotelA, { name: '缺少 ID' }, hotelB] }))

    await loadHotels()

    expect(useHotelStore().hotels.map((hotel) => hotel.id)).toEqual([hotelA.id, hotelB.id])
  })

  it('已加载且未强制刷新时复用同一份数据，不重复请求', async () => {
    await loginAs('ops_admin', hotelA.id)
    const fetchMock = stubFetch({ hotels: { items: [hotelA, hotelB] } })
    vi.stubGlobal('fetch', fetchMock)

    await loadHotels()
    await loadHotels()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await loadHotels(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('加载失败只记录可展示的错误，重试可恢复', async () => {
    await loginAs('manager', hotelA.id)
    vi.stubGlobal('fetch', stubFetch({ failHotels: true }))

    await loadHotels()

    const store = useHotelStore()
    expect(store.error).toBeTruthy()
    expect(store.loaded).toBe(false)
    // 失败时仍能按会话兜底定位本店，业务请求不会因此不带 hotelId
    expect(currentHotelId()).toBe(hotelA.id)

    vi.stubGlobal('fetch', stubFetch({ hotels: { items: [hotelA] } }))
    await loadHotels(true)
    expect(useHotelStore().error).toBeNull()
    expect(useHotelStore().hotels).toHaveLength(1)
  })
})

describe('setCurrentHotel', () => {
  it('切换到列表内的门店后 currentHotelId 变化', async () => {
    await loginAs('ops_admin', hotelA.id)
    vi.stubGlobal('fetch', stubFetch({ hotels: { items: [hotelA, hotelB] } }))
    await loadHotels()
    expect(currentHotelId()).toBe(hotelA.id)

    expect(setCurrentHotel(hotelB.id)).toBe(true)
    expect(currentHotelId()).toBe(hotelB.id)
    expect(currentHotel()?.name).toBe(hotelB.name)
  })

  it('拒绝切换到不在可选列表内的门店', async () => {
    await loginAs('ops_admin', hotelA.id)
    vi.stubGlobal('fetch', stubFetch({ hotels: { items: [hotelA] } }))
    await loadHotels()

    expect(setCurrentHotel('hotel-unknown')).toBe(false)
    expect(currentHotelId()).toBe(hotelA.id)
    expect(setCurrentHotel('  ')).toBe(false)
  })

  it('切换门店会触发页面刷新回调，切换前的实时值不变则不触发', async () => {
    await loginAs('ops_admin', hotelA.id)
    vi.stubGlobal('fetch', stubFetch({ hotels: { items: [hotelA, hotelB] } }))
    await loadHotels()

    const onHotelChange = vi.fn()
    watchCurrentHotel(onHotelChange)

    setCurrentHotel(hotelB.id)
    await nextTick()
    expect(onHotelChange).toHaveBeenCalledTimes(1)
    expect(onHotelChange).toHaveBeenCalledWith(hotelB.id)

    // 再次选择同一门店不应重复刷新
    setCurrentHotel(hotelB.id)
    await nextTick()
    expect(onHotelChange).toHaveBeenCalledTimes(1)
  })
})
