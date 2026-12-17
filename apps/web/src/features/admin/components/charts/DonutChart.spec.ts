/*
 * 【测试目标详述】环形图 DonutChart（SVG stroke-dasharray 自绘）的渲染契约：
 * 1) 空数组或全部为 0 都走空态，不画一个没有意义的空环；
 * 2) 单段时写整圆（不设 stroke-dasharray），规避部分浏览器把「周长 0」渲染成空环的问题；
 * 3) 多段时按占比切分，各段虚线长度之和等于周长，保证环形无缺口无重叠；
 * 4) 中心展示 label + value；svg 带 role="img" 与 aria-label，每段有 <title>；
 * 5) 未显式传 ariaLabel 时自动生成包含总数与各段数量的描述；
 * 6) 点击分段抛出 select 事件，供上层做联动筛选。
 */
/**
 * 环形图测试。
 * 关注：空数据/全零的空态、分段数量、`stroke-dasharray` 的占比计算、
 * 单段不写 dasharray（整圆）、中心文案、`role="img"`/`aria-label`/`<title>` 与 `select` 事件。
 */
// 引入 vitest 原语
import { describe, expect, it } from 'vitest'
// 引入 mount 挂载组件
import { mount } from '@vue/test-utils'

// 被测组件：环形图（房态分布、占比类报表使用）
import DonutChart from './DonutChart.vue'

// 与组件内部保持一致的周长（r = 68）
/** 与组件内部保持一致的周长（r = 68） */
// 圆周长公式 2πr，用于把占比折算成虚线长度
const CIRCUMFERENCE = 2 * Math.PI * 68

