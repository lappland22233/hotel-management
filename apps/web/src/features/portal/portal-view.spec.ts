/*
 * 【测试目标详述】门户前台（portal-view）的端到端渲染行为，用真实 router 挂载整个 App：
 * 1) 首页按配置显示酒店名与联系邮箱，且首屏不发起多余请求；主入口与卡片入口都是单个链接（不是链接套按钮）；
 * 2) 列表页展示参考价与「本页 N 个可售」，并区分四种状态：售罄（所选日期无房）、无匹配房型、
 *    429 限流倒计时、网络失败；
 * 3) 详情页正常展示且不请求酒店信息接口；未指定人数时不发送 guestCount；容量 1 的房型也能展示；
 * 4) 导航语义：清空查询串时与首次加载使用同一套默认日期；页码写入 URL，详情返回链接保留筛选与页码；
 *    URL 回到默认值时重置表单并清除旧校验错误；翻页保留未提交的表单草稿；首页表单提交后进入列表并携带条件；
 * 5) 首页提供「员工登录」入口指向 /login。
 */
// 引入 flushPromises 与 mount
import { flushPromises, mount } from '@vue/test-utils'
// 引入 ElForm 与 ElPagination：用于直接驱动表单模型与分页组件事件
import { ElForm, ElPagination } from 'element-plus'
// 引入 vitest 原语与 vi（stubEnv / stubGlobal / waitFor）
import { afterEach, expect, it, vi } from 'vitest'
// 引入内存历史与 createRouter
import { createMemoryHistory, createRouter } from 'vue-router'

// 导入应用根组件（验证门户与路由的真实联动）
import App from '@/App.vue'
// 导入酒店时区「今天」，用于断言默认查询日期
import { hotelToday } from '@/shared/hotel-date'

// 导入日期加减，用于推导默认离店日
import { addDays } from './date'
// 导入门户路由表
import { portalRoutes } from './routes'

// 每个用例后还原环境变量与全局打桩
afterEach(() => {
  // 还原 vi.stubEnv
  vi.unstubAllEnvs()
  // 还原 fetch 等全局替换
  vi.unstubAllGlobals()
})

// 把门户切到 api 模式并给出完整配置（含酒店名与联系邮箱）
function stubPortalEnv(): void {
  // 数据源 api
  vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'api')
  // 接口前缀
  vi.stubEnv('VITE_API_BASE_URL', '/api/v1')
  // 门店 ID
  vi.stubEnv('VITE_HOTEL_ID', 'hotel-test')
  // 酒店时区
  vi.stubEnv('VITE_HOTEL_TIME_ZONE', 'Asia/Shanghai')
  // 酒店名，首页应展示
  vi.stubEnv('VITE_HOTEL_NAME', '联调酒店')
  // 联系邮箱，首页与详情页应展示
  vi.stubEnv('VITE_HOTEL_EMAIL', 'booking@example.test')
  // 结束 stubPortalEnv
}

// 挂载门户：真实路由 + 整个 App
async function mountPortal() {
  // 创建内存路由
  const router = createRouter({ history: createMemoryHistory(), routes: portalRoutes })
  // 先把路由推到首页
  await router.push('/')
  // 挂载应用并注入路由
  const wrapper = mount(App, { global: { plugins: [router] } })
  // 等待首页渲染与首屏异步完成
  await flushPromises()

  // 返回句柄对象
  return {
    // 路由实例，便于用例直接跳转
    router,
    // 组件包装器
    wrapper,
    // open：导航到指定路径并等待渲染
    async open(path: string): Promise<void> {
      // 跳转
      await router.push(path)
      // 等待页面渲染与请求完成
      await flushPromises()
      // 结束 open
    },
    // 结束 mountPortal
  }
}

// 基础房型夹具
const baseRoom = {
  // 房型 ID
  id: 'king',
  // 房型名称（断言页面文本用）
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
  // 每晚 68000 分（¥680）
  nightlyRateCents: 68000,
  // 币种
  currency: 'CNY',
  // 可售
  available: true,
  // 结束夹具
}

