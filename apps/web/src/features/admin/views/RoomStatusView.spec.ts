/*
 * 【测试目标详述】房态看板 RoomStatusView 的「房态分布卡片」与筛选联动：
 * 1) 五态图例齐全，数量按「当前页」统计，标题必须写「本页 N 间」，不能冒充全店 total；
 * 2) 点击图例把房态写入查询条件并重新查询（页码重置为 1）；再次点击同一状态即取消筛选；
 * 3) 图例项是可聚焦的真按钮，带 type=button 与可读 aria-label，选中态用 aria-pressed 暴露。
 * 既有表格、筛选、确认清洁与分页行为由组件自身保证，本文件只覆盖新增的分布卡片。
 */
/**
 * 房态看板测试（本轮新增的「房态分布」卡片）。
 * 关注：五态图例数量与状态映射、按当前页统计并在标题标注「本页」、
 * 点击图例把状态筛选写入查询、再次点击取消。
 * 现有表格、筛选、确认清洁与分页行为保持不变（见组件本身）。
 */
// 引入 vitest 原语与 vi（mock 接口模块、清洗 mock）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// 引入 flushPromises 与 mount
import { flushPromises, mount } from '@vue/test-utils'
// 引入 Element Plus 插件
import ElementPlus from 'element-plus'

// 被测页面：房态看板
import RoomStatusView from './RoomStatusView.vue'

// 房态查询接口的 mock（本文件核心断言对象）
const fetchRoomStatus = vi.fn()
// 房型接口的 mock（页面初始化需要）
const fetchRoomTypes = vi.fn()
// 房间接口的 mock（页面初始化需要）
const fetchRooms = vi.fn()

// mock 后台接口模块，页面不会发真实请求
vi.mock('../api/admin-api', () => ({
  // 转发房态查询，便于断言调用参数
  fetchRoomStatus: (...args: unknown[]) => fetchRoomStatus(...args),
  // 转发房型查询
  fetchRoomTypes: (...args: unknown[]) => fetchRoomTypes(...args),
  // 转发房间查询
  fetchRooms: (...args: unknown[]) => fetchRooms(...args),
  // 其余接口给空实现，保证页面初始化不报错
  markRoomClean: vi.fn(),
  // 预订列表
  fetchReservations: vi.fn(),
  // 预订详情
  fetchReservation: vi.fn(),
  // 新建预订
  createReservation: vi.fn(),
  // 更新预订
  updateReservation: vi.fn(),
  // 取消预订
  cancelReservation: vi.fn(),
  // 办理入住
  checkInReservation: vi.fn(),
  // 办理退房
  checkOutReservation: vi.fn(),
  // 新建房间
  createRoom: vi.fn(),
  // 更新房间
  updateRoom: vi.fn(),
  // 新建房型
  createRoomType: vi.fn(),
  // 更新房型
  updateRoomType: vi.fn(),
  // 员工列表
  fetchStaff: vi.fn(),
  // 新建员工
  createStaff: vi.fn(),
  // 更新员工
  updateStaff: vi.fn(),
  // 审计日志
  fetchAuditLogs: vi.fn(),
  // 导出审计日志
  exportAuditLogsCsv: vi.fn(),
  // 营收报表
  fetchRevenueReport: vi.fn(),
  // 导出营收
  exportRevenueCsv: vi.fn(),
  // 结束 mock 工厂
}))

// mock 会话模块：页面需要当前用户与 CSRF 令牌
vi.mock('@/features/auth/session', () => ({
  // 当前用户：前台小李
  currentUser: () => ({
    // 用户 ID
    id: 's1',
    // 账号
    username: 'front',
    // 姓名
    displayName: '前台小李',
    // 角色
    role: 'front_desk',
    // 所属门店
    hotelId: 'h1',
    // 结束用户对象
  }),
  // CSRF 令牌
  currentCsrfToken: () => 'csrf',
  // 响应式会话状态（已认证）
  useSession: () => ({ user: null, csrfToken: null, status: 'authenticated', errorMessage: null }),
  // 恢复会话
  restoreSession: vi.fn(),
  // 登录
  login: vi.fn(),
  // 退出登录
  logout: vi.fn(),
  // 重置会话
  resetSession: vi.fn(),
  // 结束 mock 工厂
}))

// 挂载共享配置：注册 Element Plus
const global = { plugins: [ElementPlus] }

/** 当前页 3 间房、全店 40 间：验证「本页」统计口径 */
// 分页数据结构
const page = {
  // 只返回 3 间房
  items: [
    // 可用
    { roomId: 'r1', roomNumber: '101', roomTypeId: 'rt1', floor: '1', status: 'available' },
    // 可用
    { roomId: 'r2', roomNumber: '102', roomTypeId: 'rt1', floor: '1', status: 'available' },
    // 待清洁
    { roomId: 'r3', roomNumber: '103', roomTypeId: 'rt1', floor: '1', status: 'needs_cleaning' },
    // 结束 items
  ],
  // 全店共 40 间，用于验证不误用 total
  total: 40,
  // 当前页码
  page: 1,
  // 分页大小
  pageSize: 20,
  // 结束夹具
}

