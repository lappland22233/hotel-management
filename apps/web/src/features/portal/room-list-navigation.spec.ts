import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'

import App from '@/App.vue'

import { portalRoutes } from './routes'

// 让首页组件延迟加载，制造「用户导航仍在进行」的时间窗
vi.mock('./views/HomeView.vue', async () => {
  await new Promise((resolve) => setTimeout(resolve, 100))
  return {
    default: {
      name: 'SlowHomeView',
      template: '<div>首页加载完成</div>',
    },
  }
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('越界页回退不会取消用户正在进行的导航', async () => {
  vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'api')
  vi.stubEnv('VITE_API_BASE_URL', '/api/v1')
  vi.stubEnv('VITE_HOTEL_ID', 'hotel-test')
  vi.stubEnv('VITE_HOTEL_TIME_ZONE', 'Asia/Shanghai')

  const room = {
    id: 'king',
    name: '联调大床房',
    description: '安静客房',
    bedType: '1 张大床',
    capacity: 2,
    amenities: [],
    imageUrls: [],
    nightlyRateCents: 68000,
    currency: 'CNY',
    available: true,
  }

  let resolveStalePage: (response: Response) => void = () => {}
  const stalePage = new Promise<Response>((resolve) => {
    resolveStalePage = resolve
  })
  const fetchStub = vi.fn((input: string) => {
    const url = new URL(input, 'http://localhost')
    if (url.searchParams.get('page') === '3') {
      return stalePage
    }
    return Promise.resolve(Response.json({ items: [room], total: 45, page: 1, pageSize: 20 }))
  })
  vi.stubGlobal('fetch', fetchStub)

  const router = createRouter({ history: createMemoryHistory(), routes: portalRoutes })
  await router.push('/rooms?checkinDate=2027-01-09&checkoutDate=2027-01-10&guestCount=2&page=3')
  const wrapper = mount(App, { global: { plugins: [router] } })
  await flushPromises()

  try {
    expect(fetchStub).toHaveBeenCalled()

    const homeNavigation = router.push('/')
    // 等导航启动；首页组件延迟 100ms，此刻用户导航仍处于 pending
    await new Promise((resolve) => setTimeout(resolve, 20))

    resolveStalePage(Response.json({ items: [], total: 45, page: 3, pageSize: 20 }))
    await homeNavigation
    await flushPromises()

    expect(router.currentRoute.value.fullPath).toBe('/')
    expect(wrapper.text()).toContain('首页加载完成')
  } finally {
    wrapper.unmount()
  }
})
