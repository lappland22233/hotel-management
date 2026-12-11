<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import { ElPagination } from 'element-plus'

import AsyncSection from '@/shared/AsyncSection.vue'
import { countNights } from '@/shared/hotel-date'
import RoomSearchForm from '@/features/portal/components/RoomSearchForm.vue'
import RoomTypeCard from '@/features/portal/components/RoomTypeCard.vue'
import type { RoomSearchValues } from '@/features/portal/components/RoomSearchForm.vue'
import { fetchRoomTypes, toApiError } from '@/features/portal/api/portal-api'
import { hasRoomSearchFilters, readRoomSearchQuery } from '@/features/portal/query'
import type { RoomType } from '@/features/portal/api/types'

/**
 * 房型列表页：按入住日、离店日和人数筛选。
 * 切换筛选条件后展示查询进度，并区分无房、无匹配房型和请求失败。
 */

const route = useRoute()
const router = useRouter()

const initialQuery = readRoomSearchQuery(route.query)

const searchValues = ref<RoomSearchValues>({
  checkinDate: initialQuery.checkinDate,
  checkoutDate: initialQuery.checkoutDate,
  guestCount: initialQuery.guestCount,
})

const PAGE_SIZE = 20
const currentPage = ref(initialQuery.page)
const total = ref(0)
const roomTypes = ref<RoomType[]>([])
const loading = ref(false)
const errorMessage = ref('')
const fieldErrors = ref<Record<string, string>>({})
const hasSearched = ref(false)

const nights = computed(() =>
  countNights(searchValues.value.checkinDate, searchValues.value.checkoutDate),
)

const detailQuery = computed(() => ({
  checkinDate: searchValues.value.checkinDate,
  checkoutDate: searchValues.value.checkoutDate,
  guestCount: String(searchValues.value.guestCount),
  ...(currentPage.value > 1 ? { page: String(currentPage.value) } : {}),
}))

const dateRange = computed(
  () => `${searchValues.value.checkinDate} 至 ${searchValues.value.checkoutDate}`,
)

const noMatchingRoomType = computed(() => hasSearched.value && total.value === 0)
const noAvailableRoom = computed(
  () => roomTypes.value.length > 0 && roomTypes.value.every((item) => item.available === false),
)

const progressText = computed(() => {
  if (loading.value) {
    return '正在查询可售房型…'
  }
  if (!hasSearched.value) {
    return ''
  }
  if (errorMessage.value) {
    return '查询失败'
  }
  if (noMatchingRoomType.value) {
    return '无匹配房型'
  }
  const available = roomTypes.value.filter((item) => item.available === true).length
  return `共 ${total.value} 个匹配房型，本页 ${available} 个可售`
})

let controller: AbortController | null = null
/** 用户已发起离开列表页的导航；此时不能让越界回退的 replace 取消它 */
let leavingRoomList = false
/** 因导航进行中而暂缓的页码回退；导航失败后补做 */
let pendingPageFallback: (() => void) | null = null
/** 触发回退时的列表 URL；用户已改到其它查询时不再执行旧回退 */
let pendingFallbackPath: string | null = null

function settleNavigation(): void {
  leavingRoomList = false
  const fallback = pendingPageFallback
  const fallbackPath = pendingFallbackPath
  pendingPageFallback = null
  pendingFallbackPath = null

  // 导航失败或被取消后仍停留在同一列表查询时，继续处理越界回退；
  // 用户已经点了「房型」清空筛选时，URL 已变化，旧回退必须丢弃
  if (
    fallback !== null &&
    router.currentRoute.value.name === 'portal-room-list' &&
    fallbackPath === router.currentRoute.value.fullPath
  ) {
    fallback()
  }
}

onBeforeRouteLeave(() => {
  leavingRoomList = true
})

const removeAfterEach = router.afterEach(settleNavigation)
const removeErrorHandler = router.onError(settleNavigation)

async function runSearch(values: RoomSearchValues, page = 1): Promise<void> {
  controller?.abort()
  const current = new AbortController()
  controller = current
  pendingPageFallback = null
  pendingFallbackPath = null

  currentPage.value = page
  loading.value = true
  errorMessage.value = ''
  fieldErrors.value = {}

  try {
    const result = await fetchRoomTypes(
      {
        ...values,
        page,
        pageSize: PAGE_SIZE,
      },
      current.signal,
    )
    if (controller !== current) {
      return
    }
    if (result.items.length === 0 && result.total > 0 && page > 1) {
      // 用户已经点了其它页面时，先让那次导航完成，避免 replace 把它取消；
      // 若导航失败仍留在列表页，由 settleNavigation 补做回退
      if (leavingRoomList) {
        pendingPageFallback = () => {
          syncQuery(values, 1)
          void runSearch(values)
        }
        pendingFallbackPath = route.fullPath
        return
      }
      syncQuery(values, 1)
      return runSearch(values)
    }
    roomTypes.value = result.items
    currentPage.value = result.page
    total.value = result.total
    hasSearched.value = true
  } catch (error) {
    if (controller !== current) {
      return
    }
    const apiError = toApiError(error)
    errorMessage.value = apiError.message
    fieldErrors.value = apiError.fieldErrors
    roomTypes.value = []
    total.value = 0
    hasSearched.value = true
  } finally {
    if (controller === current) {
      loading.value = false
    }
  }
}

