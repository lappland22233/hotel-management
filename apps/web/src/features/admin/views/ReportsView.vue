<script setup lang="ts">
/**
 * 营收报表 `/admin/reports`（`report:view`，经理与运维）。
 *
 * - 筛选：日期区间（默认本月初至今天）、展示币种、门店（仅运维可切换）；
 *   展示币种默认跟随报表币种（门店本币），手动选择后才做跨币种估算展示；
 * - KPI：总金额（`MoneyText`）、房晚数、预订数，加载中显示骨架占位；
 * - 图表：`BarChart` 按日金额、`HBarChart` 按房型金额，无数据走 `AsyncSection` 空态；
 * - 导出：`GET /admin/reports/revenue/export?format=csv`，与当前筛选一致，`Blob` 下载。
 *
 * 金额口径：后端返回的 `converted` 已经按**当前**汇率折算好（与 CSV 导出同源）。
 * 只要 `converted.currency` 等于目标展示币种，KPI 与图表就一律采用它，
 * 图表按 `converted.totalCents / totalCents` 等比折算，并用最大余数法（`distributeCents`）
 * 分配四舍五入的尾差，使每个分组的折算金额之和严格等于 KPI——
 * 绝不拿前端缓存的汇率再算一遍：缓存可能是刷新前的旧汇率，
 * 会导致页面与 CSV / 接口对不上（接口 30,000 USD、页面 60,000 USD）。
 *
 * 竞态：切换筛选会连发多次请求，用递增序号丢弃过期响应，避免慢请求覆盖新结果。
 */
// 组合式 API：computed 派生展示数据，ref 保存可变状态，watch 监听筛选变化，onMounted 首屏加载
import { computed, onMounted, ref, watch } from 'vue'
// 按需引入 Element Plus：按钮、日期区间选择器、全局轻提示、下拉框与选项
import { ElButton, ElDatePicker, ElMessage, ElOption, ElSelect } from 'element-plus'

// 通用异步区块容器：统一承载加载骨架、错误重试与空态三种分支
import AsyncSection from '@/shared/AsyncSection.vue'
// 后端统一错误码枚举：用于把 403 / 400 / 网络异常分别翻译成具体文案
import { ErrorCode } from '@/shared/api-client'
// CSV 下载工具：把接口返回的文本包成 Blob 触发浏览器下载
import { downloadCsv } from '@/shared/csv'
// 汇率工具：convertCents 兜底换算、selectableCurrencies 生成币种候选、useExchangeRates 取汇率表
import { convertCents, selectableCurrencies, useExchangeRates } from '@/shared/exchange-rates'
// 把提交/请求异常归一化为 { code, message, fieldErrors }，便于按错误码分支处理
import { describeSubmitFailure } from '@/shared/form-errors'
// 门店时区的「今天」：默认区间与展示都以门店当地日期为准，不受浏览器时区影响
import { hotelToday } from '@/shared/hotel-date'
// 金额工具：distributeCents 最大余数法分摊尾差，formatCurrency 按币种格式化分值为字符串
import { distributeCents, formatCurrency } from '@/shared/money'
// 金额展示组件：内部处理币种符号、小数位与「估算」角标
import MoneyText from '@/shared/MoneyText.vue'
// 角色权限判断：查看报表需 report:view，切换门店需 hotel:manage
import { hasPermission } from '@/features/auth/permissions'
// 当前登录用户：用于判断是否具备跨门店查看的权限
import { currentUser } from '@/features/auth/session'
// 报表接口封装：查询营收报表、导出同口径 CSV
import { exportRevenueCsv, fetchRevenueReport } from '../api/admin-api'
// 报表响应类型：含币种、总额、房晚、预订数、按日/按房型分组及服务端折算结果
import type { RevenueReport } from '../api/types'
// 按日营收柱状图（纵向）
import BarChart from '../components/charts/BarChart.vue'
// 按房型营收条形图（横向，适合房型名较长的场景）
import HBarChart from '../components/charts/HBarChart.vue'
// 门店上下文：读取当前门店 id、加载门店列表、切换门店、订阅切店事件
import {
  currentHotelId,
  loadHotels,
  setCurrentHotel,
  useHotelStore,
  watchCurrentHotel,
} from '../hotel-store'

