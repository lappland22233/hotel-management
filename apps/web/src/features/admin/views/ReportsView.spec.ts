/*
 * 【测试目标详述】营收报表页 ReportsView 的端到端契约（stub fetch，真实走 api-client 与 admin-api）：
 * 1) 默认区间为「本月初至今天」，按酒店时区计算；渲染 KPI（总金额、房晚、预订数）与两个图表（按日、按房型）；
 * 2) 交互：切换展示币种或日期区间都会重新查询，并带上 displayCurrency / from / to；
 *    导出带当前筛选与 format=csv，文件名按区间命名；竞态保护——慢的旧响应不得覆盖新筛选的结果；
 * 3) 状态文案：空数据、400（区间不合法）、403（缺 report:view）、网络异常必须互不混淆；
 * 4) 币种口径：报表币种即门店本币，默认原样展示且不标注估算；只有手动选择其他币种才换算并标注「估算」；
 *    币种下拉必须包含报表币种（即使汇率表里没有它）；切换门店会重置手动币种，默认跟随新门店的报表币种；
 * 5) 后端折算（converted）：KPI 与图表都用后端给的折算总额，绝不用前端缓存汇率重算；
 *    图表按比例缩放并用最大余数法补齐尾差，合计必须严格等于 converted.totalCents（不得多出 1 分）；
 * 6) totalCents 为 0 时不得出现 NaN / Infinity，也不得除零。
 */
/**
 * 营收报表页测试。
 *
 * 用 stub `fetch`（真实走 `api-client` 与 `admin-api`）验证：
 * 默认区间、筛选变化触发新请求、导出 URL 参数与文件名、空态与 400/403/网络失败文案、
 * 竞态保护（慢的旧响应不覆盖新结果），以及默认展示币种跟随报表币种（门店本币）。
 */
// 引入 vitest 原语与 vi（stub fetch、spy 下载与 URL 方法）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// 引入 enableAutoUnmount（自动卸载组件）与 flushPromises、mount
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
// 引入 VueWrapper 类型供辅助函数使用
import type { VueWrapper } from '@vue/test-utils'
// 引入 Element Plus 插件
import ElementPlus from 'element-plus'
// 引入两个组件引用：日期区间选择器与币种下拉，用例直接驱动其 v-model
import { ElDatePicker, ElSelect } from 'element-plus'

// 被测页面：营收报表页
import ReportsView from './ReportsView.vue'
// 导入门店 store 的重置与切换：报表币种跟随当前门店
import { resetHotelStore, setCurrentHotel } from '../hotel-store'
// 导入汇率全局状态的重置与设置，用于验证「缓存汇率不得用于报表换算」
import { resetExchangeRates, setExchangeRates } from '@/shared/exchange-rates'
// 导入统一金额格式化函数，断言展示文本יץóng文本与全站口径一致
import { formatCurrency } from '@/shared/money'
// 导入酒店时区「今天」，默认区间右端和后 end 依赖它
import { hotelToday } from '@/shared/hotel-date'

// mock 会话模块：当前用户为门店经理（拥有 report:view）
vi.mock('@/features/auth/session', () => ({
  // 当前用户
  currentUser: () => ({
    // 用户 ID
    id: 's1',
    // 账号
    username: 'manager',
    // 姓名
    displayName: '张经理',
    // 角色：经理
    role: 'manager',
    // 所属门店 h1
    hotelId: 'h1',
    // 结束用户对象
  }),
  // CSRF 令牌
  currentCsrfToken: () => 'csrf',
  // 已认证会话状态
  useSession: () => ({ user: null, csrfToken: null, status: 'authenticated', errorMessage: null }),
  // 恢复会话
  restoreSession: vi.fn(),
  // 登录
  login: vi.fn(),
  // 退出登录
  logout: vi.fn(),
  // 重置会话
  resetSession: vi.fn(),
  // 结束 mock 工厂
}))

// 请求记录类型：保存每次 fetch 的 URL 与 init
interface FetchCall {
  // 请求地址
  url: string
  // 请求初始化参数
  init: RequestInit | undefined
}

// 用例级请求记录，stubFetch 把每次调用 push 进来
const calls: FetchCall[] = []
/** 依次消费的报表响应；用尽后回落到默认报表 */
// 依次消费的报表响应；用尽后回落到默认报表
let revenueResponses: Array<() => Response | Promise<Response>> = []
/** `GET /admin/hotels` 的响应体；切店用例需要多门店 */
// 默认返回单一门店 h1，币种 CNY
let hotelsBody: unknown = [{ id: 'h1', name: '示例酒店', enabled: true, currency: 'CNY' }]

// 标准报表夹具（本币 CNY，覆盖 1 月整月）
const report = {
  // 门店 ID
  hotelId: 'h1',
  // 报表币种（即门店本币）
  currency: 'CNY',
  // 区间起始日
  from: '2027-01-01',
  // 区间截止日
  to: '2027-01-31',
  // 总房晚数
  nights: 120,
  // 总预订数
  reservations: 40,
  // 总金额（分）= 120,000.00 元
  totalCents: 12000000,
  // 按日分组
  byDate: [
    // 1 月 1 日：10 晚 / 10,000.00 元
    { date: '2027-01-01', nights: 10, amountCents: 1000000 },
    // 1 月 2 日：5 晚 / 5,000.00 元
    { date: '2027-01-02', nights: 5, amountCents: 500000 },
    // 结束按日分组
  ],
  // 按房型分组
  byRoomType: [
    // 高级大床房：80 晚 / 80,000.00 元
    { roomTypeId: 'rt1', roomTypeName: '高级大床房', nights: 80, amountCents: 8000000 },
    // 标准双床房：40 晚 / 40,000.00 元
    { roomTypeId: 'rt2', roomTypeName: '标准双床房', nights: 40, amountCents: 4000000 },
    // 结束按房型分组
  ],
  // 结束夹具
}

