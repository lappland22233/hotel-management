<script setup lang="ts">
/**
 * 门店与汇率 `/admin/hotels`（仅 `hotel:manage`，即运维管理员）。
 *
 * 上半部分：门店列表 + 新建/编辑弹窗（`POST/PATCH /admin/hotels`）。
 * 下半部分：汇率表（`GET /admin/exchange-rates`）+ 编辑弹窗（`PUT /admin/exchange-rates/:currency`）。
 * 汇率语义固定为「1 CNY 可兑换的目标币种数量」，只影响展示折算，不改写已记录金额。
 */
// 组合式 API：computed 派生空态，ref 保存弹窗显隐与正在编辑的记录，onMounted 首屏并行拉取
import { computed, onMounted, ref } from 'vue'
// Element Plus 组件：按钮、表格、标签与空态提示
import { ElButton, ElEmpty, ElTable, ElTableColumn, ElTag } from 'element-plus'

// 通用异步容器：统一渲染加载中/错误/空态并提供重试回调
import AsyncSection from '@/shared/AsyncSection.vue'
// 时间格式化：汇率更新时间按门店时区展示
import { formatDateTime } from '@/shared/hotel-date'
// 汇率 store：全局共享汇率列表，顶栏币种切换与页面共用同一份数据
import { loadExchangeRates, useCurrencyStore } from '../currency-store'
// 门店 store 与当前门店 id：列表数据共享，「当前」标记依赖当前选中门店
import { currentHotelId, loadHotels, useHotelStore } from '../hotel-store'
// 接口类型：门店与汇率记录的结构定义
import type { ExchangeRate, Hotel } from '../api/types'
// 汇率编辑弹窗：负责表单校验与 PUT 请求，保存成功后通过 saved 事件通知本页刷新
import ExchangeRateFormDialog from '../components/ExchangeRateFormDialog.vue'
// 门店新建/编辑弹窗：同一弹窗按 hotel 是否为空区分新建与编辑
import HotelFormDialog from '../components/HotelFormDialog.vue'

// 门店 store 实例：读取列表、加载态与错误态
const hotelStore = useHotelStore()
// 汇率 store 实例：读取汇率列表、加载态、错误态与基准币种
const currencyStore = useCurrencyStore()

// 门店弹窗显隐
const hotelDialogVisible = ref(false)
// 正在编辑的门店；null 表示新建
const editingHotel = ref<Hotel | null>(null)

// 汇率弹窗显隐
const rateDialogVisible = ref(false)
// 正在编辑的汇率记录；null 表示新增币种
const editingRate = ref<ExchangeRate | null>(null)

// 门店空态：非加载中、无错误且列表为空时才提示「先新建门店」，避免加载瞬间闪空态
const hotelsEmpty = computed(
  () => !hotelStore.loading && !hotelStore.error && hotelStore.hotels.length === 0,
)

// 汇率空态：同一套判定逻辑，用于区分「没配汇率」与「加载失败」
const ratesEmpty = computed(
  () => !currencyStore.loading && !currencyStore.error && currencyStore.rates.length === 0,
)

/** 门店列表的加载与重试统一走门店上下文，切换器与页面共用同一份数据 */
async function reloadHotels(): Promise<void> {
  // 传 true 表示强制刷新，跳过缓存，确保新建/编辑后看到最新数据
  await loadHotels(true)
}

// 汇率列表重试：同样强制刷新，保证编辑后的数值立即回显
async function reloadRates(): Promise<void> {
  await loadExchangeRates(true)
}

// 打开新建门店弹窗：清空编辑对象，弹窗内部据 hotel=null 走创建分支
function openCreateHotel(): void {
  editingHotel.value = null
  hotelDialogVisible.value = true
}

// 打开编辑门店弹窗：把当前行作为初始值传入
function openEditHotel(row: Hotel): void {
  editingHotel.value = row
  hotelDialogVisible.value = true
}

// 门店保存成功回调：关闭弹窗、清空编辑对象并刷新列表（当前门店名称/币种可能已变）
async function handleHotelSaved(): Promise<void> {
  hotelDialogVisible.value = false
  editingHotel.value = null
  await reloadHotels()
}

// 打开新增汇率弹窗：清空编辑对象，弹窗内部走创建分支
function openCreateRate(): void {
  editingRate.value = null
  rateDialogVisible.value = true
}

// 打开编辑汇率弹窗：把当前币种记录作为初始值传入
function openEditRate(row: ExchangeRate): void {
  editingRate.value = row
  rateDialogVisible.value = true
}

// 汇率保存成功回调：关闭弹窗、清空编辑对象并刷新汇率列表
async function handleRateSaved(): Promise<void> {
  rateDialogVisible.value = false
  editingRate.value = null
  await reloadRates()
}

// 首次挂载：并行加载门店与汇率，两者互不依赖，合并等待减少首屏等待时间
onMounted(async () => {
  await Promise.all([loadHotels(), loadExchangeRates()])
})
</script>

