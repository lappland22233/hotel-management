<script setup lang="ts">
/**
 * 房态看板 `/admin`。
 * 日期默认酒店时区的今天；支持房型、楼层、状态筛选与刷新。
 * 列：房号、房型、楼层、房态；拥有 `room:clean` 的角色可确认清洁。
 * 表格上方是「房态分布」卡片（环形图 + 五态图例），按**当前页**数据统计，
 * 点击图例即把状态筛选设为该状态并重新查询。
 */
import { computed, onMounted, ref, watch } from 'vue'
import {
  ElButton,
  ElDatePicker,
  ElEmpty,
  ElMessage,
  ElOption,
  ElPagination,
  ElSelect,
  ElTable,
  ElTableColumn,
  ElTag,
} from 'element-plus'

import { hasPermission } from '@/features/auth/permissions'
import { currentUser } from '@/features/auth/session'
import AsyncSection from '@/shared/AsyncSection.vue'
import { describeSubmitFailure } from '@/shared/form-errors'
import { hotelToday } from '@/shared/hotel-date'
import { fetchRoomStatus, fetchRoomTypes, fetchRooms, markRoomClean } from '../api/admin-api'
import { ROOM_STATUS_LABELS } from '../api/types'
import type { AdminRoomType, RoomStatus, RoomStatusItem } from '../api/types'
import { watchCurrentHotel } from '../hotel-store'
import RoomStatusDonut from '../components/RoomStatusDonut.vue'
import StatusTag from '../components/StatusTag.vue'

const today = hotelToday()

const date = ref(today)
const roomTypeId = ref<string>('')
const floor = ref<string>('')
const status = ref<RoomStatus | ''>('')
const page = ref(1)
const pageSize = ref(20)

const items = ref<RoomStatusItem[]>([])
const total = ref(0)
const loading = ref(false)
const loadError = ref<string | null>(null)
const roomTypes = ref<AdminRoomType[]>([])
const roomTypeError = ref<string | null>(null)
/** 楼层选项取自房间列表，避免筛选后下拉只剩当前楼层 */
const floorOptions = ref<string[]>([])
const cleaningId = ref<string | null>(null)

const canClean = computed(() => {
  const role = currentUser()?.role
  return role ? hasPermission(role, 'room:clean') : false
})

const roomTypeName = (id: string): string =>
  roomTypes.value.find((item) => item.id === id)?.name ?? id

const statusOptions = Object.entries(ROOM_STATUS_LABELS) as [RoomStatus, string][]

async function loadRoomTypes(): Promise<void> {
  roomTypeError.value = null
  try {
    const result = await fetchRoomTypes({ page: 1, pageSize: 100 })
    roomTypes.value = result.items
  } catch (error) {
    roomTypeError.value = describeSubmitFailure(error).message
  }
}

/** 楼层与房型筛选选项与看板结果解耦，保证下拉始终完整 */
async function loadFilterOptions(): Promise<void> {
  try {
    const result = await fetchRooms({ page: 1, pageSize: 100 })
    floorOptions.value = [...new Set(result.items.map((room) => room.floor))].sort()
  } catch {
    floorOptions.value = []
  }
}

async function load(): Promise<void> {
  loading.value = true
  loadError.value = null
  try {
    const result = await fetchRoomStatus({
      date: date.value,
      roomTypeId: roomTypeId.value || undefined,
      floor: floor.value || undefined,
      status: status.value || undefined,
      page: page.value,
      pageSize: pageSize.value,
    })
    items.value = result.items
    total.value = result.total
    // 越界页（例如筛选后总页数减少）回到最后一页
    if (items.value.length === 0 && result.total > 0 && page.value > 1) {
      page.value = Math.max(1, Math.ceil(result.total / pageSize.value))
    }
  } catch (error) {
    loadError.value = describeSubmitFailure(error).message
    items.value = []
    total.value = 0
  } finally {
    loading.value = false
  }
}

/** 筛选条件变化时重新查询并回到第一页 */
function applyFilters(): void {
  page.value = 1
  void load()
}

/**
 * 当前页各房态的房间数。
 * 契约没有全量汇总字段，因此按当前页统计，并在卡片标题注明「本页」，不冒充全店总数。
 */
const statusCounts = computed<Record<RoomStatus, number>>(() => {
  const counts: Record<RoomStatus, number> = {
    available: 0,
    reserved: 0,
    occupied: 0,
    needs_cleaning: 0,
    maintenance: 0,
  }
  for (const item of items.value) {
    counts[item.status] += 1
  }
  return counts
})

/** 点击图例：设为该状态筛选；再次点击同一状态则取消 */
function toggleStatus(next: RoomStatus): void {
  status.value = status.value === next ? '' : next
  applyFilters()
}

async function confirmClean(row: RoomStatusItem): Promise<void> {
  if (cleaningId.value) {
    return
  }
  cleaningId.value = row.roomId
  try {
    await markRoomClean(row.roomId)
    ElMessage.success(`房间 ${row.roomNumber} 已确认清洁`)
    await load()
  } catch (error) {
    ElMessage.error(describeSubmitFailure(error).message)
  } finally {
    cleaningId.value = null
  }
}

watch(page, () => void load())
watch(pageSize, () => {
  page.value = 1
  void load()
})

