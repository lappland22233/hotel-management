<script setup lang="ts">
/**
 * 营收报表 `/admin/reports`（`report:view`，经理与运维）。
 *
 * - 筛选：日期区间（默认本月初至今天）、展示币种、门店（仅运维可切换）；
 * - KPI：总金额（`MoneyText`）、房晚数、预订数，加载中显示骨架占位；
 * - 图表：`BarChart` 按日金额、`HBarChart` 按房型金额，无数据走 `AsyncSection` 空态；
 * - 导出：`GET /admin/reports/revenue/export?format=csv`，与当前筛选一致，`Blob` 下载。
 *
 * 竞态：切换筛选会连发多次请求，用递增序号丢弃过期响应，避免慢请求覆盖新结果。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { ElButton, ElDatePicker, ElMessage, ElOption, ElSelect } from 'element-plus'

import AsyncSection from '@/shared/AsyncSection.vue'
import { ErrorCode } from '@/shared/api-client'
import { downloadCsv } from '@/shared/csv'
import { convertCents, selectableCurrencies, useExchangeRates } from '@/shared/exchange-rates'
import { describeSubmitFailure } from '@/shared/form-errors'
import { hotelToday } from '@/shared/hotel-date'
import { formatCurrency } from '@/shared/money'
import MoneyText from '@/shared/MoneyText.vue'
import { hasPermission } from '@/features/auth/permissions'
import { currentUser } from '@/features/auth/session'
import { exportRevenueCsv, fetchRevenueReport } from '../api/admin-api'
import type { RevenueReport } from '../api/types'
import BarChart from '../components/charts/BarChart.vue'
import HBarChart from '../components/charts/HBarChart.vue'
import {
  currentHotelId,
  loadHotels,
  setCurrentHotel,
  useHotelStore,
  watchCurrentHotel,
} from '../hotel-store'

const TODAY = hotelToday()
/** 默认区间：本月初至今天 */
const MONTH_START = `${TODAY.slice(0, 7)}-01`

const dateRange = ref<string[] | null>([MONTH_START, TODAY])
const displayCurrency = ref<string>('')

const report = ref<RevenueReport | null>(null)
const loading = ref(false)
const loadError = ref<string | null>(null)
const exporting = ref(false)

const rates = useExchangeRates()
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

const currencyOptions = computed(() => selectableCurrencies())
/** 目标展示币种：页面选择优先，否则按本币 */
const targetCurrency = computed(() => displayCurrency.value || rates.baseCurrency)

const byDate = computed(() => report.value?.byDate ?? [])
const byRoomType = computed(() => report.value?.byRoomType ?? [])
const hasCharts = computed(() => byDate.value.length > 0 || byRoomType.value.length > 0)

const barData = computed(() =>
  byDate.value.map((item) => ({ label: item.date, value: item.amountCents })),
)
const hbarData = computed(() =>
  byRoomType.value.map((item) => ({ label: item.roomTypeName, value: item.amountCents })),
)

const reportCurrency = computed(() => report.value?.currency ?? rates.baseCurrency)

/**
 * 金额格式化（刻度、柱子提示与无障碍文案共用）。
 * 换算统一走共享的 `convertCents`，缺汇率时回落本币，绝不按 1:1 静默换算。
 */
function formatAmount(cents: number): string {
  const converted = convertCents(cents, reportCurrency.value, targetCurrency.value)
  if (converted.kind === 'missing') {
    return formatCurrency(cents, reportCurrency.value)
  }
  return formatCurrency(converted.amountCents, converted.currency)
}

const barAriaLabel = computed(() => {
  const total = report.value?.totalCents ?? 0
  return `按日营收柱状图：${range.value.from} 至 ${range.value.to}，共 ${byDate.value.length} 天，合计 ${formatAmount(total)}`
})

const hbarAriaLabel = computed(() => {
  const total = report.value?.totalCents ?? 0
  return `按房型营收条形图：${byRoomType.value.length} 个房型，合计 ${formatAmount(total)}`
})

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

async function load(): Promise<void> {
  const seq = (requestSeq += 1)
  loading.value = true
  loadError.value = null
  try {
    const result = await fetchRevenueReport({
      from: range.value.from,
      to: range.value.to,
      displayCurrency: displayCurrency.value || undefined,
    })
    if (seq !== requestSeq) {
      return
    }
    report.value = result
  } catch (error) {
    if (seq !== requestSeq) {
      return
    }
    loadError.value = describeFailure(error)
    report.value = null
  } finally {
    if (seq === requestSeq) {
      loading.value = false
    }
  }
}

/** 导出当前筛选的快照，文件名与区间一致 */
async function handleExport(): Promise<void> {
  if (exporting.value) {
    return
  }
  exporting.value = true
  try {
    const { from, to } = range.value
    const csv = await exportRevenueCsv({
      from,
      to,
      displayCurrency: displayCurrency.value || undefined,
    })
    downloadCsv(`营收报表-${from}-${to}.csv`, csv)
    ElMessage.success('导出已开始，请查看下载文件')
  } catch (error) {
    ElMessage.error(describeFailure(error))
  } finally {
    exporting.value = false
  }
}

