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

/** 切换展示币种（与服务端返回 `converted` 的场景配合使用） */
async function selectCurrency(wrapper: VueWrapper, currency: string): Promise<void> {
  const select = wrapper.findComponent(ElSelect)
  select.vm.$emit('update:modelValue', currency)
  select.vm.$emit('change', currency)
  await flushPromises()
}

/** 从「US$15,000.00」这类金额文案里取出「分」，用于校验图表合计 */
function centsFromText(text: string): number {
  return Math.round(Number(text.replace(/[^\d.]/g, '')) * 100)
}

/** 某个图表里每根柱子的金额（分），按渲染顺序；柱子文案形如「2027-01-01：US$1,390,000.00」 */
function barValues(wrapper: VueWrapper, selector: string): number[] {
  return wrapper.findAll(selector).map((node) => {
    const text = node.text()
    const amount = text.includes('：') ? text.slice(text.indexOf('：') + 1) : text
    return centsFromText(amount)
  })
}

/** 某个图表里所有柱子金额之和（分） */
function barSum(wrapper: VueWrapper, selector: string): number {
  return barValues(wrapper, selector).reduce((sum, value) => sum + value, 0)
}

/** 刷新前的旧汇率：1 CNY = 0.278 USD，用它重算 215,827.34 元会得到 60,000.00 USD */
const STALE_USD_RATE = 0.278

/**
 * 后端已按**当前**汇率折算好的报表：本币 CNY 合计 2,158,273.40 元 → 30,000.00 USD。
 * 分组之和与本币合计一致（契约保证），因此等比缩放后图表合计应等于 `converted.totalCents`。
 */
const convertedReport = {
  ...report,
  totalCents: 21582734,
  byDate: [
    { date: '2027-01-01', nights: 10, amountCents: 10000000 },
    { date: '2027-01-02', nights: 5, amountCents: 11582734 },
  ],
  byRoomType: [
    { roomTypeId: 'rt1', roomTypeName: '高级大床房', nights: 80, amountCents: 15000000 },
    { roomTypeId: 'rt2', roomTypeName: '标准双床房', nights: 40, amountCents: 6582734 },
  ],
  converted: { currency: 'USD', ratePerCny: 0.139, totalCents: 3000000 },
}

describe('ReportsView 后端折算金额', () => {
  beforeEach(() => {
    setExchangeRates({
      baseCurrency: 'CNY',
      rates: [
        { currency: 'USD', ratePerCny: STALE_USD_RATE, updatedAt: '2026-12-01T00:00:00.000Z' },
      ],
    })
    // 首次（本币）与切到 USD 后各一次，两次都是同一份「后端已折算」的响应
    revenueResponses = [() => jsonResponse(convertedReport), () => jsonResponse(convertedReport)]
  })

  it('刷新后 KPI 用 converted.totalCents，不用缓存汇率重算', async () => {
    const wrapper = await mountView()
    await selectCurrency(wrapper, 'USD')

    // 请求确实带上了展示币种，页面数字来自本次响应
    expect(revenueCalls().at(-1)?.searchParams.get('displayCurrency')).toBe('USD')

    const money = moneyText(wrapper)
    expect(wrapper.text()).toContain(formatCurrency(3000000, 'USD'))
    // 旧缓存汇率（0.278）算出来是 60,000.00 USD，必须完全不出现
    expect(wrapper.text()).not.toContain(formatCurrency(6000000, 'USD'))
    expect(money.attributes('data-currency')).toBe('USD')
    // 换算发生在后端，前端只是展示，仍保留「估算」标注
    expect(money.attributes('data-estimated')).toBe('true')
    // 无障碍文案与 KPI 同口径
    const charts = wrapper.findAll('svg[role="img"]')
    expect(charts[0]?.attributes('aria-label')).toContain(formatCurrency(3000000, 'USD'))
    expect(charts[1]?.attributes('aria-label')).toContain(formatCurrency(3000000, 'USD'))
    expect(charts[1]?.attributes('aria-label')).not.toContain(formatCurrency(6000000, 'USD'))
  })

  it('图表金额按比例折算，合计严格等于 KPI（不留取整尾差）', async () => {
    const wrapper = await mountView()
    await selectCurrency(wrapper, 'USD')

    // 每组金额 = 原值 × converted.totalCents / totalCents，尾差由最大余数法补齐，
    // 因此两个分组的合计都与 KPI 分毫不差（旧实现每组独立四舍五入，允许 ±1 分误差）
    expect(barSum(wrapper, '.bar-chart__bar title')).toBe(3000000)
    expect(barSum(wrapper, '.hbar-chart__value')).toBe(3000000)
  })

  it('没有 converted 时按报表币种原样展示（回归）', async () => {
    revenueResponses = [() => jsonResponse({ ...report, currency: 'USD' })]

    const wrapper = await mountView()
    await flushPromises()

    const money = moneyText(wrapper)
    expect(money.attributes('data-native-currency')).toBe('USD')
    expect(money.attributes('data-currency')).toBe('USD')
    expect(money.attributes('data-estimated')).toBe('false')
    expect(wrapper.text()).toContain(formatCurrency(12000000, 'USD'))
    expect(wrapper.text()).not.toContain('按设置汇率估算')
  })

  it('totalCents 为 0 时图表不出现除零或 NaN', async () => {
    const emptyReport = {
      ...convertedReport,
      totalCents: 0,
      nights: 0,
      reservations: 0,
      byDate: [{ date: '2027-01-01', nights: 0, amountCents: 0 }],
      byRoomType: [{ roomTypeId: 'rt1', roomTypeName: '高级大床房', nights: 0, amountCents: 0 }],
      converted: { currency: 'USD', ratePerCny: 0.139, totalCents: 0 },
    }
    revenueResponses = [() => jsonResponse(emptyReport), () => jsonResponse(emptyReport)]

    const wrapper = await mountView()
    await selectCurrency(wrapper, 'USD')

    expect(wrapper.text()).not.toContain('NaN')
    expect(wrapper.text()).not.toContain('Infinity')
    expect(wrapper.text()).toContain(formatCurrency(0, 'USD'))
    expect(barSum(wrapper, '.bar-chart__bar title')).toBe(0)
    expect(barSum(wrapper, '.hbar-chart__value')).toBe(0)
  })
})

