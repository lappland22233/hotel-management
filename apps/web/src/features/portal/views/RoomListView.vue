<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import AsyncSection from '@/features/portal/components/AsyncSection.vue'
import RoomSearchForm from '@/features/portal/components/RoomSearchForm.vue'
import RoomTypeCard from '@/features/portal/components/RoomTypeCard.vue'
import type { RoomSearchValues } from '@/features/portal/components/RoomSearchForm.vue'
import { fetchRoomTypes, toApiError } from '@/features/portal/api/portal-api'
import { addDays, countNights, isValidLocalDate, today } from '@/features/portal/api/date-price'
import type { RoomTypeSummary } from '@/features/portal/api/types'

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
  return typeof value === 'string' && isValidLocalDate(value) ? value : fallback
}

const defaultCheckIn = today()
const defaultCheckOut = addDays(defaultCheckIn, 1)

const searchValues = ref<RoomSearchValues>({
  checkInDate: parseDate(route.query.checkInDate, defaultCheckIn),
  checkOutDate: parseDate(route.query.checkOutDate, defaultCheckOut),
  guests: parseGuests(route.query.guests),
})

const roomTypes = ref<RoomTypeSummary[]>([])
const loading = ref(false)
const errorMessage = ref('')
const fieldErrors = ref<Record<string, string>>({})
const hasSearched = ref(false)

const nights = computed(() =>
  countNights(searchValues.value.checkInDate, searchValues.value.checkOutDate),
)

/** 透传给详情页的查询串，保持筛选条件 */
const detailQuery = computed(() => {
  const params = new URLSearchParams({
    checkInDate: searchValues.value.checkInDate,
    checkOutDate: searchValues.value.checkOutDate,
    guests: String(searchValues.value.guests),
  })
  return `?${params.toString()}`
})

/** 无匹配房型：没有任何房型满足人数等筛选条件 */
const noMatchingRoomType = computed(() => hasSearched.value && roomTypes.value.length === 0)

/** 无房：有匹配房型但所选日期全部售罄 */
const noAvailableRoom = computed(
  () =>
    roomTypes.value.length > 0 && roomTypes.value.every((item) => item.availability === 'sold_out'),
)

/** 查询进度文案 */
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
  const total = roomTypes.value.length
  if (total === 0) {
    return '无匹配房型'
  }
  const available = roomTypes.value.filter((item) => item.availability === 'available').length
  if (available === 0) {
    return `共 ${total} 个房型，所选日期无房`
  }
  return `共 ${total} 个房型，其中 ${available} 个可售`
})

let controller: AbortController | null = null

async function runSearch(values: RoomSearchValues): Promise<void> {
  controller?.abort()
  const current = new AbortController()
  controller = current

  loading.value = true
  errorMessage.value = ''
  fieldErrors.value = {}

  try {
    const result = await fetchRoomTypes(
      {
        checkInDate: values.checkInDate,
        checkOutDate: values.checkOutDate,
        guests: values.guests,
        page: 1,
        pageSize: 20,
      },
      current.signal,
    )
    if (controller !== current) {
      return
    }
    roomTypes.value = result.items
    hasSearched.value = true
  } catch (error) {
    if (controller !== current) {
      return
    }
    const apiError = toApiError(error)
    errorMessage.value = apiError.message
    fieldErrors.value = apiError.fieldErrors
    roomTypes.value = []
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
      checkInDate: values.checkInDate,
      checkOutDate: values.checkOutDate,
      guests: String(values.guests),
    },
  })
}

function handleSearch(values: RoomSearchValues): void {
  searchValues.value = values
  syncQuery(values)
  void runSearch(values)
}

function handleRetry(): void {
  void runSearch(searchValues.value)
}

watch(
  () => route.query,
  (query) => {
    if (route.name !== 'portal-room-list') {
      return
    }
    const next: RoomSearchValues = {
      checkInDate: parseDate(query.checkInDate, searchValues.value.checkInDate),
      checkOutDate: parseDate(query.checkOutDate, searchValues.value.checkOutDate),
      guests: parseGuests(query.guests),
    }
    const unchanged =
      next.checkInDate === searchValues.value.checkInDate &&
      next.checkOutDate === searchValues.value.checkOutDate &&
      next.guests === searchValues.value.guests
    if (!unchanged) {
      searchValues.value = next
      void runSearch(next)
    }
  },
)

onMounted(() => {
  void runSearch(searchValues.value)
})
</script>

<template>
  <div class="room-list-view">
    <header class="room-list-view__header">
      <h1>房型</h1>
      <p class="room-list-view__desc">
        按入住日、离店日和人数查询可售房型。价格标注币种、计价周期和适用日期。
      </p>
    </header>

    <RoomSearchForm :initial-values="searchValues" :submitting="loading" @search="handleSearch" />

    <p v-if="progressText" class="room-list-view__progress" role="status" aria-live="polite">
      {{ progressText }}
    </p>

    <p v-if="Object.keys(fieldErrors).length > 0" class="room-list-view__field-errors" role="alert">
      <span v-for="(message, field) in fieldErrors" :key="field">{{ message }}</span>
    </p>

    <AsyncSection
      :loading="loading"
      loading-text="正在查询可售房型…"
      :error-message="errorMessage"
      :empty="noMatchingRoomType"
      empty-title="无匹配房型"
      empty-description="当前筛选条件下没有满足人数要求的房型，请调整入住人数或日期后重试。"
      @retry="handleRetry"
    >
      <template #empty-action>
        <p class="room-list-view__empty-hint">可尝试减少入住人数，或选择其他入住日期。</p>
      </template>

      <div v-if="noAvailableRoom" class="room-list-view__soldout" role="status">
        <p class="room-list-view__soldout-title">所选日期无房</p>
        <p class="room-list-view__soldout-desc">
          以下房型在 {{ searchValues.checkInDate }} 至
          {{ searchValues.checkOutDate }} 期间已售罄，请调整日期或联系酒店。
        </p>
      </div>

      <ul class="room-list-view__list">
        <li v-for="roomType in roomTypes" :key="roomType.id">
          <RoomTypeCard :room-type="roomType" :detail-query="detailQuery" :nights="nights" />
        </li>
      </ul>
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

.room-list-view__field-errors {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  font-size: var(--font-size-body-sm);
  color: var(--color-status-maintenance);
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

.room-list-view__empty-hint {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
}
</style>
