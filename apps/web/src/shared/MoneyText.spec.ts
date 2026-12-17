/*
 * 【测试目标详述】金额展示组件 MoneyText 的三种展示口径与实时切换：
 * 1) 记录币种 == 展示币种：原样输出，不加任何换算标注；
 * 2) 存在汇率：按 ratePerCny 折算为展示币种，并标注「按设置汇率估算」（估算值不可当结算价）；
 * 3) 缺少汇率：绝不按 1:1 静默换算，回落本币并提示「未设置汇率」。
 * 另验证：未显式传 displayCurrency 时跟随顶栏全局选择的展示币种，切换后立即重算。
 * 每个用例都通过 data-* 属性（data-estimated / data-missing-rate / data-currency）
 * 检查组件对外暴露的机器可读状态，便于样式与埋点消费。
 */
/**
 * 金额展示组件测试。
 * 覆盖三种展示口径：本币原样、有汇率按 `ratePerCny` 折算并标注估算、
 * 缺汇率时回落本币并提示——绝不按 1:1 静默换算。
 */
// 引入 vitest 原语，另含 beforeEach / afterEach 用于隔离全局汇率状态
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
// 引入 Vue Test Utils 的 mount
import { mount } from '@vue/test-utils'
// 引入 nextTick：全局币种是响应式状态，切换后需等待一次渲染刷新
import { nextTick } from 'vue'

// 被测组件：金额展示组件
import MoneyText from './MoneyText.vue'
// 币种全局状态的读写重置工具（本文件多处修改全局状态，必须逐例隔离）
import { resetExchangeRates, setDisplayCurrency, setExchangeRates } from './exchange-rates'
// 被测的纯函数格式化工具，用于计算期望文本，避免在断言里写死格式
import { formatCurrency } from './money'

// 1 CNY = 0.1392 USD
/** 1 CNY = 0.1392 USD */
// 测试用汇率表：基准币 CNY，仅配置 USD 一个目标币种
const usdRates = {
  // 基准币种为人民币
  baseCurrency: 'CNY',
  // USD 汇率 0.1392（每 1 CNY 可兑 0.1392 USD），updatedAt 仅供展示
  rates: [{ currency: 'USD', ratePerCny: 0.1392, updatedAt: '2027-01-01T00:00:00.000Z' }],
}

// 每个用例前重置全局汇率与展示币种，避免上一个用例的配置污染下一个
beforeEach(() => {
  // 重置为初始状态（无汇率、展示币种回到本币）
  resetExchangeRates()
})

// 每个用例后再次重置，防止测试失败中断时残留脏状态
afterEach(() => {
  // 同上：清理全局汇率状态
  resetExchangeRates()
})

