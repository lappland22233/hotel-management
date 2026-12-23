/*
 * 【测试目标详述】员工管理页 StaffView 的邀请码（邀请注册）链路：
 * 1) 挂载即拉取未使用邀请码列表并渲染邀请码、角色与状态；
 * 2) 经理可打开「生成邀请码」弹窗，但角色下拉绝不能出现「运维管理员」
 *    —— 这是提权防线：门店经理不得创建平台级账号；
 * 3) 生成成功后展示新邀请码、角色与有效期，并刷新未使用邀请码列表；
 * 4) 点击「刷新」会同时重拉员工列表与邀请码列表，便于看到邀请注册入职的新员工。
 */
/**
 * 员工页与邀请码测试。
 * 覆盖：未使用邀请码列表渲染、生成邀请码弹窗的角色选项（经理看不到 `ops_admin`）、
 * 生成后展示邀请码/角色/有效期，以及「刷新」会重新拉取员工列表。
 */
// 引入 vitest 原语与 vi（mock 接口模块）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// 引入 flushPromises 与 mount
import { flushPromises, mount } from '@vue/test-utils'
// 引入 VueWrapper 类型供辅助函数使用
import type { VueWrapper } from '@vue/test-utils'
// 引入 Element Plus 插件与 ElSelect（定位角色下拉）
import ElementPlus, { ElSelect } from 'element-plus'

// 被测页面：员工管理页
import StaffView from './StaffView.vue'

// 员工列表接口的 mock
const fetchStaff = vi.fn()
// 未使用邀请码列表接口的 mock
const fetchStaffInvites = vi.fn()
// 生成邀请码接口的 mock
const createStaffInvite = vi.fn()
// 更新员工接口的 mock
const updateStaff = vi.fn()

// mock 后台接口模块，页面不发真实请求
vi.mock('../api/admin-api', () => ({
  // 转发员工列表查询
  fetchStaff: (...args: unknown[]) => fetchStaff(...args),
  // 转发邀请码列表查询
  fetchStaffInvites: (...args: unknown[]) => fetchStaffInvites(...args),
  // 转发生成邀请码
  createStaffInvite: (...args: unknown[]) => createStaffInvite(...args),
  // 转发更新员工
  updateStaff: (...args: unknown[]) => updateStaff(...args),
  // 结束 mock 工厂
}))

