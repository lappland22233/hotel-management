/*
 * 【测试目标详述】门户房型列表的「越界页回退」与用户导航的竞态（真实 router 集成测试）：
 * 当请求的页码超出总页数时，列表页会把 URL 回退到第 1 页；这一回退绝不能抢走用户正在进行的导航：
 * 1) 用户点首页而首页组件延迟加载（导航处于 pending）时，迟到返回的越界响应不得取消该导航；
 * 2) 首页导航失败（资源加载异常）时，回退逻辑仍要生效，把列表页落到第 1 页并重新拉数据；
 * 3) 用户已清空筛选（URL 变回 /rooms）时，旧回退不得把过期日期与人数写回地址栏。
 * HomeView 被 mock 成延迟 100ms 的组件，用来人为制造「导航仍在进行」的时间窗。
 */
// 引入 flushPromises 与 mount
import { flushPromises, mount } from '@vue/test-utils'
// 引入 vitest 原语与 vi（mock 组件、stubEnv）
import { afterEach, expect, it, vi } from 'vitest'
// 引入内存历史与 createRouter，构造真实路由
import { createMemoryHistory, createRouter } from 'vue-router'

// 导入应用根组件，验证导航与渲染的真实联动
import App from '@/App.vue'
// 导入酒店时区「今天」，用于断言回退后的默认日期
import { hotelToday } from '@/shared/hotel-date'

// 导入门户路由表
import { portalRoutes } from './routes'

// 让首页组件延迟加载，制造「用户导航仍在进行」的时间窗
// mock 首页组件，导入时先等 100ms
vi.mock('./views/HomeView.vue', async () => {
  // 延迟 100ms 后返回组件，模拟慢速代码分割加载
  await new Promise((resolve) => setTimeout(resolve, 100))
  // 返回 mock 模块
  return {
    // 慢首页组件：名称与模板都足够简单
    default: {
      // 组件名便于调试识别
      name: 'SlowHomeView',
      // 渲染固定文案，用于断言首页确实加载完成
      template: '<div>首页加载完成</div>',
      // 结束组件定义
    },
    // 结束 mock 工厂
  }
  // 结束 mock 调用
})

// 每个用例后还原环境变量与全局打桩
afterEach(() => {
  // 还原 vi.stubEnv
  vi.unstubAllEnvs()
  // 还原 vi.stubGlobal（fetch 等）
  vi.unstubAllGlobals()
})

// 房型夹具：一条可售房型，用于断言列表渲染
const room = {
  // 房型 ID
  id: 'king',
  // 房型名称（断言页面文本时使用）
  name: '联调大床房',
  // 描述
  description: '安静客房',
  // 床型
  bedType: '1 张大床',
  // 可住 2 人
  capacity: 2,
  // 设施为空
  amenities: [],
  // 图片为空
  imageUrls: [],
  // 每晚 68000 分
  nightlyRateCents: 68000,
  // 币种 CNY
  currency: 'CNY',
  // 可售
  available: true,
  // 结束夹具
}

// 把门户切到 api 模式并给出完整配置，使 list 页真正发请求
function stubPortalEnv(): void {
  // 数据源 api
  vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'api')
  // 接口前缀
  vi.stubEnv('VITE_API_BASE_URL', '/api/v1')
  // 门店 ID
  vi.stubEnv('VITE_HOTEL_ID', 'hotel-test')
  // 酒店时区
  vi.stubEnv('VITE_HOTEL_TIME_ZONE', 'Asia/Shanghai')
  // 结束 stubPortalEnv
}

// 构造一个可由用例决定何时返回的响应（模拟慢请求）
function deferredResponse(): {
  // 返回 promise 与 resolve 句柄
  promise: Promise<Response>
  // 响应 promise
  resolve: (response: Response) => void
  // 完成句柄
} {
  // 默认空实现，稍后赋值
  let resolve: (response: Response) => void = () => {}
  // 手动构造 Promise 并保存 resolve
  const promise = new Promise<Response>((resolvePromise) => {
    // 保存 resolve
    resolve = resolvePromise
    // 结束 Promise 构造
  })
  // 返回两个句柄
  return { promise, resolve }
  // 结束 deferredResponse
}