function syncQuery(values: RoomSearchValues, page: number): void {
  void router.replace({
    name: 'portal-room-list',
    query: {
      checkinDate: values.checkinDate,
      checkoutDate: values.checkoutDate,
      guestCount: String(values.guestCount),
      ...(page > 1 ? { page: String(page) } : {}),
    },
  })
}

function handleSearch(values: RoomSearchValues): void {
  searchValues.value = values
  void runSearch(values, 1)
  syncQuery(values, 1)
}

function handleRetry(): void {
  void runSearch(searchValues.value, currentPage.value)
}

function handlePageChange(page: number): void {
  void runSearch(searchValues.value, page)
  syncQuery(searchValues.value, page)
}

watch(
  () => route.query,
  (query) => {
    if (route.name !== 'portal-room-list') {
      return
    }
    const next = readRoomSearchQuery(query)
    const filtersUnchanged =
      next.checkinDate === searchValues.value.checkinDate &&
      next.checkoutDate === searchValues.value.checkoutDate &&
      next.guestCount === searchValues.value.guestCount
    const pageChanged = next.page !== currentPage.value

    // 只有页码变化时保留表单草稿；URL 清空筛选或筛选变化时才重置表单。
    // 用户可能提交了被表单校验拦下的无效值，此时父级 searchValues 仍是旧值。
    if (!filtersUnchanged || !hasRoomSearchFilters(query)) {
      searchValues.value = {
        checkinDate: next.checkinDate,
        checkoutDate: next.checkoutDate,
        guestCount: next.guestCount,
      }
    }

    if (!filtersUnchanged || pageChanged) {
      void runSearch(searchValues.value, next.page)
    }
  },
)

onMounted(() => {
  void runSearch(searchValues.value, currentPage.value)
})

onBeforeUnmount(() => {
  removeAfterEach()
  removeErrorHandler()
  pendingPageFallback = null
  pendingFallbackPath = null
  controller?.abort()
  controller = null
})
</script>

<template>
  <div class="room-list-view">
    <header class="room-list-view__header">
      <h1>房型</h1>
      <p class="room-list-view__desc">按入住日、离店日和人数查询可售房型。</p>
    </header>

    <RoomSearchForm
      :initial-values="searchValues"
      :submitting="loading"
      :field-errors="fieldErrors"
      @search="handleSearch"
    />

    <p v-if="progressText" class="room-list-view__progress" role="status" aria-live="polite">
      {{ progressText }}
    </p>

    <AsyncSection :loading="loading" :error="errorMessage || null" :on-retry="handleRetry">
      <div v-if="noMatchingRoomType" class="room-list-view__empty">
        <p class="room-list-view__empty-title">无匹配房型</p>
        <p class="room-list-view__empty-desc">
          当前筛选条件下没有满足人数要求的房型，请调整入住人数或日期后重试。
        </p>
        <p class="room-list-view__empty-hint">可尝试减少入住人数，或选择其他入住日期。</p>
      </div>

      <template v-else>
        <div v-if="noAvailableRoom" class="room-list-view__soldout" role="status">
          <p class="room-list-view__soldout-title">
            {{ total > PAGE_SIZE ? '本页房型所选日期无房' : '所选日期无房' }}
          </p>
          <p class="room-list-view__soldout-desc">
            以下房型在 {{ searchValues.checkinDate }} 至
            {{ searchValues.checkoutDate }} 期间已售罄，请调整日期或联系酒店。
          </p>
        </div>

        <ul class="room-list-view__list">
          <li v-for="roomType in roomTypes" :key="roomType.id">
            <RoomTypeCard
              :room-type="roomType"
              :detail-query="detailQuery"
              :nights="nights"
              :date-range="dateRange"
            />
          </li>
        </ul>
        <ElPagination
          v-if="total > PAGE_SIZE"
          :current-page="currentPage"
          :page-size="PAGE_SIZE"
          :total="total"
          layout="prev, pager, next"
          @update:current-page="handlePageChange"
        />
      </template>
    </AsyncSection>
  </div>
</template>

<style scoped>
.room-list-view {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.room-list-view__header {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.room-list-view__desc {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
}

.room-list-view__progress {
  font-size: var(--font-size-body-sm);
  color: var(--color-text);
}

.room-list-view__list {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding: 0;
  margin: 0;
  list-style: none;
}

.room-list-view__soldout {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-4);
  margin-bottom: var(--space-4);
  background-color: var(--color-surface);
  border: 1px solid var(--color-border);
  border-left: 4px solid var(--color-status-cleaning);
  border-radius: var(--radius-container);
}

.room-list-view__soldout-title {
  font-size: var(--font-size-body);
  font-weight: 600;
  color: var(--color-text);
}

.room-list-view__soldout-desc {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
}

.room-list-view__empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-8) var(--space-4);
  text-align: center;
}

.room-list-view__empty-title {
  font-size: var(--font-size-body);
  font-weight: 600;
  color: var(--color-text);
}

.room-list-view__empty-desc {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
  max-width: 36em;
}

.room-list-view__empty-hint {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
}
</style>
