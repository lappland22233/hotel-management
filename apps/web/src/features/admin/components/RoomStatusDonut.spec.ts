/*
 * 【测试目标详述】房态分布环形图卡片 RoomStatusDonut 的展示与交互契约：
 * 1) 五个房态一个不落，图例顺序按看板优先级（维修中 > 入住中 > 已预订 > 待清洁 > 可用），
 *    中文标签与数量映射正确；
 * 2) 环形分段数与状态数一致，环形中心与 svg 的 aria-label 都标注「本页」，避免用户误读为全酒店数据；
 * 3) 点击图例把房态抛给父组件（父组件负责改筛选条件并重新查询），当前选中态用 aria-pressed 暴露；
 * 4) 数量全零时环形图走空态，但图例仍完整展示五态，便于用户理解口径。
 */
/**
 * 房态分布卡片测试。
 * 关注：五个状态一个不落、数量映射正确、标题与读屏文案标注「本页」、
 * 点击图例把状态抛给父组件（父组件负责改筛选并重新查询）、选中态可访问。
 */
// 引入 vitest 原语
import { describe, expect, it } from 'vitest'
// 引入 mount：本组件是纯展示组件，无需 Element Plus 插件
import { mount } from '@vue/test-utils'

// 被测组件：房态分布卡片（含环形图与图例）
import RoomStatusDonut from './RoomStatusDonut.vue'
// 导入房态联合类型，保证夹具的键名与业务类型一致
import type { RoomStatus } from '../api/types'

// 夹具：五个房态的间数（合计 24 间）
const counts: Record<RoomStatus, number> = {
  // 可用 12 间
  available: 12,
  // 已预订 3 间
  reserved: 3,
  // 入住中 6 间
  occupied: 6,
  // 待清洁 2 间
  needs_cleaning: 2,
  // 维修中 1 间
  maintenance: 1,
}

// 分组：RoomStatusDonut 的图例、环形图与交互
describe('RoomStatusDonut', () => {
  // 用例：图例覆盖五个房态，顺序与数量映射正确
  it('图例覆盖五个房态，顺序与数量映射正确', () => {
    // 挂载组件并注入房态间数
    const wrapper = mount(RoomStatusDonut, { props: { counts } })

    // 取出全部图例项（用 BEM 类名定位）
    const items = wrapper.findAll('.room-status-donut__legend-item')
    // 断言：恰好 5 项，缺一项就会漏统计某类房间
    expect(items).toHaveLength(5)
    // 展示顺序：维修中、入住中、已预订、待清洁、可用（与看板优先级一致）
    // 展示顺序：维修中、入住中、已预订、待清洁、可用（与看板优先级一致）
    // 断言：data-status 的顺序符合看板优先级
    expect(items.map((item) => item.attributes('data-status'))).toEqual([
      // 维修中最先展示（最需要关注）
      'maintenance',
      // 其次入住中
      'occupied',
      // 其次已预订
      'reserved',
      // 其次待清洁
      'needs_cleaning',
      // 最后可用
      'available',
      // 结束顺序断言
    ])
    // 断言：中文标签按同一顺序渲染，与房态枚举一一对应
    expect(items.map((item) => item.find('.room-status-donut__label').text())).toEqual([
      // 维修中标签
      '维修中',
      // 入住中标签
      '入住中',
      // 已预订标签
      '已预订',
      // 待清洁标签
      '待清洁',
      // 可用标签
      '可用',
      // 结束标签断言
    ])
    // 断言：数量按同一顺序映射，验证数据与展示不错位
    expect(items.map((item) => item.find('.room-status-donut__count').text())).toEqual([
      // 维修中 1 间
      '1',
      // 入住中 6 间
      '6',
      // 已预订 3 间
      '3',
      // 待清洁 2 间
      '2',
      // 可用 12 间
      '12',
      // 结束数量断言
    ])
  })

  // 用例：环形分段数与房态数一致，中心与读屏文案标注「本页」口径
  it('环形图分段数与房态数一致，并在中心与读屏文案标注「本页」', () => {
    // 挂载组件并注入房态间数
    const wrapper = mount(RoomStatusDonut, { props: { counts } })

    // 断言：环形图有 5 个分段，与状态数一致（含 0 值状态时另见最后一个用例）
    expect(wrapper.findAll('.donut-chart__segment')).toHaveLength(5)
    // 断言：中心文案为「本页 24 间」，说明统计口径是本页数据而非全酒店
    expect(wrapper.text()).toContain('本页 24 间')
    // 读取 svg 的 aria-label，供读屏软件播报整体分布
    const ariaLabel = wrapper.find('svg').attributes('aria-label') ?? ''
    // 断言：aria-label 也标注「本页 24 间」，与视觉文案口径一致
    expect(ariaLabel).toContain('本页 24 间')
    // 断言：aria-label 包含「可用 12 间」，读屏用户能获知具体分布
    expect(ariaLabel).toContain('可用 12 间')
    // 断言：aria-label 包含「维修中 1 间」，关键少数状态也要被播报
    expect(ariaLabel).toContain('维修中 1 间')
  })

  // 用例：点击图例抛出对应房态，当前筛选通过 aria-pressed 暴露
  it('点击图例抛出对应房态，当前筛选通过 aria-pressed 暴露', async () => {
    // 挂载组件，并设置当前筛选为待清洁
    const wrapper = mount(RoomStatusDonut, {
      // active 表示父级当前的房态筛选值
      props: { counts, active: 'needs_cleaning' },
      // 结束挂载参数
    })

    // 取出待清洁图例项
    const active = wrapper.find('[data-status="needs_cleaning"]')
    // 断言：选中项 aria-pressed=true，读屏可感知「已激活」
    expect(active.attributes('aria-pressed')).toBe('true')
    // 断言：未选中项为 false，保证单选语义完整
    expect(wrapper.find('[data-status="available"]').attributes('aria-pressed')).toBe('false')

    // 点击「可用」图例，模拟用户切换筛选
    await wrapper.find('[data-status="available"]').trigger('click')
    // 断言：向父组件抛出 select 事件且参数为 available，父级据此改筛选并重新查询
    expect(wrapper.emitted('select')).toEqual([['available']])
  })

  // 用例：数量全零时环形图走空态，但图例仍展示五态
  it('全零时环形图走空态，但图例仍展示五态', () => {
    // 挂载组件并注入全零数据
    const wrapper = mount(RoomStatusDonut, {
      // 构造全零 counts
      props: {
        // 可用 0
        counts: {
          // 已预订 0
          available: 0,
          // 入住中 0
          reserved: 0,
          // 待清洁 0
          occupied: 0,
          // 维修中 0
          needs_cleaning: 0,
          // 结束 counts 构造
          maintenance: 0,
        },
        // 结束挂载参数
      },
    })

    // 断言：没有 svg，说明环形图在全零时走空态而不是画一个空白圆环
    expect(wrapper.find('svg').exists()).toBe(false)
    // 断言：图例仍保留 5 项，用户依然能看到房态口径，不会误以为什么都没配置
    expect(wrapper.findAll('.room-status-donut__legend-item')).toHaveLength(5)
  })
})
