/**
 * 异步区域组件测试：加载、失败+重试、空态与内容分支。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'

import AsyncSection from './AsyncSection.vue'

const global = { plugins: [ElementPlus] }

describe('AsyncSection', () => {
  it('加载中显示「加载中…」', () => {
    const wrapper = mount(AsyncSection, { props: { loading: true }, global })
    expect(wrapper.text()).toContain('加载中…')
    expect(wrapper.find('[role="status"]').exists()).toBe(true)
  })

  it('失败时显示「请求失败」与重试按钮，点击触发回调', async () => {
    let retried = 0
    const wrapper = mount(AsyncSection, {
      props: { error: '网络不可用，请稍后重试', onRetry: () => (retried += 1) },
      global,
    })

    expect(wrapper.text()).toContain('请求失败')
    expect(wrapper.text()).toContain('网络不可用，请稍后重试')

    const button = wrapper.findAll('button').find((item) => item.text().includes('重试'))
    expect(button).toBeDefined()
    await button!.trigger('click')
    expect(retried).toBe(1)
  })

  it('回调用 props 名称 onRetry 传递', () => {
    const wrapper = mount(AsyncSection, {
      props: { error: '失败了' },
      global,
    })
    // 未提供 onRetry 时不显示重试按钮
    expect(wrapper.findAll('button')).toHaveLength(0)
  })

  it('空态显示自定义文案', () => {
    const wrapper = mount(AsyncSection, {
      props: { empty: true, emptyText: '还没有房型' },
      global,
    })
    expect(wrapper.text()).toContain('还没有房型')
  })

  it('正常时渲染插槽内容', () => {
    const wrapper = mount(AsyncSection, {
      props: {},
      slots: { default: '<p class="slot-content">列表内容</p>' },
      global,
    })
    expect(wrapper.find('.slot-content').exists()).toBe(true)
  })

  it('空态默认不渲染插画，保持向后兼容', () => {
    const wrapper = mount(AsyncSection, {
      props: { empty: true, emptyText: '暂无数据' },
      global,
    })
    expect(wrapper.find('svg').exists()).toBe(false)
  })

  it('开启 emptyIllustration 后空态显示装饰插画，且不额外新增标题', () => {
    const wrapper = mount(AsyncSection, {
      props: { empty: true, emptyText: '还没有房型', emptyIllustration: true },
      global,
    })

    const svg = wrapper.find('svg')
    expect(svg.exists()).toBe(true)
    // 插画只做装饰：对读屏隐藏，不参与标题层级
    expect(svg.attributes('aria-hidden')).toBe('true')
    expect(wrapper.findAll('h1, h2, h3')).toHaveLength(0)
    expect(wrapper.text()).toContain('还没有房型')
  })
})
