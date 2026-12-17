/*
 * 【测试目标详述】通用异步区域组件 AsyncSection 的四态渲染契约：
 * loading（加载中）→ error（失败 + 重试按钮 + 可访问的 role=status 之外的提示）→
 * empty（空态文案、可选装饰插画）→ default（正常渲染插槽内容）。
 * 重点验证：重试回调的 props 命名（onRetry）、未提供回调时不渲染按钮、
 * 空态插画默认关闭以保持向后兼容、插画 aria-hidden 且不引入额外标题层级。
 */
/**
 * 异步区域组件测试：加载、失败+重试、空态与内容分支。
 */
// 引入 vitest 原语，用于组织用例与断言
import { describe, expect, it } from 'vitest'
// 引入 Vue Test Utils 的 mount，用于在 jsdom 中挂载单文件组件
import { mount } from '@vue/test-utils'
// 引入 Element Plus 插件：组件内部用到 el-button 等，必须注册全局插件才能渲染
import ElementPlus from 'element-plus'

// 被测组件：异步区域容器（统一处理加载 / 失败 / 空态 / 内容）
import AsyncSection from './AsyncSection.vue'

// 所有挂载共享的全局配置：注册 Element Plus，避免每个用例重复书写
const global = { plugins: [ElementPlus] }

// 分组：AsyncSection 的四种渲染状态
describe('AsyncSection', () => {
  // 用例：loading 为 true 时优先渲染加载态，避免内容区域闪烁空白
  it('加载中显示「加载中…」', () => {
    // 挂载组件并传入 loading: true，模拟请求进行中
    const wrapper = mount(AsyncSection, { props: { loading: true }, global })
    // 断言：文案出现「加载中…」，让用户明确知道正在等待而不是页面卡死
    expect(wrapper.text()).toContain('加载中…')
    // 断言：存在 role=status 的元素，读屏软件会自动播报加载状态（可访问性要求）
    expect(wrapper.find('[role="status"]').exists()).toBe(true)
  })

  // 用例：失败态需要同时给出错误原因与可操作的重试入口
  it('失败时显示「请求失败」与重试按钮，点击触发回调', async () => {
    // 计数器代替 spy：直接统计重试回调被触发的次数，断言更直观
    let retried = 0
    // 挂载组件，注入错误文案与 onRetry 回调（Vue 中以 props 形式接收事件处理函数）
    const wrapper = mount(AsyncSection, {
      // 错误文案为真实的业务提示「网络不可用，请稍后重试」，onRetry 累加计数器
      props: { error: '网络不可用，请稍后重试', onRetry: () => (retried += 1) },
      // 沿用 Element Plus 全局插件
      global,
    })

    // 断言：固定标题「请求失败」出现，作为视觉上的错误标识
    expect(wrapper.text()).toContain('请求失败')
    // 断言：业务错误原文被透传展示，用户能看到具体原因
    expect(wrapper.text()).toContain('网络不可用，请稍后重试')

    // 在渲染出的按钮中按文案「重试」定位，避免依赖内部 DOM 结构或类名
    const button = wrapper.findAll('button').find((item) => item.text().includes('重试'))
    // 断言：按钮确实存在（toBeDefined），否则后续 click 断言无意义
    expect(button).toBeDefined()
    // 触发点击，验证组件把用户操作转成 onRetry 回调
    await button!.trigger('click')
    // 断言：回调恰好被调用一次，确保没有重复触发
    expect(retried).toBe(1)
  })

  // 用例：重试回调必须按 props 名 onRetry 传递（组件契约的一部分）
  it('回调用 props 名称 onRetry 传递', () => {
    // 挂载组件并故意不传 onRetry，只给错误文案
    const wrapper = mount(AsyncSection, {
      // 错误文案用「失败了」，重点验证的是回调缺失时的降级表现
      props: { error: '失败了' },
      // 沿用全局插件
      global,
    })
    // 未提供 onRetry 时不显示重试按钮
    // 未提供 onRetry 时不显示重试按钮
    // 断言：按钮数量为 0，避免用户点击一个什么都不做的「重试」按钮
    expect(wrapper.findAll('button')).toHaveLength(0)
  })

  // 用例：空态应展示调用方指定的业务文案（如「还没有房型」）
  it('空态显示自定义文案', () => {
    // 挂载组件，设置 empty: true 与自定义空态文案
    const wrapper = mount(AsyncSection, {
      // 空态文案「还没有房型」对应房型列表的真实场景
      props: { empty: true, emptyText: '还没有房型' },
      global,
    // 断言：空态文案渲染出来，指导用户下一步操作
    })
    expect(wrapper.text()).toContain('还没有房型')
  })

  // 用例：非加载、非失败、非空态时正常渲染默认插槽
  it('正常时渲染插槽内容', () => {
    // 挂载组件，props 留空表示走正常分支
    const wrapper = mount(AsyncSection, {
      // 通过 slots 传入带类名的内容，便于后续精确定位
      props: {},
      // 插槽内容模拟真实列表项
      slots: { default: '<p class="slot-content">列表内容</p>' },
      global,
    })
    // 断言：插槽内容出现在 DOM 中，说明正常分支不会被其他状态覆盖
    expect(wrapper.find('.slot-content').exists()).toBe(true)
  })

  // 用例：空态插画默认不渲染，保证老页面升级后视觉不变（向后兼容）
  it('空态默认不渲染插画，保持向后兼容', () => {
    // 挂载组件，仅开启 empty，不传 emptyIllustration
    const wrapper = mount(AsyncSection, {
      // 空态文案用默认风格「暂无数据」
      props: { empty: true, emptyText: '暂无数据' },
      global,
    })
    // 断言：没有任何 svg，说明插画需要显式开启才出现
    expect(wrapper.find('svg').exists()).toBe(false)
  })

  // 用例：显式开启 emptyIllustration 后渲染装饰插画，且不破坏可访问性与标题层级
  it('开启 emptyIllustration 后空态显示装饰插画，且不额外新增标题', () => {
    // 挂载组件，empty + emptyIllustration: true 走插画分支
    const wrapper = mount(AsyncSection, {
      // 自定义空态文案，插画开关置为 true
      props: { empty: true, emptyText: '还没有房型', emptyIllustration: true },
      global,
    })

    // 取出插画节点 svg，后续三条断言都围绕它和标题层级展开
    const svg = wrapper.find('svg')
    // 断言：插画确实渲染
    expect(svg.exists()).toBe(true)
    // 插画只做装饰：对读屏隐藏，不参与标题层级
    // 插画只做装饰：对读屏隐藏，不参与标题层级
    // 断言：aria-hidden=true，读屏软件会跳过纯装饰图形
    expect(svg.attributes('aria-hidden')).toBe('true')
    // 断言：没有 h1/h2/h3，插画不应引入额外的标题层级而打乱文档大纲
    expect(wrapper.findAll('h1, h2, h3')).toHaveLength(0)
    // 断言：开启插画后原本的空态文案仍然存在，说明插画只是附加而非替代
    expect(wrapper.text()).toContain('还没有房型')
  })
})
