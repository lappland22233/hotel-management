/*
 * 【测试目标详述】按日营收柱状图 BarChart（纯 SVG 自绘，不依赖图表库）的渲染契约：
 * 1) 空数据走空态文案「暂无数据」，绝不画一副空坐标轴（否则用户会误以为数据为 0）；
 * 2) 可访问性：有数据时 svg 带 role="img" 与 aria-label，每根柱子有 <title>（日期 + 金额）；
 * 3) 柱子数量与数据等量，Y 轴固定 5 条参考线（含 0 基线）；
 * 4) X 轴标签稀疏化：最多 8 个，超过 60 天则完全隐藏刻度标签，避免密集成片；
 * 5) valueFormatter 同时作用于 Y 轴刻度与柱子提示文案，保证口径统一。
 */
/**
 * 按日金额柱状图测试。
 * 关注：空态而非空坐标轴、柱子数量、`role="img"`/`aria-label`/`<title>`、Y 轴 5 条参考线、
 * X 轴最多 8 个稀疏标签、超过 60 天不画 X 轴刻度。
 */
// 引入 vitest 原语
import { describe, expect, it } from 'vitest'
// 引入 mount 挂载组件
import { mount } from '@vue/test-utils'

// 被测组件：按日金额柱状图
import BarChart from './BarChart.vue'

// 造数据点的小工具：柱状图的数据项结构为 { label, value }
const point = (label: string, value: number) => ({ label, value })