// 用例：门户按契约显示联系方式、参考价格、可售与错误状态（一次跑通全部关键渲染分支）
it('门户按契约显示联系方式、参考价格、可售与错误状态', async () => {
  // 设置门户环境变量
  stubPortalEnv()
  // 记录请求路径，便于断言请求了哪些接口
  const paths: string[] = []
  // 记录 hotelId 参数，验证门店上下文被透传
  const hotelIds: string[] = []
  // 替换全局 fetch
  vi.stubGlobal(
    // 指定全局名
    'fetch',
    // 按 URL 分流的桩函数
    vi.fn((input: string) => {
      // 解析请求 URL
      const url = new URL(input, 'http://localhost')
      // 记录路径
      paths.push(url.pathname)
      // 读取 hotelId 查询参数
      const hotelId = url.searchParams.get('hotelId')
      // 如果带了门店参数
      if (hotelId !== null) {
        // 收集起来，稍后断言
        hotelIds.push(hotelId)
        // 结束 if
      }
      // 读取人数参数，用于模拟不同错误场景
      const guests = url.searchParams.get('guestCount')
      // 详情接口（以 /king 结尾）
      if (url.pathname.endsWith('/king')) {
        // 返回房型详情
        return Promise.resolve(Response.json(baseRoom))
        // 结束 if
      }
      // 5 人时返回 429，模拟限流
      if (guests === '5') {
        // 构造限流响应
        return Promise.resolve(
          // Response.json 包裹错误体
          Response.json(
            // 错误码与提示
            { code: 'RATE_LIMITED', message: '查询过于频繁' },
            // Retry-After 15 秒
            { status: 429, headers: { 'Retry-After': '15' } },
            // 结束 Response.json
          ),
          // 结束 Promise
        )
        // 结束 if
      }
      // 6 人时直接抛错，模拟网络中断
      if (guests === '6') {
        // reject 一个普通 Error
        return Promise.reject(new Error('模拟网络连接失败'))
        // 结束 if
      }
      // 其他情况：入住日为 2027-01-08 时视为售罄（available=false）
      const available = url.searchParams.get('checkinDate') !== '2027-01-08'
      // 2 人时返回一条房型（可售状态由上一步决定），否则返回空列表
      const items = guests === '2' ? [{ ...baseRoom, available }] : []
      // 返回分页结构
      return Promise.resolve(Response.json({ items, total: items.length, page: 1, pageSize: 20 }))
      // 结束桩函数
    }),
    // 结束 stubGlobal
  )

  // 挂载门户并取出句柄
  const { wrapper, open } = await mountPortal()

  // 用 try/finally 保证卸载
  try {
    // 断言：首页展示配置的酒店名
    expect(wrapper.text()).toContain('联调酒店')
    // 断言：首页展示联系邮箱，用户可发信咨询
    expect(wrapper.text()).toContain('booking@example.test')
    // 断言：首屏没有发起任何请求（首页为纯静态内容）
    expect(paths).toEqual([])

    // 首页主入口是单个链接，不再链接套按钮
    // 定位首页 hero 区块的链接
    const heroAction = wrapper.find('.home-hero__actions a')
    // 断言：链接存在
    expect(heroAction.exists()).toBe(true)
    // 断言：标签为 A（可访问性与键盘聚焦都要求是真链接）
    expect(heroAction.element.tagName).toBe('A')
    // 断言：链接内部没有 button，避免嵌套交互元素造成键盘焦点混乱
    expect(heroAction.find('button').exists()).toBe(false)

    // 构造日期查询串
    const dates = 'checkinDate=2027-01-09&checkoutDate=2027-01-10'
    // 进入列表页（2 人，可售）
    await open(`/rooms?${dates}&guestCount=2`)
    // 断言：列表渲染出房型名称
    expect(wrapper.text()).toContain('联调大床房')
    // 断言：展示参考价 ¥680
    expect(wrapper.text()).toContain('¥680')
    // 断言：明确标注「每晚参考价」，避免用户误以为是最终结算价
    expect(wrapper.text()).toContain('每晚参考价')
    // 断言：展示「本页 1 个可售」，说明可售统计口径是本页
    expect(wrapper.text()).toContain('本页 1 个可售')
    // 断言：请求带上了配置的门店 ID
    expect(hotelIds).toContain('hotel-test')

    // 房型卡片的详情入口同样是单个链接
    // 定位卡片内的链接
    const cardAction = wrapper.find('.room-card__actions a')
    // 断言：链接存在
    expect(cardAction.exists()).toBe(true)
    // 断言：标签为 A
    expect(cardAction.element.tagName).toBe('A')
    // 断言：内部没有 button
    expect(cardAction.find('button').exists()).toBe(false)

    // 进入入住日为 01-08 的列表（该日售罄）
    await open('/rooms?checkinDate=2027-01-08&checkoutDate=2027-01-10&guestCount=2')
    // 断言：提示「所选日期无房」，区分售罄与无匹配房型
    expect(wrapper.text()).toContain('所选日期无房')
    // 断言：展示「2 晚参考」的总价口径
    expect(wrapper.text()).toContain('2 晚参考')

    // 3 人查询（桩函数返回空列表）
    await open(`/rooms?${dates}&guestCount=3`)
    // 断言：提示「无匹配房型」
    expect(wrapper.text()).toContain('无匹配房型')

    // 5 人查询（返回 429）
    await open(`/rooms?${dates}&guestCount=5`)
    // 断言：展示倒计时「请等待 15 秒」，与后端 Retry-After 一致
    expect(wrapper.text()).toContain('请等待 15 秒')

    // 6 人查询（网络失败）
    await open(`/rooms?${dates}&guestCount=6`)
    // 断言：展示通用失败提示，不暴露技术细节
    expect(wrapper.text()).toContain('请求失败，请稍后重试')

    // 进入详情页
    await open(`/rooms/king?${dates}&guestCount=2`)
    // 断言：详情页展示房型名称
    expect(wrapper.text()).toContain('联调大床房')
    // 断言：详情页展示联系邮箱
    expect(wrapper.text()).toContain('booking@example.test')
    // 断言：确实请求了详情接口
    expect(paths).toContain('/api/v1/public/room-types/king')
    // 断言：没有请求酒店信息接口（酒店信息来自构建期配置，不必运行时再取）
    expect(paths).not.toContain('/api/v1/public/hotel')
    // 结束 try
  } finally {
    // 卸载应用
    wrapper.unmount()
    // 结束用例
  }
})