/** 顶栏切换门店后重新拉取本店房型、筛选选项与看板数据 */
watchCurrentHotel(() => {
  page.value = 1
  roomTypeId.value = ''
  floor.value = ''
  void Promise.all([loadRoomTypes(), loadFilterOptions(), load()])
})

onMounted(async () => {
  await Promise.all([loadRoomTypes(), loadFilterOptions(), load()])
})

const isEmpty = computed(() => !loading.value && !loadError.value && items.value.length === 0)
</script>

<template>
  <section class="room-status">
    <header class="room-status__header">
      <h2 class="room-status__title">房态看板</h2>
      <p class="room-status__hint">按日期查看各房间的可用、预订、在住、清洁与维修状态。</p>
    </header>

    <div class="surface-card room-status__filters">
      <label class="filter">
        <span class="filter__label">日期</span>
        <ElDatePicker
          v-model="date"
          type="date"
          value-format="YYYY-MM-DD"
          format="YYYY-MM-DD"
          placeholder="选择日期"
          @change="applyFilters"
        />
      </label>

      <label class="filter">
        <span class="filter__label">房型</span>
        <ElSelect
          v-model="roomTypeId"
          placeholder="全部房型"
          clearable
          filterable
          @change="applyFilters"
        >
          <ElOption v-for="item in roomTypes" :key="item.id" :label="item.name" :value="item.id" />
        </ElSelect>
      </label>

      <label class="filter">
        <span class="filter__label">楼层</span>
        <ElSelect v-model="floor" placeholder="全部楼层" clearable @change="applyFilters">
          <ElOption v-for="item in floorOptions" :key="item" :label="item" :value="item" />
        </ElSelect>
      </label>

      <label class="filter">
        <span class="filter__label">房态</span>
        <ElSelect v-model="status" placeholder="全部状态" clearable @change="applyFilters">
          <ElOption
            v-for="[value, label] in statusOptions"
            :key="value"
            :label="label"
            :value="value"
          />
        </ElSelect>
      </label>

      <ElButton type="primary" :loading="loading" @click="load">刷新</ElButton>
    </div>

    <p v-if="roomTypeError" class="room-status__notice" role="status">
      房型名称加载失败，暂以房型 ID 显示：{{ roomTypeError }}
    </p>

    <!-- 房态分布：按当前页数据统计，标题显式标注「本页」 -->
    <section v-if="items.length > 0" class="surface-card room-status__distribution">
      <header class="room-status__distribution-header">
        <h3 class="room-status__distribution-title">房态分布</h3>
        <p class="room-status__distribution-hint">
          本页 {{ items.length.toLocaleString('zh-CN') }} 间 · 点击图例可筛选房态
        </p>
      </header>
      <RoomStatusDonut :counts="statusCounts" :active="status" @select="toggleStatus" />
    </section>

    <div class="surface-card room-status__body">
      <AsyncSection
        :loading="loading"
        :error="loadError"
        :empty="isEmpty"
        empty-text="该日期与筛选条件下没有房间"
        :on-retry="load"
      >
        <div class="room-status__table-wrap">
          <ElTable :data="items" row-key="roomId" stripe table-layout="auto">
            <ElTableColumn prop="roomNumber" label="房号" min-width="100" />
            <ElTableColumn label="房型" min-width="140">
              <template #default="{ row }">{{ roomTypeName(row.roomTypeId) }}</template>
            </ElTableColumn>
            <ElTableColumn prop="floor" label="楼层" min-width="80" />
            <ElTableColumn label="房态" min-width="120">
              <template #default="{ row }">
                <StatusTag :status="row.status as RoomStatus" />
              </template>
            </ElTableColumn>
            <ElTableColumn v-if="canClean" label="操作" min-width="120">
              <template #default="{ row }">
                <ElButton
                  v-if="row.status === 'needs_cleaning'"
                  size="small"
                  type="primary"
                  plain
                  :loading="cleaningId === row.roomId"
                  :aria-label="`确认房间 ${row.roomNumber} 已清洁`"
                  @click="confirmClean(row as RoomStatusItem)"
                >
                  确认清洁
                </ElButton>
                <ElTag v-else size="small" type="info" disable-transitions>无需清洁</ElTag>
              </template>
            </ElTableColumn>
            <template #empty>
              <ElEmpty description="没有匹配的房间" />
            </template>
          </ElTable>
        </div>

        <div class="room-status__pagination">
          <ElPagination
            v-model:current-page="page"
            v-model:page-size="pageSize"
            :total="total"
            :page-sizes="[10, 20, 50, 100]"
            layout="total, sizes, prev, pager, next"
            background
          />
        </div>
      </AsyncSection>
    </div>
  </section>
</template>

<style scoped>
.room-status {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.room-status__header {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.room-status__title {
  font-size: var(--font-size-title);
}

.room-status__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.room-status__filters {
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

.filter__label {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.room-status__body {
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.room-status__table-wrap {
  width: 100%;
  overflow-x: auto;
}

.room-status__pagination {
  display: flex;
  justify-content: flex-end;
}

.room-status__notice {
  color: var(--color-status-cleaning);
  font-size: var(--font-size-body-sm);
}

.room-status__distribution {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
}

.room-status__distribution-header {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-2);
}

.room-status__distribution-title {
  font-size: var(--font-size-body);
  font-weight: 600;
}

.room-status__distribution-hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}
</style>
