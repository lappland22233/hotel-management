import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import StatusBadge from './StatusBadge.vue'

describe('StatusBadge', () => {
  it('同时渲染文案与 tone，不以颜色单独传达状态', () => {
    const wrapper = mount(StatusBadge, { props: { label: '入住中', tone: 'active' } })

    expect(wrapper.text()).toContain('入住中')
    expect(wrapper.attributes('data-tone')).toBe('active')
    expect(wrapper.find('.status-badge__dot').exists()).toBe(true)
  })
})
