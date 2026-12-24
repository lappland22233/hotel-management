/*
 * 【测试目标详述】按房型横向条形图 HBarChart 的渲染契约：
 * 1) 空数据走空态「暂无数据」，不画空坐标轴；
 * 2) 可访问性：svg 带 role="img" 与 aria-label，每行有 <title>（房型 + 数值）；
 * 3) 按金额降序排序——报表要突出贡献最大的房型，顺序不稳定会让读者误判；
 * 4) 超过 8 条时只保留前 8 条，其余聚合为「其他」且求和（不是取平均），
 *    这样既控制可读性又不丢失总额信息；
 * 5) 刚好 8 条时不应出现多余的「其他」行。
 */
/**
 * 按房型横向条形图测试。
 * 关注：空态、降序排列、最多 8 条 + 「其他」聚合（求和而非平均）、
 * `role="img"`/`aria-label`/每行 `<title>`。
 */
// 引入 vitest 原语
import { describe, expect, it } from 'vitest'
// 引入 mount 挂载组件
import { mount } from '@vue/test-utils'

// 被测组件：横向条形图（按房型营收排名）
import HBarChart from './HBarChart.vue'

// 造数据行的小工具：结构为 { label, value }
const row = (label: string, value: number) => ({ label, value })
// 取出所有行标签文本，便于断言排序结果
const labelsOf = (wrapper: ReturnType<typeof mount>): string[] =>
  // 按 DOM 顺序取 .hbar-chart__label 的文本
  wrapper.findAll('.hbar-chart__label').map((item) => item.text())
// 取出所有行数值文本，与标签一一对应
const valuesOf = (wrapper: ReturnType<typeof mount>): string[] =>
  // 按 DOM 顺序取 .hbar-chart__value 的文本
  wrapper.findAll('.hbar-chart__value').map((item) => item.text())

// 分组：HBarChart 的排序、聚合与可访问性
describe('HBarChart', () => {
  // 用例：空数据渲染空态，不画空坐标轴
  it('空数据渲染空态，不画空坐标轴', () => {
    // 挂载组件，data 为空
    const wrapper = mount(HBarChart, {
      // 传入空数组与空态描述
      props: { data: [], ariaLabel: '按房型营收条形图：暂无数据' },
    })

    // 断言：没有 svg，避免出现一副「全是 0」的误导性坐标轴
    expect(wrapper.find('svg').exists()).toBe(false)
    // 断言：展示「暂无数据」文案
    expect(wrapper.text()).toContain('暂无数据')
  })

  // 用例：单条数据渲染一行，并带 role / aria-label 与 title
  it('单条数据渲染一行，并带 role/aria-label 与 <title>', () => {
    // 挂载组件，只有 1 个房型
    const wrapper = mount(HBarChart, {
      // 传入单个房型的营收
      props: {
        // 高级大床房营收 800000 分（¥8000）
        data: [row('高级大床房', 800000)],
        // aria-label 描述整体含义，含房型数与合计
        ariaLabel: '按房型营收条形图：1 个房型，合计 ¥8,000.00',
        // 结束 props
      },
      // 结束挂载
    })

    // 取 svg 根节点
    const svg = wrapper.find('svg')
    // 断言：role=img
    expect(svg.attributes('role')).toBe('img')
    // 断言：aria-label 与传入值一致
    expect(svg.attributes('aria-label')).toBe('按房型营收条形图：1 个房型，合计 ¥8,000.00')
    // 断言：条形数量为 1
    expect(wrapper.findAll('.hbar-chart__bar')).toHaveLength(1)
    // 断言：条形 title 为「房型：原始数值」，悬浮可见精确数字（未套格式化函数）
    expect(wrapper.find('.hbar-chart__bar title').text()).toBe('高级大床房：800,000')
  })

  // 用例：必须按金额降序排列，金额标签在右侧
  it('按金额降序排列，金额标签在右侧', () => {
    // 挂载组件，故意乱序传入三个房型
    const wrapper = mount(HBarChart, {
      // 构造乱序数据：100、300、200
      props: {
        // 标准双床房 100、豪华套房 300、高级大床房 200
        data: [row('标准双床房', 100), row('豪华套房', 300), row('高级大床房', 200)],
        // 整体描述
        ariaLabel: '按房型营收条形图：3 个房型',
        // 格式化函数给数值加 ¥ 前缀，便于断言右侧标签
        valueFormatter: (value: number) => `¥${value}`,
        // 结束 props
      },
      // 结束挂载
    })

    // 断言：标签顺序为 300 → 200 → 100，说明组件内部做了降序排序
    expect(labelsOf(wrapper)).toEqual(['豪华套房', '高级大床房', '标准双床房'])
    // 断言：右侧数值顺序与标签一一对应，且使用传入的格式化函数
    expect(valuesOf(wrapper)).toEqual(['¥300', '¥200', '¥100'])
  })

  // 用例：超过 8 条时保留前 8 条，其余聚合为「其他」并求和
  it('超过 8 条时保留前 8 条，其余聚合为「其他」并求和', () => {
    // 生成 11 条数据（超过 8 条阈值）
    const data = Array.from(
      { length: 11 },
      (_, index) =>
        // 数值递减，因此排序后顺序仍是房型1..房型11
        row(`房型${index + 1}`, 100 * (11 - index)),
      // 结束数据生成
    )
    // 挂载组件
    const wrapper = mount(HBarChart, {
      // 传入 11 条数据（合计 6600）
      props: { data, ariaLabel: '按房型营收条形图：11 个房型' },
    })

    // 取出全部行标签
    const labels = labelsOf(wrapper)
    // 断言：总共 9 行（8 条明细 + 1 条「其他」），控制图表高度
    expect(labels).toHaveLength(9)
    // 断言：前 8 行仍是数值最大的 8 个房型，顺序与排序结果一致
    expect(labels.slice(0, 8)).toEqual([
      // 房型1（1000）
      '房型1',
      // 房型2（900）
      '房型2',
      // 房型3（800）
      '房型3',
      // 房型4（700）
      '房型4',
      // 房型5（600）
      '房型5',
      // 房型6（500）
      '房型6',
      // 房型7（400）
      '房型7',
      // 房型8（300）
      '房型8',
      // 结束前 8 行断言
    ])
    // 断言：第 9 行为聚合行「其他」
    expect(labels[8]).toBe('其他')
    // 其余 3 条：300 + 200 + 100 = 600
    // 其余 3 条：300 + 200 + 100 = 600
    // 断言：聚合值为求和 600（不是平均值 200），保证总额不丢失
    expect(valuesOf(wrapper)[8]).toBe('600')
    // 断言：title 数量为 9+1，每行都有独立提示外加 SVG 级 title
    expect(wrapper.findAll('title')).toHaveLength(10)
  })

  // 用例：刚好 8 条时不应生成「其他」行
  it('刚好 8 条时不生成「其他」行', () => {
    // 生成 8 条数据，数值 1000、990…递减
    const data = Array.from({ length: 8 }, (_, index) => row(`房型${index + 1}`, 1000 - index * 10))
    // 挂载组件
    const wrapper = mount(HBarChart, {
      // 传入 8 条数据
      props: { data, ariaLabel: '按房型营收条形图：8 个房型' },
    })

    // 断言：只渲染 8 行，没有多出聚合行
    expect(labelsOf(wrapper)).toHaveLength(8)
    // 断言：完全没有「其他」行，避免出现一条值为空的冗余行
    expect(labelsOf(wrapper)).not.toContain('其他')
  })
})