// 分组：DonutChart 的空态、分段计算与交互
describe('DonutChart', () => {
  // 用例：空数据渲染空态，不画空环
  it('空数据渲染空态，不画空环', () => {
    // 挂载组件，segments 为空
    const wrapper = mount(DonutChart, {
      // 中心文案给出默认值，模拟真实的「本页房间 / 0」
      props: { segments: [], centerLabel: '本页房间', centerValue: '0' },
    })

    // 断言：没有 svg，说明空数据时不绘制环
    expect(wrapper.find('svg').exists()).toBe(false)
    // 断言：展示「暂无数据」提示
    expect(wrapper.text()).toContain('暂无数据')
  })

  // 用例：所有分段数值都为 0 时同样走空态（有数据但无意义）
  it('全部为 0 时同样走空态', () => {
    // 挂载组件，两个分段值都是 0
    const wrapper = mount(DonutChart, {
      // 构造两个 0 值分段
      props: {
        // 可用 0 间
        segments: [
          // 使用设计令牌变量作为颜色，验证颜色透传不影响渲染
          { label: '可用', value: 0, color: 'var(--color-status-available)' },
          // 维修中 0 间
          { label: '维修中', value: 0, color: 'var(--color-status-maintenance)' },
        // 结束分段数组
        ],
      // 结束 props
      },
    // 结束挂载
    })

    // 断言：不绘制 svg，因为各段占比无意义（总和为 0 会除零）
    expect(wrapper.find('svg').exists()).toBe(false)
    // 断言：展示「暂无数据」
    expect(wrapper.text()).toContain('暂无数据')
  })

  // 用例：单个分段渲染整圆，中心文案可见，且带可访问性描述
  it('单个分段渲染整圆，中心文案可见', () => {
    // 挂载组件，只有一个分段
    const wrapper = mount(DonutChart, {
      // 构造单段数据
      props: {
        // 可用 5 间
        segments: [{ label: '可用', value: 5, color: 'var(--color-status-available)' }],
        // 中心标签：本页房间
        centerLabel: '本页房间',
        // 中心数值：5
        centerValue: '5',
        // aria-label 描述整体含义
        ariaLabel: '房态分布环形图：可用 5 间',
      // 结束分段
      },
    // 结束 props
    })
// 结束挂载

    // 取出所有分段圆环
    const circles = wrapper.findAll('.donut-chart__segment')
    // 断言：只有 1 段
    expect(circles).toHaveLength(1)
    // 单段不写 dasharray，避免部分浏览器把「周长 0」渲染成空环
    // 单段不写 dasharray，避免部分浏览器把「周长 0」渲染成空环
    // 断言：stroke-dasharray 未设置，说明单段走整圆分支
    expect(circles[0]?.attributes('stroke-dasharray')).toBeUndefined()
    // 断言：中心标签渲染
    expect(wrapper.text()).toContain('本页房间')
    // 断言：中心数值渲染
    expect(wrapper.text()).toContain('5')
    // 断言：svg 的 role=img，读屏当作一张图播报
    expect(wrapper.find('svg').attributes('role')).toBe('img')
    // 断言：aria-label 与传入值一致
    expect(wrapper.find('svg').attributes('aria-label')).toBe('房态分布环形图：可用 5 间')
  })

  // 用例：多分段按占比切分，各段虚线长度之和等于周长
  it('多分段按占比切分，虚线长度之和等于周长', () => {
    // 挂载组件，三个分段
    const wrapper = mount(DonutChart, {
      // 构造三段数据：占比分别为 1/4、2/4、1/4
      props: {
        // 可用 1 间
        segments: [
          // 已预订 2 间
          { label: '可用', value: 1, color: 'red' },
          // 入住中 1 间
          { label: '已预订', value: 2, color: 'blue' },
          // 结束分段数组
          { label: '入住中', value: 1, color: 'purple' },
        // 结束 props
        ],
        // aria-label 手工描述各段数量
        ariaLabel: '环形图：可用 1、已预订 2、入住中 1',
      // 结束 props
      },
    // 结束挂载
    })

    // 取出所有分段圆环
    const circles = wrapper.findAll('.donut-chart__segment')
    // 断言：分段数量等于数据段数
    expect(circles).toHaveLength(3)

    // 把每段的 stroke-dasharray 第一个数字（虚线长度）解析出来
    const dashes = circles.map((circle) =>
      // dasharray 形如「长度 间隔」，只取第一段长度
      Number(circle.attributes('stroke-dasharray')?.split(' ')[0] ?? 0),
    // 结束解析
    )
    // 占比 1/4、2/4、1/4
    // 占比 1/4、2/4、1/4
    // 断言：第 1 段长度约等于周长的 1/4（保留 3 位小数，容忍浮点误差）
    expect(dashes[0]).toBeCloseTo(CIRCUMFERENCE / 4, 3)
    // 断言：第 2 段约为周长的一半
    expect(dashes[1]).toBeCloseTo(CIRCUMFERENCE / 2, 3)
    // 断言：第 3 段约为周长的 1/4
    expect(dashes[2]).toBeCloseTo(CIRCUMFERENCE / 4, 3)
    // 断言：三段之和约等于周长，保证环上没有视觉缺口或重叠
    expect(dashes.reduce((sum, value) => sum + value, 0)).toBeCloseTo(CIRCUMFERENCE, 3)

    // 每段都有 title，另有 SVG 级 title
    // 每段都有 title，另有 SVG 级 title
    // 断言：title 数量为 3+1，每段都可被悬浮/读屏查看
    expect(wrapper.findAll('title')).toHaveLength(4)
    // 断言：第 1 段的 title 含「可用」，说明分段与含义绑定
    expect(circles[0]?.find('title').text()).toContain('可用')
  })

  // 用例：未传 ariaLabel 时自动生成含总数的描述，避免读屏用户听到空标签
  it('未传 ariaLabel 时自动生成含各段数量的描述', () => {
    // 挂载组件，不传 ariaLabel
    const wrapper = mount(DonutChart, {
      // 构造两段数据
      props: {
        // 可用 3 间
        segments: [
          // 待清洁 2 间
          { label: '可用', value: 3, color: 'red' },
          // 结束分段数组
          { label: '待清洁', value: 2, color: 'orange' },
        // 结束 props
        ],
      // 结束挂载
      },
    })

    // 读取自动生成的 aria-label
    const label = wrapper.find('svg').attributes('aria-label') ?? ''
    // 断言：包含总数「共 5」，说明组件会求和
    expect(label).toContain('共 5')
    // 断言：包含「可用 3」
    expect(label).toContain('可用 3')
    // 断言：包含「待清洁 2」
    expect(label).toContain('待清洁 2')
    // 断言：svg 级 title 与 aria-label 完全一致，视觉悬浮与读屏文案不会出现两套口径
    expect(wrapper.find('title').text()).toBe(label)
  })

  // 用例：点击分段抛出 select 事件，供上层联动筛选
  it('点击分段抛出 select，供热例联动', async () => {
    // 挂载组件，两个分段
    const wrapper = mount(DonutChart, {
      // 构造两段数据
      props: {
        // 可用 1 间
        segments: [
          // 维修中 1 间
          { label: '可用', value: 1, color: 'red' },
          // 结束分段数组
          { label: '维修中', value: 1, color: 'gray' },
        // 结束 props
        ],
        // aria-label 描述两段
        ariaLabel: '环形图：可用 1、维修中 1',
      // 结束 props
      },
    // 结束挂载
    })

    // 点击第 2 段（维修中），模拟用户点击扇区
    await wrapper.findAll('.donut-chart__segment')[1]?.trigger('click')
    // 断言：抛出 select 事件且参数为「维修中」，上层据此切换筛选条件
    expect(wrapper.emitted('select')).toEqual([['维修中']])
  })
})
