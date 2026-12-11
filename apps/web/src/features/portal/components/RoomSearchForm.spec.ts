import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import RoomSearchForm from './RoomSearchForm.vue'

describe('RoomSearchForm', () => {
  it('重置后清除离店日校验错误', async () => {
    const wrapper = mount(RoomSearchForm, {
      props: {
        initialValues: {
          checkinDate: '2027-01-09',
          checkoutDate: '2027-01-09',
          guestCount: 2,
        },
        submitting: false,
      },
    })

    await wrapper.find('form').trigger('submit')
    await flushPromises()

    // Element Plus 的错误文案有约 100ms 的防抖，等待其出现
    await vi.waitFor(() => {
      expect(wrapper.find('.el-form-item__error').exists()).toBe(true)
    })

    const resetButton = wrapper.findAll('button').find((button) => button.text() === '重置')
    expect(resetButton).toBeDefined()
    await resetButton?.trigger('click')
    await flushPromises()

    await vi.waitFor(() => {
      expect(wrapper.find('.el-form-item__error').exists()).toBe(false)
    })
    expect(wrapper.emitted('search')).toBeTruthy()
  })
})
