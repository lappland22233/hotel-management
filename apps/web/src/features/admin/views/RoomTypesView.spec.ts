/**
 * 房型列表视图测试：验证加载、失败+重试、空态与有数据分支。
 * 通过 stub api 模块与会话模块，不依赖真实网络。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'

import RoomTypesView from './RoomTypesView.vue'
import { ApiError, ErrorCode } from '@/shared/api-client'

const fetchRoomTypes = vi.fn()

vi.mock('../api/admin-api', () => ({
  fetchRoomTypes: (...args: unknown[]) => fetchRoomTypes(...args),
  createRoomType: vi.fn(),
  updateRoomType: vi.fn(),
  fetchRooms: vi.fn(),
  createRoom: vi.fn(),
  updateRoom: vi.fn(),
  markRoomClean: vi.fn(),
  fetchRoomStatus: vi.fn(),
  fetchReservations: vi.fn(),
  fetchReservation: vi.fn(),
  createReservation: vi.fn(),
  updateReservation: vi.fn(),
  cancelReservation: vi.fn(),
  checkInReservation: vi.fn(),
  checkOutReservation: vi.fn(),
  fetchStaff: vi.fn(),
  createStaff: vi.fn(),
  updateStaff: vi.fn(),
  fetchAuditLogs: vi.fn(),
}))

vi.mock('@/features/auth/session', () => ({
  currentUser: () => ({ id: 's1', username: 'manager', displayName: '张经理', role: 'manager' }),
  currentCsrfToken: () => 'csrf',
  useSession: () => ({ user: null, csrfToken: null, status: 'authenticated', errorMessage: null }),
  restoreSession: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  resetSession: vi.fn(),
}))

const global = { plugins: [ElementPlus] }
const roomType = {
  id: 'rt1',
  name: '高级大床房',
  description: '',
  bedType: '1 张大床',
  capacity: 2,
  amenities: [],
  imageUrls: [],
  nightlyRateCents: 68000,
  currency: 'CNY',
  enabled: true,
}

beforeEach(() => {
  fetchRoomTypes.mockReset()
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('RoomTypesView', () => {
  it('加载中先显示加载态，成功后渲染列表', async () => {
    let resolve: (value: unknown) => void = () => undefined
    fetchRoomTypes.mockReturnValue(
      new Promise((done) => {
        resolve = done
      }),
    )

    const wrapper = mount(RoomTypesView, { global })
    await flushPromises()
    expect(wrapper.text()).toContain('加载中…')

    resolve({ items: [roomType], total: 1, page: 1, pageSize: 20 })
    await flushPromises()

    expect(wrapper.text()).not.toContain('加载中…')
    expect(wrapper.text()).toContain('高级大床房')
    expect(wrapper.text()).toContain('¥680.00')
  })

  it('失败时显示「请求失败」并可重试', async () => {
    fetchRoomTypes.mockRejectedValueOnce(
      new ApiError({ code: ErrorCode.NETWORK_ERROR, message: '网络不可用，请稍后重试' }),
    )

    const wrapper = mount(RoomTypesView, { global })
    await flushPromises()

    expect(wrapper.text()).toContain('请求失败')
    expect(wrapper.text()).toContain('网络不可用')

    // 重试成功后显示数据
    fetchRoomTypes.mockResolvedValueOnce({ items: [roomType], total: 1, page: 1, pageSize: 20 })
    const retry = wrapper.findAll('button').find((item) => item.text().includes('重试'))
    expect(retry).toBeDefined()
    await retry!.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('高级大床房')
    expect(fetchRoomTypes).toHaveBeenCalledTimes(2)
  })

  it('空结果时显示空态文案', async () => {
    fetchRoomTypes.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
    const wrapper = mount(RoomTypesView, { global })
    await flushPromises()

    expect(wrapper.text()).toContain('还没有房型')
  })

  it('经理可见新建房型按钮', async () => {
    fetchRoomTypes.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
    const wrapper = mount(RoomTypesView, { global })
    await flushPromises()

    expect(wrapper.text()).toContain('新建房型')
  })
})