// 门店当地时区的「今天」（YYYY-MM-DD），同时用作默认截止日与摘要文案
const TODAY = hotelToday()
/** 默认区间：本月初至今天 */
const MONTH_START = `${TODAY.slice(0, 7)}-01`

// 当前筛选的日期区间；用户清空时为 null，查询时由 range 计算属性回落到默认区间
const dateRange = ref<string[] | null>([MONTH_START, TODAY])
/** 手动选择的展示币种；空串表示跟随报表币种（门店本币），切店时重置 */
const displayCurrency = ref<string>('')

// 最近一次成功加载的报表数据；加载失败时置空，模板据此展示空态
const report = ref<RevenueReport | null>(null)
// 报表是否正在请求：驱动刷新按钮 loading 与 KPI 骨架占位
const loading = ref(false)
// 加载失败的提示文案；为 null 表示当前没有错误
const loadError = ref<string | null>(null)
// CSV 是否正在导出：用于按钮 loading 与禁止重复点击
const exporting = ref(false)

// 汇率表：提供基准币与各币种汇率，供币种候选和缺失折算时兜底
const rates = useExchangeRates()
// 门店仓库：提供门店列表与当前门店状态，供运维切换门店
const hotelStore = useHotelStore()

/** 只有运维（`hotel:manage`）能切店；其他人固定本店，服务端也会忽略其 `hotelId` */
const canSwitchHotel = computed(() => {
  const role = currentUser()?.role
  return role ? hasPermission(role, 'hotel:manage') : false
})

/** 区间回落：日期被清空时仍用默认区间查询，避免必填参数缺失导致 400 */
const range = computed<{ from: string; to: string }>(() => {
  const [from, to] = dateRange.value ?? []
  return { from: from || MONTH_START, to: to || TODAY }
})

/** 报表币种（门店本币）；报表尚未加载时回落到汇率基准币 */
const reportCurrency = computed(() => report.value?.currency ?? rates.baseCurrency)

/**
 * 可选币种：报表币种必须在列表里。
 * `selectableCurrencies()` 只给出汇率基准币与已配置汇率的币种，而门店币种未必在汇率表里
 * （例如 USD 门店没配美元汇率），只列汇率表会让下拉里找不到报表正在使用的币种。
 * 报表币种固定排首位（「本币」优先），其余按汇率表顺序去重，顺序稳定。
 */
const currencyOptions = computed(() => {
  const native = report.value?.currency
  const candidates = native ? [native, ...selectableCurrencies()] : selectableCurrencies()
  return [...new Set(candidates)]
})

/**
 * 目标展示币种：页面手动选择优先，否则跟随报表币种（门店本币），最后回落到汇率基准币。
 * 报表金额以门店本币入库，默认就该按该币种展示，而不是按汇率基准币 CNY 换算。
 */
const targetCurrency = computed(
  () => displayCurrency.value || report.value?.currency || rates.baseCurrency,
)

/** 币种文案：报表币种（本币）加注「（本币）」，其余只显示代码 */
function currencyLabel(currency: string): string {
  return currency === reportCurrency.value ? `${currency}（本币）` : currency
}

/** 币种下拉的占位文案：报表加载后显示报表币种，加载前只说「本币」 */
const currencyPlaceholder = computed(() =>
  report.value?.currency ? `${report.value.currency}（本币）` : '本币',
)

// 按日汇总的分组数据，未加载完成时给空数组，模板可直接遍历
const byDate = computed(() => report.value?.byDate ?? [])
// 按房型汇总的分组数据，未加载完成时给空数组
const byRoomType = computed(() => report.value?.byRoomType ?? [])
// 是否至少有一类图表数据：用于 AsyncSection 的 empty 判定（两个图表都空才算空）
const hasCharts = computed(() => byDate.value.length > 0 || byRoomType.value.length > 0)

