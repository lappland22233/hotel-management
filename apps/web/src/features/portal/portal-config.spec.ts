import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'

import App from '@/App.vue'

import { portalRoutes } from './routes'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('api 模式缺少门店 ID 时显示配置错误且不发起查询', async () => {
  vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'api')
  vi.stubEnv('VITE_HOTEL_ID', '')
  vi.stubEnv('VITE_HOTEL_TIME_ZONE', 'Asia/Shanghai')
  const fetchStub = vi.fn()
  vi.stubGlobal('fetch', fetchStub)

  const router = createRouter({ history: createMemoryHistory(), routes: portalRoutes })
  await router.push('/rooms')
  const wrapper = mount(App, { global: { plugins: [router] } })
  await flushPromises()

  try {
    expect(wrapper.text()).toContain('VITE_HOTEL_ID')
    expect(fetchStub).not.toHaveBeenCalled()
  } finally {
    wrapper.unmount()
  }
})
