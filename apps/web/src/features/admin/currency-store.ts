/**
 * 后台币种状态门面（展示币种 + 已配置汇率）。
 *
 * 状态本身与换算法都在 `@/shared/exchange-rates`：`shared/MoneyText.vue` 必须能在
 * 不依赖任何 feature 的前提下完成换算，因此那份 store 才是唯一数据源。
 * 这里只按后台的命名习惯再导出，避免出现第二套汇率状态导致顶栏与表格数字不一致。
 */

/*
 * 模块补充说明（admin/currency-store.ts）：
 * 本文件是纯转发（facade），不含任何状态与逻辑：
 * 1. 后台代码统一从 `@/features/admin/currency-store` 引用，于是命名可按后台语义组织
 *    （useCurrencyStore / resetCurrencyStore），而实现仍只有 shared 那一份；
 * 2. 只做「再导出」，不复制、不包装，因此不存在两份状态不一致的风险；
 * 3. 依赖方向保持为 feature → shared，shared 不反向依赖 feature。
 */
// 逐项再导出汇率相关的读写函数，并给其中两个换成后台更贴近业务的别名
export {
  // 加载汇率（带缓存，force 可强制刷新）：由 AdminLayout 在进入后台时触发
  loadExchangeRates,
  // 查询某币种相对 CNY 的汇率，缺失返回 null（调用方据此回落本币）
  ratePerCny,
  // 重置汇率状态；后台语义下等价于「退出登录/切换门店时清空币种缓存」，故重命名为 resetCurrencyStore
  resetExchangeRates as resetCurrencyStore,
  // 列出可选展示币种（本币 + 已配置汇率币种），供顶栏下拉框渲染
  selectableCurrencies,
  // 设置全局展示币种（null 表示按各记录本币展示）
  setDisplayCurrency,
  /** 测试与「保存汇率后回填」使用 */
  // 直接写入一份汇率快照：保存汇率成功后用它即时回填，避免再发一次请求
  setExchangeRates,
  // 以只读快照形式暴露响应式状态；后台命名习惯为 useCurrencyStore
  useExchangeRates as useCurrencyStore,
} from '@/shared/exchange-rates'
// 仅类型再导出：后台页面需要给汇率对象与响应体标注类型，保持与 shared 契约一致
export type { ExchangeRate, ExchangeRateSnapshot } from '@/shared/exchange-rates'
