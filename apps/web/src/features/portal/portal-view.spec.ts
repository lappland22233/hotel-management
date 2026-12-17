import { flushPromises, mount } from '@vue/test-utils'
import { ElForm, ElPagination } from 'element-plus'
import { afterEach, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'

import App from '@/App.vue'
import { hotelToday } from '@/shared/hotel-date'

import { addDays } from './date'
import { portalRoutes } from './routes'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

function stubPortalEnv(): void {
  vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'api')
  vi.stubEnv('VITE_API_BASE_URL', '/api/v1')
  vi.stubEnv('VITE_HOTEL_ID', 'hotel-test')
  vi.stubEnv('VITE_HOTEL_TIME_ZONE', 'Asia/Shanghai')
  vi.stubEnv('VITE_HOTEL_NAME', '联调酒店')
  vi.stubEnv('VITE_HOTEL_EMAIL', 'booking@example.test')
}

async function mountPortal() {
  const router = createRouter({ history: createMemoryHistory(), routes: portalRoutes })
  await router.push('/')
  const wrapper = mount(App, { global: { plugins: [router] } })
  await flushPromises()

  return {
    router,
    wrapper,
    async open(path: string): Promise<void> {
      await router.push(path)
      await flushPromises()
    },
  }
}

const baseRoom = {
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

it('门户按契约显示联系方式、参考价格、可售与错误状态', async () => {
  stubPortalEnv()
  const paths: string[] = []
  const hotelIds: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string) => {
      const url = new URL(input, 'http://localhost')
      paths.push(url.pathname)
      const hotelId = url.searchParams.get('hotelId')
      if (hotelId !== null) {
        hotelIds.push(hotelId)
      }
      const guests = url.searchParams.get('guestCount')
      if (url.pathname.endsWith('/king')) {
        return Promise.resolve(Response.json(baseRoom))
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
      const items = guests === '2' ? [{ ...baseRoom, available }] : []
      return Promise.resolve(Response.json({ items, total: items.length, page: 1, pageSize: 20 }))
    }),
  )

  const { wrapper, open } = await mountPortal()

  try {
    expect(wrapper.text()).toContain('联调酒店')
    expect(wrapper.text()).toContain('booking@example.test')
    expect(paths).toEqual([])

    // 首页主入口是单个链接，不再链接套按钮
    const heroAction = wrapper.find('.home-hero__actions a')
    expect(heroAction.exists()).toBe(true)
    expect(heroAction.element.tagName).toBe('A')
    expect(heroAction.find('button').exists()).toBe(false)

    const dates = 'checkinDate=2027-01-09&checkoutDate=2027-01-10'
    await open(`/rooms?${dates}&guestCount=2`)
    expect(wrapper.text()).toContain('联调大床房')
    expect(wrapper.text()).toContain('¥680')
    expect(wrapper.text()).toContain('每晚参考价')
    expect(wrapper.text()).toContain('本页 1 个可售')
    expect(hotelIds).toContain('hotel-test')

    // 房型卡片的详情入口同样是单个链接
    const cardAction = wrapper.find('.room-card__actions a')
    expect(cardAction.exists()).toBe(true)
    expect(cardAction.element.tagName).toBe('A')
    expect(cardAction.find('button').exists()).toBe(false)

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

it('详情未指定人数时不发送 guestCount，容量 1 的房型可正常展示', async () => {
  stubPortalEnv()
  const requests: URL[] = []
  const singleRoom = {
    ...baseRoom,
    id: 'single-room',
    name: '单人房',
    bedType: '1 张单人床',
    capacity: 1,
  }
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string) => {
      const url = new URL(input, 'http://localhost')
      requests.push(url)
      if (url.searchParams.has('guestCount')) {
        return Promise.resolve(
          Response.json({ code: 'NOT_FOUND', message: '未找到该房型' }, { status: 404 }),
        )
      }
      return Promise.resolve(Response.json(singleRoom))
    }),
  )

  const { wrapper, open } = await mountPortal()

  try {
    await open('/rooms/single-room?checkinDate=2027-01-09&checkoutDate=2027-01-10')

    const detailRequest = requests.find(
      (url) => url.pathname === '/api/v1/public/room-types/single-room',
    )
    expect(detailRequest?.searchParams.has('guestCount')).toBe(false)
    expect(detailRequest?.searchParams.get('hotelId')).toBe('hotel-test')
    expect(wrapper.text()).toContain('单人房')
    expect(wrapper.text()).not.toContain('未找到该房型')
  } finally {
    wrapper.unmount()
  }
})