// 构造 JSON 响应：同时实现 json 与 text，兼容组件的两种读取方式
function jsonResponse(body: unknown, status = 200): Response {
  // 对象字面量
  return {
    // ok 由状态码推导
    ok: status >= 200 && status < 300,
    // 保留状态码
    status,
    // 空响应头
    headers: new Headers(),
    // json 返回预设 body
    json: async () => body,
    // text 返回序列化后的 body
    text: async () => JSON.stringify(body),
    // 类型断言为 Response
  } as unknown as Response
}

// 构造 CSV 响应（导出接口使用）
function csvResponse(body: string): Response {
  // 对象字面量
  return {
    // 成功响应
    ok: true,
    // 状态 200
    status: 200,
    // 空响应头
    headers: new Headers(),
    // json 返回空对象（导出走 text 分支）
    json: async () => ({}),
    // text 返回 CSV 文本
    text: async () => body,
    // 类型断言为 Response
  } as unknown as Response
}

// 安装按 URL 分派的 fetch stub：门店、导出、报表三类接口各返回各自响应
function stubFetch(): void {
  // 替换全局 fetch
  vi.stubGlobal(
    // 指定全局名
    'fetch',
    // 桩函数：记录调用并按路径分派
    vi.fn(async (input: string, init?: RequestInit) => {
      // 构造并保存本次调用记录
      const call: FetchCall = { url: String(input), init }
      // 累积到 calls
      calls.push(call)
      // 解析路径，便于分派
      const path = new URL(call.url, 'http://localhost').pathname
      // 命中门店列表接口
      if (path.endsWith('/admin/hotels')) {
        // 返回 hotelsBody（切店用例会替换成多门店）
        return jsonResponse(hotelsBody)
        // 结束 if
      }
      // 命中导出接口
      if (path.endsWith('/admin/reports/revenue/export')) {
        // 返回 CSV 响应
        return csvResponse('date,amount\n2027-01-01,10000')
        // 结束 if
      }
      // 命中报表接口
      if (path.endsWith('/admin/reports/revenue')) {
        // 按顺序消费用例预设的响应工厂
        const handler = revenueResponses.shift()
        // 有预设就用预设，否则回落到默认报表
        return handler ? handler() : jsonResponse(report)
        // 结束 if
      }
      // 其余接口返回空对象，保证页面初始化不报错
      return jsonResponse({})
      // 结束桩函数
    }),
    // 结束 stubGlobal
  )
  // 结束 stubFetch
}

/** 报表请求（不含导出与门店）的 URL 列表 */
// 报表请求（不含导出与门店）的 URL 列表
function revenueCalls(): URL[] {
  // 遍历所有调用
  return (
    calls
      // 解析成 URL
      .map((call) => new URL(call.url, 'http://localhost'))
      // 只保留报表接口
      .filter((url) => url.pathname.endsWith('/admin/reports/revenue'))
  )
  // 结束 revenueCalls
}

// 导出请求的 URL 列表
function exportCalls(): URL[] {
  // 遍历所有调用
  return (
    calls
      // 解析成 URL
      .map((call) => new URL(call.url, 'http://localhost'))
      // 只保留导出接口
      .filter((url) => url.pathname.endsWith('/admin/reports/revenue/export'))
  )
  // 结束 exportCalls
}

// 挂载共享配置：注册 Element Plus
const global = { plugins: [ElementPlus] }

/**
 * 每个用例结束后卸载组件：
 * 报表页注册了 `watchCurrentHotel`，残留实例会在下一个用例重置门店时发请求，
 * 导致用例之间互相污染（请求计数与响应队列都会串）。
 */
// 每个用例结束后自动卸载组件：报表页注册了 watchCurrentHotel，残留实例会在下一个用例重置门店时发请求
enableAutoUnmount(afterEach)

// 挂载报表页并等待初始化请求完成
async function mountView() {
  // 挂载组件
  const wrapper = mount(ReportsView, { global })
  // 等待门店、报表等初始化请求落地
  await flushPromises()
  // 返回 wrapper
  return wrapper
  // 结束 mountView
}

/** 报表总金额的展示节点（`MoneyText` 是页面唯一的金额出口，带 data-* 便于断言） */
// 报表总金额的展示节点（MoneyText 是页面唯一的金额出口，带 data-* 便于断言）
function moneyText(wrapper: VueWrapper) {
  // 定位金额节点
  return wrapper.find('.money-text')
  // 结束 moneyText
}

/** 打开币种下拉并读取选项文案（选项挂在 body 上的浮层里） */
// 打开币种下拉并读取选项文案（选项挂在 body 上的浮层里）
async function openCurrencyOptions(wrapper: VueWrapper): Promise<string[]> {
  // 定位唯一的币种下拉
  const select = wrapper.findComponent(ElSelect)
  // 点击下拉触发器
  await select.find('.el-select__wrapper').trigger('click')
  // 等待浮层渲染
  await flushPromises()
  // 读取浮层里全部候选项的文案
  return Array.from(document.body.querySelectorAll('.el-select-dropdown__item')).map(
    // 去空格后的文本
    (item) => item.textContent?.trim() ?? '',
    // 结束映射
  )
  // 结束 openCurrencyOptions
}

// 每个用例前重置请求记录、响应队列与各类全局状态
beforeEach(() => {
  // 清空请求记录
  calls.length = 0
  // 清空响应队列
  revenueResponses = []
  // 门店列表重置为单一门店 h1
  hotelsBody = [{ id: 'h1', name: '示例酒店', enabled: true, currency: 'CNY' }]
  // 重置门店 store（清空当前门店与列表）
  resetHotelStore()
  // 先把门店上下固定下来：否则 `loadHotels()` 落定门店时会再触发一次重查询，
  // 请求计数与响应队列都会与用例意图错位
  // 固定当前门店为 h1
  setCurrentHotel('h1')
  // 重置汇率全局状态（避免上一个用例的汇率残留）
  resetExchangeRates()
  // 安装 fetch stub
  stubFetch()
  // 结束 beforeEach
})

// 每个用例后清理全局打桩与状态
afterEach(() => {
  // 还原 fetch 等全局替换
  vi.unstubAllGlobals()
  // 还原所有 spyOn
  vi.restoreAllMocks()
  // 重置门店 store
  resetHotelStore()
  // 重置汇率全局状态
  resetExchangeRates()
  // 结束 afterEach
})

