<script setup lang="ts">
/**
 * 员工管理 `/admin/staff`，仅 `staff:view` 可见。
 * 列表含账号、姓名、角色、启用；新建密码必填、编辑密码选填；停用前二次确认。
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

import { ROLE_LABELS, canManageRole } from '@/features/auth/permissions'
import { currentUser } from '@/features/auth/session'
import AsyncSection from '@/shared/AsyncSection.vue'
import { describeSubmitFailure } from '@/shared/form-errors'
import { fetchStaff, updateStaff } from '../api/admin-api'
import type { Staff } from '../api/types'
import StaffFormDialog from '../components/StaffFormDialog.vue'

const items = ref<Staff[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const loading = ref(false)
const loadError = ref<string | null>(null)

const dialogVisible = ref(false)
const editing = ref<Staff | null>(null)
const disablingId = ref<string | null>(null)

const role = currentUser()?.role

/** 当前账号能否维护目标员工 */
function canEdit(row: Staff): boolean {
  return role ? canManageRole(role, row.role) : false
}

async function load(): Promise<void> {
  loading.value = true
  loadError.value = null
  try {
    const result = await fetchStaff({ page: page.value, pageSize: pageSize.value })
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

function openEdit(row: Staff): void {
  editing.value = row
  dialogVisible.value = true
}

async function handleSaved(): Promise<void> {
  dialogVisible.value = false
  editing.value = null
  await load()
}

/** 停用账号会使该员工的全部会话立即失效 */
async function disable(row: Staff): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `停用后账号 ${row.username} 的所有会话会立即失效，该员工无法再登录。历史记录会保留。确认停用？`,
      '停用员工账号',
      { confirmButtonText: '确认停用', cancelButtonText: '取消', type: 'warning' },
    )
  } catch {
    return
  }

  disablingId.value = row.id
  try {
    await updateStaff(row.id, { enabled: false })
    ElMessage.success('账号已停用')
    await load()
  } catch (error) {
    ElMessage.error(describeSubmitFailure(error).message)
  } finally {
    disablingId.value = null
  }
}

watch(page, () => void load())
watch(pageSize, () => {
  page.value = 1
  void load()
})

onMounted(() => void load())

const isEmpty = computed(() => !loading.value && !loadError.value && items.value.length === 0)
</script>

<template>
  <section class="staff">
    <header class="staff__header">
      <div>
        <h2 class="staff__title">员工</h2>
        <p class="staff__hint">维护员工账号与角色；停用会立即失效该员工的会话。</p>
      </div>
      <ElButton type="primary" @click="openCreate">新建员工</ElButton>
    </header>

    <div class="surface-card staff__body">
      <AsyncSection
        :loading="loading"
        :error="loadError"
        :empty="isEmpty"
        empty-text="还没有员工账号"
        :on-retry="load"
      >
        <div class="staff__table-wrap">
          <ElTable :data="items" row-key="id" stripe table-layout="auto">
            <ElTableColumn prop="username" label="账号" min-width="130" />
            <ElTableColumn prop="displayName" label="姓名" min-width="110" />
            <ElTableColumn label="角色" min-width="120">
              <template #default="{ row }">{{ ROLE_LABELS[row.role as Staff['role']] }}</template>
            </ElTableColumn>
            <ElTableColumn label="启用" min-width="90">
              <template #default="{ row }">
                <ElTag :type="row.enabled ? 'success' : 'info'" disable-transitions>
                  {{ row.enabled ? '已启用' : '已停用' }}
                </ElTag>
              </template>
            </ElTableColumn>
            <ElTableColumn label="操作" min-width="180">
              <template #default="{ row }">
                <div class="staff__actions">
                  <ElButton
                    v-if="canEdit(row as Staff)"
                    size="small"
                    text
                    type="primary"
                    :aria-label="`编辑员工 ${row.displayName}`"
                    @click="openEdit(row as Staff)"
                  >
                    编辑
                  </ElButton>
                  <ElButton
                    v-if="canEdit(row as Staff) && row.enabled"
                    size="small"
                    text
                    type="danger"
                    :loading="disablingId === row.id"
                    :aria-label="`停用员工 ${row.displayName}`"
                    @click="disable(row as Staff)"
                  >
                    停用
                  </ElButton>
                  <span v-if="!canEdit(row as Staff)" class="staff__muted">无权维护</span>
                </div>
              </template>
            </ElTableColumn>
            <template #empty>
              <ElEmpty description="没有员工" />
            </template>
          </ElTable>
        </div>

        <div class="staff__pagination">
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

    <StaffFormDialog
      :visible="dialogVisible"
      :staff="editing"
      @close="dialogVisible = false"
      @saved="handleSaved"
    />
  </section>
</template>

<style scoped>
.staff {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.staff__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.staff__title {
  font-size: var(--font-size-title);
}

.staff__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.staff__body {
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.staff__table-wrap {
  width: 100%;
  overflow-x: auto;
}

.staff__actions {
  display: flex;
  gap: var(--space-1);
  flex-wrap: wrap;
  align-items: center;
}

.staff__pagination {
  display: flex;
  justify-content: flex-end;
}

.staff__muted {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}
</style>