/**
 * 服务端折算结果，仅当币种与目标展示币种一致时才采用。
 * 不一致（例如报表刚切换币种、响应还没回来）时按报表币种原样展示，不猜一个别的币种。
 */
const serverConverted = computed(() => {
  const value = report.value?.converted
  if (!value || value.currency !== targetCurrency.value) {
    return null
  }
  return value
})

/** KPI 总金额与币种：优先用后端按当前汇率折算的结果，缺失时回落到报表本币 */
const totalAmountCents = computed(
  () => serverConverted.value?.totalCents ?? report.value?.totalCents ?? 0,
)
const totalAmountCurrency = computed(() => serverConverted.value?.currency ?? reportCurrency.value)

/**
 * 展示的金额是否属于「跨币种估算」。
 * 服务端折算过且目标币种与本币不同时仍要标注「估算」，只是换算发生在后端。
 */
const totalIsEstimate = computed(
  () => serverConverted.value !== null && totalAmountCurrency.value !== reportCurrency.value,
)

/**
 * 图表金额：把分组金额按 KPI 的比例折算到目标币种，并用最大余数法分配尾差，
 * 保证**每一组**的折算金额之和严格等于 KPI（`converted.totalCents`）。
 * 每组独立 `Math.round` 会把零头累积成 1 分（150.02 → 150.03），故统一交给 `distributeCents`。
 * `totalCents === 0` 时不做除法，直接归零（避免 NaN / Infinity）。
 */
function convertChartAmounts(amountCentsList: number[]): number[] {
  const result = serverConverted.value
  if (!result) {
    // 没有服务端折算结果：按报表币种原样展示，不猜汇率
    return amountCentsList
  }
  const nativeTotal = report.value?.totalCents ?? 0
  if (nativeTotal <= 0) {
    return amountCentsList.map(() => 0)
  }
  return distributeCents(amountCentsList, result.totalCents)
}

// 柱状图数据：把按日金额折算后与日期配对，缺失项补 0 保证与标签一一对应
const barData = computed(() => {
  const values = convertChartAmounts(byDate.value.map((item) => item.amountCents))
  return byDate.value.map((item, index) => ({ label: item.date, value: values[index] ?? 0 }))
})
// 条形图数据：把按房型金额折算后与房型名配对，缺失项补 0
const hbarData = computed(() => {
  const values = convertChartAmounts(byRoomType.value.map((item) => item.amountCents))
  return byRoomType.value.map((item, index) => ({
    label: item.roomTypeName,
    value: values[index] ?? 0,
  }))
})

/**
 * 金额格式化（刻度、柱子提示与无障碍文案共用）。
 * - 服务端折算过：图表数据已在目标币种，直接按该币种格式化，不再乘前端缓存的汇率；
 * - 否则走共享的 `convertCents`，缺汇率时回落本币，绝不按 1:1 静默换算。
 */
function formatAmount(cents: number): string {
  const result = serverConverted.value
  if (result) {
    return formatCurrency(cents, result.currency)
  }
  const converted = convertCents(cents, reportCurrency.value, targetCurrency.value)
  if (converted.kind === 'missing') {
    return formatCurrency(cents, reportCurrency.value)
  }
  return formatCurrency(converted.amountCents, converted.currency)
}

// 柱状图的无障碍描述：说明区间、天数与合计金额，供读屏用户理解图表内容
const barAriaLabel = computed(
  () =>
    `按日营收柱状图：${range.value.from} 至 ${range.value.to}，共 ${byDate.value.length} 天，合计 ${formatAmount(totalAmountCents.value)}`,
)

// 条形图的无障碍描述：说明房型数量与合计金额
const hbarAriaLabel = computed(
  () =>
    `按房型营收条形图：${byRoomType.value.length} 个房型，合计 ${formatAmount(totalAmountCents.value)}`,
)