// 分组：ReportsView 默认区间、筛选、导出、状态与币种
describe('ReportsView', () => {
  // 用例：默认按「本月初至今天」查询，并渲染 KPI 与图表
  it('默认按「本月初至今天」查询，并渲染 KPI 与图表', async () => {
    // 挂载报表页
    const wrapper = await mountView()

    // 酒店时区的今天
    const today = hotelToday()
    // 取第一次报表请求
    const url = revenueCalls()[0]
    // 断言：区间起点为本月 1 日，即 today 的年月拼上 -01
    expect(url?.searchParams.get('from')).toBe(`${today.slice(0, 7)}-01`)
    // 断言：区间终点为酒店今天
    expect(url?.searchParams.get('to')).toBe(today)

    // 断言：渲染页面标题「营收报表」
    expect(wrapper.text()).toContain('营收报表')
    // 总金额走 MoneyText，房晚数与预订数走 toLocaleString
    // 断言：总金额按统一格式化口径展示（12000000 分 → ¥120,000.00）
    expect(wrapper.text()).toContain(formatCurrency(12000000, 'CNY'))
    // 断言：展示总房晚 120
    expect(wrapper.text()).toContain('120')
    // 断言：展示总预订 40
    expect(wrapper.text()).toContain('40')
    // 两个图表都有 role="img" 与含关键数据的 aria-label
    // 取出两个带 role=img 的 svg（两个图表）
    const charts = wrapper.findAll('svg[role="img"]')
    // 断言：恰好 2 个图表
    expect(charts).toHaveLength(2)
    // 断言：第一个是「按日营收柱状图」
    expect(charts[0]?.attributes('aria-label')).toContain('按日营收柱状图')
    // 断言：第二个是「按房型营收条形图」
    expect(charts[1]?.attributes('aria-label')).toContain('按房型营收条形图')
    // 断言：按日图有 2 根柱子，与 byDate 条数一致
    expect(wrapper.findAll('.bar-chart__bar')).toHaveLength(2)
    // 断言：按房型图有 2 条横条，与 byRoomType 条数一致
    expect(wrapper.findAll('.hbar-chart__bar')).toHaveLength(2)
    // 结束用例
  })

  // 用例：切换展示币种触发新请求并带上 displayCurrency
  it('切换展示币种触发新请求并带上 displayCurrency', async () => {
    // 挂载报表页
    const wrapper = await mountView()
    // 断言：初始只请求了 1 次
    expect(revenueCalls()).toHaveLength(1)

    // 定位币种下拉
    const select = wrapper.findComponent(ElSelect)
    // 驱动 v-model 选择 USD
    select.vm.$emit('update:modelValue', 'USD')
    // 同时触发 change，与用户真实选择一致
    select.vm.$emit('change', 'USD')
    // 等待重查询与渲染
    await flushPromises()

    // 取全部报表请求
    const urls = revenueCalls()
    // 断言：新增了一次请求（共 2 次）
    expect(urls).toHaveLength(2)
    // 断言：第二次请求带上 displayCurrency=USD
    expect(urls[1]?.searchParams.get('displayCurrency')).toBe('USD')
    // 断言：日期区间保持不变，只改了展示币种
    expect(urls[1]?.searchParams.get('from')).toBe(urls[0]?.searchParams.get('from'))
    // 结束用例
  })

  // 用例：切换日期区间触发新请求，参数随区间变化
  it('切换日期区间触发新请求，参数随区间变化', async () => {
    // 挂载报表页
    const wrapper = await mountView()

    // 驱动日期区间选择器的 v-model 为 2 月 1 日至 10 日
    wrapper.findComponent(ElDatePicker).vm.$emit('update:modelValue', ['2027-02-01', '2027-02-10'])
    // 等待重查询与渲染
    await flushPromises()

    // 取全部报表请求
    const urls = revenueCalls()
    // 断言：至少两次请求
    expect(urls.length).toBeGreaterThanOrEqual(2)
    // 取最后一次
    const last = urls[urls.length - 1]
    // 断言：区间起点已变为 2027-02-01
    expect(last?.searchParams.get('from')).toBe('2027-02-01')
    // 断言：区间终点已变为 2027-02-10
    expect(last?.searchParams.get('to')).toBe('2027-02-10')
    // 结束用例
  })

  // 用例：导出带当前筛选与 format=csv，文件名按区间命名
  it('导出带当前筛选与 format=csv，文件名按区间命名', async () => {
    // 挂载报表页
    const wrapper = await mountView()

    // 收集被点击的 a 元素的 download 属性，即下载文件名
    const downloads: string[] = []
    // 拦截锚点点击，记录文件名
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      // 在任何锚点上调用
      this: HTMLAnchorElement,
      // 结束 this 类型 Rutherford
    ) {
      // 记录本次下载的文件名
      downloads.push(this.download)
      // 结束 mockImplementation
    })
    // 伪造 createObjectURL，避免 jsdom 缺少实现
    const createObjectURL = vi.fn(() => 'blob:mock-report')
    // 把两个方法挂到 URL 全局对象上
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() })

    // 定位「导出 CSV」按钮
    const button = wrapper.findAll('button').find((item) => item.text().includes('导出 CSV'))
    // 断言：按钮存在
    expect(button).toBeDefined()
    // 点击导出
    await button!.trigger('click')
    // 等待导出请求与下载完成
    await flushPromises()

    // 取第一次导出请求
    const url = exportCalls()[0]
    // 断言：查询串带 format=csv
    expect(url?.searchParams.get('format')).toBe('csv')
    // 断言：from 与报表请求一致（导出沿用当前筛选）
    expect(url?.searchParams.get('from')).toBe(revenueCalls()[0]?.searchParams.get('from'))
    // 断言：to 也与报表请求一致
    expect(url?.searchParams.get('to')).toBe(revenueCalls()[0]?.searchParams.get('to'))

    // 取出报表请求的 from
    const from = revenueCalls()[0]?.searchParams.get('from')
    // 取出报表请求的 to
    const to = revenueCalls()[0]?.searchParams.get('to')
    // 断言：下载文件名按区间命名，便于归档
    expect(downloads).toEqual([`营收报表-${from}-${to}.csv`])
    // 断言：确实创建了对象 URL（走 Blob 下载）
    expect(createObjectURL).toHaveBeenCalled()
    // 结束用例
  })

  // 用例：空结果显示空态，不画空坐标轴
  it('空结果显示空态，不画空坐标轴', async () => {
    // 预设响应：各项为 0 且分组为空
    revenueResponses = [
      // 响应工厂
      () =>
        // 构造空报表
        jsonResponse({
          // 沿用标准夹具的头部字段
          ...report,
          // 房晚为 0
          nights: 0,
          // 预订数为 0
          reservations: 0,
          // 总金额为 0
          totalCents: 0,
          // 按日分组为空
          byDate: [],
          // 按房型分组为空
          byRoomType: [],
          // 结束报表构造
        }),
      // 结束响应队列
    ]

    // 挂载报表页
    const wrapper = await mountView()

    // 断言：展示空态文案「该区间内还没有营收数据」
    expect(wrapper.text()).toContain('该区间内还没有营收数据')
    // 断言：没有参与绘图的 svg[role=img]（空态插画带 aria-hidden，允许存在）
    const chartSvgs = wrapper
      .findAll('svg[role="img"]')
      .filter((node) => node.attributes('aria-hidden') !== 'true')
    expect(chartSvgs).toHaveLength(0)
    // 结束用例
  })

  // 用例：400 时提示日期区间不合法
  it('400 时提示日期区间不合法', async () => {
    // 预设 400 校验错误响应
    revenueResponses = [
      // 后端提示起始日晚于截止日
      () => jsonResponse({ code: 'VALIDATION_ERROR', message: '起始日晚于截止日' }, 400),
      // 结束响应队列
    ]

    // 挂载报表页
    const wrapper = await mountView()

    // 断言：展示统一的「请求失败」标题
    expect(wrapper.text()).toContain('请求失败')
    // 断言：给出可操作的原因「日期区间不合法」
    expect(wrapper.text()).toContain('日期区间不合法')
    // 结束用例
  })

  // 用例：403 时提示缺少 report:view 权限
  it('403 时提示缺少 report:view 权限', async () => {
    // 预设 403 无权限响应
    revenueResponses = [() => jsonResponse({ code: 'FORBIDDEN', message: '无权限' }, 403)]

    // 挂载报表页
    const wrapper = await mountView()

    // 断言：明确提示没有查看营收报表的权限，而不是通用错误
    expect(wrapper.text()).toContain('没有查看营收报表的权限')
    // 结束用例
  })

  // 用例：网络失败与 400/403 文案区分
  it('网络失败与 400/403 文案区分', async () => {
    // 预设网络失败
    revenueResponses = [
      // 响应工厂抛错
      () => {
        // 抛 TypeError 模拟断网
        throw new TypeError('Failed to fetch')
        // 结束抛错函数
      },
      // 结束响应队列
    ]

    // 挂载报表页
    const wrapper = await mountView()

    // 断言：提示「网络异常」
    expect(wrapper.text()).toContain('网络异常')
    // 断言：不混淆为日期区间不合法
    expect(wrapper.text()).not.toContain('日期区间不合法')
    // 断言：也不混淆为权限不足
    expect(wrapper.text()).not.toContain('没有查看营收报表的权限')
    // 结束用例
  })

  // 用例：慢的旧响应不会覆盖新筛选的结果（竞态保护）
  it('慢的旧响应不会覆盖新筛选的结果（竞态保护）', async () => {
    // 保存第一次请求的 resolve 句柄，稍后手动放行
    let releaseFirst: (response: Response) => void = () => undefined
    // 预设两次响应：第一次挂起、第二次立即返回
    revenueResponses = [
      // 第一次响应构造函数
      () =>
        // 返回一个挂起的 Promise
        new Promise<Response>((resolve) => {
          // 保存 resolve，供稍后放行
          releaseFirst = resolve
          // 结束 Promise 构造
        }),
      // 第二次响应：金额为 999900 分
      () => jsonResponse({ ...report, totalCents: 999900 }),
      // 结束响应队列
    ]

    // 挂载报表页
    const wrapper = await mountView()
    // 第一次请求未返回，界面仍在加载
    // 断言：展示加载中
    expect(wrapper.text()).toContain('加载中')

    // 定位币种下拉
    const select = wrapper.findComponent(ElSelect)
    // 驱动选择 USD，触发第二次请求
    select.vm.$emit('update:modelValue', 'USD')
    // 同时触发 change
    select.vm.$emit('change', 'USD')
    // 等待第二次请求返回
    await flushPromises()

    // 新请求先回来，界面显示新结果
    // 断言：展示第二次请求的金额
    expect(wrapper.text()).toContain(formatCurrency(999900, 'CNY'))

    // 旧请求随后返回，必须被丢弃
    // 放行第一次请求（返回旧报表）
    releaseFirst(jsonResponse(report))
    // 等待界面更新
    await flushPromises()
    // 断言：仍是新结果
    expect(wrapper.text()).toContain(formatCurrency(999900, 'CNY'))
    // 断言：绝不能回退成旧金额 12000000
    expect(wrapper.text()).not.toContain(formatCurrency(12000000, 'CNY'))
    // 结束用例
  })

  // 用例：USD 门店报表默认按报表币种展示，不出现 CNY 换算
  it('USD 门店报表默认按报表币种展示，不出现 CNY 换算', async () => {
    // 预设响应：报表币种为 USD
    revenueResponses = [() => jsonResponse({ ...report, currency: 'USD' })]

    // 挂载报表页
    const wrapper = await mountView()

    // 取金额展示节点
    const money = moneyText(wrapper)
    // 断言：原生币种为 USD
    expect(money.attributes('data-native-currency')).toBe('USD')
    // 断言：展示币种也是 USD（默认跟随报表币种）
    expect(money.attributes('data-currency')).toBe('USD')
    // 断言：没有发生换算，故不标注估算
    expect(money.attributes('data-estimated')).toBe('false')
    // 断言：金额按 USD 格式化展示
    expect(wrapper.text()).toContain(formatCurrency(12000000, 'USD'))
    // KPI 与两个图表的刻度 / aria-label 都不该出现按 CNY 换算后的金额
    // 断言：页面没有 CNY 口径的金额
    expect(wrapper.text()).not.toContain(formatCurrency(12000000, 'CNY'))
    // 取两个图表
    const charts = wrapper.findAll('svg[role="img"]')
    // 断言：第一个图表的 aria-label 用 USD 金额，无障碍文案与 KPI 同口径
    expect(charts[0]?.attributes('aria-label')).toContain(formatCurrency(12000000, 'USD'))
    // 断言：aria-label 里没有 ¥ 符号
    expect(charts[0]?.attributes('aria-label')).not.toContain('¥')
    // 下拉占位文案说明当前报表币种
    // 断言：下拉占位为「USD（本币）」
    expect(wrapper.findComponent(ElSelect).props('placeholder')).toBe('USD（本币）')
    // 结束用例
  })

  // 用例：手动选择 CNY 后才换算并标注「估算」
  it('手动选择 CNY 后才换算并标注「估算」', async () => {
    // 先配置汇率（基准 CNY，1 CNY = 7.2 USD）
    setExchangeRates({
      // 基准币种
      baseCurrency: 'CNY',
      // USD 汇率 7.2
      rates: [{ currency: 'USD', ratePerCny: 7.2, updatedAt: '2027-01-01T00:00:00.000Z' }],
      // 结束汇率配置
    })
    // 报表币种与门店币种无关：切币种不会让服务端改回 CNY
    // 第一次请求（本币）返回 USD 报表
    revenueResponses = [() => jsonResponse({ ...report, currency: 'USD' })]
    // 第二次请求（切 CNY 后）同样返回 USD 报表
    revenueResponses.push(() => jsonResponse({ ...report, currency: 'USD' }))

    // 挂载报表页
    const wrapper = await mountView()
    // 断言：默认展示币种为 USD
    expect(moneyText(wrapper).attributes('data-currency')).toBe('USD')
    // 断言：默认没有估算标注
    expect(wrapper.text()).not.toContain('按设置汇率估算')

    // 手动选择展示币种为 CNY
    wrapper.findComponent(ElSelect).vm.$emit('update:modelValue', 'CNY')
    // 等待重查询与渲染
    await flushPromises()

    // 取金额节点
    const money = moneyText(wrapper)
    // 断言：原生币种仍是 USD（报表本身没变）
    expect(money.attributes('data-native-currency')).toBe('USD')
    // 断言：展示币种变为 CNY，说明发生了前端换算
    expect(money.attributes('data-currency')).toBe('CNY')
    // 断言：标注为估算值（data-estimated=true）
    expect(money.attributes('data-estimated')).toBe('true')
    // 断言：页面出现「按设置汇率估算」提示
    expect(wrapper.text()).toContain('按设置汇率估算')
    // 12000000 分 USD ÷ 7.2 = 1666667 分 CNY
    // 断言：换算金额正确（四舍五入到整数分）
    expect(wrapper.text()).toContain(formatCurrency(Math.round(12000000 / 7.2), 'CNY'))
    // 断言：第二次报表请求带上 displayCurrency=CNY（由页面下发，服务端也会换算）
    expect(revenueCalls()[1]?.searchParams.get('displayCurrency')).toBe('CNY')
    // 结束用例
  })

  // 用例：币种下拉包含报表币种，即便汇率表里没有它
  it('币种下拉包含报表币种，即便汇率表里没有它', async () => {
    // 汇率表只有基准币 CNY，没有门店币种 JPY
    // 汇率表为空
    setExchangeRates({ baseCurrency: 'CNY', rates: [] })
    // 报表币种为 JPY
    revenueResponses = [() => jsonResponse({ ...report, currency: 'JPY' })]

    // 挂载报表页
    const wrapper = await mountView()
    // 展开币种下拉并读取选项
    const options = await openCurrencyOptions(wrapper)

    // 报表币种（本币）排首位，汇率表里的基准币仍在，且不重复
    // 断言：首个选项为「JPY（本币）」
    expect(options[0]).toBe('JPY（本币）')
    // 断言：仍包含 CNY（汇率表基准币）
    expect(options).toContain('CNY')
    // 断言：选项去重后数量不变，避免出现重复币种
    expect(new Set(options).size).toBe(options.length)
    // 结束用例
  })

  // 用例：切换门店后重置手动币种，默认展示新门店的报表币种
  it('切换门店后重置手动币种，默认展示新门店的报表币种', async () => {
    // 配置汇率（1 CNY = 7.2 USD）
    setExchangeRates({
      // 基准币种
      baseCurrency: 'CNY',
      // USD 汇率 7.2
      rates: [{ currency: 'USD', ratePerCny: 7.2, updatedAt: '2027-01-01T00:00:00.000Z' }],
      // 结束汇率配置
    })
    // 门店列表改为两家：CNY 门店与 USD 门店
    hotelsBody = [
      // 上海示例酒店（CNY）
      { id: 'h1', name: '上海示例酒店', enabled: true, currency: 'CNY' },
      // 纽约示例酒店（USD）
      { id: 'h2', name: '纽约示例酒店', enabled: true, currency: 'USD' },
      // 结束门店列表
    ]
    // 三次响应：本币查询、手动切 USD 查询、切店后新门店查询
    revenueResponses = [
      // 本币报表
      () => jsonResponse({ ...report, currency: 'CNY' }),
      // 手动切 USD 后仍返回 CNY 报表
      () => jsonResponse({ ...report, currency: 'CNY' }),
      // 切到 h2 后返回 USD 报表
      () => jsonResponse({ ...report, hotelId: 'h2', currency: 'USD' }),
      // 结束响应队列
    ]

    // 挂载报表页
    const wrapper = await mountView()
    // 定位币种下拉
    const select = wrapper.findComponent(ElSelect)
    // 手动选择 USD
    select.vm.$emit('update:modelValue', 'USD')
    // 等待重查询与渲染
    await flushPromises()

    // 手动选了 USD：CNY 报表按汇率估算展示
    // 取金额节点
    const before = moneyText(wrapper)
    // 断言：原生币种为 CNY
    expect(before.attributes('data-native-currency')).toBe('CNY')
    // 断言：标注为估算
    expect(before.attributes('data-estimated')).toBe('true')
    // 断言：第二次请求带 displayCurrency=USD
    expect(revenueCalls()[1]?.searchParams.get('displayCurrency')).toBe('USD')

    // 切到 USD 门店（与顶栏切店是同一条通路）
    // 断言：切换成功
    expect(setCurrentHotel('h2')).toBe(true)
    // 等待切店引发的重查询
    await flushPromises()

    // 手动选择被重置，默认跟随新门店的报表币种
    // 断言：下拉 modelValue 被清空（无手动选项）
    expect(select.props('modelValue')).toBe('')
    // 取金额节点
    const after = moneyText(wrapper)
    // 断言：原生币种变为新门店的 USD
    expect(after.attributes('data-native-currency')).toBe('USD')
    // 断言：展示币种也是 USD
    expect(after.attributes('data-currency')).toBe('USD')
    // 断言：没有换算，即不标注估算
    expect(after.attributes('data-estimated')).toBe('false')
    // 断言：金额按 USD 展示
    expect(wrapper.text()).toContain(formatCurrency(12000000, 'USD'))
    // 断言：没有 CNY 口径金额
    expect(wrapper.text()).not.toContain(formatCurrency(12000000, 'CNY'))
    // 断言：下拉占位为「USD（本币）」
    expect(wrapper.findComponent(ElSelect).props('placeholder')).toBe('USD（本币）')
    // 重置 + 重查询在同一次 flush 内完成，切店只发一次请求
    // 断言：共 3 次报表请求
    expect(revenueCalls()).toHaveLength(3)
    // 重置后不再回传上一家门店的币种
    // 断言：最后一次请求没有 displayCurrency 参数
    expect(revenueCalls().at(-1)?.searchParams.get('displayCurrency')).toBeNull()
    // 结束用例
  })
  // 结束分组
})

