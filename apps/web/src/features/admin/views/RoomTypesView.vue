<script setup lang="ts">
/**
 * 房型管理 `/admin/room-types`。
 * 全部员工可查看与导出；经理与运维可见新建、编辑与导入。
 */
import { computed, onMounted, ref, watch } from 'vue'
import {
  ElButton,
  ElEmpty,
  ElMessage,
  ElPagination,
  ElTable,
  ElTableColumn,
  ElTag,
} from 'element-plus'

import { hasPermission } from '@/features/auth/permissions'
import { currentUser } from '@/features/auth/session'
import AsyncSection from '@/shared/AsyncSection.vue'
import MoneyText from '@/shared/MoneyText.vue'
import { downloadCsv } from '@/shared/csv'
import { describeSubmitFailure } from '@/shared/form-errors'
import { hotelToday } from '@/shared/hotel-date'
import { exportRoomTypesCsv, fetchRoomTypes } from '../api/admin-api'
import type { AdminRoomType } from '../api/types'
import { watchCurrentHotel } from '../hotel-store'
import RoomTypeFormDialog from '../components/RoomTypeFormDialog.vue'
import RoomTypeImportDialog from '../components/RoomTypeImportDialog.vue'

const items = ref<AdminRoomType[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const loading = ref(false)
const loadError = ref<string | null>(null)

const dialogVisible = ref(false)
const editing = ref<AdminRoomType | null>(null)

const exporting = ref(false)
const importVisible = ref(false)

const canManage = computed(() => {
  const role = currentUser()?.role
  return role ? hasPermission(role, 'roomType:manage') : false
})

async function load(): Promise<void> {
  loading.value = true
  loadError.value = null
  try {
    const result = await fetchRoomTypes({ page: page.value, pageSize: pageSize.value })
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

/**
 * 导出 CSV：走 admin-api 拿文本，再由 `downloadCsv` 触发 `Blob` 下载。
 * 文件名固定为 `房型-{今天}.csv`（酒店时区）。
 */
async function handleExport(): Promise<void> {
  if (exporting.value) {
    return
  }
  exporting.value = true
  try {
    const csv = await exportRoomTypesCsv()
    downloadCsv(`房型-${hotelToday()}.csv`, csv)
    ElMessage.success('已导出房型 CSV')
  } catch (error) {
    ElMessage.error(describeSubmitFailure(error).message || '导出失败，请稍后重试')
  } finally {
    exporting.value = false
  }
}

/** 导入成功后关闭弹窗并刷新列表（成功提示由弹窗负责，避免同一条消息出现两次） */
async function handleImported(): Promise<void> {
  importVisible.value = false
  await load()
}

function openCreate(): void {
  editing.value = null
  dialogVisible.value = true
}

function openEdit(row: AdminRoomType): void {
  editing.value = row
  dialogVisible.value = true
}

async function handleSaved(): Promise<void> {
  dialogVisible.value = false
  editing.value = null
  ElMessage.success('房型信息已更新')
  await load()
}

watch(page, () => void load())
watch(pageSize, () => {
  page.value = 1
  void load()
})

/** 顶栏切换门店后回到第一页并重载本店房型 */
watchCurrentHotel(() => {
  page.value = 1
  void load()
})

onMounted(() => void load())

const isEmpty = computed(() => !loading.value && !loadError.value && items.value.length === 0)
</script>

<template>
  <section class="room-types">
    <header class="room-types__header">
      <div>
        <h2 class="room-types__title">房型</h2>
        <p class="room-types__hint">维护房型名称、床型、入住人数与每晚参考价。</p>
      </div>
      <div class="room-types__toolbar">
        <!-- 导出只需 roomType:view：进入本页即有该权限 -->
        <ElButton :loading="exporting" :disabled="exporting" @click="handleExport">
          导出 CSV
        </ElButton>
        <template v-if="canManage">
          <ElButton :disabled="exporting" @click="importVisible = true">导入 CSV</ElButton>
          <ElButton type="primary" @click="openCreate">新建房型</ElButton>
        </template>
      </div>
    </header>

    <div class="surface-card room-types__body">
      <AsyncSection
        :loading="loading"
        :error="loadError"
        :empty="isEmpty"
        empty-text="还没有房型，先新建一个房型"
        empty-illustration
        :on-retry="load"
      >
        <div class="room-types__table-wrap">
          <ElTable :data="items" row-key="id" stripe table-layout="auto">
            <ElTableColumn prop="name" label="名称" min-width="140" />
            <ElTableColumn prop="bedType" label="床型" min-width="120" />
            <ElTableColumn prop="capacity" label="人数上限" min-width="100" />
            <ElTableColumn label="每晚参考价" min-width="180">
              <template #default="{ row }">
                <MoneyText
                  :amount-cents="row.nightlyRateCents as number"
                  :currency="row.currency as string"
                />
              </template>
            </ElTableColumn>
            <ElTableColumn prop="currency" label="币种" min-width="80" />
            <ElTableColumn label="状态" min-width="100">
              <template #default="{ row }">
                <ElTag :type="row.enabled ? 'success' : 'info'" disable-transitions>
                  {{ row.enabled ? '已启用' : '已停用' }}
                </ElTag>
              </template>
            </ElTableColumn>
            <ElTableColumn v-if="canManage" label="操作" min-width="100">
              <template #default="{ row }">
                <ElButton
                  size="small"
                  text
                  type="primary"
                  :aria-label="`编辑房型 ${row.name}`"
                  @click="openEdit(row as AdminRoomType)"
                >
                  编辑
                </ElButton>
              </template>
            </ElTableColumn>
            <template #empty>
              <ElEmpty description="没有房型" />
            </template>
          </ElTable>
        </div>

        <div class="room-types__pagination">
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

    <RoomTypeFormDialog
      :visible="dialogVisible"
      :room-type="editing"
      @close="dialogVisible = false"
      @saved="handleSaved"
    />

    <RoomTypeImportDialog
      :visible="importVisible"
      @close="importVisible = false"
      @imported="handleImported"
    />
  </section>
</template>

<style scoped>
.room-types {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.room-types__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.room-types__title {
  font-size: var(--font-size-title);
}

.room-types__toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.room-types__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.room-types__body {
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.room-types__table-wrap {
  width: 100%;
  overflow-x: auto;
}

.room-types__pagination {
  display: flex;
  justify-content: flex-end;
}
</style>