// 分组：BarChart 的渲染与可访问性
describe('BarChart', () => {
  // 用例：空数据渲染空态，不画空坐标轴
  it('空数据渲染空态，不画空坐标轴', () => {
    // 挂载组件，data 为空数组
    const wrapper = mount(BarChart, {
      // 显式给出空态时的 ariaLabel，验证 props 不会导致异常
      props: { data: [], ariaLabel: '按日营收柱状图：暂无数据' },
    })

    // 断言：没有 svg，说明空数据时不会绘制图表骨架
    expect(wrapper.find('svg').exists()).toBe(false)
    // 断言：展示「暂无数据」文案，告知用户是没数据而不是加载失败
    expect(wrapper.text()).toContain('暂无数据')
    // 断言：根元素没有 role 属性，避免读屏把空态当图表朗读
    expect(wrapper.attributes('role')).toBeUndefined()
  })

  // 用例：单点数据也要满足可访问性与悬浮提示要求
  it('单点也带 role/aria-label 与柱子 <title>（含日期与金额）', () => {
    // 挂载组件，只有 1 个数据点
    const wrapper = mount(BarChart, {
      // 传入单个数据点
      props: {
        // 日期 2027-01-01，金额 68000 分（¥680）
        data: [point('2027-01-01', 68000)],
        // aria-label 描述图表整体含义，含天数与合计
        ariaLabel: '按日营收柱状图：1 天，合计 ¥680.00',
        // valueFormatter 把「分」格式化成「元」用于展示
        valueFormatter: (value: number) => `¥${(value / 100).toFixed(2)}`,
        // 结束 props
      },
      // 结束挂载
    })

    // 取 svg 根节点
    const svg = wrapper.find('svg')
    // 断言：role=img，读屏会把它当一张图整体播报
    expect(svg.attributes('role')).toBe('img')
    // 断言：aria-label 与传入值一致，保证调用方能控制朗读文案
    expect(svg.attributes('aria-label')).toBe('按日营收柱状图：1 天，合计 ¥680.00')

    // 取出所有柱子元素
    const bars = wrapper.findAll('.bar-chart__bar')
    // 断言：柱子数量等于数据点数
    expect(bars).toHaveLength(1)
    // 断言：柱子内的 title 为「日期：金额」，鼠标悬浮与读屏都能看到精确值
    expect(bars[0]?.find('title').text()).toBe('2027-01-01：¥680.00')
  })

  // 用例：多点渲染与数据等量的柱子，并保持 5 条 Y 轴参考线
  it('多点渲染与数据等量的柱子，并保持 5 条 Y 轴参考线', () => {
    // 生成 12 天的连续数据
    const data = Array.from(
      { length: 12 },
      (_, index) =>
        // 日期按 01..12 补齐两位，金额逐日递增 10000 分
        point(`2027-01-${String(index + 1).padStart(2, '0')}`, (index + 1) * 10000),
      // 结束数据生成
    )
    // 挂载组件
    const wrapper = mount(BarChart, {
      // 传入 12 个数据点与整体描述
      props: { data, ariaLabel: '按日营收柱状图：12 天' },
      // 结束挂载
    })

    // 断言：柱子数量为 12，与数据量一致（不多不少）
    expect(wrapper.findAll('.bar-chart__bar')).toHaveLength(12)
    // 含 0 基线在内的 5 条参考线
    // 含 0 基线在内的 5 条参考线
    // 断言：参考线恒为 5 条，保证刻度密度稳定、不随数据量变化
    expect(wrapper.findAll('.bar-chart__gridline')).toHaveLength(5)
    // 每根柱子都有独立的 title，另有 SVG 级 title
    // 每根柱子都有独立的 title，另有 SVG 级 title
    // 断言：title 总数为 12+1，说明每根柱子都可被精确朗读
    expect(wrapper.findAll('title')).toHaveLength(13)
  })

  // 用例：X 轴标签最多 8 个，避免密集成片
  it('X 轴标签最多 8 个，避免密集成片', () => {
    // 生成 60 天的数据
    const data = Array.from(
      { length: 60 },
      (_, index) =>
        // 日期在 1..28 之间循环，仅用于构造足够多的点
        point(`2027-03-${String((index % 28) + 1).padStart(2, '0')}`, 1000),
      // 结束数据生成
    )
    // 挂载组件
    const wrapper = mount(BarChart, {
      // 传入 60 个数据点
      props: { data, ariaLabel: '按日营收柱状图：60 天' },
      // 结束挂载
    })

    // 取出全部 X 轴刻度标签
    const labels = wrapper.findAll('.bar-chart__xlabel')
    // 断言：至少渲染 1 个标签，不能因为稀疏化把刻度全丢掉
    expect(labels.length).toBeGreaterThan(0)
    // 断言：最多 8 个标签，超过则不再堆叠，保证可读性
    expect(labels.length).toBeLessThanOrEqual(8)
  })

  // 用例：超过 60 天时只保留参考线，不画 X 轴刻度标签
  it('超过 60 天时只保留参考线，不画 X 轴刻度标签', () => {
    // 生成 61 天的数据（刚好越过阈值）
    const data = Array.from(
      { length: 61 },
      (_, index) =>
        // 日期循环生成，重点是数量而非真实日期
        point(`2027-05-${String((index % 28) + 1).padStart(2, '0')}`, 1000),
      // 结束数据生成
    )
    // 挂载组件
    const wrapper = mount(BarChart, {
      // 传入 61 个数据点
      props: { data, ariaLabel: '按日营收柱状图：61 天' },
      // 结束挂载
    })

    // 断言：X 轴标签为 0 个，极端密度下直接隐藏标签而不是挤在一起
    expect(wrapper.findAll('.bar-chart__xlabel')).toHaveLength(0)
    // 断言：Y 轴参考线仍为 5 条，网格骨架保留
    expect(wrapper.findAll('.bar-chart__gridline')).toHaveLength(5)
    // 断言：柱子数量仍为 61，隐藏的只是标签，数据没有被丢弃
    expect(wrapper.findAll('.bar-chart__bar')).toHaveLength(61)
  })

  // 用例：valueFormatter 必须同时用于 Y 轴刻度与柱子提示，避免两处口径不一致
  it('valueFormatter 同时用于 Y 轴刻度与柱子提示', () => {
    // 挂载组件
    const wrapper = mount(BarChart, {
      // 只给一个 10000 分的数据点
      props: {
        // 金额 10000 分
        data: [point('2027-01-01', 10000)],
        // 整体描述
        ariaLabel: '按日营收柱状图：1 天',
        // 格式化函数把分值直接拼成「N分」，便于断言文本
        valueFormatter: (value: number) => `${value}分`,
        // 结束 props
      },
      // 结束挂载
    })

    // 取出所有 Y 轴刻度文本
    const ticks = wrapper.findAll('.bar-chart__tick').map((item) => item.text())
    // 断言：刻度恒为 5 个
    expect(ticks).toHaveLength(5)
    // 断言：最低刻度为 0，且经过同一个格式化函数
    expect(ticks[0]).toBe('0分')
    // 断言：最高刻度等于数据值（单点数据时上界即该值），说明坐标轴按数据自适应
    expect(ticks[ticks.length - 1]).toBe('10000分')
    // 断言：柱子 title 也使用同一个格式化函数，两处口径一致
    expect(wrapper.find('.bar-chart__bar title').text()).toBe('2027-01-01：10000分')
  })
})