/** 切换展示币种（与服务端返回 `converted` 的场景配合使用） */
// 切换展示币种（与服务端返回 converted 的场景配合使用）
async function selectCurrency(wrapper: VueWrapper, currency: string): Promise<void> {
  const select = wrapper.findComponent(ElSelect)
  // 驱动币种下拉 v-model
  select.vm.$emit('update:modelValue', currency)
  // 同时触发 change 事件
  select.vm.$emit('change', currency)
  // 等待重查询与渲染
  await flushPromises()
}

/** 从「US$15,000.00」这类金额文案里取出「分」，用于校验图表合计 */
// 从「US$15,000.00」这类金额文案里取出「分」，用于校验图表合计
function centsFromText(text: string): number {
  // 去掉所有非数字字符后转数字，再乘 100 得到分并取整
  return Math.round(Number(text.replace(/[^\d.]/g, '')) * 100)
}

/** 某个图表里每根柱子的金额（分），按渲染顺序；柱子文案形如「2027-01-01：US$1,390,000.00」 */
// 逐个柱子取值
function barValues(wrapper: VueWrapper, selector: string): number[] {
  // 遍历匹配到的节点
  return wrapper.findAll(selector).map((node) => {
    // 取节点文本
    const text = node.text()
    // 若含全角冒号，只取冒号后的金额部分（冒号前是日期或房型名）
    const amount = text.includes('：') ? text.slice(text.indexOf('：') + 1) : text
    // 换算成「分」返回
    return centsFromText(amount)
    // 结束映射
  })
}

