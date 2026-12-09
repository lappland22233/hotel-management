import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'

import App from '@/App.vue'
import { portalRoutes } from '../routes'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('门户按契约显示联系方式、参考价格、可售与错误状态', async () => {
  vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'api')
  vi.stubEnv('VITE_API_BASE_URL', '/api/v1')
  vi.stubEnv('VITE_HOTEL_NAME', '联调酒店')
  vi.stubEnv('VITE_HOTEL_EMAIL', 'booking@example.test')
  const paths: string[] = []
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
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string) => {
      const url = new URL(input, 'http://localhost')
      paths.push(url.pathname)
      const guests = url.searchParams.get('guestCount')
      if (url.pathname.endsWith('/king')) {
        return Promise.resolve(Response.json(room))
      }
      if (guests === '5') {
        return Promise.resolve(
          Response.json(
            { code: 'RATE_LIMITED', message: '查询过于频繁' },
            { status: 429, headers: { 'Retry-After': '15' } },
          ),
        )
      }
      if (guests === '6') {
        return Promise.reject(new Error('模拟网络连接失败'))
      }
      const available = url.searchParams.get('checkinDate') !== '2027-01-08'
      const items = guests === '2' ? [{ ...room, available }] : []
      return Promise.resolve(Response.json({ items, total: items.length, page: 1, pageSize: 20 }))
    }),
  )

  const router = createRouter({ history: createMemoryHistory(), routes: portalRoutes })
  await router.push('/')
  const wrapper = mount(App, { global: { plugins: [router] } })

  async function open(path: string): Promise<void> {
    await router.push(path)
    await flushPromises()
  }

  try {
    expect(wrapper.text()).toContain('联调酒店')
    expect(wrapper.text()).toContain('booking@example.test')
    expect(paths).toEqual([])

    const dates = 'checkinDate=2027-01-09&checkoutDate=2027-01-10'
    await open(`/rooms?${dates}&guestCount=2`)
    expect(wrapper.text()).toContain('联调大床房')
    expect(wrapper.text()).toContain('¥680')
    expect(wrapper.text()).toContain('每晚参考价')
    expect(wrapper.text()).toContain('本页 1 个可售')

    await open('/rooms?checkinDate=2027-01-08&checkoutDate=2027-01-10&guestCount=2')
    expect(wrapper.text()).toContain('所选日期无房')
    expect(wrapper.text()).toContain('2 晚参考')

    await open(`/rooms?${dates}&guestCount=3`)
    expect(wrapper.text()).toContain('无匹配房型')

    await open(`/rooms?${dates}&guestCount=5`)
    expect(wrapper.text()).toContain('请等待 15 秒')

    await open(`/rooms?${dates}&guestCount=6`)
    expect(wrapper.text()).toContain('请求失败，请稍后重试')

    await open(`/rooms/king?${dates}&guestCount=2`)
    expect(wrapper.text()).toContain('联调大床房')
    expect(wrapper.text()).toContain('booking@example.test')
    expect(paths).toContain('/api/v1/public/room-types/king')
    expect(paths).not.toContain('/api/v1/public/hotel')
  } finally {
    wrapper.unmount()
  }
})