// 安装 fetch 桩：page=3 的请求走可控 promise，其余请求立即返回第 1 页数据
function stubFetch(stalePage: Promise<Response>): ReturnType<typeof vi.fn> {
  // 桩函数，记录调用
  const fetchStub = vi.fn((input: string) => {
    // 解析请求 URL，读取 page 参数
    const url = new URL(input, 'http://localhost')
    // 页码为 3 时返回可控 promise，模拟越界页的慢响应
    if (url.searchParams.get('page') === '3') {
      // 返回慢响应 promise
      return stalePage
      // 结束 if
    }
    // 其他请求立即返回一页数据（total=45，说明第 3 页存在但可能为空）
    return Promise.resolve(Response.json({ items: [room], total: 45, page: 1, pageSize: 20 }))
    // 结束桩函数
  })
  // 替换全局 fetch
  vi.stubGlobal('fetch', fetchStub)
  // 返回桩函数供断言
  return fetchStub
  // 结束 stubFetch
}

// 用例：越界页回退不会取消用户正在进行的导航
it('越界页回退不会取消用户正在进行的导航', async () => {
  // 设置门户环境变量
  stubPortalEnv()
  // 创建慢响应句柄
  const stalePage = deferredResponse()
  // 安装 fetch 桩，page=3 走慢响应
  const fetchStub = stubFetch(stalePage.promise)

  // 创建真实内存路由
  const router = createRouter({ history: createMemoryHistory(), routes: portalRoutes })
  // 直接进入越界页（page=3）
  await router.push('/rooms?checkinDate=2027-01-09&checkoutDate=2027-01-10&guestCount=2&page=3')
  // 挂载应用并注入路由
  const wrapper = mount(App, { global: { plugins: [router] } })
  // 等待首屏渲染与请求发出
  await flushPromises()

  // 用 try/finally 保证断言失败也卸载
  try {
    // 断言：确实发出了列表请求
    expect(fetchStub).toHaveBeenCalled()

    // 发起导航到首页（不 await，模拟导航进行中）
    const homeNavigation = router.push('/')
    // 等导航启动；首页组件延迟 100ms，此刻用户导航仍处于 pending
    // 等 20ms，确保导航已开始但未完成
    await new Promise((resolve) => setTimeout(resolve, 20))

    // 此刻越界响应才返回（空列表，说明第 3 页无数据）
    stalePage.resolve(Response.json({ items: [], total: 45, page: 3, pageSize: 20 }))
    // 等待首页导航完成
    await homeNavigation
    // 冲洗渲染更新
    await flushPromises()

    // 断言：当前路由是首页，说明回退逻辑没有把导航打断
    expect(router.currentRoute.value.fullPath).toBe('/')
    // 断言：首页内容已渲染
    expect(wrapper.text()).toContain('首页加载完成')
    // 断言结束
  } finally {
    // 卸载应用
    wrapper.unmount()
    // 结束用例
  }
})

// 用例：首页加载失败后，越界列表页继续回退到第 1 页
it('首页加载失败后，越界列表页继续回退到第 1 页', async () => {
  // 设置门户环境变量
  stubPortalEnv()
  // 创建慢响应句柄
  const stalePage = deferredResponse()
  // 安装 fetch 桩
  const fetchStub = stubFetch(stalePage.promise)

  // 创建真实路由
  const router = createRouter({ history: createMemoryHistory(), routes: portalRoutes })
  // 用一个延迟抛错的导航守卫模拟首页资源加载失败；此时当前路由仍是列表页
  // 注册导航守卫，并保留取消函数
  const removeFailingGuard = router.beforeEach(async (to) => {
    // 只拦截首页导航
    if (to.name === 'portal-home') {
      // 先等 100ms，确保越界响应会在此之前返回
      await new Promise((resolve) => setTimeout(resolve, 100))
      // 抛出错误模拟资源加载失败
      throw new Error('模拟首页资源加载失败')
      // 结束 if
    }
    // 其他导航直接放行
    return true
    // 结束守卫
  })
  // 进入越界页
  await router.push('/rooms?checkinDate=2027-01-09&checkoutDate=2027-01-10&guestCount=2&page=3')
  // 挂载应用
  const wrapper = mount(App, { global: { plugins: [router] } })
  // 等待首屏渲染
  await flushPromises()

  // 用 try/finally 保证守卫被移除
  try {
    // 发起首页导航（预期失败）
    const homeNavigation = router.push('/')
    // 等 20ms，让导航进入 pending
    await new Promise((resolve) => setTimeout(resolve, 20))

    // 越界响应此刻返回
    stalePage.resolve(Response.json({ items: [], total: 45, page: 3, pageSize: 20 }))
    // 等待导航失败（吞掉异常，用例关心的是回退）
    await homeNavigation.catch(() => undefined)
    // 冲洗渲染
    await flushPromises()

    // 轮询等待回退完成
    await vi.waitFor(() => {
      // 断言：路由仍停留在房型列表页
      expect(router.currentRoute.value.name).toBe('portal-room-list')
      // 断言：URL 里的 page 已被移除（回退到第 1 页）
      expect(router.currentRoute.value.query.page).toBeUndefined()
      // 断言：列表数据重新渲染出房型
      expect(wrapper.text()).toContain('联调大床房')
      // 结束 waitFor
    })

    // 检查是否有对 page=1 的请求
    const requestedFirstPage = fetchStub.mock.calls.some(([input]) => {
      // 解析每次请求的 URL
      const url = new URL(String(input), 'http://localhost')
      // 判断是否请求了第 1 页
      return url.searchParams.get('page') === '1'
      // 结束判断
    })
    // 断言：确实重新请求了第 1 页，说明回退不只是改 URL
    expect(requestedFirstPage).toBe(true)
    // 断言结束
  } finally {
    // 移除失败守卫
    removeFailingGuard()
    // 卸载应用
    wrapper.unmount()
    // 结束用例
  }
})

