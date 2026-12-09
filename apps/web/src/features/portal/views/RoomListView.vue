<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElPagination } from 'element-plus'

import AsyncSection from '@/shared/AsyncSection.vue'
import { countNights, hotelToday, isCalendarDate } from '@/shared/hotel-date'
import RoomSearchForm from '@/features/portal/components/RoomSearchForm.vue'
import RoomTypeCard from '@/features/portal/components/RoomTypeCard.vue'
import type { RoomSearchValues } from '@/features/portal/components/RoomSearchForm.vue'
import { fetchRoomTypes, toApiError } from '@/features/portal/api/portal-api'
import { addDays } from '@/features/portal/date'
import type { RoomType } from '@/features/portal/api/types'

/**
 * 房型列表页：按入住日、离店日和人数筛选。
 * 切换筛选条件后展示查询进度，并区分无房、无匹配房型和请求失败。
 */

const route = useRoute()
const router = useRouter()

function parseGuests(value: unknown): number {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 2
}

function parseDate(value: unknown, fallback: string): string {
  return typeof value === 'string' && isCalendarDate(value) ? value : fallback
}

const defaultCheckIn = hotelToday()
const firstCheckin = parseDate(route.query.checkinDate ?? route.query.checkInDate, defaultCheckIn)

const searchValues = ref<RoomSearchValues>({
  checkinDate: firstCheckin,
  checkoutDate: parseDate(
    route.query.checkoutDate ?? route.query.checkOutDate,
    addDays(firstCheckin, 1),
  ),
  guestCount: parseGuests(route.query.guestCount ?? route.query.guests),
})

const PAGE_SIZE = 20
const currentPage = ref(1)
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

async function runSearch(values: RoomSearchValues, page = 1): Promise<void> {
  controller?.abort()
  const current = new AbortController()
  controller = current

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

function syncQuery(values: RoomSearchValues): void {
  void router.replace({
    name: 'portal-room-list',
    query: {
      checkinDate: values.checkinDate,
      checkoutDate: values.checkoutDate,
      guestCount: String(values.guestCount),
    },
  })
}

function handleSearch(values: RoomSearchValues): void {
  searchValues.value = values
  syncQuery(values)
  void runSearch(values)
}

function handleRetry(): void {
  void runSearch(searchValues.value, currentPage.value)
}

function handlePageChange(page: number): void {
  void runSearch(searchValues.value, page)
}

watch(
  () => route.query,
  (query) => {
    if (route.name !== 'portal-room-list') {
      return
    }
    const next: RoomSearchValues = {
      checkinDate: parseDate(
        query.checkinDate ?? query.checkInDate,
        searchValues.value.checkinDate,
      ),
      checkoutDate: parseDate(
        query.checkoutDate ?? query.checkOutDate,
        searchValues.value.checkoutDate,
      ),
      guestCount: parseGuests(query.guestCount ?? query.guests),
    }
    const unchanged =
      next.checkinDate === searchValues.value.checkinDate &&
      next.checkoutDate === searchValues.value.checkoutDate &&
      next.guestCount === searchValues.value.guestCount
    if (!unchanged) {
      searchValues.value = next
      void runSearch(next)
    }
  },
)

onMounted(() => {
  void runSearch(searchValues.value)
})

onBeforeUnmount(() => {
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