/** 把失败态翻译成能指导下一步的文案：400 / 403 / 网络失败分开说 */
function describeFailure(error: unknown): string {
  const failure = describeSubmitFailure(error)
  switch (failure.code) {
    case ErrorCode.FORBIDDEN:
      return '没有查看营收报表的权限（需要 report:view），请联系运维管理员'
    case ErrorCode.VALIDATION_ERROR:
      return `日期区间不合法：${failure.message}`
    case ErrorCode.NETWORK_ERROR:
      return '网络异常，报表加载失败，请检查网络后重试'
    case ErrorCode.UNAUTHENTICATED:
      return '登录状态已失效，请重新登录后再查看报表'
    default:
      return failure.message || '报表加载失败，请稍后重试'
  }
}

/** 请求序号：只有最后一次请求的响应会被采用 */
let requestSeq = 0

// 按当前筛选（区间 + 展示币种）拉取营收报表；用请求序号丢弃过期响应，防止慢请求覆盖新结果
async function load(): Promise<void> {
  // 自增序号并快照：后续用 seq !== requestSeq 判断本次请求是否已被更新的请求取代
  const seq = (requestSeq += 1)
  // 进入加载态并清掉上一次的错误提示
  loading.value = true
  loadError.value = null
  try {
    // 调用报表接口：displayCurrency 为空串时传 undefined，让后端按本币返回
    const result = await fetchRevenueReport({
      from: range.value.from,
      to: range.value.to,
      displayCurrency: displayCurrency.value || undefined,
    })
    // 已有更新的请求发出，本次响应过期，直接丢弃
    if (seq !== requestSeq) {
      return
    }
    report.value = result
  } catch (error) {
    // 过期请求的失败同样丢弃，避免覆盖新请求的成功结果
    if (seq !== requestSeq) {
      return
    }
    loadError.value = describeFailure(error)
    report.value = null
  } finally {
    // 只有最后一次请求才允许结束加载态，防止旧请求提前把 loading 置 false
    if (seq === requestSeq) {
      loading.value = false
    }
  }
}

/** 导出当前筛选的快照，文件名与区间一致 */
async function handleExport(): Promise<void> {
  // 防重入：导出进行中直接返回，避免重复触发下载
  if (exporting.value) {
    return
  }
  exporting.value = true
  try {
    // 取当前区间快照，保证请求参数与文件名同源，不随用户后续操作漂移
    const { from, to } = range.value
    // 导出接口与列表接口共用筛选条件，保证 CSV 与页面金额同口径
    const csv = await exportRevenueCsv({
      from,
      to,
      displayCurrency: displayCurrency.value || undefined,
    })
    // 以「营收报表-起-止.csv」为名触发浏览器下载
    downloadCsv(`营收报表-${from}-${to}.csv`, csv)
    ElMessage.success('导出已开始，请查看下载文件')
  } catch (error) {
    // 导出失败用同样的错误翻译给出可操作提示
    ElMessage.error(describeFailure(error))
  } finally {
    // 无论成功失败都释放导出态
    exporting.value = false
  }
}

/** 运维在页面内切店：只改门店上下文，重查询由查询键监听触发 */
function handleHotelChange(value: string): void {
  setCurrentHotel(value)
}

/**
 * 切店后上一家门店的手动币种选择不再适用，重置为空以便跟随新门店的报表币种。
 * 必须注册在查询键监听之前：同一轮 flush 里先清空币种，查询键只变一次，只发一次请求。
 */
watchCurrentHotel(() => {
  displayCurrency.value = ''
})

/**
 * 重新查询的触发键：区间 / 币种 / 门店任一变化都重新查询。
 * 拼接字符串比较，一次改动只触发一次请求。
 */