<template>
  <section class="hotels">
    <!-- 页头：标题 + 说明 + 右上角「新建门店」主操作 -->
    <header class="hotels__header">
      <!-- 标题与说明的文字分组：与右侧「新建门店」按钮分开布局 -->
      <div>
        <!-- 页面标题 -->
        <h2 class="hotels__title">门店与汇率</h2>
        <!-- 说明文案：点明「门店本币决定记账币种，汇率只影响展示折算」这一关键口径 -->
        <p class="hotels__hint">
          维护门店基础信息与展示用汇率。门店本币决定该店的记账币种，汇率只影响展示折算。
        </p>
      </div>
      <!-- 新建门店入口：打开空表单弹窗 -->
      <ElButton type="primary" @click="openCreateHotel">新建门店</ElButton>
    </header>

    <!-- 门店卡片：列表 + 当前门店标记 + 编辑入口 -->
    <div class="surface-card hotels__section">
      <!-- 区块头：标题 + 说明（停用最后一家门店会被服务端拒绝，属业务约束提示） -->
      <header class="hotels__section-header">
        <!-- 区块标题：门店管理 -->
        <h3 class="hotels__section-title">门店</h3>
        <!-- 区块说明：提示停用最后一家门店会被服务端拒绝（409） -->
        <p class="hotels__section-hint">停用最后一家门店会被服务端拒绝（409）。</p>
      </header>

      <!-- 异步容器：加载/错误/空态由门店 store 提供，重试走 reloadHotels -->
      <AsyncSection
        :loading="hotelStore.loading"
        :error="hotelStore.error"
        :empty="hotelsEmpty"
        empty-text="还没有门店，先新建一家门店"
        :on-retry="reloadHotels"
      >
        <!-- 表格横向滚动容器：门店字段较多时窄屏可横向查看 -->
        <div class="hotels__table-wrap">
          <!-- 门店表：row-key 用 id 保证行状态稳定，stripe 斑马纹便于横向读数 -->
          <ElTable :data="hotelStore.hotels" row-key="id" stripe table-layout="auto">
            <!-- 名称列：门店名 + 顶部切换器当前选中门店的「当前」标记 -->
            <ElTableColumn label="名称" min-width="160">
              <!-- 名称单元格：渲染门店名，并按需追加「当前」标签 -->
              <template #default="{ row }">
                <!-- 门店名文本 -->
                <span>{{ row.name }}</span>
                <!-- 「当前」标记：仅当前选中门店显示，便于确认报表数据来自哪家店 -->
                <ElTag
                  v-if="row.id === currentHotelId()"
                  class="hotels__current-tag"
                  type="primary"
                  size="small"
                  disable-transitions
                >
                  当前
                </ElTag>
              </template>
            </ElTableColumn>
            <!-- 地址列：门店物理地址，用于区分同名门店 -->
            <ElTableColumn prop="address" label="地址" min-width="200" />
            <!-- 时区列：决定该店日期边界与报表「按日」的切分口径 -->
            <ElTableColumn prop="timeZone" label="时区" min-width="140" />
            <!-- 本币列：该店的记账币种，金额以此币种入库 -->
            <ElTableColumn prop="currency" label="本币" min-width="90" />
            <!-- 状态列：启用为绿色、停用为灰色，停用门店不再参与日常操作 -->
            <ElTableColumn label="状态" min-width="100">
              <!-- 状态单元格：启用 / 停用状态标签 -->
              <template #default="{ row }">
                <!-- 状态标签：success=已启用、info=已停用，停用后不再参与日常操作 -->
                <ElTag :type="row.enabled ? 'success' : 'info'" disable-transitions>
                  {{ row.enabled ? '已启用' : '已停用' }}
                </ElTag>
              </template>
            </ElTableColumn>
            <!-- 操作列：编辑门店信息（名称/地址/时区/本币/启停） -->
            <ElTableColumn label="操作" min-width="100">
              <!-- 操作单元格：编辑门店入口 -->
              <template #default="{ row }">
                <!-- 编辑按钮：带入当前行打开门店表单弹窗 -->
                <ElButton
                  size="small"
                  text
                  type="primary"
                  :aria-label="`编辑门店 ${row.name}`"
                  @click="openEditHotel(row as Hotel)"
                >
                  编辑
                </ElButton>
              </template>
            </ElTableColumn>
            <!-- 表格内置空态：AsyncSection 未接管时的兜底展示 -->
            <template #empty>
              <!-- 空态占位：无门店数据时展示「没有门店」 -->
              <ElEmpty description="没有门店" />
            </template>
          </ElTable>
        </div>
      </AsyncSection>
    </div>

    <!-- 汇率卡片：列表 + 新增/编辑入口 -->
    <div class="surface-card hotels__section">
      <!-- 区块头：标题 + 汇率语义说明（1 基准币 = N 目标币，正数、最多 6 位小数） -->
      <header class="hotels__section-header">
        <!-- 汇率标题与说明的文字分组：与右侧「新增汇率」按钮分开布局 -->
        <div>
          <!-- 区块标题：汇率管理 -->
          <h3 class="hotels__section-title">汇率</h3>
          <!-- 区块说明：说明汇率方向、精度要求与未配置币种的处理方式 -->
          <p class="hotels__section-hint">
            数值含义为「1 {{ currencyStore.baseCurrency }} 可兑换的目标币数量」，需为正数、最多 6
            位小数；未配置汇率的币种不会按 1:1 估算。
          </p>
        </div>
        <!-- 新增汇率入口：打开空表单，用于补充新币种 -->
        <ElButton type="primary" plain @click="openCreateRate">新增汇率</ElButton>
      </header>

      <!-- 异步容器：加载/错误/空态由汇率 store 提供，重试走 reloadRates -->
      <AsyncSection
        :loading="currencyStore.loading"
        :error="currencyStore.error"
        :empty="ratesEmpty"
        empty-text="还没有配置汇率，新增一个币种即可在顶栏切换展示"
        :on-retry="reloadRates"
      >
        <!-- 表格横向滚动容器：保证窄屏下金额公式不被压缩换行 -->
        <div class="hotels__table-wrap">
          <!-- 汇率表：以币种代码作为 row-key，天然唯一 -->
          <ElTable :data="currencyStore.rates" row-key="currency" stripe table-layout="auto">
            <!-- 币种列：目标币种代码（如 USD、JPY） -->
            <ElTableColumn prop="currency" label="币种" min-width="90" />
            <!-- 折算列：直接渲染「1 基准币 = N 目标币」，避免只显示数字造成语义歧义 -->
            <ElTableColumn label="1 CNY 可兑换" min-width="180">
              <!-- 折算单元格：拼接「1 基准币 = N 目标币」的可读算式 -->
              <template #default="{ row }">
                1 {{ currencyStore.baseCurrency }} = {{ row.ratePerCny }} {{ row.currency }}
              </template>
            </ElTableColumn>
            <!-- 更新时间列：按门店时区格式化，便于判断汇率是否过时 -->
            <ElTableColumn label="更新时间" min-width="180">
              <!-- 更新时间单元格：按门店时区格式化，便于判断汇率是否陈旧 -->
              <template #default="{ row }">{{ formatDateTime(row.updatedAt) }}</template>
            </ElTableColumn>
            <!-- 操作列：编辑该币种汇率 -->
            <ElTableColumn label="操作" min-width="100">
              <!-- 操作单元格：编辑汇率入口 -->
              <template #default="{ row }">
                <!-- 编辑按钮：带入当前币种打开汇率表单弹窗 -->
                <ElButton
                  size="small"
                  text
                  type="primary"
                  :aria-label="`编辑汇率 ${row.currency}`"
                  @click="openEditRate(row as ExchangeRate)"
                >
                  编辑
                </ElButton>
              </template>
            </ElTableColumn>
            <!-- 表格内置空态：AsyncSection 未接管时的兜底展示 -->
            <template #empty>
              <!-- 空态占位：无汇率数据时展示「没有汇率」 -->
              <ElEmpty description="没有汇率" />
            </template>
          </ElTable>
        </div>
      </AsyncSection>
    </div>

    <!-- 门店表单弹窗：visible 双向受控，hotel 为 null 时新建、否则编辑；saved 后刷新列表 -->
    <HotelFormDialog
      :visible="hotelDialogVisible"
      :hotel="editingHotel"
      @close="hotelDialogVisible = false"
      @saved="handleHotelSaved"
    />

    <!-- 汇率表单弹窗：rate 为 null 时新增币种、否则编辑；saved 后刷新汇率表 -->
    <ExchangeRateFormDialog
      :visible="rateDialogVisible"
      :rate="editingRate"
      @close="rateDialogVisible = false"
      @saved="handleRateSaved"
    />
  </section>
