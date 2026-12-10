/**
 * 营收报表页测试。
 *
 * 用 stub `fetch`（真实走 `api-client` 与 `admin-api`）验证：
 * 默认区间、筛选变化触发新请求、导出 URL 参数与文件名、空态与 400/403/网络失败文案、
 * 竞态保护（慢的旧响应不覆盖新结果），以及默认展示币种跟随报表币种（门店本币）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import { ElDatePicker, ElSelect } from 'element-plus'

import ReportsView from './ReportsView.vue'
import { resetHotelStore, setCurrentHotel } from '../hotel-store'
import { resetExchangeRates, setExchangeRates } from '@/shared/exchange-rates'
import { formatCurrency } from '@/shared/money'
import { hotelToday } from '@/shared/hotel-date'

vi.mock('@/features/auth/session', () => ({
  currentUser: () => ({
    id: 's1',
    username: 'manager',
    displayName: '张经理',
    role: 'manager',
    hotelId: 'h1',
  }),
  currentCsrfToken: () => 'csrf',
  useSession: () => ({ user: null, csrfToken: null, status: 'authenticated', errorMessage: null }),
  restoreSession: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  resetSession: vi.fn(),
}))

interface FetchCall {
  url: string
  init: RequestInit | undefined
}

const calls: FetchCall[] = []
/** 依次消费的报表响应；用尽后回落到默认报表 */
let revenueResponses: Array<() => Response | Promise<Response>> = []
/** `GET /admin/hotels` 的响应体；切店用例需要多门店 */
let hotelsBody: unknown = [{ id: 'h1', name: '示例酒店', enabled: true, currency: 'CNY' }]

const report = {
  hotelId: 'h1',
  currency: 'CNY',
  from: '2027-01-01',
  to: '2027-01-31',
  nights: 120,
  reservations: 40,
  totalCents: 12000000,
  byDate: [
    { date: '2027-01-01', nights: 10, amountCents: 1000000 },
    { date: '2027-01-02', nights: 5, amountCents: 500000 },
  ],
  byRoomType: [
    { roomTypeId: 'rt1', roomTypeName: '高级大床房', nights: 80, amountCents: 8000000 },
    { roomTypeId: 'rt2', roomTypeName: '标准双床房', nights: 40, amountCents: 4000000 },
  ],
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

function csvResponse(body: string): Response {
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () => ({}),
    text: async () => body,
  } as unknown as Response
}

function stubFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const call: FetchCall = { url: String(input), init }
      calls.push(call)
      const path = new URL(call.url, 'http://localhost').pathname
      if (path.endsWith('/admin/hotels')) {
        return jsonResponse(hotelsBody)
      }
      if (path.endsWith('/admin/reports/revenue/export')) {
        return csvResponse('date,amount\n2027-01-01,10000')
      }
      if (path.endsWith('/admin/reports/revenue')) {
        const handler = revenueResponses.shift()
        return handler ? handler() : jsonResponse(report)
      }
      return jsonResponse({})
    }),
  )
}

/** 报表请求（不含导出与门店）的 URL 列表 */
function revenueCalls(): URL[] {
  return calls
    .map((call) => new URL(call.url, 'http://localhost'))
    .filter((url) => url.pathname.endsWith('/admin/reports/revenue'))
}

function exportCalls(): URL[] {
  return calls
    .map((call) => new URL(call.url, 'http://localhost'))
    .filter((url) => url.pathname.endsWith('/admin/reports/revenue/export'))
}

const global = { plugins: [ElementPlus] }

/**
 * 每个用例结束后卸载组件：
 * 报表页注册了 `watchCurrentHotel`，残留实例会在下一个用例重置门店时发请求，
 * 导致用例之间互相污染（请求计数与响应队列都会串）。
 */
enableAutoUnmount(afterEach)

async function mountView() {
  const wrapper = mount(ReportsView, { global })
  await flushPromises()
  return wrapper
}

/** 报表总金额的展示节点（`MoneyText` 是页面唯一的金额出口，带 data-* 便于断言） */
function moneyText(wrapper: VueWrapper) {
  return wrapper.find('.money-text')
}