const queryKey = computed(
  () => `${range.value.from}|${range.value.to}|${displayCurrency.value}|${currentHotelId() ?? ''}`,
)
// 查询键变化即重新拉取；void 显式忽略 load 返回的 Promise（错误已在内部处理）
watch(queryKey, () => void load())

// 首屏：并行加载门店列表（供运维切店下拉）与当前门店的报表
onMounted(() => {
  void loadHotels()
  void load()
})

// 图表空态：非加载中、无错误且两类分组都为空时才提示「暂无数据」
const chartsEmpty = computed(() => !loading.value && !loadError.value && !hasCharts.value)
// 房晚数文案：按 zh-CN 加千分位，便于阅读大数字
const nightsText = computed(() => (report.value?.nights ?? 0).toLocaleString('zh-CN'))
// 预订数文案：同样做千分位格式化
const reservationsText = computed(() => (report.value?.reservations ?? 0).toLocaleString('zh-CN'))
</script>

<template>
  <section class="reports">
    <!-- 页头：标题 + 口径说明，向使用者解释统计范围与货币口径 -->
    <header class="reports__header">
      <!-- 页面主标题：明确当前所在功能页为营收报表 -->
      <h2 class="reports__title">营收报表</h2>
      <!-- 口径说明：解释「按入住日裁剪」「已取消不计入」「金额以本币记录」三条统计规则 -->
      <p class="reports__hint">
        按入住日裁剪的房晚与金额汇总（已取消的预订不计入）；金额以门店本币记录，跨币种仅作估算展示。
      </p>
    </header>

    <!-- 筛选条：日期区间、展示币种、门店（仅运维）与刷新/导出操作 -->
    <div class="surface-card reports__filters">
      <!-- 日期区间筛选：整体作为 label 提升点击与可访问性 -->
      <label class="filter filter--range">
        <!-- 筛选项文字标签：说明该控件用于选择统计的日期区间 -->
        <span class="filter__label">日期区间</span>
        <!-- 区间选择器：v-model 绑定 dateRange，value-format 统一为后端需要的 YYYY-MM-DD -->
        <ElDatePicker
          v-model="dateRange"
          type="daterange"
          value-format="YYYY-MM-DD"
          format="YYYY-MM-DD"
          range-separator="至"
          start-placeholder="起始日"
          end-placeholder="截止日"
          unlink-panels
          aria-label="报表日期区间"
        />
      </label>

      <!-- 展示币种筛选：留空即跟随报表本币 -->
      <label class="filter">
        <!-- 筛选项文字标签：说明该控件用于选择金额的展示币种 -->
        <span class="filter__label">展示币种</span>
        <!-- 币种下拉：可清空，清空后 displayCurrency 为空串，目标币种回落为报表本币 -->
        <ElSelect
          v-model="displayCurrency"
          :placeholder="currencyPlaceholder"
          clearable
          aria-label="展示币种"
        >
          <!-- 遍历可选币种渲染选项；「（本币）」标注由 currencyLabel 统一处理 -->
          <ElOption
            v-for="currency in currencyOptions"
            :key="currency"
            :label="currencyLabel(currency)"
            :value="currency"
          />
        </ElSelect>
      </label>

      <!-- 门店筛选：仅具备 hotel:manage 权限的运维可见，普通经理固定本店 -->
      <label v-if="canSwitchHotel" class="filter">
        <!-- 筛选项文字标签：说明该控件用于切换统计的门店 -->
        <span class="filter__label">门店</span>
        <!-- 门店下拉：用 :model-value + @change 单向绑定，切换动作交给 store 统一处理 -->
        <ElSelect
          :model-value="currentHotelId() ?? ''"
          placeholder="选择门店"
          aria-label="切换门店"
          @change="handleHotelChange"
        >
          <!-- 遍历门店仓库中的门店，值用门店 id，展示门店名称 -->
          <ElOption
            v-for="hotel in hotelStore.hotels"
            :key="hotel.id"
            :label="hotel.name"
            :value="hotel.id"
          />
        </ElSelect>
      </label>

      <!-- 手动刷新：加载中显示 loading，点击直接调用 load 重新查询 -->
      <ElButton type="primary" :loading="loading" @click="load">刷新</ElButton>
      <!-- 导出按钮：导出或加载中均禁用，避免与列表请求竞态、产生重复文件 -->
      <ElButton
        :loading="exporting"
        :disabled="exporting || loading"
        aria-label="导出当前筛选条件的营收报表 CSV"
        @click="handleExport"
      >
        导出 CSV
      </ElButton>
    </div>

    <!-- KPI 卡片区：自适应网格，窄屏自动换行 -->
    <div class="reports__kpis">
      <!-- 总金额卡片 -->
      <article class="surface-card kpi">
        <!-- 卡片标题：总金额，即区间内有效预订的收入合计 -->
        <h3 class="kpi__label">总金额</h3>
        <!-- 数值容器：加载中显示骨架占位，加载完成后渲染格式化金额 -->
        <p class="kpi__value">
          <!-- 加载骨架：以「加载中…」占位，避免金额区域高度塌陷 -->
          <span v-if="loading" class="kpi__skeleton" role="status">加载中…</span>
          <!-- 金额展示：传入本币金额、币种与目标展示币种，estimated 控制「估算」角标 -->
          <MoneyText
            v-else
            :amount-cents="totalAmountCents"
            :currency="totalAmountCurrency"
            :display-currency="targetCurrency"
            :estimated="totalIsEstimate"
          />
        </p>
        <!-- 卡片脚注：回显当前生效的区间，避免用户误读数据范围 -->
        <p class="kpi__hint">{{ range.from }} 至 {{ range.to }}</p>
      </article>

      <!-- 房晚数卡片 -->
      <article class="surface-card kpi">
        <!-- 卡片标题：房晚数，即区间内有效预订的过夜数合计 -->
        <h3 class="kpi__label">房晚数</h3>
        <!-- 数值容器：加载中显示骨架，完成后显示带千分位的房晚数 -->
        <p class="kpi__value">
          <!-- 加载骨架占位：与最终数字同高，避免加载完成时布局跳动 -->
          <span v-if="loading" class="kpi__skeleton" role="status">加载中…</span>
          <!-- 房晚数文本：按 zh-CN 加千分位，便于阅读大数字 -->
          <span v-else class="kpi__number">{{ nightsText }}</span>
        </p>
        <!-- 卡片脚注：说明房晚数的统计口径（仅有效预订） -->
        <p class="kpi__hint">区间内有效预订的房晚合计</p>
      </article>

      <!-- 预订数卡片 -->
      <article class="surface-card kpi">
        <!-- 卡片标题：预订数，即区间内有效订单笔数 -->
        <h3 class="kpi__label">预订数</h3>
        <!-- 数值容器：加载中显示骨架，完成后显示带千分位的预订数 -->
        <p class="kpi__value">
          <!-- 加载骨架占位：与相邻 KPI 卡片保持等高对齐 -->
          <span v-if="loading" class="kpi__skeleton" role="status">加载中…</span>
          <!-- 预订数文本：已排除取消订单，口径与报表接口一致 -->
          <span v-else class="kpi__number">{{ reservationsText }}</span>
        </p>
        <!-- 卡片脚注：明确不含已取消订单，避免与「订单总数」混淆 -->
        <p class="kpi__hint">不含已取消</p>
      </article>
    </div>

    <!-- 图表容器：由 AsyncSection 统一处理加载 / 失败重试 / 空态 -->
    <div class="surface-card reports__body">
      <!-- 异步区块：loading 骨架、loadError 错误页（可点重试）、chartsEmpty 空态文案 -->
      <AsyncSection
        :loading="loading"
        :error="loadError"
        :empty="chartsEmpty"
        empty-text="该区间内还没有营收数据"
        :on-retry="load"
      >
        <!-- 两个图表纵向堆叠，避免窄屏横向挤压 -->
        <div class="reports__charts">
          <!--
            `ariaLabel` 是图表组件的 prop 名，组件内部把它渲染成
            `<svg role="img" aria-label=… >` 与 `<title>`，因此这里用驼峰绑定而非 `aria-label` 属性。
          -->
          <!-- 按日营收图表卡片 -->
          <section class="chart-card">
            <!-- 图表小标题：按日期分组的营收金额，作为柱状图的标题 -->
            <h3 class="chart-card__title">按日金额</h3>
            <!-- 柱状图：data 为日期+金额，value-formatter 复用页面的金额格式化口径 -->
            <BarChart
              :data="barData"
              :value-formatter="formatAmount"
              :ariaLabel="barAriaLabel"
              empty-text="该区间内没有按日数据"
            />
          </section>

          <!-- 按房型营收图表卡片 -->
          <section class="chart-card">
            <!-- 图表小标题：按房型分组的营收金额，作为条形图的标题 -->
            <h3 class="chart-card__title">按房型金额</h3>
            <!-- 横向条形图：房型名较长时更易读，金额与柱状图同一折算口径 -->
            <HBarChart
              :data="hbarData"
              :value-formatter="formatAmount"
              :ariaLabel="hbarAriaLabel"
              empty-text="该区间内没有按房型数据"
            />
          </section>
        </div>
      </AsyncSection>
    </div>
  </section>
