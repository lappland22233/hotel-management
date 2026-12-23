import { mount } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import ElementPlus from 'element-plus'
import { describe, expect, it, vi } from 'vitest'
import AppErrorBoundary from './AppErrorBoundary.vue'

describe('AppErrorBoundary', () => {
  it('捕获子树渲染异常并展示重试入口，重试后可恢复内容', async () => {
    let broken = true
    const MaybeBroken = defineComponent({
      render() {
        if (broken) throw new Error('render failed')
        return h('p', { class: 'recovered' }, '内容已恢复')
      },
    })
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {})
    const wrapper = mount(AppErrorBoundary, {
      global: { plugins: [ElementPlus] },
      slots: { default: () => h(MaybeBroken) },
    })
    await nextTick()

    expect(wrapper.text()).toContain('页面遇到问题')
    expect(wrapper.attributes('role')).toBe('alert')

    broken = false
    const retry = wrapper.findAll('button').find((button) => button.text().includes('重试'))
    await retry!.trigger('click')
    await nextTick()

    expect(wrapper.find('.recovered').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('页面遇到问题')
    warn.mockRestore()
  })
})