it('站内导航清空查询串时与首次加载使用同一套默认日期', async () => {
  stubPortalEnv()
  const requests: URL[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string) => {
      const url = new URL(input, 'http://localhost')
      requests.push(url)
      return Promise.resolve(Response.json({ items: [baseRoom], total: 1, page: 1, pageSize: 20 }))
    }),
  )

  const { router, wrapper, open } = await mountPortal()

  try {
    await open('/rooms?checkinDate=2027-01-09&checkoutDate=2027-01-10&guestCount=2')
    await router.push('/rooms')
    await flushPromises()

    const listRequests = requests.filter((url) => url.pathname === '/api/v1/public/room-types')
    const lastRequest = listRequests.at(-1)
    const today = hotelToday()
    expect(lastRequest?.searchParams.get('checkinDate')).toBe(today)
    expect(lastRequest?.searchParams.get('checkoutDate')).toBe(addDays(today, 1))
    expect(lastRequest?.searchParams.get('guestCount')).toBe('2')
    // URL 已被清空，请求使用第 1 页
    expect(router.currentRoute.value.fullPath).toBe('/rooms')
    expect(lastRequest?.searchParams.get('page')).toBe('1')
  } finally {
    wrapper.unmount()
  }
})

it('页码写入列表 URL，详情返回链接保留筛选条件与页码', async () => {
  stubPortalEnv()
  const requests: URL[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string) => {
      const url = new URL(input, 'http://localhost')
      requests.push(url)
      if (url.pathname.endsWith('/king')) {
        return Promise.resolve(
          Response.json({ code: 'NOT_FOUND', message: '未找到该房型' }, { status: 404 }),
        )
      }
      return Promise.resolve(Response.json({ items: [baseRoom], total: 45, page: 2, pageSize: 20 }))
    }),
  )

  const { wrapper, open } = await mountPortal()
  const filters = 'checkinDate=2027-01-09&checkoutDate=2027-01-10&guestCount=2'

  try {
    await open(`/rooms?${filters}&page=2`)

    const listRequest = requests.find((url) => url.pathname === '/api/v1/public/room-types')
    expect(listRequest?.searchParams.get('page')).toBe('2')

    const cardAction = wrapper.find('.room-card__actions a')
    const detailHref = new URL(String(cardAction.attributes('href')), 'http://localhost')
    expect(detailHref.searchParams.get('page')).toBe('2')
    expect(detailHref.searchParams.get('checkinDate')).toBe('2027-01-09')

    await open(`/rooms/king?${filters}&page=2`)
    expect(wrapper.text()).toContain('未找到该房型')

    const backLink = wrapper.find('.room-detail-view__empty a')
    const backHref = new URL(String(backLink.attributes('href')), 'http://localhost')
    expect(backHref.searchParams.get('checkinDate')).toBe('2027-01-09')
    expect(backHref.searchParams.get('checkoutDate')).toBe('2027-01-10')
    expect(backHref.searchParams.get('guestCount')).toBe('2')
    expect(backHref.searchParams.get('page')).toBe('2')
  } finally {
    wrapper.unmount()
  }
})