</template>

<style scoped>
/* 页面根容器：纵向流式布局，用统一间距令牌分隔各区块 */
.reports {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* 页头：标题与说明纵向排列，间距紧凑 */
.reports__header {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

/* 页面主标题：复用设计系统的标题字号令牌 */
.reports__title {
  font-size: var(--font-size-title);
}

/* 页头说明文字：弱化颜色与字号，避免与数据争夺注意力 */
.reports__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

/* 筛选条：允许换行，底部对齐使标签与控件基线一致 */
.reports__filters {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--space-3);
  padding: var(--space-4);
}

/* 通用筛选项：纵向排列标签与控件，可随容器伸缩 */
.filter {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 150px;
  flex: 1 1 150px;
}

/* 日期区间筛选项：占据更大宽度，保证区间选择器可读 */
.filter--range {
  flex: 2 1 320px;
}

/* 筛选项标签：弱化处理，作为控件的辅助说明 */
.filter__label {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

/* KPI 容器：自适应网格，每列最小 220px，窄屏自动减少列数 */
.reports__kpis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--space-3);
}

/* KPI 卡片：纵向排列标题、数值与脚注 */
.kpi {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-4);
}

/* KPI 标题：弱化字重与颜色，突出下方数值 */
.kpi__label {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
  font-weight: 400;
}

/* KPI 数值区：加大字号与字重，作为卡片的视觉焦点 */
.kpi__value {
  font-size: 22px;
  font-weight: 600;
}

/* 数字使用等宽数字，避免加载前后数值宽度跳动 */
.kpi__number {
  font-variant-numeric: tabular-nums;
}

/* 加载骨架：占位块与最终数值尺寸接近，避免内容替换时布局抖动 */
.kpi__skeleton {
  display: inline-block;
  min-width: 88px;
  min-height: 26px;
  border-radius: var(--radius-container);
  background-color: var(--color-page-bg);
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
  line-height: 26px;
  padding: 0 var(--space-2);
}

/* KPI 脚注：解释数值口径或回显筛选范围 */
.kpi__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

/* 图表区外壳：统一内边距，使图表与卡片留白一致 */
.reports__body {
  padding: var(--space-4);
}

/* 图表列表：纵向堆叠并留较大间距，避免两类图表视觉粘连 */
.reports__charts {
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
}

/* 单个图表卡片：标题与图形纵向排列 */
.chart-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

/* 图表小标题：加粗但字号与正文一致，保持层级克制 */
.chart-card__title {
  font-size: var(--font-size-body);
  font-weight: 600;
}
</style>
