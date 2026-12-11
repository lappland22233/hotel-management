/**
 * 按日金额柱状图测试。
 * 关注：空态而非空坐标轴、柱子数量、`role="img"`/`aria-label`/`<title>`、Y 轴 5 条参考线、
 * X 轴最多 8 个稀疏标签、超过 60 天不画 X 轴刻度。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import BarChart from './BarChart.vue'

const point = (label: string, value: number) => ({ label, value })

describe('BarChart', () => {
  it('空数据渲染空态，不画空坐标轴', () => {
    const wrapper = mount(BarChart, {
      props: { data: [], ariaLabel: '按日营收柱状图：暂无数据' },
    })

    expect(wrapper.find('svg').exists()).toBe(false)
    expect(wrapper.text()).toContain('暂无数据')
    expect(wrapper.attributes('role')).toBeUndefined()
  })

  it('单点也带 role/aria-label 与柱子 <title>（含日期与金额）', () => {
    const wrapper = mount(BarChart, {
      props: {
        data: [point('2027-01-01', 68000)],
        ariaLabel: '按日营收柱状图：1 天，合计 ¥680.00',
        valueFormatter: (value: number) => `¥${(value / 100).toFixed(2)}`,
      },
    })

    const svg = wrapper.find('svg')
    expect(svg.attributes('role')).toBe('img')
    expect(svg.attributes('aria-label')).toBe('按日营收柱状图：1 天，合计 ¥680.00')

    const bars = wrapper.findAll('.bar-chart__bar')
    expect(bars).toHaveLength(1)
    expect(bars[0]?.find('title').text()).toBe('2027-01-01：¥680.00')
  })

  it('多点渲染与数据等量的柱子，并保持 5 条 Y 轴参考线', () => {
    const data = Array.from({ length: 12 }, (_, index) =>
      point(`2027-01-${String(index + 1).padStart(2, '0')}`, (index + 1) * 10000),
    )
    const wrapper = mount(BarChart, {
      props: { data, ariaLabel: '按日营收柱状图：12 天' },
    })

    expect(wrapper.findAll('.bar-chart__bar')).toHaveLength(12)
    // 含 0 基线在内的 5 条参考线
    expect(wrapper.findAll('.bar-chart__gridline')).toHaveLength(5)
    // 每根柱子都有独立的 title，另有 SVG 级 title
    expect(wrapper.findAll('title')).toHaveLength(13)
  })

  it('X 轴标签最多 8 个，避免密集成片', () => {
    const data = Array.from({ length: 60 }, (_, index) =>
      point(`2027-03-${String((index % 28) + 1).padStart(2, '0')}`, 1000),
    )
    const wrapper = mount(BarChart, {
      props: { data, ariaLabel: '按日营收柱状图：60 天' },
    })

    const labels = wrapper.findAll('.bar-chart__xlabel')
    expect(labels.length).toBeGreaterThan(0)
    expect(labels.length).toBeLessThanOrEqual(8)
  })

  it('超过 60 天时只保留参考线，不画 X 轴刻度标签', () => {
    const data = Array.from({ length: 61 }, (_, index) =>
      point(`2027-05-${String((index % 28) + 1).padStart(2, '0')}`, 1000),
    )
    const wrapper = mount(BarChart, {
      props: { data, ariaLabel: '按日营收柱状图：61 天' },
    })

    expect(wrapper.findAll('.bar-chart__xlabel')).toHaveLength(0)
    expect(wrapper.findAll('.bar-chart__gridline')).toHaveLength(5)
    expect(wrapper.findAll('.bar-chart__bar')).toHaveLength(61)
  })

  it('valueFormatter 同时用于 Y 轴刻度与柱子提示', () => {
    const wrapper = mount(BarChart, {
      props: {
        data: [point('2027-01-01', 10000)],
        ariaLabel: '按日营收柱状图：1 天',
        valueFormatter: (value: number) => `${value}分`,
      },
    })

    const ticks = wrapper.findAll('.bar-chart__tick').map((item) => item.text())
    expect(ticks).toHaveLength(5)
    expect(ticks[0]).toBe('0分')
    expect(ticks[ticks.length - 1]).toBe('10000分')
    expect(wrapper.find('.bar-chart__bar title').text()).toBe('2027-01-01：10000分')
  })
})