// mock 会话模块：当前用户为门店经理
vi.mock('@/features/auth/session', () => ({
  // 当前用户
  currentUser: () => ({
    // 用户 ID
    id: 's1',
    // 账号
    username: 'manager',
    // 姓名
    displayName: '张经理',
    // 角色：经理（有 staff:manage，但无平台级权限）
    role: 'manager',
    // 所属门店
    hotelId: 'h1',
    // 结束用户对象
  }),
  // CSRF 令牌
  currentCsrfToken: () => 'csrf',
  // 已认证的会话状态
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

// 邀请码夹具（未使用）
const INVITE = {
  // 邀请码串
  code: 'INV-EXISTING',
  // 该邀请码注册后的角色
  role: 'front_desk' as const,
  // 所属门店
  hotelId: 'h1',
  // 有效期
  expiresAt: '2027-01-01T04:00:00.000Z',
  // 创建时间
  createdAt: '2026-12-31T04:00:00.000Z',
  // 结束夹具
}

// 员工分页夹具
const STAFF_PAGE = {
  // 一条员工
  items: [
    // 员工 ID
    {
      // 账号
      id: 's2',
      // 姓名
      username: 'front',
      // 角色
      displayName: '李前台',
      // 启用状态
      role: 'front_desk',
      // 结束 items
      enabled: true,
      // 总数 1
    },
    // 页码
  ],
  // 分页大小
  total: 1,
  // 结束夹具
  page: 1,
  pageSize: 20,
}

// 挂载员工页并等待初始化请求完成
async function mountView(): Promise<VueWrapper> {
  // 挂载页面
  const wrapper = mount(StaffView, { global })
  // 等待 onMounted 的两个查询落地
  await flushPromises()
  // 返回 wrapper
  return wrapper
  // 结束 mountView
}

/** 打开下拉并读取选项文案（选项挂在 body 上的浮层里） */
// 打开下拉并读取选项文案（选项挂在 body 上的浮层里）
async function openRoleOptions(wrapper: VueWrapper): Promise<string[]> {
  // 定位唯一的角色下拉
  const select = wrapper.findComponent(ElSelect)
  // 找到下拉触发器
  const trigger = select.find('.el-select__wrapper')
  // 点击展开浮层
  await trigger.trigger('click')
  // 等待浮层渲染
  await flushPromises()
  // 读取浮层里所有候选项的文案
  return Array.from(document.body.querySelectorAll('.el-select-dropdown__item')).map(
    // 取文本并去空格
    (item) => item.textContent?.trim() ?? '',
    // 结束映射
  )
  // 结束 openRoleOptions
}

// 每个用例前重置 mock 并给出默认响应
beforeEach(() => {
  // 清空员工列表 mock
  fetchStaff.mockReset()
  // 清空邀请码列表 mock
  fetchStaffInvites.mockReset()
  // 清空生成邀请码 mock
  createStaffInvite.mockReset()
  // 清空更新员工 mock
  updateStaff.mockReset()

  // 员工列表默认返回一页数据
  fetchStaff.mockResolvedValue(STAFF_PAGE)
  // 邀请码列表默认返回一条未使用邀请码
  fetchStaffInvites.mockResolvedValue([INVITE])
  // 结束 beforeEach
})

// 每个用例后清空 mock 调用记录
afterEach(() => {
  // 清空调用记录但保留实现
  vi.clearAllMocks()
  // 结束 afterEach
})

// 分组：员工页的邀请码功能
describe('StaffView 邀请码', () => {
  // 用例：渲染未使用邀请码列表
  it('渲染未使用邀请码列表', async () => {
    // 挂载页面
    const wrapper = await mountView()

    // 断言：邀请码列表被请求了 1 次（挂载即加载）
    expect(fetchStaffInvites).toHaveBeenCalledTimes(1)
    // 断言：页面标题文案为「未使用的邀请码」
    expect(wrapper.text()).toContain('未使用的邀请码')
    // 断言：邀请码串渲染出来，管理员可直接复制给新员工
    expect(wrapper.text()).toContain('INV-EXISTING')
    // 断言：角色以中文展示（前台），而不是英文角色码
    expect(wrapper.text()).toContain('前台')
    // 结束用例
  })

  // 用例：经理可生成邀请码，且角色选项不含运维管理员
  it('经理可生成邀请码，且角色选项不含运维管理员', async () => {
    // 挂载页面
    const wrapper = await mountView()

    // 定位「生成邀请码」按钮
    const button = wrapper.findAll('button').find((item) => item.text().includes('生成邀请码'))
    // 断言：按钮存在（经理有 staff:manage）
    expect(button).toBeDefined()
    // 点击打开弹窗
    await button!.trigger('click')
    // 等待弹窗渲染
    await flushPromises()

    // 展开角色下拉并读取选项
    const options = await openRoleOptions(wrapper)
    // 断言：可选「前台」
    expect(options).toContain('前台')
    // 断言：可选「门店经理」
    expect(options).toContain('门店经理')
    // 断言：绝不出现「运维管理员」，防止经理越权创建平台级账号
    expect(options).not.toContain('运维管理员')
    // 结束用例
  })

  // 用例：生成后展示邀请码、角色与有效期并刷新邀请列表
  it('生成后展示邀请码、角色与有效期并刷新邀请列表', async () => {
    // 让生成接口返回一条新邀请码 INV-NEW
    createStaffInvite.mockResolvedValueOnce({ ...INVITE, code: 'INV-NEW' })
    // 挂载页面
    const wrapper = await mountView()

    // 点击列表上方的「生成邀请码」按钮打开弹窗
    await wrapper
      // 按文案定位按钮
      .findAll('button')
      // 找到按钮
      .find((item) => item.text().includes('生成邀请码'))!
      // 触发点击
      .trigger('click')
    // 等待弹窗渲染
    await flushPromises()

    // 弹窗底部的主按钮文案同为「生成邀请码」，取最后一个
    // 取最后一个同文案按钮
    const submitButton = wrapper
      // 按文案筛选
      .findAll('button')
      // 进一步筛选同名文案的按钮
      .filter((item) => item.text().includes('生成邀请码'))
      // 取最后一个，即弹窗内的确认按钮
      .at(-1)
    // 点击确认生成
    await submitButton!.trigger('click')
    // 等待生成请求与刷新完成
    await flushPromises()

    // 断言：默认角色为前台，说明表单默认值正确
    expect(createStaffInvite).toHaveBeenCalledWith({ role: 'front_desk' })
    // 断言：页面展示新生成的邀请码，可直接复制
    expect(wrapper.text()).toContain('INV-NEW')
    // 断言：展示「有效期至」，提醒邀请码有过期时间
    expect(wrapper.text()).toContain('有效期至')
    // 生成成功会刷新未使用邀请码列表
    // 断言：邀请码列表被请求 2 次（挂载 1 次 + 生成后刷新 1 次）
    expect(fetchStaffInvites).toHaveBeenCalledTimes(2)
    // 结束用例
  })

  // 用例：「刷新」会重新拉取员工列表，便于看到邀请注册的新员工
  it('「刷新」会重新拉取员工列表，便于看到邀请注册的新员工', async () => {
    // 挂载页面
    const wrapper = await mountView()
    // 断言：初始化时员工列表请求 1 次
    expect(fetchStaff).toHaveBeenCalledTimes(1)

    // 点击「刷新」按钮
    await wrapper
      // 按文案定位按钮
      .findAll('button')
      // 找到刷新按钮
      .find((item) => item.text().includes('刷新'))!
      // 触发点击
      .trigger('click')
    // 等待刷新请求完成
    await flushPromises()

    // 断言：员工列表被重新请求，新注册员工可见
    expect(fetchStaff).toHaveBeenCalledTimes(2)
    // 断言：邀请码列表也被重新拉取，未使用邀请码状态同步更新
    expect(fetchStaffInvites).toHaveBeenCalledTimes(2)
    // 结束用例
  })
  // 结束分组
})
