/**
 * 金额展示组件测试。
 * 覆盖三种展示口径：本币原样、有汇率按 `ratePerCny` 折算并标注估算、
 * 缺汇率时回落本币并提示——绝不按 1:1 静默换算。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'

import MoneyText from './MoneyText.vue'
import { resetExchangeRates, setDisplayCurrency, setExchangeRates } from './exchange-rates'
import { formatCurrency } from './money'

/** 1 CNY = 0.1392 USD */
const usdRates = {
  baseCurrency: 'CNY',
  rates: [{ currency: 'USD', ratePerCny: 0.1392, updatedAt: '2027-01-01T00:00:00.000Z' }],
}

beforeEach(() => {
  resetExchangeRates()
})

afterEach(() => {
  resetExchangeRates()
})

describe('MoneyText', () => {
  it('本币展示原样输出金额，不带换算标注', () => {
    const wrapper = mount(MoneyText, {
      props: { amountCents: 10000, currency: 'CNY', displayCurrency: 'CNY' },
    })

    expect(wrapper.text()).toContain(formatCurrency(10000, 'CNY'))
    expect(wrapper.text()).not.toContain('估算')
    expect(wrapper.attributes('data-estimated')).toBe('false')
    expect(wrapper.attributes('data-missing-rate')).toBe('false')
  })

  it('有汇率时按 ratePerCny 折算并标注「按设置汇率估算」', () => {
    setExchangeRates(usdRates)

    const wrapper = mount(MoneyText, {
      props: { amountCents: 10000, currency: 'CNY', displayCurrency: 'USD' },
    })

    // ¥100.00 × 0.1392 = US$13.92（1392 分）
    expect(wrapper.text()).toContain(formatCurrency(1392, 'USD'))
    expect(wrapper.text()).toContain('13.92')
    expect(wrapper.text()).toContain('按设置汇率估算')
    expect(wrapper.attributes('data-estimated')).toBe('true')
    expect(wrapper.attributes('data-currency')).toBe('USD')
  })

  it('缺少汇率时不得按 1:1 换算，回落本币并提示「未设置汇率」', () => {
    // 只配了 USD，请求展示 EUR
    setExchangeRates(usdRates)

    const wrapper = mount(MoneyText, {
      props: { amountCents: 10000, currency: 'CNY', displayCurrency: 'EUR' },
    })

    expect(wrapper.text()).toContain(formatCurrency(10000, 'CNY'))
    expect(wrapper.text()).toContain('未设置汇率')
    expect(wrapper.text()).not.toContain('13.92')
    expect(wrapper.attributes('data-missing-rate')).toBe('true')
    expect(wrapper.attributes('data-estimated')).toBe('false')
    expect(wrapper.attributes('data-currency')).toBe('CNY')
  })

  it('未指定 displayCurrency 时使用顶栏选择的展示币种，切换后立即重算', async () => {
    const wrapper = mount(MoneyText, {
      props: { amountCents: 10000, currency: 'CNY' },
    })
    expect(wrapper.text()).toContain(formatCurrency(10000, 'CNY'))

    setExchangeRates(usdRates)
    setDisplayCurrency('USD')
    await nextTick()

    expect(wrapper.text()).toContain(formatCurrency(1392, 'USD'))
    expect(wrapper.text()).toContain('按设置汇率估算')
  })

  it('记录币种与目标币种相同时即使配置了汇率也不换算', () => {
    setExchangeRates(usdRates)

    const wrapper = mount(MoneyText, {
      props: { amountCents: 1392, currency: 'USD', displayCurrency: 'USD' },
    })

    expect(wrapper.text()).toContain(formatCurrency(1392, 'USD'))
    expect(wrapper.text()).not.toContain('估算')
    expect(wrapper.attributes('data-estimated')).toBe('false')
    expect(wrapper.attributes('data-missing-rate')).toBe('false')
  })
})
