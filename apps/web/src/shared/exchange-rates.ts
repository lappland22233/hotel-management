/**
 * 汇率与本币展示偏好（全局单例状态）。
 *
 * 契约（`apps/api/API.md`「汇率与本币换算」）：
 * - 入库金额始终是门店本币的整数分，汇率只用于展示换算；
 * - `ratePerCny` 表示 1 CNY 可兑换的目标币种数量；
 * - **汇率缺失时不得按 1:1 换算**，必须回落为本币展示并提示。
 *
 * `MoneyText` 只读取该状态并做纯换算，真正的加载由 `AdminLayout` 触发，避免组件各自请求。
 */

/*
 * 模块补充说明（shared/exchange-rates.ts）：
 * 1. 维护一个模块级 reactive 单例，保存基准币种、已配置汇率、当前展示币种与加载态；
 * 2. 导出只读快照与若干写操作（设置汇率、切换展示币种、重置），便于组件与测试复用；
 * 3. 提供纯函数换算能力：先折算为 CNY 再折算目标币种，缺汇率时返回 missing 由调用方回落本币；
 * 4. 提供带缓存的加载函数，避免每个页面重复请求汇率接口。
 */
// 引入 Vue 的 reactive：让状态对象具备响应式，组件模板与计算属性可自动追踪变化
import { reactive } from 'vue'

// 引入统一的 JSON 请求方法：内部已处理错误归一化与查询参数拼接
import { requestJson } from '@/shared/api-client'

/** 单条汇率，字段与契约 `ExchangeRate` 一致 */
// 一条记录表示「1 CNY 兑换多少目标币种」，前端据此做展示换算
export interface ExchangeRate {
  /** 目标币种，ISO 4217 三字母大写 */
  // 例如 USD / EUR / JPY，作为汇率表的匹配键
  currency: string
  /** 1 CNY 可兑换的该币种数量 */
  // 必须为正的有限数，非法值在读取时会被判为缺失，避免错误换算
  ratePerCny: number
  // 该汇率的更新时间（ISO 时间字符串），用于界面提示「汇率更新于 …」
  updatedAt: string
}

/** `GET /admin/exchange-rates` 的响应体 */
// 接口一次性返回基准币种与全部可用汇率，前端只需一次请求即可完成初始化
export interface ExchangeRateSnapshot {
  // 基准币种（契约固定为 CNY），换算时先折算到该币种
  baseCurrency: string
  // 可用汇率列表，可能为空（无外部币种配置）
  rates: ExchangeRate[]
}

// 状态内部结构：除对外暴露的字段外，还包含加载态与错误信息，供界面展示骨架屏与重试入口
interface ExchangeRatesState {
  /** 基准币种，契约固定为 CNY */
  // 换算链路的第一站：任意币种先折算成基准币种，再折算目标币种
  baseCurrency: string
  // 已配置的汇率列表，作为 ratePerCny 查询的数据源
  rates: ExchangeRate[]
  /** 顶栏选择的展示币种；null 表示按各记录本币展示 */
  // 用户偏好：选择某币种后，金额组件会把金额换算成该币种显示
  displayCurrency: string | null
  // 是否已完成过一次成功加载：用于判断能否复用缓存、是否需要展示加载骨架
  loaded: boolean
  // 是否正在请求中：防止并发重复请求，并驱动加载指示器
  loading: boolean
  // 最近一次加载失败的错误文案；null 表示无错误
  error: string | null
}

// 基准币种常量：契约固定 CNY，用于初始化与重置，避免在多处硬编码字符串
const DEFAULT_BASE_CURRENCY = 'CNY'

// 模块级单例状态：所有组件共享同一份汇率与展示偏好，切换币种可全局立即生效
const state = reactive<ExchangeRatesState>({
  // 初始基准币种为 CNY，等待接口返回后覆盖
  baseCurrency: DEFAULT_BASE_CURRENCY,
  // 初始无汇率数据，由 loadExchangeRates 填充
  rates: [],
  // 初始按各记录本币展示，避免未加载完成时展示错误的换算结果
  displayCurrency: null,
  // 初始未加载
  loaded: false,
  // 初始不在加载中
  loading: false,
  // 初始无错误
  error: null,
})

/** 只读快照，供组件在模板中直接绑定 */
// 返回类型标注为 Readonly，仅约束调用方不要直接改状态，写操作统一走下方导出的函数
export function useExchangeRates(): Readonly<ExchangeRatesState> {
  // 直接返回响应式单例，组件读取即可建立依赖
  return state
}

/** 写入汇率快照（加载成功与测试都用这个入口） */
// 入参为接口响应体；该函数同时负责把状态标记为已加载并清理错误
export function setExchangeRates(snapshot: ExchangeRateSnapshot): void {
  // 基准币种以后端为准，缺失时回落默认值，避免换算链路失去基准
  state.baseCurrency = snapshot.baseCurrency || DEFAULT_BASE_CURRENCY
  // 汇率列表做数组校验，防止后端异常返回 null/非数组导致后续 map 报错
  state.rates = Array.isArray(snapshot.rates) ? snapshot.rates : []
  // 标记已成功加载，使后续调用可复用缓存
  state.loaded = true
  // 清空历史错误，表示当前数据可用
  state.error = null
  // 已选币种被移除时回落到本币，避免展示一个没有汇率的币种
  if (state.displayCurrency && !state.rates.some((r) => r.currency === state.displayCurrency)) {
    // 置为 null 即回到「按各记录本币展示」
    state.displayCurrency = null
  }
}