/** 某个图表里所有柱子金额之和（分） */
// 逐个取分后求和
function barSum(wrapper: VueWrapper, selector: string): number {
  return barValues(wrapper, selector).reduce((sum, value) => sum + value, 0)
}

/** 刷新前的旧汇率：1 CNY = 0.278 USD，用它重算 215,827.34 元会得到 60,000.00 USD */
const STALE_USD_RATE = 0.278

/**
 * 后端已按**当前**汇率折算好的报表：本币 CNY 合计 2,158,273.40 元 → 30,000.00 USD。
 * 分组之和与本币合计一致（契约保证），因此等比缩放后图表合计应等于 `converted.totalCents`。
 */
// 后端已按当前汇率折算好的报表：本币合计 215,827.34 元 → 30,000.00 USD
const convertedReport = {
  // 沿用标准夹具的头部字段
  ...report,
  // 本币合计（分）
  totalCents: 21582734,
  // 按日分组
  byDate: [
    // 1 月 1 日 100,000.00 元
    { date: '2027-01-01', nights: 10, amountCents: 10000000 },
    // 1 月 2 日 115,827.34 元
    { date: '2027-01-02', nights: 5, amountCents: 11582734 },
    // 结束按日分组
  ],
  // 按房型分组
  byRoomType: [
    // 高级大床房 150,000.00 元
    { roomTypeId: 'rt1', roomTypeName: '高级大床房', nights: 80, amountCents: 15000000 },
    // 标准双床房 65,827.34 元
    { roomTypeId: 'rt2', roomTypeName: '标准双床房', nights: 40, amountCents: 6582734 },
    // 结束按房型分组
  ],
  // 后端已折算的结果：币种 USD、汇率 0.139、折算后合计 3,000,000 分
  converted: { currency: 'USD', ratePerCny: 0.139, totalCents: 3000000 },
}

