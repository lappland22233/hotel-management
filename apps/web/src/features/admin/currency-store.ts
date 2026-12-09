/**
 * 后台币种状态门面（展示币种 + 已配置汇率）。
 *
 * 状态本身与换算法都在 `@/shared/exchange-rates`：`shared/MoneyText.vue` 必须能在
 * 不依赖任何 feature 的前提下完成换算，因此那份 store 才是唯一数据源。
 * 这里只按后台的命名习惯再导出，避免出现第二套汇率状态导致顶栏与表格数字不一致。
 */
export {
  loadExchangeRates,
  ratePerCny,
  resetExchangeRates as resetCurrencyStore,
  selectableCurrencies,
  setDisplayCurrency,
  /** 测试与「保存汇率后回填」使用 */
  setExchangeRates,
  useExchangeRates as useCurrencyStore,
} from '@/shared/exchange-rates'
export type { ExchangeRate, ExchangeRateSnapshot } from '@/shared/exchange-rates'
