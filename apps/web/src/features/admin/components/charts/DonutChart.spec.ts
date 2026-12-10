/**
 * 环形图测试。
 * 关注：空数据/全零的空态、分段数量、`stroke-dasharray` 的占比计算、
 * 单段不写 dasharray（整圆）、中心文案、`role="img"`/`aria-label`/`<title>` 与 `select` 事件。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import DonutChart from './DonutChart.vue'

/** 与组件内部保持一致的周长（r = 68） */
const CIRCUMFERENCE = 2 * Math.PI * 68

describe('DonutChart', () => {
  it('空数据渲染空态，不画空环', () => {
    const wrapper = mount(DonutChart, {
      props: { segments: [], centerLabel: '本页房间', centerValue: '0' },
    })

    expect(wrapper.find('svg').exists()).toBe(false)
    expect(wrapper.text()).toContain('暂无数据')
  })

  it('全部为 0 时同样走空态', () => {
    const wrapper = mount(DonutChart, {
      props: {
        segments: [
          { label: '可用', value: 0, color: 'var(--color-status-available)' },
          { label: '维修中', value: 0, color: 'var(--color-status-maintenance)' },
        ],
      },
    })

    expect(wrapper.find('svg').exists()).toBe(false)
    expect(wrapper.text()).toContain('暂无数据')
  })

  it('单个分段渲染整圆，中心文案可见', () => {
    const wrapper = mount(DonutChart, {
      props: {
        segments: [{ label: '可用', value: 5, color: 'var(--color-status-available)' }],
        centerLabel: '本页房间',
        centerValue: '5',
        ariaLabel: '房态分布环形图：可用 5 间',
      },
    })

    const circles = wrapper.findAll('.donut-chart__segment')
    expect(circles).toHaveLength(1)
    // 单段不写 dasharray，避免部分浏览器把「周长 0」渲染成空环
    expect(circles[0]?.attributes('stroke-dasharray')).toBeUndefined()
    expect(wrapper.text()).toContain('本页房间')
    expect(wrapper.text()).toContain('5')
    expect(wrapper.find('svg').attributes('role')).toBe('img')
    expect(wrapper.find('svg').attributes('aria-label')).toBe('房态分布环形图：可用 5 间')
  })

  it('多分段按占比切分，虚线长度之和等于周长', () => {
    const wrapper = mount(DonutChart, {
      props: {
        segments: [
          { label: '可用', value: 1, color: 'red' },
          { label: '已预订', value: 2, color: 'blue' },
          { label: '入住中', value: 1, color: 'purple' },
        ],
        ariaLabel: '环形图：可用 1、已预订 2、入住中 1',
      },
    })

    const circles = wrapper.findAll('.donut-chart__segment')
    expect(circles).toHaveLength(3)

    const dashes = circles.map((circle) =>
      Number(circle.attributes('stroke-dasharray')?.split(' ')[0] ?? 0),
    )
    // 占比 1/4、2/4、1/4
    expect(dashes[0]).toBeCloseTo(CIRCUMFERENCE / 4, 3)
    expect(dashes[1]).toBeCloseTo(CIRCUMFERENCE / 2, 3)
    expect(dashes[2]).toBeCloseTo(CIRCUMFERENCE / 4, 3)
    expect(dashes.reduce((sum, value) => sum + value, 0)).toBeCloseTo(CIRCUMFERENCE, 3)

    // 每段都有 title，另有 SVG 级 title
    expect(wrapper.findAll('title')).toHaveLength(4)
    expect(circles[0]?.find('title').text()).toContain('可用')
  })

  it('未传 ariaLabel 时自动生成含各段数量的描述', () => {
    const wrapper = mount(DonutChart, {
      props: {
        segments: [
          { label: '可用', value: 3, color: 'red' },
          { label: '待清洁', value: 2, color: 'orange' },
        ],
      },
    })

    const label = wrapper.find('svg').attributes('aria-label') ?? ''
    expect(label).toContain('共 5')
    expect(label).toContain('可用 3')
    expect(label).toContain('待清洁 2')
    expect(wrapper.find('title').text()).toBe(label)
  })

  it('点击分段抛出 select，供热例联动', async () => {
    const wrapper = mount(DonutChart, {
      props: {
        segments: [
          { label: '可用', value: 1, color: 'red' },
          { label: '维修中', value: 1, color: 'gray' },
        ],
        ariaLabel: '环形图：可用 1、维修中 1',
      },
    })

    await wrapper.findAll('.donut-chart__segment')[1]?.trigger('click')
    expect(wrapper.emitted('select')).toEqual([['维修中']])
  })
})