/** 设置展示币种；传 null 表示本币 */
// 顶栏币种选择器调用此函数，改变全局金额展示币种
export function setDisplayCurrency(currency: string | null): void {
  // 直接写入偏好；换算与回落逻辑由 convertCents 负责，这里保持简单
  state.displayCurrency = currency
}

/** 读取某币种相对 CNY 的汇率；基准币种视为 1，未配置返回 null */
// 返回 null 表示「没有可用汇率」，调用方必须回落为本币展示，严禁按 1:1 换算
export function ratePerCny(currency: string): number | null {
  // 空字符串等无效入参直接判定为无汇率
  if (!currency) {
    // 无汇率
    return null
  }
  // 基准币种自身汇率为 1（1 CNY = 1 CNY），无需查表
  if (currency === state.baseCurrency) {
    // 返回 1 参与后续折算
    return 1
  }
  // 在已配置汇率中查找目标币种
  const found = state.rates.find((item) => item.currency === currency)
  // 未找到、或汇率不是有限正数（NaN/Infinity/0/负数）都视为缺失，防止除零与荒谬换算
  if (!found || !Number.isFinite(found.ratePerCny) || found.ratePerCny <= 0) {
    // 无有效汇率
    return null
  }
  // 返回有效汇率
  return found.ratePerCny
}

/** 可选的展示币种：本币 + 已配置汇率的币种 */
// 供顶栏下拉框渲染选项；本币始终在首位，符合「默认按本币展示」的业务习惯
export function selectableCurrencies(): string[] {
  // 保持契约顺序：基准币种固定在首位，其后按接口返回顺序追加各币种
  return [state.baseCurrency, ...state.rates.map((item) => item.currency)]
}

// 换算结果类型：用判别式联合表达「无需换算/换算成功」与「缺汇率」两种情况
export type ConversionResult =
  /** 无需换算或换算成功 */
  // native 表示金额本来就是目标币种；converted 表示已完成换算；两者都带有效金额与币种
  | { kind: 'native' | 'converted'; amountCents: number; currency: string }
  /** 缺少汇率，调用方必须回落为本币展示 */
  // amountCents 显式为 null，强制调用方处理缺失分支，避免误把 undefined 当 0
  | { kind: 'missing'; amountCents: null; currency: string }

/**
 * 分金额换算。
 * 先折算为 CNY（基准币种），再折算为目标币种；任一环节缺汇率都返回 `missing`，
 * 绝不按 1:1 静默换算。
 */
// 入参：金额（整数分）、源币种、目标币种（null/undefined 表示保持本币）；返回判别式结果
export function convertCents(
  amountCents: number,
  from: string,
  to: string | null | undefined,
): ConversionResult {
  // 归一化目标币种：undefined 与 null 都视为「不换算」
  const target = to ?? null
  // 未指定目标币种或目标与源相同：原样返回，避免无意义的折算误差
  if (!target || target === from) {
    // native 表示金额与币种都无需变化
    return { kind: 'native', amountCents, currency: from }
  }
  // 读取源币种相对 CNY 的汇率
  const fromRate = ratePerCny(from)
  // 读取目标币种相对 CNY 的汇率
  const toRate = ratePerCny(target)
  // 任一缺失即无法换算：按契约返回 missing，由调用方回落本币展示并提示
  if (fromRate === null || toRate === null) {
    // 明确告知缺失，amountCents 置 null 防止被误用
    return { kind: 'missing', amountCents: null, currency: target }
  }
  // 第一步：换算成 CNY 分金额（源币种金额 / 源币种汇率）
  const cnyCents = amountCents / fromRate
  // 第二步：折算为目标币种并四舍五入取整分，保持金额始终是整数分
  return { kind: 'converted', amountCents: Math.round(cnyCents * toRate), currency: target }
}

/** 加载汇率；已加载且不强制刷新时直接复用，避免每个页面重复请求 */
// 入参 force 为 true 时忽略缓存强制刷新（如手动点「刷新汇率」）
export async function loadExchangeRates(force = false): Promise<void> {
  // 正在请求中则直接返回，避免并发重复请求；已加载且未要求刷新时也直接返回
  if (state.loading || (state.loaded && !force)) {
    // 复用现有数据
    return
  }
  // 标记加载中，既防止重入也让界面展示加载态
  state.loading = true
  // 清空上一次的错误，避免加载期间仍展示旧错误
  state.error = null
  // 通过 try/finally 保证无论成功失败都会复位 loading
  try {
    // 请求汇率接口，泛型声明期望的响应结构
    const snapshot = await requestJson<ExchangeRateSnapshot>('/admin/exchange-rates')
    // 写入快照：同时完成校验、去脏数据与已选币种回落
    setExchangeRates(snapshot)
  } catch (error) {
    // 失败时记录可展示文案：优先用错误对象 message，非 Error 类型时用兜底文案
    state.error = error instanceof Error ? error.message : '汇率加载失败'
  } finally {
    // 无论成功失败都复位加载态
    state.loading = false
  }
}

/** 退出登录或测试隔离时重置 */
// 把单例恢复到初始状态，避免上一个账号/上一轮测试的汇率与偏好残留
export function resetExchangeRates(): void {
  // 基准币种回到默认 CNY
  state.baseCurrency = DEFAULT_BASE_CURRENCY
  // 清空汇率列表，防止用旧汇率换算新数据
  state.rates = []
  // 清空展示币种偏好，回到按本条记录本币展示
  state.displayCurrency = null
  // 复位已加载标记，使下次进入后台会重新拉取
  state.loaded = false
  // 复位加载态，防止卡在 loading 导致后续请求被短路
  state.loading = false
  // 清空错误信息
  state.error = null
}