/** 打开币种下拉并读取选项文案（选项挂在 body 上的浮层里） */
async function openCurrencyOptions(wrapper: VueWrapper): Promise<string[]> {
  const select = wrapper.findComponent(ElSelect)
  await select.find('.el-select__wrapper').trigger('click')
  await flushPromises()
  return Array.from(document.body.querySelectorAll('.el-select-dropdown__item')).map(
    (item) => item.textContent?.trim() ?? '',
  )
}

beforeEach(() => {
  calls.length = 0
  revenueResponses = []
  hotelsBody = [{ id: 'h1', name: '示例酒店', enabled: true, currency: 'CNY' }]
  resetHotelStore()
  // 先把门店上下固定下来：否则 `loadHotels()` 落定门店时会再触发一次重查询，
  // 请求计数与响应队列都会与用例意图错位
  setCurrentHotel('h1')
  resetExchangeRates()
  stubFetch()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  resetHotelStore()
  resetExchangeRates()
})

describe('ReportsView', () => {
  it('默认按「本月初至今天」查询，并渲染 KPI 与图表', async () => {
    const wrapper = await mountView()

    const today = hotelToday()
    const url = revenueCalls()[0]
    expect(url?.searchParams.get('from')).toBe(`${today.slice(0, 7)}-01`)
    expect(url?.searchParams.get('to')).toBe(today)

    expect(wrapper.text()).toContain('营收报表')
    // 总金额走 MoneyText，房晚数与预订数走 toLocaleString
    expect(wrapper.text()).toContain(formatCurrency(12000000, 'CNY'))
    expect(wrapper.text()).toContain('120')
    expect(wrapper.text()).toContain('40')
    // 两个图表都有 role="img" 与含关键数据的 aria-label
    const charts = wrapper.findAll('svg[role="img"]')
    expect(charts).toHaveLength(2)
    expect(charts[0]?.attributes('aria-label')).toContain('按日营收柱状图')
    expect(charts[1]?.attributes('aria-label')).toContain('按房型营收条形图')
    expect(wrapper.findAll('.bar-chart__bar')).toHaveLength(2)
    expect(wrapper.findAll('.hbar-chart__bar')).toHaveLength(2)
  })

  it('切换展示币种触发新请求并带上 displayCurrency', async () => {
    const wrapper = await mountView()
    expect(revenueCalls()).toHaveLength(1)

    const select = wrapper.findComponent(ElSelect)
    select.vm.$emit('update:modelValue', 'USD')
    select.vm.$emit('change', 'USD')
    await flushPromises()

    const urls = revenueCalls()
    expect(urls).toHaveLength(2)
    expect(urls[1]?.searchParams.get('displayCurrency')).toBe('USD')
    expect(urls[1]?.searchParams.get('from')).toBe(urls[0]?.searchParams.get('from'))
  })

  it('切换日期区间触发新请求，参数随区间变化', async () => {
    const wrapper = await mountView()

    wrapper.findComponent(ElDatePicker).vm.$emit('update:modelValue', ['2027-02-01', '2027-02-10'])
    await flushPromises()

    const urls = revenueCalls()
    expect(urls.length).toBeGreaterThanOrEqual(2)
    const last = urls[urls.length - 1]
    expect(last?.searchParams.get('from')).toBe('2027-02-01')
    expect(last?.searchParams.get('to')).toBe('2027-02-10')
  })

  it('导出带当前筛选与 format=csv，文件名按区间命名', async () => {
    const wrapper = await mountView()

    const downloads: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      downloads.push(this.download)
    })
    const createObjectURL = vi.fn(() => 'blob:mock-report')
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() })

    const button = wrapper.findAll('button').find((item) => item.text().includes('导出 CSV'))
    expect(button).toBeDefined()
    await button!.trigger('click')
    await flushPromises()

    const url = exportCalls()[0]
    expect(url?.searchParams.get('format')).toBe('csv')
    expect(url?.searchParams.get('from')).toBe(revenueCalls()[0]?.searchParams.get('from'))
    expect(url?.searchParams.get('to')).toBe(revenueCalls()[0]?.searchParams.get('to'))

    const from = revenueCalls()[0]?.searchParams.get('from')
    const to = revenueCalls()[0]?.searchParams.get('to')
    expect(downloads).toEqual([`营收报表-${from}-${to}.csv`])
    expect(createObjectURL).toHaveBeenCalled()
  })

  it('空结果显示空态，不画空坐标轴', async () => {
    revenueResponses = [
      () =>
        jsonResponse({
          ...report,
          nights: 0,
          reservations: 0,
          totalCents: 0,
          byDate: [],
          byRoomType: [],
        }),
    ]

    const wrapper = await mountView()

    expect(wrapper.text()).toContain('该区间内还没有营收数据')
    expect(wrapper.findAll('svg[role="img"]')).toHaveLength(0)
  })

  it('400 时提示日期区间不合法', async () => {
    revenueResponses = [
      () => jsonResponse({ code: 'VALIDATION_ERROR', message: '起始日晚于截止日' }, 400),
    ]

    const wrapper = await mountView()

    expect(wrapper.text()).toContain('请求失败')
    expect(wrapper.text()).toContain('日期区间不合法')
  })

  it('403 时提示缺少 report:view 权限', async () => {
    revenueResponses = [() => jsonResponse({ code: 'FORBIDDEN', message: '无权限' }, 403)]

    const wrapper = await mountView()

    expect(wrapper.text()).toContain('没有查看营收报表的权限')
  })

  it('网络失败与 400/403 文案区分', async () => {
    revenueResponses = [
      () => {
        throw new TypeError('Failed to fetch')
      },
    ]

    const wrapper = await mountView()

    expect(wrapper.text()).toContain('网络异常')
    expect(wrapper.text()).not.toContain('日期区间不合法')
    expect(wrapper.text()).not.toContain('没有查看营收报表的权限')
  })

  it('慢的旧响应不会覆盖新筛选的结果（竞态保护）', async () => {
    let releaseFirst: (response: Response) => void = () => undefined
    revenueResponses = [
      () =>
        new Promise<Response>((resolve) => {
          releaseFirst = resolve
        }),
      () => jsonResponse({ ...report, totalCents: 999900 }),
    ]

    const wrapper = await mountView()
    // 第一次请求未返回，界面仍在加载
    expect(wrapper.text()).toContain('加载中')

    const select = wrapper.findComponent(ElSelect)
    select.vm.$emit('update:modelValue', 'USD')
    select.vm.$emit('change', 'USD')
    await flushPromises()

    // 新请求先回来，界面显示新结果
    expect(wrapper.text()).toContain(formatCurrency(999900, 'CNY'))

    // 旧请求随后返回，必须被丢弃
    releaseFirst(jsonResponse(report))
    await flushPromises()
    expect(wrapper.text()).toContain(formatCurrency(999900, 'CNY'))
    expect(wrapper.text()).not.toContain(formatCurrency(12000000, 'CNY'))
  })

  it('USD 门店报表默认按报表币种展示，不出现 CNY 换算', async () => {
    revenueResponses = [() => jsonResponse({ ...report, currency: 'USD' })]

    const wrapper = await mountView()

    const money = moneyText(wrapper)
    expect(money.attributes('data-native-currency')).toBe('USD')
    expect(money.attributes('data-currency')).toBe('USD')
    expect(money.attributes('data-estimated')).toBe('false')
    expect(wrapper.text()).toContain(formatCurrency(12000000, 'USD'))
    // KPI 与两个图表的刻度 / aria-label 都不该出现按 CNY 换算后的金额
    expect(wrapper.text()).not.toContain(formatCurrency(12000000, 'CNY'))
    const charts = wrapper.findAll('svg[role="img"]')
    expect(charts[0]?.attributes('aria-label')).toContain(formatCurrency(12000000, 'USD'))
    expect(charts[0]?.attributes('aria-label')).not.toContain('¥')
    // 下拉占位文案说明当前报表币种
    expect(wrapper.findComponent(ElSelect).props('placeholder')).toBe('USD（本币）')
  })

  it('手动选择 CNY 后才换算并标注「估算」', async () => {
    setExchangeRates({
      baseCurrency: 'CNY',
      rates: [{ currency: 'USD', ratePerCny: 7.2, updatedAt: '2027-01-01T00:00:00.000Z' }],
    })
    // 报表币种与门店币种无关：切币种不会让服务端改回 CNY
    revenueResponses = [() => jsonResponse({ ...report, currency: 'USD' })]
    revenueResponses.push(() => jsonResponse({ ...report, currency: 'USD' }))

    const wrapper = await mountView()
    expect(moneyText(wrapper).attributes('data-currency')).toBe('USD')
    expect(wrapper.text()).not.toContain('按设置汇率估算')

    wrapper.findComponent(ElSelect).vm.$emit('update:modelValue', 'CNY')
    await flushPromises()

    const money = moneyText(wrapper)
    expect(money.attributes('data-native-currency')).toBe('USD')
    expect(money.attributes('data-currency')).toBe('CNY')
    expect(money.attributes('data-estimated')).toBe('true')
    expect(wrapper.text()).toContain('按设置汇率估算')
    // 12000000 分 USD ÷ 7.2 = 1666667 分 CNY
    expect(wrapper.text()).toContain(formatCurrency(Math.round(12000000 / 7.2), 'CNY'))
    expect(revenueCalls()[1]?.searchParams.get('displayCurrency')).toBe('CNY')
  })

  it('币种下拉包含报表币种，即便汇率表里没有它', async () => {
    // 汇率表只有基准币 CNY，没有门店币种 JPY
    setExchangeRates({ baseCurrency: 'CNY', rates: [] })
    revenueResponses = [() => jsonResponse({ ...report, currency: 'JPY' })]

    const wrapper = await mountView()
    const options = await openCurrencyOptions(wrapper)

    // 报表币种（本币）排首位，汇率表里的基准币仍在，且不重复
    expect(options[0]).toBe('JPY（本币）')
    expect(options).toContain('CNY')
    expect(new Set(options).size).toBe(options.length)
  })

  it('切换门店后重置手动币种，默认展示新门店的报表币种', async () => {
    setExchangeRates({
      baseCurrency: 'CNY',
      rates: [{ currency: 'USD', ratePerCny: 7.2, updatedAt: '2027-01-01T00:00:00.000Z' }],
    })
    hotelsBody = [
      { id: 'h1', name: '上海示例酒店', enabled: true, currency: 'CNY' },
      { id: 'h2', name: '纽约示例酒店', enabled: true, currency: 'USD' },
    ]
    revenueResponses = [
      () => jsonResponse({ ...report, currency: 'CNY' }),
      () => jsonResponse({ ...report, currency: 'CNY' }),
      () => jsonResponse({ ...report, hotelId: 'h2', currency: 'USD' }),
    ]

    const wrapper = await mountView()
    const select = wrapper.findComponent(ElSelect)
    select.vm.$emit('update:modelValue', 'USD')
    await flushPromises()

    // 手动选了 USD：CNY 报表按汇率估算展示
    const before = moneyText(wrapper)
    expect(before.attributes('data-native-currency')).toBe('CNY')
    expect(before.attributes('data-estimated')).toBe('true')
    expect(revenueCalls()[1]?.searchParams.get('displayCurrency')).toBe('USD')

    // 切到 USD 门店（与顶栏切店是同一条通路）
    expect(setCurrentHotel('h2')).toBe(true)
    await flushPromises()

    // 手动选择被重置，默认跟随新门店的报表币种
    expect(select.props('modelValue')).toBe('')
    const after = moneyText(wrapper)
    expect(after.attributes('data-native-currency')).toBe('USD')
    expect(after.attributes('data-currency')).toBe('USD')
    expect(after.attributes('data-estimated')).toBe('false')
    expect(wrapper.text()).toContain(formatCurrency(12000000, 'USD'))
    expect(wrapper.text()).not.toContain(formatCurrency(12000000, 'CNY'))
    expect(wrapper.findComponent(ElSelect).props('placeholder')).toBe('USD（本币）')
    // 重置 + 重查询在同一次 flush 内完成，切店只发一次请求
    expect(revenueCalls()).toHaveLength(3)
    // 重置后不再回传上一家门店的币种
    expect(revenueCalls().at(-1)?.searchParams.get('displayCurrency')).toBeNull()
  })
})