// 用例：详情未指定人数时不发送 guestCount，容量 1 的房型可正常展示
it('详情未指定人数时不发送 guestCount，容量 1 的房型可正常展示', async () => {
  // 设置环境变量
  stubPortalEnv()
  // 记录请求 URL
  const requests: URL[] = []
  // 单人房夹具（在基础夹具上覆盖部分字段）
  const singleRoom = {
    // 继承基础字段
    ...baseRoom,
    // 房型 ID
    id: 'single-room',
    // 名称
    name: '单人房',
    // 床型
    bedType: '1 张单人床',
    // 容量 1（验证单人房不会被误判为不可选）
    capacity: 1,
    // 结束夹具
  }
  // 替换全局 fetch
  vi.stubGlobal(
    // 指定全局名
    'fetch',
    // 桩函数
    vi.fn((input: string) => {
      // 解析 URL
      const url = new URL(input, 'http://localhost')
      // 记录请求
      requests.push(url)
      // 若请求带 guestCount 就返回 404，用来断言「详情不该带人数」
      if (url.searchParams.has('guestCount')) {
        // 返回 404
        return Promise.resolve(
          // 错误体为 NOT_FOUND
          Response.json({ code: 'NOT_FOUND', message: '未找到该房型' }, { status: 404 }),
          // 结束 Response.json
        )
        // 结束 if
      }
      // 否则正常返回单人房详情
      return Promise.resolve(Response.json(singleRoom))
      // 结束桩函数
    }),
    // 结束 stubGlobal
  )

  // 挂载门户
  const { wrapper, open } = await mountPortal()

  // 用 try/finally 保证卸载
  try {
    // 进入单人房详情（不带人数）
    await open('/rooms/single-room?checkinDate=2027-01-09&checkoutDate=2027-01-10')

    // 找到详情请求
    const detailRequest = requests.find(
      // 按详情路径精确匹配
      (url) => url.pathname === '/api/v1/public/room-types/single-room',
      // 结束查找
    )
    // 断言：没有 guestCount 参数
    expect(detailRequest?.searchParams.has('guestCount')).toBe(false)
    // 断言：仍然带 hotelId，服务端需据此限定门店
    expect(detailRequest?.searchParams.get('hotelId')).toBe('hotel-test')
    // 断言：页面展示单人房名称
    expect(wrapper.text()).toContain('单人房')
    // 断言：不展示 404 提示，说明未带人数且请求成功
    expect(wrapper.text()).not.toContain('未找到该房型')
    // 结束 try
  } finally {
    // 卸载应用
    wrapper.unmount()
    // 结束用例
  }
})

