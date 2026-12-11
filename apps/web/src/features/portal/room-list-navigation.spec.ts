import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'

import App from '@/App.vue'
import { hotelToday } from '@/shared/hotel-date'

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

function stubPortalEnv(): void {
  vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'api')
  vi.stubEnv('VITE_API_BASE_URL', '/api/v1')
  vi.stubEnv('VITE_HOTEL_ID', 'hotel-test')
  vi.stubEnv('VITE_HOTEL_TIME_ZONE', 'Asia/Shanghai')
}

function deferredResponse(): {
  promise: Promise<Response>
  resolve: (response: Response) => void
} {
  let resolve: (response: Response) => void = () => {}
  const promise = new Promise<Response>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

function stubFetch(stalePage: Promise<Response>): ReturnType<typeof vi.fn> {
  const fetchStub = vi.fn((input: string) => {
    const url = new URL(input, 'http://localhost')
    if (url.searchParams.get('page') === '3') {
      return stalePage
    }
    return Promise.resolve(Response.json({ items: [room], total: 45, page: 1, pageSize: 20 }))
  })
  vi.stubGlobal('fetch', fetchStub)
  return fetchStub
}

it('越界页回退不会取消用户正在进行的导航', async () => {
  stubPortalEnv()
  const stalePage = deferredResponse()
  const fetchStub = stubFetch(stalePage.promise)

  const router = createRouter({ history: createMemoryHistory(), routes: portalRoutes })
  await router.push('/rooms?checkinDate=2027-01-09&checkoutDate=2027-01-10&guestCount=2&page=3')
  const wrapper = mount(App, { global: { plugins: [router] } })
  await flushPromises()

  try {
    expect(fetchStub).toHaveBeenCalled()

    const homeNavigation = router.push('/')
    // 等导航启动；首页组件延迟 100ms，此刻用户导航仍处于 pending
    await new Promise((resolve) => setTimeout(resolve, 20))

    stalePage.resolve(Response.json({ items: [], total: 45, page: 3, pageSize: 20 }))
    await homeNavigation
    await flushPromises()

    expect(router.currentRoute.value.fullPath).toBe('/')
    expect(wrapper.text()).toContain('首页加载完成')
  } finally {
    wrapper.unmount()
  }
})

it('首页加载失败后，越界列表页继续回退到第 1 页', async () => {
  stubPortalEnv()
  const stalePage = deferredResponse()
  const fetchStub = stubFetch(stalePage.promise)

  const router = createRouter({ history: createMemoryHistory(), routes: portalRoutes })
  // 用一个延迟抛错的导航守卫模拟首页资源加载失败；此时当前路由仍是列表页
  const removeFailingGuard = router.beforeEach(async (to) => {
    if (to.name === 'portal-home') {
      await new Promise((resolve) => setTimeout(resolve, 100))
      throw new Error('模拟首页资源加载失败')
    }
    return true
  })
  await router.push('/rooms?checkinDate=2027-01-09&checkoutDate=2027-01-10&guestCount=2&page=3')
  const wrapper = mount(App, { global: { plugins: [router] } })
  await flushPromises()

  try {
    const homeNavigation = router.push('/')
    await new Promise((resolve) => setTimeout(resolve, 20))

    stalePage.resolve(Response.json({ items: [], total: 45, page: 3, pageSize: 20 }))
    await homeNavigation.catch(() => undefined)
    await flushPromises()

    await vi.waitFor(() => {
      expect(router.currentRoute.value.name).toBe('portal-room-list')
      expect(router.currentRoute.value.query.page).toBeUndefined()
      expect(wrapper.text()).toContain('联调大床房')
    })

    const requestedFirstPage = fetchStub.mock.calls.some(([input]) => {
      const url = new URL(String(input), 'http://localhost')
      return url.searchParams.get('page') === '1'
    })
    expect(requestedFirstPage).toBe(true)
  } finally {
    removeFailingGuard()
    wrapper.unmount()
  }
})

it('用户清空筛选后不再执行旧页码回退', async () => {
  stubPortalEnv()
  const stalePage = deferredResponse()
  const requests: URL[] = []
  const fetchStub = vi.fn((input: string) => {
    const url = new URL(input, 'http://localhost')
    requests.push(url)
    if (url.searchParams.get('page') === '3') {
      return stalePage.promise
    }
    return Promise.resolve(Response.json({ items: [room], total: 45, page: 1, pageSize: 20 }))
  })
  vi.stubGlobal('fetch', fetchStub)

  const router = createRouter({ history: createMemoryHistory(), routes: portalRoutes })
  await router.push('/rooms?checkinDate=2027-01-09&checkoutDate=2027-01-10&guestCount=2&page=3')
  const wrapper = mount(App, { global: { plugins: [router] } })
  await flushPromises()

  try {
    const homeNavigation = router.push('/')
    await new Promise((resolve) => setTimeout(resolve, 20))
    stalePage.resolve(Response.json({ items: [], total: 45, page: 3, pageSize: 20 }))

    // 首页仍在加载时，用户点顶部「房型」清空筛选；旧回退不能把日期和人数写回来
    await router.push('/rooms')
    await homeNavigation.catch(() => undefined)
    await flushPromises()

    await vi.waitFor(() => {
      expect(router.currentRoute.value.fullPath).toBe('/rooms')
      expect(wrapper.text()).toContain('联调大床房')
    })

    const lastListRequest = requests
      .filter((url) => url.pathname === '/api/v1/public/room-types')
      .at(-1)
    expect(lastListRequest?.searchParams.get('checkinDate')).toBe(hotelToday())
    expect(lastListRequest?.searchParams.get('guestCount')).toBe('2')
  } finally {
    wrapper.unmount()
  }
})
