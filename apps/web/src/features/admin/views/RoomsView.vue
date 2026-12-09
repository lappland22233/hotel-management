<script setup lang="ts">
/**
 * 房间管理 `/admin/rooms`。
 * 列表展示房号、房型、楼层、启用、维修与清洁状态；
 * 经理与运维可新建/编辑，拥有 `room:clean` 的角色可确认清洁（二次确认）。
 */
import { computed, onMounted, ref, watch } from 'vue'
import {
  ElButton,
  ElEmpty,
  ElMessage,
  ElMessageBox,
  ElPagination,
  ElTable,
  ElTableColumn,
  ElTag,
} from 'element-plus'

import { hasPermission } from '@/features/auth/permissions'
import { currentUser } from '@/features/auth/session'
import AsyncSection from '@/shared/AsyncSection.vue'
import { describeSubmitFailure } from '@/shared/form-errors'
import { fetchRooms, fetchRoomTypes, markRoomClean } from '../api/admin-api'
import { CLEANING_STATUS_LABELS } from '../api/types'
import type { AdminRoomType, Room } from '../api/types'
import { watchCurrentHotel } from '../hotel-store'
import RoomFormDialog from '../components/RoomFormDialog.vue'

const items = ref<Room[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const loading = ref(false)
const loadError = ref<string | null>(null)

const roomTypes = ref<AdminRoomType[]>([])
const dialogVisible = ref(false)
const editing = ref<Room | null>(null)
const cleaningId = ref<string | null>(null)

const role = currentUser()?.role
const canManage = computed(() => (role ? hasPermission(role, 'room:manage') : false))
const canClean = computed(() => (role ? hasPermission(role, 'room:clean') : false))

const roomTypeName = (id: string): string =>
  roomTypes.value.find((item) => item.id === id)?.name ?? id

async function loadRoomTypes(): Promise<void> {
  try {
    const result = await fetchRoomTypes({ page: 1, pageSize: 100 })
    roomTypes.value = result.items
  } catch {
    // 房型名称仅用于展示，失败时回退显示房型 ID
    roomTypes.value = []
  }
}

async function load(): Promise<void> {
  loading.value = true
  loadError.value = null
  try {
    const result = await fetchRooms({ page: page.value, pageSize: pageSize.value })
    items.value = result.items
    total.value = result.total
  } catch (error) {
    loadError.value = describeSubmitFailure(error).message
    items.value = []
    total.value = 0
  } finally {
    loading.value = false
  }
}

function openCreate(): void {
  editing.value = null
  dialogVisible.value = true
}

function openEdit(row: Room): void {
  editing.value = row
  dialogVisible.value = true
}

async function handleSaved(): Promise<void> {
  dialogVisible.value = false
  editing.value = null
  await load()
}

async function confirmClean(row: Room): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `确认房间 ${row.roomNumber} 已完成清扫？确认后房态变为可用，可重新办理入住。`,
      '确认清洁',
      { confirmButtonText: '确认清洁', cancelButtonText: '取消', type: 'warning' },
    )
  } catch {
    return
  }

  cleaningId.value = row.id
  try {
    await markRoomClean(row.id)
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

/** 顶栏切换门店后重新拉取本店房型与房间 */
watchCurrentHotel(() => {
  page.value = 1
  void Promise.all([loadRoomTypes(), load()])
})

onMounted(async () => {
  await Promise.all([loadRoomTypes(), load()])
})

const isEmpty = computed(() => !loading.value && !loadError.value && items.value.length === 0)
</script>

<template>
  <section class="rooms">
    <header class="rooms__header">
      <div>
        <h2 class="rooms__title">房间</h2>
        <p class="rooms__hint">维护房号、房型、楼层、启用与维修状态，并确认清洁。</p>
      </div>
      <ElButton v-if="canManage" type="primary" @click="openCreate">新建房间</ElButton>
    </header>

    <div class="surface-card rooms__body">
      <AsyncSection
        :loading="loading"
        :error="loadError"
        :empty="isEmpty"
        empty-text="还没有房间，先新建房间"
        :on-retry="load"
      >
        <div class="rooms__table-wrap">
          <ElTable :data="items" row-key="id" stripe table-layout="auto">
            <ElTableColumn prop="roomNumber" label="房号" min-width="100" />
            <ElTableColumn label="房型" min-width="140">
              <template #default="{ row }">{{ roomTypeName(row.roomTypeId) }}</template>
            </ElTableColumn>
            <ElTableColumn prop="floor" label="楼层" min-width="80" />
            <ElTableColumn label="启用" min-width="90">
              <template #default="{ row }">
                <ElTag :type="row.enabled ? 'success' : 'info'" disable-transitions>
                  {{ row.enabled ? '已启用' : '已停用' }}
                </ElTag>
              </template>
            </ElTableColumn>
            <ElTableColumn label="维修" min-width="90">
              <template #default="{ row }">
                <ElTag :type="row.maintenance ? 'danger' : 'success'" disable-transitions>
                  {{ row.maintenance ? '维修中' : '正常' }}
                </ElTag>
              </template>
            </ElTableColumn>
            <ElTableColumn label="清洁状态" min-width="110">
              <template #default="{ row }">
                <ElTag
                  :type="row.cleaningStatus === 'clean' ? 'success' : 'warning'"
                  disable-transitions
                >
                  {{ CLEANING_STATUS_LABELS[row.cleaningStatus as 'clean' | 'needs_cleaning'] }}
                </ElTag>
              </template>
            </ElTableColumn>
            <ElTableColumn v-if="canManage || canClean" label="操作" min-width="160">
              <template #default="{ row }">
                <div class="rooms__actions">
                  <ElButton
                    v-if="canManage"
                    size="small"
                    text
                    type="primary"
                    :aria-label="`编辑房间 ${row.roomNumber}`"
                    @click="openEdit(row as Room)"
                  >
                    编辑
                  </ElButton>
                  <ElButton
                    v-if="canClean && row.cleaningStatus === 'needs_cleaning'"
                    size="small"
                    type="primary"
                    plain
                    :loading="cleaningId === row.id"
                    :aria-label="`确认房间 ${row.roomNumber} 已清洁`"
                    @click="confirmClean(row as Room)"
                  >
                    确认清洁
                  </ElButton>
                </div>
              </template>
            </ElTableColumn>
            <template #empty>
              <ElEmpty description="没有房间" />
            </template>
          </ElTable>
        </div>

        <div class="rooms__pagination">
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

    <RoomFormDialog
      :visible="dialogVisible"
      :room="editing"
      :room-types="roomTypes"
      @close="dialogVisible = false"
      @saved="handleSaved"
    />
  </section>
</template>

<style scoped>
.rooms {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.rooms__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.rooms__title {
  font-size: var(--font-size-title);
}

.rooms__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.rooms__body {
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.rooms__table-wrap {
  width: 100%;
  overflow-x: auto;
}

.rooms__actions {
  display: flex;
  gap: var(--space-1);
  flex-wrap: wrap;
}

.rooms__pagination {
  display: flex;
  justify-content: flex-end;
}
</style>