// 分组：后端折算金额（converted）的口径
describe('ReportsView 后端折算金额', () => {
  // 每个用例前准备汇率与两次「后端已折算」响应
  beforeEach(() => {
    // 配置汇率（baseCurrency + rates）
    setExchangeRates({
      // 基准币种 CNY
      baseCurrency: 'CNY',
      // 汇率数组
      rates: [
        // 故意用旧汇率 0.278，验证前端不会用它重算
        { currency: 'USD', ratePerCny: STALE_USD_RATE, updatedAt: '2026-12-01T00:00:00.000Z' },
        // USD 汇率
      ],
      // 结束汇率配置
    })
    // 首次（本币）与切到 USD 后各一次，两次都是同一份「后端已折算」的响应
    // 预设两次响应
    revenueResponses = [() => jsonResponse(convertedReport), () => jsonResponse(convertedReport)]
    // 结束 beforeEach
  })

  // 用例：刷新后 KPI 用 converted.totalCents，不用缓存汇率重算
  it('刷新后 KPI 用 converted.totalCents，不用缓存汇率重算', async () => {
    // 挂载报表页
    const wrapper = await mountView()
    // 手动切到 USD
    await selectCurrency(wrapper, 'USD')

    // 请求确实带上了展示币种，页面数字来自本次响应
    // 断言：最后一次报表请求带 displayCurrency=USD
    expect(revenueCalls().at(-1)?.searchParams.get('displayCurrency')).toBe('USD')

    // 取金额展示节点
    const money = moneyText(wrapper)
    // 断言：KPI 显示后端折算后的 3,000,000 分（US$30,000.00）
    expect(wrapper.text()).toContain(formatCurrency(3000000, 'USD'))
    // 旧缓存汇率（0.278）算出来是 60,000.00 USD，必须完全不出现
    // 断言：页面不出现旧汇率算出的 6,000,000 分
    expect(wrapper.text()).not.toContain(formatCurrency(6000000, 'USD'))
    // 断言：展示币种为 USD
    expect(money.attributes('data-currency')).toBe('USD')
    // 换算发生在后端，前端只是展示，仍保留「估算」标注
    // 断言：仍标注为估算
    expect(money.attributes('data-estimated')).toBe('true')
    // 无障碍文案与 KPI 同口径
    // 取两个图表
    const charts = wrapper.findAll('svg[role="img"]')
    // 断言：按日图的 aria-label 用后端折算金额
    expect(charts[0]?.attributes('aria-label')).toContain(formatCurrency(3000000, 'USD'))
    // 断言：按房型图的 aria-label 也用后端折算金额
    expect(charts[1]?.attributes('aria-label')).toContain(formatCurrency(3000000, 'USD'))
    // 断言：按房型图不得出现旧汇率算出的金额
    expect(charts[1]?.attributes('aria-label')).not.toContain(formatCurrency(6000000, 'USD'))
    // 结束用例
  })

  // 用例：图表金额按比例折算，合计严格等于 KPI（不留取整尾差）
  it('图表金额按比例折算，合计严格等于 KPI（不留取整尾差）', async () => {
    // 挂载报表页
    const wrapper = await mountView()
    // 切到 USD
    await selectCurrency(wrapper, 'USD')

    // 每组金额 = 原值 × converted.totalCents / totalCents，尾差由最大余数法补齐，
    // 因此两个分组的合计都与 KPI 分毫不差（旧实现每组独立四舍五入，允许 ±1 分误差）
    // 断言：按日图所有柱子金额之和严格等于 3,000,000 分
    expect(barSum(wrapper, '.bar-chart__bar title')).toBe(3000000)
    // 断言：按房型图所有横条金额之和同样严格等于 3,000,000 分
    expect(barSum(wrapper, '.hbar-chart__value')).toBe(3000000)
    // 结束用例
  })

  // 用例：没有 converted 时按报表币种原样展示（回归）
  it('没有 converted 时按报表币种原样展示（回归）', async () => {
    // 预设没有 converted、报表币种为 USD 的响应
    revenueResponses = [() => jsonResponse({ ...report, currency: 'USD' })]

    // 挂载报表页
    const wrapper = await mountView()
    // 等待首屏请求落地
    await flushPromises()

    // 取金额展示节点
    const money = moneyText(wrapper)
    // 断言：原生币种为 USD
    expect(money.attributes('data-native-currency')).toBe('USD')
    // 断言：展示币种为 USD（不换算）
    expect(money.attributes('data-currency')).toBe('USD')
    // 断言：不标注估算
    expect(money.attributes('data-estimated')).toBe('false')
    // 断言：金额按 USD 原样展示
    expect(wrapper.text()).toContain(formatCurrency(12000000, 'USD'))
    // 断言：没有「按设置汇率估算」提示
    expect(wrapper.text()).not.toContain('按设置汇率估算')
    // 结束用例
  })

  // 用例：totalCents 为 0 时图表不出现除零或 NaN
  it('totalCents 为 0 时图表不出现除零或 NaN', async () => {
    // 构造合计为 0 但分组仍有一条的报表（最易触发除零）
    const emptyReport = {
      // 沿用已折算夹具的头部字段
      ...convertedReport,
      // 本币合计为 0
      totalCents: 0,
      // 房晚为 0
      nights: 0,
      // 预订数为 0
      reservations: 0,
      // 按日分组保留一条 0 金额的记录
      byDate: [{ date: '2027-01-01', nights: 0, amountCents: 0 }],
      // 按房型分组保留一条 0 金额的记录
      byRoomType: [{ roomTypeId: 'rt1', roomTypeName: '高级大床房', nights: 0, amountCents: 0 }],
      // converted 的合计也为 0
      converted: { currency: 'USD', ratePerCny: 0.139, totalCents: 0 },
      // 结束空报表构造
    }
    // 两次响应都用空报表
    revenueResponses = [() => jsonResponse(emptyReport), () => jsonResponse(emptyReport)]

    // 挂载报表页
    const wrapper = await mountView()
    // 切到 USD，触发折算计算路径
    await selectCurrency(wrapper, 'USD')

    // 断言：页面没有 NaN
    expect(wrapper.text()).not.toContain('NaN')
    // 断言：页面没有 Infinity
    expect(wrapper.text()).not.toContain('Infinity')
    // 断言：金额展示为 0（货币符号正确）
    expect(wrapper.text()).toContain(formatCurrency(0, 'USD'))
    // 断言：按日图合计为 0，比例计算没有崩
    expect(barSum(wrapper, '.bar-chart__bar title')).toBe(0)
    // 断言：按房型图合计也为 0
    expect(barSum(wrapper, '.hbar-chart__value')).toBe(0)
    // 结束用例
  })
  // 结束分组
})

