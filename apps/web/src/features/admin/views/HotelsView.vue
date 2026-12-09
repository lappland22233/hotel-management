<script setup lang="ts">
/**
 * 门店与汇率 `/admin/hotels`（仅 `hotel:manage`，即运维管理员）。
 *
 * 上半部分：门店列表 + 新建/编辑弹窗（`POST/PATCH /admin/hotels`）。
 * 下半部分：汇率表（`GET /admin/exchange-rates`）+ 编辑弹窗（`PUT /admin/exchange-rates/:currency`）。
 * 汇率语义固定为「1 CNY 可兑换的目标币种数量」，只影响展示折算，不改写已记录金额。
 */
import { computed, onMounted, ref } from 'vue'
import { ElButton, ElEmpty, ElTable, ElTableColumn, ElTag } from 'element-plus'

import AsyncSection from '@/shared/AsyncSection.vue'
import { formatDateTime } from '@/shared/hotel-date'
import { loadExchangeRates, useCurrencyStore } from '../currency-store'
import { currentHotelId, loadHotels, useHotelStore } from '../hotel-store'
import type { ExchangeRate, Hotel } from '../api/types'
import ExchangeRateFormDialog from '../components/ExchangeRateFormDialog.vue'
import HotelFormDialog from '../components/HotelFormDialog.vue'

const hotelStore = useHotelStore()
const currencyStore = useCurrencyStore()

const hotelDialogVisible = ref(false)
const editingHotel = ref<Hotel | null>(null)

const rateDialogVisible = ref(false)
const editingRate = ref<ExchangeRate | null>(null)

const hotelsEmpty = computed(
  () => !hotelStore.loading && !hotelStore.error && hotelStore.hotels.length === 0,
)

const ratesEmpty = computed(
  () => !currencyStore.loading && !currencyStore.error && currencyStore.rates.length === 0,
)

/** 门店列表的加载与重试统一走门店上下文，切换器与页面共用同一份数据 */
async function reloadHotels(): Promise<void> {
  await loadHotels(true)
}

async function reloadRates(): Promise<void> {
  await loadExchangeRates(true)
}

function openCreateHotel(): void {
  editingHotel.value = null
  hotelDialogVisible.value = true
}

function openEditHotel(row: Hotel): void {
  editingHotel.value = row
  hotelDialogVisible.value = true
}

async function handleHotelSaved(): Promise<void> {
  hotelDialogVisible.value = false
  editingHotel.value = null
  await reloadHotels()
}

function openCreateRate(): void {
  editingRate.value = null
  rateDialogVisible.value = true
}

function openEditRate(row: ExchangeRate): void {
  editingRate.value = row
  rateDialogVisible.value = true
}

async function handleRateSaved(): Promise<void> {
  rateDialogVisible.value = false
  editingRate.value = null
  await reloadRates()
}

onMounted(async () => {
  await Promise.all([loadHotels(), loadExchangeRates()])
})
</script>

<template>
  <section class="hotels">
    <header class="hotels__header">
      <div>
        <h2 class="hotels__title">门店与汇率</h2>
        <p class="hotels__hint">
          维护门店基础信息与展示用汇率。门店本币决定该店的记账币种，汇率只影响展示折算。
        </p>
      </div>
      <ElButton type="primary" @click="openCreateHotel">新建门店</ElButton>
    </header>

    <div class="surface-card hotels__section">
      <header class="hotels__section-header">
        <h3 class="hotels__section-title">门店</h3>
        <p class="hotels__section-hint">停用最后一家门店会被服务端拒绝（409）。</p>
      </header>

      <AsyncSection
        :loading="hotelStore.loading"
        :error="hotelStore.error"
        :empty="hotelsEmpty"
        empty-text="还没有门店，先新建一家门店"
        :on-retry="reloadHotels"
      >
        <div class="hotels__table-wrap">
          <ElTable :data="hotelStore.hotels" row-key="id" stripe table-layout="auto">
            <ElTableColumn label="名称" min-width="160">
              <template #default="{ row }">
                <span>{{ row.name }}</span>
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
            <ElTableColumn prop="address" label="地址" min-width="200" />
            <ElTableColumn prop="timeZone" label="时区" min-width="140" />
            <ElTableColumn prop="currency" label="本币" min-width="90" />
            <ElTableColumn label="状态" min-width="100">
              <template #default="{ row }">
                <ElTag :type="row.enabled ? 'success' : 'info'" disable-transitions>
                  {{ row.enabled ? '已启用' : '已停用' }}
                </ElTag>
              </template>
            </ElTableColumn>
            <ElTableColumn label="操作" min-width="100">
              <template #default="{ row }">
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
            <template #empty>
              <ElEmpty description="没有门店" />
            </template>
          </ElTable>
        </div>
      </AsyncSection>
    </div>

    <div class="surface-card hotels__section">
      <header class="hotels__section-header">
        <div>
          <h3 class="hotels__section-title">汇率</h3>
          <p class="hotels__section-hint">
            数值含义为「1 {{ currencyStore.baseCurrency }} 可兑换的目标币数量」，需为正数、最多 6
            位小数；未配置汇率的币种不会按 1:1 估算。
          </p>
        </div>
        <ElButton type="primary" plain @click="openCreateRate">新增汇率</ElButton>
      </header>

      <AsyncSection
        :loading="currencyStore.loading"
        :error="currencyStore.error"
        :empty="ratesEmpty"
        empty-text="还没有配置汇率，新增一个币种即可在顶栏切换展示"
        :on-retry="reloadRates"
      >
        <div class="hotels__table-wrap">
          <ElTable :data="currencyStore.rates" row-key="currency" stripe table-layout="auto">
            <ElTableColumn prop="currency" label="币种" min-width="90" />
            <ElTableColumn label="1 CNY 可兑换" min-width="180">
              <template #default="{ row }">
                1 {{ currencyStore.baseCurrency }} = {{ row.ratePerCny }} {{ row.currency }}
              </template>
            </ElTableColumn>
            <ElTableColumn label="更新时间" min-width="180">
              <template #default="{ row }">{{ formatDateTime(row.updatedAt) }}</template>
            </ElTableColumn>
            <ElTableColumn label="操作" min-width="100">
              <template #default="{ row }">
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
            <template #empty>
              <ElEmpty description="没有汇率" />
            </template>
          </ElTable>
        </div>
      </AsyncSection>
    </div>

    <HotelFormDialog
      :visible="hotelDialogVisible"
      :hotel="editingHotel"
      @close="hotelDialogVisible = false"
      @saved="handleHotelSaved"
    />

    <ExchangeRateFormDialog
      :visible="rateDialogVisible"
      :rate="editingRate"
      @close="rateDialogVisible = false"
      @saved="handleRateSaved"
    />
  </section>
</template>

<style scoped>
.hotels {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.hotels__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.hotels__title {
  font-size: var(--font-size-title);
}

.hotels__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.hotels__section {
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.hotels__section-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.hotels__section-title {
  font-size: var(--font-size-body);
  font-weight: 600;
}

.hotels__section-hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
  max-width: 720px;
}

.hotels__table-wrap {
  width: 100%;
  overflow-x: auto;
}

.hotels__current-tag {
  margin-left: var(--space-2);
}
</style>