/**
 * 复现线上那 1 分尾差：本币合计 100.00 元，接口与 KPI 都是 150.02 USD，
 * 但按日 / 按房型分组各自四舍五入后加总变成 150.03。
 */
const tailDiffReport = {
  ...report,
  totalCents: 10000,
  byDate: [
    { date: '2027-01-01', nights: 10, amountCents: 3333 },
    { date: '2027-01-02', nights: 5, amountCents: 3333 },
    { date: '2027-01-03', nights: 5, amountCents: 3334 },
  ],
  byRoomType: [
    { roomTypeId: 'rt1', roomTypeName: '高级大床房', nights: 80, amountCents: 3334 },
    { roomTypeId: 'rt2', roomTypeName: '标准双床房', nights: 40, amountCents: 3334 },
    { roomTypeId: 'rt3', roomTypeName: '商务套房', nights: 40, amountCents: 3332 },
  ],
  converted: { currency: 'USD', ratePerCny: 0.15, totalCents: 15002 },
}

describe('ReportsView 图表尾差分配', () => {
  beforeEach(() => {
    setExchangeRates({
      baseCurrency: 'CNY',
      rates: [{ currency: 'USD', ratePerCny: 0.15, updatedAt: '2026-12-01T00:00:00.000Z' }],
    })
    revenueResponses = [() => jsonResponse(tailDiffReport), () => jsonResponse(tailDiffReport)]
  })

  it('按日与按房型的折算金额合计都严格等于 converted.totalCents', async () => {
    const wrapper = await mountView()
    await selectCurrency(wrapper, 'USD')

    // KPI 仍是接口给的 150.02 USD
    expect(wrapper.text()).toContain(formatCurrency(15002, 'USD'))

    // 两个分组的合计分毫不差，尾差被分配到某一组而不是丢掉
    expect(barSum(wrapper, '.bar-chart__bar title')).toBe(15002)
    expect(barSum(wrapper, '.hbar-chart__value')).toBe(15002)

    // 组内保留比例关系：每组与理想值相比误差不超过 1 分
    // 3333/3333/3334 → 5000.167 / 5000.167 / 5001.667，尾差 1 分给小数部分最大的一组
    expect(barValues(wrapper, '.bar-chart__bar title')).toEqual([5000, 5000, 5002])
    // 3334/3334/3332 → 5001.667 / 5001.667 / 4998.666，尾差 2 分给小数部分最大的两组
    // （旧实现把最后一组四舍五入成 4999，合计就多出 1 分）
    expect(barValues(wrapper, '.hbar-chart__value')).toEqual([5002, 5002, 4998])

    // 旧实现会出现 150.03
    expect(wrapper.text()).not.toContain('150.03')
    expect(wrapper.text()).not.toContain(formatCurrency(15003, 'USD'))
  })

  it('折算可整除时每组都是精确值，尾差为 0', async () => {
    const exactReport = {
      ...report,
      totalCents: 10000,
      byDate: [
        { date: '2027-01-01', nights: 10, amountCents: 5000 },
        { date: '2027-01-02', nights: 5, amountCents: 5000 },
      ],
      byRoomType: [
        { roomTypeId: 'rt1', roomTypeName: '高级大床房', nights: 80, amountCents: 6000 },
        { roomTypeId: 'rt2', roomTypeName: '标准双床房', nights: 40, amountCents: 4000 },
      ],
      converted: { currency: 'USD', ratePerCny: 0.15, totalCents: 15000 },
    }
    revenueResponses = [() => jsonResponse(exactReport), () => jsonResponse(exactReport)]

    const wrapper = await mountView()
    await selectCurrency(wrapper, 'USD')

    expect(barValues(wrapper, '.bar-chart__bar title')).toEqual([7500, 7500])
    expect(barValues(wrapper, '.hbar-chart__value')).toEqual([9000, 6000])
    expect(barSum(wrapper, '.bar-chart__bar title')).toBe(15000)
    expect(barSum(wrapper, '.hbar-chart__value')).toBe(15000)
  })
})