/** 运维在页面内切店：只改门店上下文，重查询由 `watchCurrentHotel` 触发 */
function handleHotelChange(value: string): void {
  setCurrentHotel(value)
}

/** 区间与币种变化都重新查询；区间用拼接字符串比较，一次改动只触发一次请求 */
watch(
  () => `${range.value.from}|${range.value.to}`,
  () => void load(),
)
watch(displayCurrency, () => void load())
watchCurrentHotel(() => void load())

onMounted(() => {
  void loadHotels()
  void load()
})

const chartsEmpty = computed(() => !loading.value && !loadError.value && !hasCharts.value)
const nightsText = computed(() => (report.value?.nights ?? 0).toLocaleString('zh-CN'))
const reservationsText = computed(() => (report.value?.reservations ?? 0).toLocaleString('zh-CN'))
</script>

<template>
  <section class="reports">
    <header class="reports__header">
      <h2 class="reports__title">营收报表</h2>
      <p class="reports__hint">
        按入住日裁剪的房晚与金额汇总（已取消的预订不计入）；金额以门店本币记录，跨币种仅作估算展示。
      </p>
    </header>

    <div class="surface-card reports__filters">
      <label class="filter filter--range">
        <span class="filter__label">日期区间</span>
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

      <label class="filter">
        <span class="filter__label">展示币种</span>
        <ElSelect v-model="displayCurrency" placeholder="本币" clearable aria-label="展示币种">
          <ElOption
            v-for="currency in currencyOptions"
            :key="currency"
            :label="currency === rates.baseCurrency ? `${currency}（本币）` : currency"
            :value="currency"
          />
        </ElSelect>
      </label>

      <label v-if="canSwitchHotel" class="filter">
        <span class="filter__label">门店</span>
        <ElSelect
          :model-value="currentHotelId() ?? ''"
          placeholder="选择门店"
          aria-label="切换门店"
          @change="handleHotelChange"
        >
          <ElOption
            v-for="hotel in hotelStore.hotels"
            :key="hotel.id"
            :label="hotel.name"
            :value="hotel.id"
          />
        </ElSelect>
      </label>

      <ElButton type="primary" :loading="loading" @click="load">刷新</ElButton>
      <ElButton
        :loading="exporting"
        :disabled="exporting || loading"
        aria-label="导出当前筛选条件的营收报表 CSV"
        @click="handleExport"
      >
        导出 CSV
      </ElButton>
    </div>

    <div class="reports__kpis">
      <article class="surface-card kpi">
        <h3 class="kpi__label">总金额</h3>
        <p class="kpi__value">
          <span v-if="loading" class="kpi__skeleton" role="status">加载中…</span>
          <MoneyText
            v-else
            :amount-cents="report?.totalCents ?? 0"
            :currency="reportCurrency"
            :display-currency="targetCurrency"
          />
        </p>
        <p class="kpi__hint">{{ range.from }} 至 {{ range.to }}</p>
      </article>

      <article class="surface-card kpi">
        <h3 class="kpi__label">房晚数</h3>
        <p class="kpi__value">
          <span v-if="loading" class="kpi__skeleton" role="status">加载中…</span>
          <span v-else class="kpi__number">{{ nightsText }}</span>
        </p>
        <p class="kpi__hint">区间内有效预订的房晚合计</p>
      </article>

      <article class="surface-card kpi">
        <h3 class="kpi__label">预订数</h3>
        <p class="kpi__value">
          <span v-if="loading" class="kpi__skeleton" role="status">加载中…</span>
          <span v-else class="kpi__number">{{ reservationsText }}</span>
        </p>
        <p class="kpi__hint">不含已取消</p>
      </article>
    </div>

    <div class="surface-card reports__body">
      <AsyncSection
        :loading="loading"
        :error="loadError"
        :empty="chartsEmpty"
        empty-text="该区间内还没有营收数据"
        :on-retry="load"
      >
        <div class="reports__charts">
          <!--
            `ariaLabel` 是图表组件的 prop 名，组件内部把它渲染成
            `<svg role="img" aria-label=… >` 与 `<title>`，因此这里用驼峰绑定而非 `aria-label` 属性。
          -->
          <section class="chart-card">
            <h3 class="chart-card__title">按日金额</h3>
            <BarChart
              :data="barData"
              :value-formatter="formatAmount"
              :ariaLabel="barAriaLabel"
              empty-text="该区间内没有按日数据"
            />
          </section>

          <section class="chart-card">
            <h3 class="chart-card__title">按房型金额</h3>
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
.reports {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.reports__header {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.reports__title {
  font-size: var(--font-size-title);
}

.reports__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.reports__filters {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--space-3);
  padding: var(--space-4);
}

.filter {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 150px;
  flex: 1 1 150px;
}

.filter--range {
  flex: 2 1 320px;
}

.filter__label {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.reports__kpis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--space-3);
}

.kpi {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-4);
}

.kpi__label {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
  font-weight: 400;
}

.kpi__value {
  font-size: 22px;
  font-weight: 600;
}

.kpi__number {
  font-variant-numeric: tabular-nums;
}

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

.kpi__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.reports__body {
  padding: var(--space-4);
}

.reports__charts {
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
}

.chart-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.chart-card__title {
  font-size: var(--font-size-body);
  font-weight: 600;
}
</style>
