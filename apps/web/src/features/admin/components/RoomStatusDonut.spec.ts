/**
 * 房态分布卡片测试。
 * 关注：五个状态一个不落、数量映射正确、标题与读屏文案标注「本页」、
 * 点击图例把状态抛给父组件（父组件负责改筛选并重新查询）、选中态可访问。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import RoomStatusDonut from './RoomStatusDonut.vue'
import type { RoomStatus } from '../api/types'

const counts: Record<RoomStatus, number> = {
  available: 12,
  reserved: 3,
  occupied: 6,
  needs_cleaning: 2,
  maintenance: 1,
}

describe('RoomStatusDonut', () => {
  it('图例覆盖五个房态，顺序与数量映射正确', () => {
    const wrapper = mount(RoomStatusDonut, { props: { counts } })

    const items = wrapper.findAll('.room-status-donut__legend-item')
    expect(items).toHaveLength(5)
    // 展示顺序：维修中、入住中、已预订、待清洁、可用（与看板优先级一致）
    expect(items.map((item) => item.attributes('data-status'))).toEqual([
      'maintenance',
      'occupied',
      'reserved',
      'needs_cleaning',
      'available',
    ])
    expect(items.map((item) => item.find('.room-status-donut__label').text())).toEqual([
      '维修中',
      '入住中',
      '已预订',
      '待清洁',
      '可用',
    ])
    expect(items.map((item) => item.find('.room-status-donut__count').text())).toEqual([
      '1',
      '6',
      '3',
      '2',
      '12',
    ])
  })

  it('环形图分段数与房态数一致，并在中心与读屏文案标注「本页」', () => {
    const wrapper = mount(RoomStatusDonut, { props: { counts } })

    expect(wrapper.findAll('.donut-chart__segment')).toHaveLength(5)
    expect(wrapper.text()).toContain('本页 24 间')
    const ariaLabel = wrapper.find('svg').attributes('aria-label') ?? ''
    expect(ariaLabel).toContain('本页 24 间')
    expect(ariaLabel).toContain('可用 12 间')
    expect(ariaLabel).toContain('维修中 1 间')
  })

  it('点击图例抛出对应房态，当前筛选通过 aria-pressed 暴露', async () => {
    const wrapper = mount(RoomStatusDonut, {
      props: { counts, active: 'needs_cleaning' },
    })

    const active = wrapper.find('[data-status="needs_cleaning"]')
    expect(active.attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('[data-status="available"]').attributes('aria-pressed')).toBe('false')

    await wrapper.find('[data-status="available"]').trigger('click')
    expect(wrapper.emitted('select')).toEqual([['available']])
  })

  it('全零时环形图走空态，但图例仍展示五态', () => {
    const wrapper = mount(RoomStatusDonut, {
      props: {
        counts: {
          available: 0,
          reserved: 0,
          occupied: 0,
          needs_cleaning: 0,
          maintenance: 0,
        },
      },
    })

    expect(wrapper.find('svg').exists()).toBe(false)
    expect(wrapper.findAll('.room-status-donut__legend-item')).toHaveLength(5)
  })
})