// 每个用例前重置三个接口 mock 并给出默认成功响应
beforeEach(() => {
  // 清空房态查询的调用记录与实现
  fetchRoomStatus.mockReset()
  // 清空房型查询
  fetchRoomTypes.mockReset()
  // 清空房间查询
  fetchRooms.mockReset()
  // 房态默认返回 3 间房
  fetchRoomStatus.mockResolvedValue(page)
  // 房型默认返回一个房型
  fetchRoomTypes.mockResolvedValue({
    // 房型名称用于筛选下拉展示
    items: [{ id: 'rt1', name: '高级大床房' }],
    // 总数 1
    total: 1,
    // 页码
    page: 1,
    // 分页大小
    pageSize: 20,
    // 结束房型响应
  })
  // 房间默认返回一间房
  fetchRooms.mockResolvedValue({
    // 房号与楼层用于「确认清洁」相关下拉
    items: [{ id: 'r1', roomNumber: '101', floor: '1' }],
    // 总数 1
    total: 1,
    // 页码
    page: 1,
    // 分页大小
    pageSize: 20,
    // 结束房间响应
  })
  // 结束 beforeEach
})

// 每个用例后清空 mock 调用记录，但保留实现
afterEach(() => {
  // 清空调用记录（不重置实现，避免下一个用例拿到空实现）
  vi.clearAllMocks()
  // 结束 afterEach
})

// 挂载看板并等待初始化请求完成
async function mountView() {
  // 挂载页面
  const wrapper = mount(RoomStatusView, { global })
  // 等待 onMounted 里的三个接口请求落地
  await flushPromises()
  // 返回 wrapper
  return wrapper
  // 结束 mountView
}

// 分组：房态分布卡片
describe('RoomStatusView 房态分布', () => {
  // 用例：图例覆盖五态，数量按当前页统计并标注「本页」
  it('图例覆盖五态，数量按当前页统计并标注「本页」', async () => {
    // 挂载看板
    const wrapper = await mountView()

    // 取出全部图例项
    const items = wrapper.findAll('.room-status-donut__legend-item')
    // 断言：五个房态一个不落
    expect(items).toHaveLength(5)
    // 断言：可用为 2 间（当前页有 2 间可用）
    expect(wrapper.find('[data-status="available"]').text()).toContain('2')
    // 断言：待清洁为 1 间
    expect(wrapper.find('[data-status="needs_cleaning"]').text()).toContain('1')
    // 断言：维修中为 0 间，0 值也要展示（让用户知道确有该状态但本页为 0）
    expect(wrapper.find('[data-status="maintenance"]').text()).toContain('0')

    // 分页时以当前页为准，标题明确写「本页 3 间」，不冒充全店 40 间
    // 断言：标题为本页 3 间
    expect(wrapper.text()).toContain('本页 3 间')
    // 断言：绝不能出现「本页 40 间」这种把 total 当本页的错误口径
    expect(wrapper.text()).not.toContain('本页 40 间')
    // 断言：环形图分段数仍为 5，与图例一一对应
    expect(wrapper.findAll('.donut-chart__segment')).toHaveLength(5)
    // 结束用例
  })

  // 用例：点击图例把状态写入筛选并重新查询
  it('点击图例把状态写入筛选并重新查询', async () => {
    // 挂载看板
    const wrapper = await mountView()
    // 记录点击前的请求次数，用于断言「确实触发了一次新查询」
    const before = fetchRoomStatus.mock.calls.length
    // 结束记录

    // 点击「待清洁」图例
    await wrapper.find('[data-status="needs_cleaning"]').trigger('click')
    // 等待请求与渲染完成
    await flushPromises()

    // 断言：请求次数 +1，说明点击触发了重新查询
    expect(fetchRoomStatus.mock.calls.length).toBe(before + 1)
    // 取最后一次查询的入参
    const lastArgs = fetchRoomStatus.mock.calls[fetchRoomStatus.mock.calls.length - 1]?.[0]
    // 断言：带上了 status=needs_cleaning 且页码重置为 1（换筛选要回到第一页）
    expect(lastArgs).toMatchObject({ status: 'needs_cleaning', page: 1 })
    // 结束用例
  })

  // 用例：再次点击同一状态取消筛选（切换语义）
  it('再次点击同一状态取消筛选', async () => {
    // 挂载看板
    const wrapper = await mountView()

    // 第一次点击「可用」，开启筛选
    await wrapper.find('[data-status="available"]').trigger('click')
    // 等待查询完成
    await flushPromises()
    // 断言：最后一次请求带 status=available
    expect(fetchRoomStatus.mock.calls.at(-1)?.[0]).toMatchObject({ status: 'available' })
    // 断言：图例项 aria-pressed=true，读屏可感知已选中
    expect(wrapper.find('[data-status="available"]').attributes('aria-pressed')).toBe('true')

    // 再次点击同一状态
    await wrapper.find('[data-status="available"]').trigger('click')
    // 等待查询完成
    await flushPromises()
    // 断言：最后一次请求的 status 被清空（取消筛选）
    expect(fetchRoomStatus.mock.calls.at(-1)?.[0]).toMatchObject({ status: undefined })
    // 断言：aria-pressed=false，选中态同步撤销
    expect(wrapper.find('[data-status="available"]').attributes('aria-pressed')).toBe('false')
    // 结束用例
  })

  // 用例：图例按钮可键盘聚焦且带可读标签（可访问性）
  it('图例按钮可键盘聚焦且带可读标签', async () => {
    // 挂载看板
    const wrapper = await mountView()

    // 取「已预订」图例项
    const button = wrapper.find('[data-status="reserved"]')
    // 断言：是 BUTTON 元素，可被键盘聚焦与回车触发
    expect(button.element.tagName).toBe('BUTTON')
    // 断言：type=button，避免在 form 内被当作提交按钮
    expect(button.attributes('type')).toBe('button')
    // 断言：aria-label 说明「按房态「已预订」筛选」，读屏用户能理解用途
    expect(button.attributes('aria-label')).toContain('按房态「已预订」筛选')
    // 结束用例
  })
  // 结束分组
})