</template>

<style scoped>
/* 页面根容器：纵向布局，卡片之间统一间距 */
.hotels {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* 页头：标题块与操作按钮左右分布，窄屏自动换行回退为上下排列 */
.hotels__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

/* 页面标题：使用全局标题字号，与其他管理页统一 */
.hotels__title {
  font-size: var(--font-size-title);
}

/* 页头说明：弱化色 + 小字号，补充口径但不抢标题层级 */
.hotels__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

/* 区块卡片：内边距 + 纵向间距，标题、说明与表格之间留出层次 */
.hotels__section {
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

/* 区块头：标题块与「新增」按钮左右分列，窄屏换行避免挤压 */
.hotels__section-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

/* 区块标题：正文字号 + 半粗，比页面标题弱一级但仍是区块视觉锚点 */
.hotels__section-title {
  font-size: var(--font-size-body);
  font-weight: 600;
}

/* 区块说明：弱化色小字并限制最大宽度，长句不至于拉成一行难以阅读 */
.hotels__section-hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
  max-width: 720px;
}

/* 表格外层：宽度铺满并允许横向滚动，防止列多时撑破卡片 */
.hotels__table-wrap {
  width: 100%;
  overflow-x: auto;
}

/* 「当前」标记：与门店名留出一个小间距，避免文字粘连 */
.hotels__current-tag {
  margin-left: var(--space-2);
}
</style>