// 分组：MoneyText 的换算与标注口径
describe('MoneyText', () => {
  // 用例：本币展示应原样输出金额，不产生任何换算相关标注
  it('本币展示原样输出金额，不带换算标注', () => {
    // 挂载组件：金额 10000 分（¥100.00），记录币种与展示币种都为 CNY
    const wrapper = mount(MoneyText, {
      // amountCents 以「分」为单位，避免浮点误差
      props: { amountCents: 10000, currency: 'CNY', displayCurrency: 'CNY' },
    })

    // 断言：显示的正是 formatCurrency 的结果，保证与统一格式化口径一致
    expect(wrapper.text()).toContain(formatCurrency(10000, 'CNY'))
    // 断言：不出现「估算」字样，因为本币无需换算
    expect(wrapper.text()).not.toContain('估算')
    // 断言：data-estimated=false，样式与埋点据此判断是否加估算标记
    expect(wrapper.attributes('data-estimated')).toBe('false')
    // 断言：data-missing-rate=false，说明汇率并非本用例的关注点但状态要正确
    expect(wrapper.attributes('data-missing-rate')).toBe('false')
  })

  // 用例：存在汇率时应按 ratePerCny 折算，并明确标注为估算值
  it('有汇率时按 ratePerCny 折算并标注「按设置汇率估算」', () => {
    // 准备汇率表：1 CNY = 0.1392 USD
    setExchangeRates(usdRates)

    // 挂载组件：¥100.00 需要展示为 USD
    const wrapper = mount(MoneyText, {
      // 记录币种 CNY、展示币种 USD，触发换算分支
      props: { amountCents: 10000, currency: 'CNY', displayCurrency: 'USD' },
    })

    // ¥100.00 × 0.1392 = US$13.92（1392 分）
    // ¥100.00 × 0.1392 = US$13.92（1392 分）
    // 断言：结果等于用统一格式化工具算出的 1392 分，验证换算数学正确
    expect(wrapper.text()).toContain(formatCurrency(1392, 'USD'))
    // 断言：文本中确实出现「13.92」，防止格式化后只显示符号而丢失数值
    expect(wrapper.text()).toContain('13.92')
    // 断言：出现「按设置汇率估算」提示，告知用户这是按配置汇率估算而非实际结算价
    expect(wrapper.text()).toContain('按设置汇率估算')
    // 断言：data-estimated=true，供 UI 加估算标记
    expect(wrapper.attributes('data-estimated')).toBe('true')
    // 断言：data-currency=USD，说明对外暴露的展示币种正确
    expect(wrapper.attributes('data-currency')).toBe('USD')
  })

  // 用例：缺少目标币种汇率时不得按 1:1 换算，必须回落本币并提示未设置汇率
  it('缺少汇率时不得按 1:1 换算，回落本币并提示「未设置汇率」', () => {
    // 只配了 USD，请求展示 EUR
    // 只配了 USD，请求展示 EUR
    // 汇率表里只有 USD，因此 EUR 走「缺少汇率」分支
    setExchangeRates(usdRates)

    // 挂载组件：记录币种 CNY，希望展示 EUR
    const wrapper = mount(MoneyText, {
      // displayCurrency 为 EUR，但汇率表无 EUR
      props: { amountCents: 10000, currency: 'CNY', displayCurrency: 'EUR' },
    })

    // 断言：回落显示本币金额 ¥100.00，说明没有把 10000 分当成 10000 欧元
    expect(wrapper.text()).toContain(formatCurrency(10000, 'CNY'))
    // 断言：出现「未设置汇率」提示，让用户知道需要去配置汇率
    expect(wrapper.text()).toContain('未设置汇率')
    // 断言：绝不出现按 USD 换算的 13.92，确保没有误用其他币种汇率
    expect(wrapper.text()).not.toContain('13.92')
    // 断言：data-missing-rate=true，UI 可据此高亮提示
    expect(wrapper.attributes('data-missing-rate')).toBe('true')
    // 断言：data-estimated=false，缺汇率场景不算估算，而是未换算
    expect(wrapper.attributes('data-estimated')).toBe('false')
    // 断言：data-currency=CNY，确认实际展示的是本币
    expect(wrapper.attributes('data-currency')).toBe('CNY')
  })

  // 用例：未显式指定 displayCurrency 时跟随顶栏全局币种，且切换后立即重算
  it('未指定 displayCurrency 时使用顶栏选择的展示币种，切换后立即重算', async () => {
    // 挂载组件：只给金额与记录币种，展示币种交给全局状态决定
    const wrapper = mount(MoneyText, {
      // 记录币种 CNY，未传 displayCurrency
      props: { amountCents: 10000, currency: 'CNY' },
    })
    // 断言：初始全局仍为本币，因此原样显示 ¥100.00
    expect(wrapper.text()).toContain(formatCurrency(10000, 'CNY'))

    // 配置 USD 汇率，模拟后台设置汇率
    setExchangeRates(usdRates)
    // 把全局展示币种切到 USD，等价于用户在顶栏切换币种
    setDisplayCurrency('USD')
    // 等待一次渲染刷新，让组件响应全局状态变化
    await nextTick()

    // 断言：金额被重新折算为 US$13.92，说明组件订阅了全局币种而非只读 props
    expect(wrapper.text()).toContain(formatCurrency(1392, 'USD'))
    // 断言：估算标注也随之出现，说明标注与换算分支同步
    expect(wrapper.text()).toContain('按设置汇率估算')
  })

  // 用例：记录币种与展示币种相同时，即使配置了汇率也不应换算（避免无谓精度损失）
  it('记录币种与目标币种相同时即使配置了汇率也不换算', () => {
    // 故意配置 USD 汇率，制造「有汇率但不需要换算」的场景
    setExchangeRates(usdRates)

    // 挂载组件：金额本身已是 USD，展示币种也是 USD
    const wrapper = mount(MoneyText, {
      // 记录币种与展示币种一致
      props: { amountCents: 1392, currency: 'USD', displayCurrency: 'USD' },
    })

    // 断言：金额原样输出，未被自己的汇率反向折算
    expect(wrapper.text()).toContain(formatCurrency(1392, 'USD'))
    // 断言：不出现「估算」，同币种展示无需标注
    expect(wrapper.text()).not.toContain('估算')
    // 断言：data-estimated=false
    expect(wrapper.attributes('data-estimated')).toBe('false')
    // 断言：data-missing-rate=false，因为根本不需要汇率
    expect(wrapper.attributes('data-missing-rate')).toBe('false')
  })
})
