/**
 * 管理后台布局测试。
 * 关注退出登录的提示口径：只有服务端确认注销才提示「已退出登录」；
 * 网络失败时本地已退出，但必须警告服务器会话可能仍然有效，不能显示成功样式。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import ElementPlus, { ElMessage } from 'element-plus'

import { LOGOUT_PARTIAL_MESSAGE } from '@/features/auth/session'
import AdminLayout from './AdminLayout.vue'

const logout = vi.fn()

vi.mock('@/features/auth/session', () => ({
  logout: (...args: unknown[]) => logout(...args),
  LOGOUT_PARTIAL_MESSAGE: '已退出本机，但服务器会话可能仍然有效；网络恢复后请重新登录并确认已退出',
  currentUser: () => ({ id: 's1', username: 'front', displayName: '李前台', role: 'front_desk' }),
  useSession: () => ({ user: null, csrfToken: null, status: 'authenticated' }),
}))

const mocks = vi.hoisted(() => ({
  replace: vi.fn(async () => undefined),
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({ path: '/admin', meta: { title: '概览' } }),
  useRouter: () => ({ replace: mocks.replace }),
  RouterLink: { name: 'RouterLink', props: ['to'], template: '<a><slot /></a>' },
  RouterView: { name: 'RouterView', template: '<div />' },
}))

vi.mock('../hotel-store', () => ({
  currentHotel: () => null,
  currentHotelId: () => null,
  loadHotels: vi.fn(async () => undefined),
  resetHotelStore: vi.fn(),
  setCurrentHotel: vi.fn(() => true),
  useHotelStore: () => ({ hotels: [] }),
}))

vi.mock('../currency-store', () => ({
  loadExchangeRates: vi.fn(async () => undefined),
  resetCurrencyStore: vi.fn(),
  selectableCurrencies: () => ['CNY'],
  setDisplayCurrency: vi.fn(),
  useCurrencyStore: () => ({ displayCurrency: null, baseCurrency: 'CNY', rates: [] }),
}))

const global = { plugins: [ElementPlus] }

async function mountLayout(): Promise<ReturnType<typeof mount>> {
  const wrapper = mount(AdminLayout, { global })
  await flushPromises()
  return wrapper
}

/** 点击顶栏「退出登录」并等待异步结果落地 */
async function clickLogout(wrapper: ReturnType<typeof mount>): Promise<void> {
  const button = wrapper.findAll('button').find((item) => item.text().includes('退出登录'))
  expect(button).toBeDefined()
  await button!.trigger('click')
  await flushPromises()
}

beforeEach(() => {
  logout.mockReset()
  mocks.replace.mockClear()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('AdminLayout 退出登录提示', () => {
  it('服务端确认注销时提示「已退出登录」并跳转登录页', async () => {
    const successToast = vi.spyOn(ElMessage, 'success')
    const warningToast = vi.spyOn(ElMessage, 'warning')
    logout.mockResolvedValueOnce({ remoteRevoked: true })
    const wrapper = await mountLayout()

    await clickLogout(wrapper)

    expect(successToast).toHaveBeenCalledWith('已退出登录')
    expect(warningToast).not.toHaveBeenCalled()
    expect(mocks.replace).toHaveBeenCalledWith({ path: '/login' })
  })

  it('服务端未确认注销时只给警告文案，不显示成功提示', async () => {
    const successToast = vi.spyOn(ElMessage, 'success')
    const warningToast = vi.spyOn(ElMessage, 'warning')
    logout.mockResolvedValueOnce({ remoteRevoked: false })
    const wrapper = await mountLayout()

    await clickLogout(wrapper)

    expect(successToast).not.toHaveBeenCalled()
    expect(warningToast).toHaveBeenCalledWith(LOGOUT_PARTIAL_MESSAGE)
    expect(LOGOUT_PARTIAL_MESSAGE).toContain('服务器会话可能仍然有效')
    // 本地会话已经清掉，仍然要回到登录页
    expect(mocks.replace).toHaveBeenCalledWith({ path: '/login' })
  })
})