// 用例：站内导航清空查询串时与首次加载使用同一套默认日期
it('站内导航清空查询串时与首次加载使用同一套默认日期', async () => {
  // 设置环境变量
  stubPortalEnv()
  // 记录请求 URL
  const requests: URL[] = []
  // 替换全局 fetch
  vi.stubGlobal(
    // 指定全局名
    'fetch',
    // 桩函数始终返回一页数据
    vi.fn((input: string) => {
      // 解析 URL
      const url = new URL(input, 'http://localhost')
      // 记录请求
      requests.push(url)
      // 统一返回一条房型
      return Promise.resolve(Response.json({ items: [baseRoom], total: 1, page: 1, pageSize: 20 }))
      // 结束桩函数
    }),
    // 结束 stubGlobal
  )

  // 挂载门户并取出 router 与 open
  const { router, wrapper, open } = await mountPortal()

  // 用 try/finally 保证卸载
  try {
    // 先进入带完整筛选的列表页
    await open('/rooms?checkinDate=2027-01-09&checkoutDate=2027-01-10&guestCount=2')
    // 再导航到不带任何查询串的 /rooms（相当于点顶部「房型」）
    await router.push('/rooms')
    // 等待渲染与请求
    await flushPromises()

    // 取所有列表请求
    const listRequests = requests.filter((url) => url.pathname === '/api/v1/public/room-types')
    // 取最后一次
    const lastRequest = listRequests.at(-1)
    // 酒店时区的「今天」
    const today = hotelToday()
    // 断言：入住日回退为酒店今天
    expect(lastRequest?.searchParams.get('checkinDate')).toBe(today)
    // 断言：离店日回退为明天（一晚）
    expect(lastRequest?.searchParams.get('checkoutDate')).toBe(addDays(today, 1))
    // 断言：人数回退为默认 2
    expect(lastRequest?.searchParams.get('guestCount')).toBe('2')
    // URL 已被清空，请求使用第 1 页
    // 断言：地址栏为 /rooms，没有多余的默认参数
    expect(router.currentRoute.value.fullPath).toBe('/rooms')
    // 断言：请求页码为 1
    expect(lastRequest?.searchParams.get('page')).toBe('1')
    // 结束 try
  } finally {
    // 卸载应用
    wrapper.unmount()
    // 结束用例
  }
})

// 用例：页码写入列表 URL，详情返回链接保留筛选条件与页码
it('页码写入列表 URL，详情返回链接保留筛选条件与页码', async () => {
  // 设置环境变量
  stubPortalEnv()
  // 记录请求 URL
  const requests: URL[] = []
  // 替换全局 fetch
  vi.stubGlobal(
    // 指定全局名
    'fetch',
    // 桩函数
    vi.fn((input: string) => {
      // 解析 URL
      const url = new URL(input, 'http://localhost')
      // 记录请求
      requests.push(url)
      // 详情请求返回 404（用于验证返回链接）
      if (url.pathname.endsWith('/king')) {
        // 返回 404
        return Promise.resolve(
          // 错误体为 NOT_FOUND
          Response.json({ code: 'NOT_FOUND', message: '未找到该房型' }, { status: 404 }),
          // 结束 Response.json
        )
        // 结束 if
      }
      // 列表请求返回第 2 页的数据（total=45，共 3 页）
      return Promise.resolve(Response.json({ items: [baseRoom], total: 45, page: 2, pageSize: 20 }))
      // 结束桩函数
    }),
    // 结束 stubGlobal
  )

  // 挂载门户
  const { wrapper, open } = await mountPortal()
  // 筛选条件（不含页码）
  const filters = 'checkinDate=2027-01-09&checkoutDate=2027-01-10&guestCount=2'

  // 用 try/finally 保证卸载
  try {
    // 进入第 2 页列表
    await open(`/rooms?${filters}&page=2`)

    // 找到列表请求
    const listRequest = requests.find((url) => url.pathname === '/api/v1/public/room-types')
    // 断言：请求页码为 2，说明页码写进了 URL 并被使用
    expect(listRequest?.searchParams.get('page')).toBe('2')

    // 定位卡片详情入口
    const cardAction = wrapper.find('.room-card__actions a')
    // 解析其 href
    const detailHref = new URL(String(cardAction.attributes('href')), 'http://localhost')
    // 断言：详情链接保留页码，返回列表时能回到同一页
    expect(detailHref.searchParams.get('page')).toBe('2')
    // 断言：详情链接保留入住日
    expect(detailHref.searchParams.get('checkinDate')).toBe('2027-01-09')

    // 进入详情页（服务端返回 404，触发空态）
    await open(`/rooms/king?${filters}&page=2`)
    // 断言：展示「未找到该房型」
    expect(wrapper.text()).toContain('未找到该房型')

    // 定位空态里的返回链接
    const backLink = wrapper.find('.room-detail-view__empty a')
    // 解析 href
    const backHref = new URL(String(backLink.attributes('href')), 'http://localhost')
    // 断言：返回链接保留入住日
    expect(backHref.searchParams.get('checkinDate')).toBe('2027-01-09')
    // 断言：保留离店日
    expect(backHref.searchParams.get('checkoutDate')).toBe('2027-01-10')
    // 断言：保留人数
    expect(backHref.searchParams.get('guestCount')).toBe('2')
    // 断言：保留页码，用户不会丢失浏览位置
    expect(backHref.searchParams.get('page')).toBe('2')
    // 结束 try
  } finally {
    // 卸载应用
    wrapper.unmount()
    // 结束用例
  }
})