/**
 * 复现线上那 1 分尾差：本币合计 100.00 元，接口与 KPI 都是 150.02 USD，
 * 但按日 / 按房型分组各自四舍五入后加总变成 150.03。
 */
// 复现线上那 1 分尾差的报表：本币合计 100.00 元，接口与 KPI 都是 150.02 USD
const tailDiffReport = {
  // 沿用标准夹具的头部字段
  ...report,
  // 本币合计 10,000 分
  totalCents: 10000,
  // 按日分组：3333 / 3333 / 3334 分
  byDate: [
    // 1 月 1 日
    { date: '2027-01-01', nights: 10, amountCents: 3333 },
    // 1 月 2 日
    { date: '2027-01-02', nights: 5, amountCents: 3333 },
    // 1 月 3 日
    { date: '2027-01-03', nights: 5, amountCents: 3334 },
    // 结束按日分组
  ],
  // 按房型分组：3334 / 3334 / 3332 分
  byRoomType: [
    // 高级大床房
    { roomTypeId: 'rt1', roomTypeName: '高级大床房', nights: 80, amountCents: 3334 },
    // 标准双床房
    { roomTypeId: 'rt2', roomTypeName: '标准双床房', nights: 40, amountCents: 3334 },
    // 商务套房
    { roomTypeId: 'rt3', roomTypeName: '商务套房', nights: 40, amountCents: 3332 },
    // 结束按房型分组
  ],
  // converted：USD，汇率 0.15，折算后合计 15,002 分
  converted: { currency: 'USD', ratePerCny: 0.15, totalCents: 15002 },
}

