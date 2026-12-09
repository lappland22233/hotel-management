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
import { reactive } from 'vue'

import { requestJson } from '@/shared/api-client'

/** 单条汇率，字段与契约 `ExchangeRate` 一致 */
export interface ExchangeRate {
  /** 目标币种，ISO 4217 三字母大写 */
  currency: string
  /** 1 CNY 可兑换的该币种数量 */
  ratePerCny: number
  updatedAt: string
}

/** `GET /admin/exchange-rates` 的响应体 */
export interface ExchangeRateSnapshot {
  baseCurrency: string
  rates: ExchangeRate[]
}

interface ExchangeRatesState {
  /** 基准币种，契约固定为 CNY */
  baseCurrency: string
  rates: ExchangeRate[]
  /** 顶栏选择的展示币种；null 表示按各记录本币展示 */
  displayCurrency: string | null
  loaded: boolean
  loading: boolean
  error: string | null
}

const DEFAULT_BASE_CURRENCY = 'CNY'

const state = reactive<ExchangeRatesState>({
  baseCurrency: DEFAULT_BASE_CURRENCY,
  rates: [],
  displayCurrency: null,
  loaded: false,
  loading: false,
  error: null,
})

/** 只读快照，供组件在模板中直接绑定 */
export function useExchangeRates(): Readonly<ExchangeRatesState> {
  return state
}

/** 写入汇率快照（加载成功与测试都用这个入口） */
export function setExchangeRates(snapshot: ExchangeRateSnapshot): void {
  state.baseCurrency = snapshot.baseCurrency || DEFAULT_BASE_CURRENCY
  state.rates = Array.isArray(snapshot.rates) ? snapshot.rates : []
  state.loaded = true
  state.error = null
  // 已选币种被移除时回落到本币，避免展示一个没有汇率的币种
  if (state.displayCurrency && !state.rates.some((r) => r.currency === state.displayCurrency)) {
    state.displayCurrency = null
  }
}

/** 设置展示币种；传 null 表示本币 */
export function setDisplayCurrency(currency: string | null): void {
  state.displayCurrency = currency
}

/** 读取某币种相对 CNY 的汇率；基准币种视为 1，未配置返回 null */
export function ratePerCny(currency: string): number | null {
  if (!currency) {
    return null
  }
  if (currency === state.baseCurrency) {
    return 1
  }
  const found = state.rates.find((item) => item.currency === currency)
  if (!found || !Number.isFinite(found.ratePerCny) || found.ratePerCny <= 0) {
    return null
  }
  return found.ratePerCny
}

/** 可选的展示币种：本币 + 已配置汇率的币种 */
export function selectableCurrencies(): string[] {
  return [state.baseCurrency, ...state.rates.map((item) => item.currency)]
}

export type ConversionResult =
  /** 无需换算或换算成功 */
  | { kind: 'native' | 'converted'; amountCents: number; currency: string }
  /** 缺少汇率，调用方必须回落为本币展示 */
  | { kind: 'missing'; amountCents: null; currency: string }

/**
 * 分金额换算。
 * 先折算为 CNY（基准币种），再折算为目标币种；任一环节缺汇率都返回 `missing`，
 * 绝不按 1:1 静默换算。
 */
export function convertCents(
  amountCents: number,
  from: string,
  to: string | null | undefined,
): ConversionResult {
  const target = to ?? null
  if (!target || target === from) {
    return { kind: 'native', amountCents, currency: from }
  }
  const fromRate = ratePerCny(from)
  const toRate = ratePerCny(target)
  if (fromRate === null || toRate === null) {
    return { kind: 'missing', amountCents: null, currency: target }
  }
  const cnyCents = amountCents / fromRate
  return { kind: 'converted', amountCents: Math.round(cnyCents * toRate), currency: target }
}

/** 加载汇率；已加载且不强制刷新时直接复用，避免每个页面重复请求 */
export async function loadExchangeRates(force = false): Promise<void> {
  if (state.loading || (state.loaded && !force)) {
    return
  }
  state.loading = true
  state.error = null
  try {
    const snapshot = await requestJson<ExchangeRateSnapshot>('/admin/exchange-rates')
    setExchangeRates(snapshot)
  } catch (error) {
    state.error = error instanceof Error ? error.message : '汇率加载失败'
  } finally {
    state.loading = false
  }
}

/** 退出登录或测试隔离时重置 */
export function resetExchangeRates(): void {
  state.baseCurrency = DEFAULT_BASE_CURRENCY
  state.rates = []
  state.displayCurrency = null
  state.loaded = false
  state.loading = false
  state.error = null
}
