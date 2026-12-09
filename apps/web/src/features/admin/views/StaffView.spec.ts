/**
 * 员工页与邀请码测试。
 * 覆盖：未使用邀请码列表渲染、生成邀请码弹窗的角色选项（经理看不到 `ops_admin`）、
 * 生成后展示邀请码/角色/有效期，以及「刷新」会重新拉取员工列表。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import ElementPlus, { ElSelect } from 'element-plus'

import StaffView from './StaffView.vue'

const fetchStaff = vi.fn()
const fetchStaffInvites = vi.fn()
const createStaffInvite = vi.fn()
const updateStaff = vi.fn()

vi.mock('../api/admin-api', () => ({
  fetchStaff: (...args: unknown[]) => fetchStaff(...args),
  fetchStaffInvites: (...args: unknown[]) => fetchStaffInvites(...args),
  createStaffInvite: (...args: unknown[]) => createStaffInvite(...args),
  updateStaff: (...args: unknown[]) => updateStaff(...args),
}))

vi.mock('@/features/auth/session', () => ({
  currentUser: () => ({
    id: 's1',
    username: 'manager',
    displayName: '张经理',
    role: 'manager',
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

const INVITE = {
  code: 'INV-EXISTING',
  role: 'front_desk' as const,
  hotelId: 'h1',
  expiresAt: '2027-01-01T04:00:00.000Z',
  createdAt: '2026-12-31T04:00:00.000Z',
}

const STAFF_PAGE = {
  items: [
    {
      id: 's2',
      username: 'front',
      displayName: '李前台',
      role: 'front_desk',
      enabled: true,
    },
  ],
  total: 1,
  page: 1,
  pageSize: 20,
}

async function mountView(): Promise<VueWrapper> {
  const wrapper = mount(StaffView, { global })
  await flushPromises()
  return wrapper
}

/** 打开下拉并读取选项文案（选项挂在 body 上的浮层里） */
async function openRoleOptions(wrapper: VueWrapper): Promise<string[]> {
  const select = wrapper.findComponent(ElSelect)
  const trigger = select.find('.el-select__wrapper')
  await trigger.trigger('click')
  await flushPromises()
  return Array.from(document.body.querySelectorAll('.el-select-dropdown__item')).map(
    (item) => item.textContent?.trim() ?? '',
  )
}

beforeEach(() => {
  fetchStaff.mockReset()
  fetchStaffInvites.mockReset()
  createStaffInvite.mockReset()
  updateStaff.mockReset()

  fetchStaff.mockResolvedValue(STAFF_PAGE)
  fetchStaffInvites.mockResolvedValue([INVITE])
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('StaffView 邀请码', () => {
  it('渲染未使用邀请码列表', async () => {
    const wrapper = await mountView()

    expect(fetchStaffInvites).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('未使用的邀请码')
    expect(wrapper.text()).toContain('INV-EXISTING')
    expect(wrapper.text()).toContain('前台')
  })

  it('经理可生成邀请码，且角色选项不含运维管理员', async () => {
    const wrapper = await mountView()

    const button = wrapper.findAll('button').find((item) => item.text().includes('生成邀请码'))
    expect(button).toBeDefined()
    await button!.trigger('click')
    await flushPromises()

    const options = await openRoleOptions(wrapper)
    expect(options).toContain('前台')
    expect(options).toContain('门店经理')
    expect(options).not.toContain('运维管理员')
  })

  it('生成后展示邀请码、角色与有效期并刷新邀请列表', async () => {
    createStaffInvite.mockResolvedValueOnce({ ...INVITE, code: 'INV-NEW' })
    const wrapper = await mountView()

    await wrapper
      .findAll('button')
      .find((item) => item.text().includes('生成邀请码'))!
      .trigger('click')
    await flushPromises()

    // 弹窗底部的主按钮文案同为「生成邀请码」，取最后一个
    const submitButton = wrapper
      .findAll('button')
      .filter((item) => item.text().includes('生成邀请码'))
      .at(-1)
    await submitButton!.trigger('click')
    await flushPromises()

    expect(createStaffInvite).toHaveBeenCalledWith({ role: 'front_desk' })
    expect(wrapper.text()).toContain('INV-NEW')
    expect(wrapper.text()).toContain('有效期至')
    // 生成成功会刷新未使用邀请码列表
    expect(fetchStaffInvites).toHaveBeenCalledTimes(2)
  })

  it('「刷新」会重新拉取员工列表，便于看到邀请注册的新员工', async () => {
    const wrapper = await mountView()
    expect(fetchStaff).toHaveBeenCalledTimes(1)

    await wrapper
      .findAll('button')
      .find((item) => item.text().includes('刷新'))!
      .trigger('click')
    await flushPromises()

    expect(fetchStaff).toHaveBeenCalledTimes(2)
    expect(fetchStaffInvites).toHaveBeenCalledTimes(2)
  })
})