// 分组：图表尾差分配（最大余数法）
describe('ReportsView 图表尾差分配', () => {
  // 每个用例前配置汇率与两次尾差报表响应
  beforeEach(() => {
    // 配置汇率
    setExchangeRates({
      // 基准币种 CNY
      baseCurrency: 'CNY',
      // USD 汇率 0.15
      rates: [{ currency: 'USD', ratePerCny: 0.15, updatedAt: '2026-12-01T00:00:00.000Z' }],
      // 结束汇率配置
    })
    // 两次响应都用尾差报表
    revenueResponses = [() => jsonResponse(tailDiffReport), () => jsonResponse(tailDiffReport)]
    // 结束 beforeEach
  })

  // 用例：按日与按房型的折算金额合计都严格等于 converted.totalCents
  it('按日与按房型的折算金额合计都严格等于 converted.totalCents', async () => {
    // 挂载报表页
    const wrapper = await mountView()
    // 切到 USD
    await selectCurrency(wrapper, 'USD')

    // KPI 仍是接口给的 150.02 USD
    // 断言：KPI 展示 15,002 分（US$150.02）
    expect(wrapper.text()).toContain(formatCurrency(15002, 'USD'))

    // 两个分组的合计分毫不差，尾差被分配到某一组而不是丢掉
    // 断言：按日图柱子合计严格等于 15,002 分
    expect(barSum(wrapper, '.bar-chart__bar title')).toBe(15002)
    // 断言：按房型图横条合计严格等于 15,002 分
    expect(barSum(wrapper, '.hbar-chart__value')).toBe(15002)

    // 组内保留比例关系：每组与理想值相比误差不超过 1 分
    // 3333/3333/3334 → 5000.167 / 5000.167 / 5001.667，尾差 1 分给小数部分最大的一组
    // 断言：按日图三根柱子为 [5000, 5000, 5002]
    expect(barValues(wrapper, '.bar-chart__bar title')).toEqual([5000, 5000, 5002])
    // 3334/3334/3332 → 5001.667 / 5001.667 / 4998.666，尾差 2 分给小数部分最大的两组
    // （旧实现把最后一组四舍五入成 4999，合计就多出 1 分）
    // 断言：按房型图三条横条为 [5002, 5002, 4998]
    expect(barValues(wrapper, '.hbar-chart__value')).toEqual([5002, 5002, 4998])

    // 旧实现会出现 150.03
    // 断言：页面不出现 150.03
    expect(wrapper.text()).not.toContain('150.03')
    // 断言：也不出现 15,003 分的金额
    expect(wrapper.text()).not.toContain(formatCurrency(15003, 'USD'))
    // 结束用例
  })

  // 用例：折算可整除时每组都是精确值，尾差为 0
  it('折算可整除时每组都是精确值，尾差为 0', async () => {
    // 构造可整除的报表
    const exactReport = {
      // 沿用标准夹具的头部字段
      ...report,
      // 本币合计 10,000 分
      totalCents: 10000,
      // 按日分组：5000 / 5000
      byDate: [
        // 1 月 1 日
        { date: '2027-01-01', nights: 10, amountCents: 5000 },
        // 1 月 2 日
        { date: '2027-01-02', nights: 5, amountCents: 5000 },
        // 结束按日分组
      ],
      // 按房型分组：6000 / 4000
      byRoomType: [
        // 高级大床房
        { roomTypeId: 'rt1', roomTypeName: '高级大床房', nights: 80, amountCents: 6000 },
        // 标准双床房
        { roomTypeId: 'rt2', roomTypeName: '标准双床房', nights: 40, amountCents: 4000 },
        // 结束按房型分组
      ],
      // converted：USD，汇率 0.15，合计 15,000 分
      converted: { currency: 'USD', ratePerCny: 0.15, totalCents: 15000 },
      // 结束报表构造
    }
    // 两次响应都用该报表
    revenueResponses = [() => jsonResponse(exactReport), () => jsonResponse(exactReport)]

    // 挂载报表页
    const wrapper = await mountView()
    // 切到 USD
    await selectCurrency(wrapper, 'USD')

    // 断言：按日图两列为精确值 [7500, 7500]
    expect(barValues(wrapper, '.bar-chart__bar title')).toEqual([7500, 7500])
    // 断言：按房型图两条为精确值 [9000, 6000]
    expect(barValues(wrapper, '.hbar-chart__value')).toEqual([9000, 6000])
    // 断言：按日图合计严格等于 15,000 分
    expect(barSum(wrapper, '.bar-chart__bar title')).toBe(15000)
    // 断言：按房型图合计严格等于 15,000 分
    expect(barSum(wrapper, '.hbar-chart__value')).toBe(15000)
    // 结束用例
  })
  // 结束分组
})