// 用例：URL 回到默认值时重置表单并清除旧校验错误
it('URL 回到默认值时重置表单并清除旧校验错误', async () => {
  // 设置环境变量
  stubPortalEnv()
  // 替换全局 fetch
  vi.stubGlobal(
    // 指定全局名
    'fetch',
    // 桩函数始终返回一页数据
    vi.fn(
      () =>
        // 一条房型
        Promise.resolve(Response.json({ items: [baseRoom], total: 1, page: 1, pageSize: 20 })),
      // 结束桩函数
    ),
    // 结束 stubGlobal
  )

  // 挂载门户并取出 router 与 open
  const { router, wrapper, open } = await mountPortal()
  // 酒店时区的今天
  const today = hotelToday()
  // 明天，作为默认离店日
  const tomorrow = addDays(today, 1)

  // 用 try/finally 保证卸载
  try {
    // 先进入默认筛选的列表页
    await open(`/rooms?checkinDate=${today}&checkoutDate=${tomorrow}&guestCount=2`)

    // 模拟用户把离店日改成入住日并提交；表单校验会拦下，父级查询值仍是默认日期
    // 取出表单项组件
    const form = wrapper.findComponent(ElForm)
    // 读取表单模型
    const model = form.props('model') as { checkinDate: string; checkoutDate: string }
    // 把离店日改成与入住日相同，制造非法区间
    model.checkoutDate = model.checkinDate
    // 提交表单，触发校验
    await wrapper.find('form').trigger('submit')
    // 等待校验执行
    await flushPromises()
    // 轮询等待错误提示出现
    await vi.waitFor(() => {
      // 断言：出现离店日校验错误
      expect(wrapper.find('.el-form-item__error').exists()).toBe(true)
      // 结束 waitFor
    })

    // 点击顶部「房型」清空查询串，解析结果与父级旧值相同，但表单仍应恢复默认日期
    // 导航到无查询串的 /rooms
    await router.push('/rooms')
    // 等待渲染
    await flushPromises()

    // 轮询等待错误提示消失
    await vi.waitFor(() => {
      // 断言：错误提示被清除，用户不会被已不成立的错误卡住
      expect(wrapper.find('.el-form-item__error').exists()).toBe(false)
      // 结束 waitFor
    })
    // 结束 try
  } finally {
    // 卸载应用
    wrapper.unmount()
    // 结束用例
  }
})

// 用例：翻页时保留未提交的表单草稿
it('翻页时保留未提交的表单草稿', async () => {
  // 设置环境变量
  stubPortalEnv()
  // 记录请求 URL
  const requests: URL[] = []
  // 替换全局 fetch
  vi.stubGlobal(
    // 指定全局名
    'fetch',
    // 桩函数
    vi.fn((input: string) => {
      // 解析 URL
      const url = new URL(input, 'http://localhost')
      // 记录请求
      requests.push(url)
      // 读取页码（缺省为 1）
      const page = Number(url.searchParams.get('page') ?? 1)
      // 按页码返回数据，total=45
      return Promise.resolve(Response.json({ items: [baseRoom], total: 45, page, pageSize: 20 }))
      // 结束桩函数
    }),
    // 结束 stubGlobal
  )

  // 挂载门户并取出 open
  const { wrapper, open } = await mountPortal()

  // 用 try/finally 保证卸载
  try {
    // 进入列表页
    await open('/rooms?checkinDate=2027-01-09&checkoutDate=2027-01-10&guestCount=2')

    // 用户把人数改成 1 但还没提交
    // 取出表单组件
    const form = wrapper.findComponent(ElForm)
    // 读取表单模型
    const model = form.props('model') as { guestCount: number }
    // 只改人数为 1，不提交
    model.guestCount = 1

    // 触发分页组件的页码更新事件（翻到第 2 页）
    wrapper.findComponent(ElPagination).vm.$emit('update:current-page', 2)
    // 等待翻页引发的请求与渲染
    await flushPromises()

    // 翻页只应改变页码，表单草稿保持 1 人
    // 断言：表单草稿仍是 1，说明翻页没有重置用户未提交的输入
    expect((form.props('model') as { guestCount: number }).guestCount).toBe(1)

    // 取最后一次列表请求
    const lastListRequest = requests
      // 只看房型列表接口
      .filter((url) => url.pathname === '/api/v1/public/room-types')
      // 取最后一次
      .at(-1)
    // 断言：请求页码为 2
    expect(lastListRequest?.searchParams.get('page')).toBe('2')
    // 断言：请求人数仍是已提交的 2（草稿未生效，符合「提交才查询」的语义）
    expect(lastListRequest?.searchParams.get('guestCount')).toBe('2')
    // 结束 try
  } finally {
    // 卸载应用
    wrapper.unmount()
    // 结束用例
  }
})

