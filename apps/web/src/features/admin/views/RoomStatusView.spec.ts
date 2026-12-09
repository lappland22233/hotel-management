/**
 * 房态看板测试（本轮新增的「房态分布」卡片）。
 * 关注：五态图例数量与状态映射、按当前页统计并在标题标注「本页」、
 * 点击图例把状态筛选写入查询、再次点击取消。
 * 现有表格、筛选、确认清洁与分页行为保持不变（见组件本身）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'

import RoomStatusView from './RoomStatusView.vue'

const fetchRoomStatus = vi.fn()
const fetchRoomTypes = vi.fn()
const fetchRooms = vi.fn()

vi.mock('../api/admin-api', () => ({
  fetchRoomStatus: (...args: unknown[]) => fetchRoomStatus(...args),
  fetchRoomTypes: (...args: unknown[]) => fetchRoomTypes(...args),
  fetchRooms: (...args: unknown[]) => fetchRooms(...args),
  markRoomClean: vi.fn(),
  fetchReservations: vi.fn(),
  fetchReservation: vi.fn(),
  createReservation: vi.fn(),
  updateReservation: vi.fn(),
  cancelReservation: vi.fn(),
  checkInReservation: vi.fn(),
  checkOutReservation: vi.fn(),
  createRoom: vi.fn(),
  updateRoom: vi.fn(),
  createRoomType: vi.fn(),
  updateRoomType: vi.fn(),
  fetchStaff: vi.fn(),
  createStaff: vi.fn(),
  updateStaff: vi.fn(),
  fetchAuditLogs: vi.fn(),
  exportAuditLogsCsv: vi.fn(),
  fetchRevenueReport: vi.fn(),
  exportRevenueCsv: vi.fn(),
}))

vi.mock('@/features/auth/session', () => ({
  currentUser: () => ({
    id: 's1',
    username: 'front',
    displayName: '前台小李',
    role: 'front_desk',
    hotelId: 'h1',
  }),
  currentCsrfToken: () => 'csrf',
  useSession: () => ({ user: null, csrfToken: null, status: 'authenticated', errorMessage: null }),
  restoreSession: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  resetSession: vi.fn(),
}))

const global = { plugins: [ElementPlus] }

/** 当前页 3 间房、全店 40 间：验证「本页」统计口径 */
const page = {
  items: [
    { roomId: 'r1', roomNumber: '101', roomTypeId: 'rt1', floor: '1', status: 'available' },
    { roomId: 'r2', roomNumber: '102', roomTypeId: 'rt1', floor: '1', status: 'available' },
    { roomId: 'r3', roomNumber: '103', roomTypeId: 'rt1', floor: '1', status: 'needs_cleaning' },
  ],
  total: 40,
  page: 1,
  pageSize: 20,
}

beforeEach(() => {
  fetchRoomStatus.mockReset()
  fetchRoomTypes.mockReset()
  fetchRooms.mockReset()
  fetchRoomStatus.mockResolvedValue(page)
  fetchRoomTypes.mockResolvedValue({
    items: [{ id: 'rt1', name: '高级大床房' }],
    total: 1,
    page: 1,
    pageSize: 20,
  })
  fetchRooms.mockResolvedValue({
    items: [{ id: 'r1', roomNumber: '101', floor: '1' }],
    total: 1,
    page: 1,
    pageSize: 20,
  })
})

afterEach(() => {
  vi.clearAllMocks()
})

async function mountView() {
  const wrapper = mount(RoomStatusView, { global })
  await flushPromises()
  return wrapper
}

describe('RoomStatusView 房态分布', () => {
  it('图例覆盖五态，数量按当前页统计并标注「本页」', async () => {
    const wrapper = await mountView()

    const items = wrapper.findAll('.room-status-donut__legend-item')
    expect(items).toHaveLength(5)
    expect(wrapper.find('[data-status="available"]').text()).toContain('2')
    expect(wrapper.find('[data-status="needs_cleaning"]').text()).toContain('1')
    expect(wrapper.find('[data-status="maintenance"]').text()).toContain('0')

    // 分页时以当前页为准，标题明确写「本页 3 间」，不冒充全店 40 间
    expect(wrapper.text()).toContain('本页 3 间')
    expect(wrapper.text()).not.toContain('本页 40 间')
    expect(wrapper.findAll('.donut-chart__segment')).toHaveLength(5)
  })

  it('点击图例把状态写入筛选并重新查询', async () => {
    const wrapper = await mountView()
    const before = fetchRoomStatus.mock.calls.length

    await wrapper.find('[data-status="needs_cleaning"]').trigger('click')
    await flushPromises()

    expect(fetchRoomStatus.mock.calls.length).toBe(before + 1)
    const lastArgs = fetchRoomStatus.mock.calls[fetchRoomStatus.mock.calls.length - 1]?.[0]
    expect(lastArgs).toMatchObject({ status: 'needs_cleaning', page: 1 })
  })

  it('再次点击同一状态取消筛选', async () => {
    const wrapper = await mountView()

    await wrapper.find('[data-status="available"]').trigger('click')
    await flushPromises()
    expect(fetchRoomStatus.mock.calls.at(-1)?.[0]).toMatchObject({ status: 'available' })
    expect(wrapper.find('[data-status="available"]').attributes('aria-pressed')).toBe('true')

    await wrapper.find('[data-status="available"]').trigger('click')
    await flushPromises()
    expect(fetchRoomStatus.mock.calls.at(-1)?.[0]).toMatchObject({ status: undefined })
    expect(wrapper.find('[data-status="available"]').attributes('aria-pressed')).toBe('false')
  })

  it('图例按钮可键盘聚焦且带可读标签', async () => {
    const wrapper = await mountView()

    const button = wrapper.find('[data-status="reserved"]')
    expect(button.element.tagName).toBe('BUTTON')
    expect(button.attributes('type')).toBe('button')
    expect(button.attributes('aria-label')).toContain('按房态「已预订」筛选')
  })
})
