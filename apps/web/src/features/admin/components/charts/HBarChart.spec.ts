/**
 * 按房型横向条形图测试。
 * 关注：空态、降序排列、最多 8 条 + 「其他」聚合（求和而非平均）、
 * `role="img"`/`aria-label`/每行 `<title>`。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import HBarChart from './HBarChart.vue'

const row = (label: string, value: number) => ({ label, value })
const labelsOf = (wrapper: ReturnType<typeof mount>): string[] =>
  wrapper.findAll('.hbar-chart__label').map((item) => item.text())
const valuesOf = (wrapper: ReturnType<typeof mount>): string[] =>
  wrapper.findAll('.hbar-chart__value').map((item) => item.text())

describe('HBarChart', () => {
  it('空数据渲染空态，不画空坐标轴', () => {
    const wrapper = mount(HBarChart, {
      props: { data: [], ariaLabel: '按房型营收条形图：暂无数据' },
    })

    expect(wrapper.find('svg').exists()).toBe(false)
    expect(wrapper.text()).toContain('暂无数据')
  })

  it('单条数据渲染一行，并带 role/aria-label 与 <title>', () => {
    const wrapper = mount(HBarChart, {
      props: {
        data: [row('高级大床房', 800000)],
        ariaLabel: '按房型营收条形图：1 个房型，合计 ¥8,000.00',
      },
    })

    const svg = wrapper.find('svg')
    expect(svg.attributes('role')).toBe('img')
    expect(svg.attributes('aria-label')).toBe('按房型营收条形图：1 个房型，合计 ¥8,000.00')
    expect(wrapper.findAll('.hbar-chart__bar')).toHaveLength(1)
    expect(wrapper.find('.hbar-chart__bar title').text()).toBe('高级大床房：800,000')
  })

  it('按金额降序排列，金额标签在右侧', () => {
    const wrapper = mount(HBarChart, {
      props: {
        data: [row('标准双床房', 100), row('豪华套房', 300), row('高级大床房', 200)],
        ariaLabel: '按房型营收条形图：3 个房型',
        valueFormatter: (value: number) => `¥${value}`,
      },
    })

    expect(labelsOf(wrapper)).toEqual(['豪华套房', '高级大床房', '标准双床房'])
    expect(valuesOf(wrapper)).toEqual(['¥300', '¥200', '¥100'])
  })

  it('超过 8 条时保留前 8 条，其余聚合为「其他」并求和', () => {
    const data = Array.from({ length: 11 }, (_, index) =>
      row(`房型${index + 1}`, 100 * (11 - index)),
    )
    const wrapper = mount(HBarChart, {
      props: { data, ariaLabel: '按房型营收条形图：11 个房型' },
    })

    const labels = labelsOf(wrapper)
    expect(labels).toHaveLength(9)
    expect(labels.slice(0, 8)).toEqual([
      '房型1',
      '房型2',
      '房型3',
      '房型4',
      '房型5',
      '房型6',
      '房型7',
      '房型8',
    ])
    expect(labels[8]).toBe('其他')
    // 其余 3 条：300 + 200 + 100 = 600
    expect(valuesOf(wrapper)[8]).toBe('600')
    expect(wrapper.findAll('title')).toHaveLength(10)
  })

  it('刚好 8 条时不生成「其他」行', () => {
    const data = Array.from({ length: 8 }, (_, index) => row(`房型${index + 1}`, 1000 - index * 10))
    const wrapper = mount(HBarChart, {
      props: { data, ariaLabel: '按房型营收条形图：8 个房型' },
    })

    expect(labelsOf(wrapper)).toHaveLength(8)
    expect(labelsOf(wrapper)).not.toContain('其他')
  })
})
