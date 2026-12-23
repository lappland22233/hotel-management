/*
 * 【测试目标详述】门户房型搜索表单 RoomSearchForm 的「校验错误态」生命周期：
 * 1) 提交非法条件（离店日 == 入住日）后出现字段级错误；
 * 2) 点击「重置」按钮后错误提示必须消失，并抛出 search 事件让父级重新查询；
 * 3) 路由把表单值同步成合法值时（例如点击顶部「房型」回到默认查询），旧错误也必须清除，
 *    否则用户会被一个已经不成立的错误卡住，误以为表单仍非法。
 * 注意 Element Plus 的错误文案有约 100ms 防抖，故用 vi.waitFor 等待。
 */
// 引入 flushPromises 与 mount
import { flushPromises, mount } from '@vue/test-utils'
// 引入 vitest 原语与 vi（waitFor 轮询等待）
import { describe, expect, it, vi } from 'vitest'

// 被测组件：门户房型搜索表单
import RoomSearchForm from './RoomSearchForm.vue'

// 分组：RoomSearchForm 的错误态清除
describe('RoomSearchForm', () => {
  // 用例：重置后必须清除离店日校验错误
  it('重置后清除离店日校验错误', async () => {
    // 挂载组件，注入一组非法初始值
    const wrapper = mount(RoomSearchForm, {
      // props
      props: {
        // 初始值：离店日与入住日相同，属于非法区间
        initialValues: {
          // 入住日
          checkinDate: '2027-01-09',
          // 离店日（与入住日相同，0 晚）
          checkoutDate: '2027-01-09',
          // 入住人数
          guestCount: 2,
          // 结束 initialValues
        },
        // submitting=false 表示当前不在提交中，按钮可用
        submitting: false,
        // 结束 props
      },
      // 结束挂载
    })

    // 直接提交表单，触发校验
    await wrapper.find('form').trigger('submit')
    // 等待校验与状态更新
    await flushPromises()

    // Element Plus 的错误文案有约 100ms 的防抖，等待其出现
    // 轮询等待错误提示出现
    await vi.waitFor(() => {
      // 断言：已经出现字段级错误提示
      expect(wrapper.find('.el-form-item__error').exists()).toBe(true)
      // 结束 waitFor
    })

    // 按文案精确定位「重置」按钮
    const resetButton = wrapper.findAll('button').find((button) => button.text() === '重置')
    // 断言：按钮存在
    expect(resetButton).toBeDefined()
    // 点击重置
    await resetButton?.trigger('click')
    // 等待重置带来的状态更新
    await flushPromises()

    // 轮询等待错误提示消失
    await vi.waitFor(() => {
      // 断言：错误提示已消失，重置必须把校验态一并清空
      expect(wrapper.find('.el-form-item__error').exists()).toBe(false)
      // 结束 waitFor
    })
    // 断言：重置同时抛出 search 事件，父级据此重新查询默认条件
    expect(wrapper.emitted('search')).toBeTruthy()
    // 结束用例
  })

  // 用例：路由同步表单值时清除旧校验错误
  it('路由同步表单值时清除旧校验错误', async () => {
    // 挂载组件，同样先制造非法区间
    const wrapper = mount(RoomSearchForm, {
      // props
      props: {
        // 初始值：离店日与入住日相同
        initialValues: {
          // 入住日
          checkinDate: '2027-01-09',
          // 离店日（非法）
          checkoutDate: '2027-01-09',
          // 入住人数
          guestCount: 2,
          // 结束 initialValues
        },
        // submitting=false
        submitting: false,
        // 结束 props
      },
      // 结束挂载
    })

    // 提交，触发校验错误
    await wrapper.find('form').trigger('submit')
    // 等待状态更新
    await flushPromises()
    // 轮询等待错误提示出现
    await vi.waitFor(() => {
      // 断言：错误提示确实出现了
      expect(wrapper.find('.el-form-item__error').exists()).toBe(true)
      // 结束 waitFor
    })

    // 路由把表单恢复成有效日期，例如点击顶部「房型」回到默认查询
    // 通过修改 props 模拟路由同步，离店日改为有效值
    await wrapper.setProps({
      // 新的初始值
      initialValues: {
        // 入住日保持
        checkinDate: '2027-01-09',
        // 离店日改为次日，区间合法
        checkoutDate: '2027-01-10',
        // 入住人数
        guestCount: 2,
        // 结束 initialValues
      },
      // 结束 setProps
    })
    // 等待 props 变更引发的重渲染
    await flushPromises()

    // 轮询等待错误提示消失
    await vi.waitFor(() => {
      // 断言：旧校验错误被清除，用户不再被已不成立的错误卡住
      expect(wrapper.find('.el-form-item__error').exists()).toBe(false)
      // 结束 waitFor
    })
    // 结束用例
  })
})