// 用例：用户清空筛选后不再执行旧页码回退
it('用户清空筛选后不再执行旧页码回退', async () => {
  // 设置门户环境变量
  stubPortalEnv()
  // 创建慢响应句柄
  const stalePage = deferredResponse()
  // 记录所有请求 URL，便于断言最后一次请求的参数
  const requests: URL[] = []
  // 自定义桩函数
  const fetchStub = vi.fn((input: string) => {
    // 解析并记录每次请求
    const url = new URL(input, 'http://localhost')
    // 收集 URL
    requests.push(url)
    // page=3 走慢响应
    if (url.searchParams.get('page') === '3') {
      // 返回慢响应 promise
      return stalePage.promise
      // 结束 if
    }
    // 其他请求立即返回第 1 页数据
    return Promise.resolve(Response.json({ items: [room], total: 45, page: 1, pageSize: 20 }))
    // 结束桩函数
  })
  // 安装桩函数
  vi.stubGlobal('fetch', fetchStub)

  // 创建真实路由
  const router = createRouter({ history: createMemoryHistory(), routes: portalRoutes })
  // 进入带完整筛选与越界页码的 URL
  await router.push('/rooms?checkinDate=2027-01-09&checkoutDate=2027-01-10&guestCount=2&page=3')
  // 挂载应用
  const wrapper = mount(App, { global: { plugins: [router] } })
  // 等待首屏渲染
  await flushPromises()

  // 用 try/finally 保证卸载
  try {
    // 发起首页导航（进行中）
    const homeNavigation = router.push('/')
    // 等 20ms
    await new Promise((resolve) => setTimeout(resolve, 20))
    // 越界响应返回（空列表）
    stalePage.resolve(Response.json({ items: [], total: 45, page: 3, pageSize: 20 }))

    // 首页仍在加载时，用户点顶部「房型」清空筛选；旧回退不能把日期和人数写回来
    // 用户导航到无筛选的 /rooms
    await router.push('/rooms')
    // 等待首页导航失败/被取代
    await homeNavigation.catch(() => undefined)
    // 冲洗渲染
    await flushPromises()

    // 轮询等待最终状态
    await vi.waitFor(() => {
      // 断言：地址栏为 /rooms，没有残留旧筛选
      expect(router.currentRoute.value.fullPath).toBe('/rooms')
      // 断言：列表仍正常渲染
      expect(wrapper.text()).toContain('联调大床房')
      // 结束 waitFor
    })

    // 取最后一次列表请求
    const lastListRequest = requests
      // 只保留房型列表接口
      .filter((url) => url.pathname === '/api/v1/public/room-types')
      // 取最后一次
      .at(-1)
    // 断言：入住日已回退为「酒店今天」，说明没有把旧日期写回
    expect(lastListRequest?.searchParams.get('checkinDate')).toBe(hotelToday())
    // 断言：人数用的是默认值 2，说明没有把旧人数写回
    expect(lastListRequest?.searchParams.get('guestCount')).toBe('2')
    // 断言结束
  } finally {
    // 卸载应用
    wrapper.unmount()
    // 结束用例
  }
})