it('URL 回到默认值时重置表单并清除旧校验错误', async () => {
  stubPortalEnv()
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(Response.json({ items: [baseRoom], total: 1, page: 1, pageSize: 20 })),
    ),
  )

  const { router, wrapper, open } = await mountPortal()
  const today = hotelToday()
  const tomorrow = addDays(today, 1)

  try {
    await open(`/rooms?checkinDate=${today}&checkoutDate=${tomorrow}&guestCount=2`)

    // 模拟用户把离店日改成入住日并提交；表单校验会拦下，父级查询值仍是默认日期
    const form = wrapper.findComponent(ElForm)
    const model = form.props('model') as { checkinDate: string; checkoutDate: string }
    model.checkoutDate = model.checkinDate
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    await vi.waitFor(() => {
      expect(wrapper.find('.el-form-item__error').exists()).toBe(true)
    })

    // 点击顶部「房型」清空查询串，解析结果与父级旧值相同，但表单仍应恢复默认日期
    await router.push('/rooms')
    await flushPromises()

    await vi.waitFor(() => {
      expect(wrapper.find('.el-form-item__error').exists()).toBe(false)
    })
  } finally {
    wrapper.unmount()
  }
})

it('翻页时保留未提交的表单草稿', async () => {
  stubPortalEnv()
  const requests: URL[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string) => {
      const url = new URL(input, 'http://localhost')
      requests.push(url)
      const page = Number(url.searchParams.get('page') ?? 1)
      return Promise.resolve(Response.json({ items: [baseRoom], total: 45, page, pageSize: 20 }))
    }),
  )

  const { wrapper, open } = await mountPortal()

  try {
    await open('/rooms?checkinDate=2027-01-09&checkoutDate=2027-01-10&guestCount=2')

    // 用户把人数改成 1 但还没提交
    const form = wrapper.findComponent(ElForm)
    const model = form.props('model') as { guestCount: number }
    model.guestCount = 1

    wrapper.findComponent(ElPagination).vm.$emit('update:current-page', 2)
    await flushPromises()

    // 翻页只应改变页码，表单草稿保持 1 人
    expect((form.props('model') as { guestCount: number }).guestCount).toBe(1)

    const lastListRequest = requests
      .filter((url) => url.pathname === '/api/v1/public/room-types')
      .at(-1)
    expect(lastListRequest?.searchParams.get('page')).toBe('2')
    expect(lastListRequest?.searchParams.get('guestCount')).toBe('2')
  } finally {
    wrapper.unmount()
  }
})

it('首页导航提供员工登录入口', async () => {
  stubPortalEnv()
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(Response.json({ items: [baseRoom], total: 1, page: 1, pageSize: 20 })),
    ),
  )

  const { wrapper } = await mountPortal()

  try {
    const loginLink = wrapper.find('.portal-nav__login')
    expect(loginLink.exists()).toBe(true)
    expect(loginLink.element.tagName).toBe('A')
    expect(loginLink.text()).toBe('员工登录')
    expect(loginLink.attributes('href')).toBe('/login')
  } finally {
    wrapper.unmount()
  }
})

it('首页查询表单提交后进入房型列表并携带日期与人数', async () => {
  stubPortalEnv()
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(Response.json({ items: [baseRoom], total: 1, page: 1, pageSize: 20 })),
    ),
  )

  const { router, wrapper } = await mountPortal()

  try {
    const form = wrapper.findComponent(ElForm)
    const model = form.props('model') as {
      checkinDate: string
      checkoutDate: string
      guestCount: number
    }
    model.checkinDate = '2027-01-09'
    model.checkoutDate = '2027-01-11'
    model.guestCount = 3
    await form.vm.$nextTick()

    await wrapper.find('form').trigger('submit')
    await flushPromises()
    await vi.waitFor(() => {
      expect(router.currentRoute.value.name).toBe('portal-room-list')
    })

    expect(router.currentRoute.value.query).toMatchObject({
      checkinDate: '2027-01-09',
      checkoutDate: '2027-01-11',
      guestCount: '3',
    })
  } finally {
    wrapper.unmount()
  }
})
