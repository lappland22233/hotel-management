/*
 * 【测试目标详述】门户配置校验（portal/hotel-profile.ts）在 App 挂载层面的表现：
 * api 模式下 VITE_HOTEL_ID 是必填项，缺失时页面必须直接展示配置错误（提示变量名便于运维自查），
 * 且绝不能拿空门店 ID 去发查询请求（会产生无意义 4xx 与误导性空列表）。
 * 断言 App 的真实渲染结果，因此用真实 router + 门户路由挂载整个应用。
 */
// 引入 flushPromises 与 mount
import { flushPromises, mount } from '@vue/test-utils'
// 引入 vitest 原语与 vi（stubEnv 覆盖 VITE_* 环境变量）
import { afterEach, expect, it, vi } from 'vitest'
// 引入内存历史与 createRouter，用于在测试里构造真实路由
import { createMemoryHistory, createRouter } from 'vue-router'

// 导入应用根组件，验证配置错误在真实挂载流程中的表现
import App from '@/App.vue'

// 导入门户路由表，使 /rooms 能解析到门户页面
import { portalRoutes } from './routes'

// 每个用例后还原环境变量与全局打桩，避免配置泄漏
afterEach(() => {
  // 还原所有 vi.stubEnv
  vi.unstubAllEnvs()
  // 还原所有 vi.stubGlobal
  vi.unstubAllGlobals()
})

// 用例：api 模式缺少门店 ID 时显示配置错误且不发起查询
it('api 模式缺少门店 ID 时显示配置错误且不发起查询', async () => {
  // 把门户数据源切到 api 模式（真实后端）
  vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'api')
  // 故意把门店 ID 置空，制造配置缺失
  vi.stubEnv('VITE_HOTEL_ID', '')
  // 时区给合法值，确保报错只来自门店 ID 缺失
  vi.stubEnv('VITE_HOTEL_TIME_ZONE', 'Asia/Shanghai')
  // 桩函数不设实现，只用于断言「一次请求都没发」
  const fetchStub = vi.fn()
  // 替换全局 fetch
  vi.stubGlobal('fetch', fetchStub)

  // 创建真实的内存路由，路由表用门户自己的 portalRoutes
  const router = createRouter({ history: createMemoryHistory(), routes: portalRoutes })
  // 导航到房型列表页，触发门户页面的挂载与查询逻辑
  await router.push('/rooms')
  // 挂载整个 App（含 router 插件），走真实的路由渲染链路
  const wrapper = mount(App, { global: { plugins: [router] } })
  // 等待挂载期异步逻辑完成
  await flushPromises()

  // 用 try/finally 保证断言失败时也会卸载
  try {
    // 断言：页面提示缺少 VITE_HOTEL_ID，运维可直接据此改配置
    expect(wrapper.text()).toContain('VITE_HOTEL_ID')
    // 断言：没有任何网络请求，配置缺失时不应发无意义查询
    expect(fetchStub).not.toHaveBeenCalled()
    // 断言结束
  } finally {
    // 卸载应用，清理副作用
    wrapper.unmount()
    // 结束用例
  }
})