// 用例：首页导航提供员工登录入口
it('首页导航提供员工登录入口', async () => {
  // 设置环境变量
  stubPortalEnv()
  // 替换全局 fetch
  vi.stubGlobal(
    // 指定全局名
    'fetch',
    // 桩函数返回一页数据
    vi.fn(
      () =>
        // 一条房型
        Promise.resolve(Response.json({ items: [baseRoom], total: 1, page: 1, pageSize: 20 })),
      // 结束桩函数
    ),
    // 结束 stubGlobal
  )

  // 挂载门户
  const { wrapper } = await mountPortal()

  // 用 try/finally 保证卸载
  try {
    // 定位导航栏的登录入口
    const loginLink = wrapper.find('.portal-nav__login')
    // 断言：入口存在
    expect(loginLink.exists()).toBe(true)
    // 断言：是真实链接（可右键新开、可被读屏识别）
    expect(loginLink.element.tagName).toBe('A')
    // 断言：文案为「员工登录」，明确区分于客人入口
    expect(loginLink.text()).toBe('员工登录')
    // 断言：指向 /login，登录后按角色进入后台
    expect(loginLink.attributes('href')).toBe('/login')
    // 结束 try
  } finally {
    // 卸载应用
    wrapper.unmount()
    // 结束用例
  }
})

// 用例：首页查询表单提交后进入房型列表并携带日期与人数
it('首页查询表单提交后进入房型列表并携带日期与人数', async () => {
  // 设置环境变量
  stubPortalEnv()
  // 替换全局 fetch
  vi.stubGlobal(
    // 指定全局名
    'fetch',
    // 桩函数返回一页数据
    vi.fn(
      () =>
        // 一条房型
        Promise.resolve(Response.json({ items: [baseRoom], total: 1, page: 1, pageSize: 20 })),
      // 结束桩函数
    ),
    // 结束 stubGlobal
  )

  // 挂载门户并取出 router
  const { router, wrapper } = await mountPortal()

  // 用 try/finally 保证卸载
  try {
    // 取出首页查询表单
    const form = wrapper.findComponent(ElForm)
    // 读取表单模型
    const model = form.props('model') as {
      // 入住日
      checkinDate: string
      // 离店日
      checkoutDate: string
      // 人数
      guestCount: number
      // 结束类型
    }
    // 入住日设为 01-09
    model.checkinDate = '2027-01-09'
    // 离店日设为 01-11（两晚）
    model.checkoutDate = '2027-01-11'
    // 人数设为 3
    model.guestCount = 3
    // 等待模型变更同步到组件
    await form.vm.$nextTick()

    // 提交表单
    await wrapper.find('form').trigger('submit')
    // 等待导航与请求完成
    await flushPromises()
    // 轮询等待路由变为列表页
    await vi.waitFor(() => {
      // 断言：已进入房型列表页
      expect(router.currentRoute.value.name).toBe('portal-room-list')
      // 结束 waitFor
    })

    // 断言：地址栏携带用户填写的日期与人数
    expect(router.currentRoute.value.query).toMatchObject({
      // 入住日进入 query
      checkinDate: '2027-01-09',
      // 离店日进入 query
      checkoutDate: '2027-01-11',
      // 人数以字符串形式进入 query
      guestCount: '3',
      // 结束断言
    })
    // 结束 try
  } finally {
    // 卸载应用
    wrapper.unmount()
    // 结束用例
  }
})
