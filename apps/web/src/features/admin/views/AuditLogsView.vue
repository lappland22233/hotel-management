<script setup lang="ts">
/**
 * 审计日志 `/admin/audit-logs`，仅 `audit:view` 可见。
 * 日期区间与资源类型筛选 + 分页；`detail` 已脱敏（不含密码），用弹窗展示 JSON。
 * 「导出 CSV」复用同一筛选项，文件名标注区间，无日期时用「全部」。
 */
import { computed, onMounted, ref, watch } from 'vue'
import {
  ElButton,
  ElDatePicker,
  ElDialog,
  ElEmpty,
  ElMessage,
  ElOption,
  ElPagination,
  ElSelect,
  ElTable,
  ElTableColumn,
  ElTag,
} from 'element-plus'

import { ROLE_LABELS } from '@/features/auth/permissions'
import type { StaffRole } from '@/features/auth/api/types'
import AsyncSection from '@/shared/AsyncSection.vue'
import { downloadCsv } from '@/shared/csv'
import { describeSubmitFailure } from '@/shared/form-errors'
import { formatDateTime } from '@/shared/hotel-date'
import { exportAuditLogsCsv, fetchAuditLogs } from '../api/admin-api'
import type { AuditLog } from '../api/types'
import { watchCurrentHotel } from '../hotel-store'

const items = ref<AuditLog[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const loading = ref(false)
const loadError = ref<string | null>(null)

const dateFrom = ref('')
const dateTo = ref('')
const resourceType = ref('')

const detailVisible = ref(false)
const detailRecord = ref<AuditLog | null>(null)

/** 资源类型筛选项来自当前结果集，避免写死后端枚举 */
const resourceTypes = computed(() => {
  const values = new Set(items.value.map((item) => item.resourceType))
  return [...values].sort()
})

const methodColor = (method: string): 'success' | 'warning' | 'danger' | 'info' => {
  switch (method.toUpperCase()) {
    case 'POST':
      return 'success'
    case 'PATCH':
      return 'warning'
    case 'DELETE':
      return 'danger'
    default:
      return 'info'
  }
}

async function load(): Promise<void> {
  loading.value = true
  loadError.value = null
  try {
    const result = await fetchAuditLogs({
      dateFrom: dateFrom.value || undefined,
      dateTo: dateTo.value || undefined,
      resourceType: resourceType.value || undefined,
      page: page.value,
      pageSize: pageSize.value,
    })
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

function applyFilters(): void {
  page.value = 1
  void load()
}

/** 导出当前筛选：与列表同口径，文件名在无日期时用「全部」 */
const exporting = ref(false)

async function handleExport(): Promise<void> {
  if (exporting.value) {
    return
  }
  exporting.value = true
  try {
    const csv = await exportAuditLogsCsv({
      dateFrom: dateFrom.value || undefined,
      dateTo: dateTo.value || undefined,
      resourceType: resourceType.value || undefined,
    })
    const from = dateFrom.value || '全部'
    const to = dateTo.value || '全部'
    downloadCsv(`审计日志-${from}-${to}.csv`, csv)
    ElMessage.success('导出已开始，请查看下载文件')
  } catch (error) {
    ElMessage.error(describeSubmitFailure(error).message || '导出失败，请稍后重试')
  } finally {
    exporting.value = false
  }
}

function openDetail(row: AuditLog): void {
  detailRecord.value = row
  detailVisible.value = true
}

/** 详情 JSON 美化展示；后端已脱敏，前端只做展示 */
const detailJson = computed(() => {
  const detail = detailRecord.value?.detail
  if (detail === undefined || detail === null) {
    return '无附加详情'
  }
  try {
    return JSON.stringify(detail, null, 2)
  } catch {
    return String(detail)
  }
})

watch(page, () => void load())
watch(pageSize, () => {
  page.value = 1
  void load()
})

/** 顶栏切换门店后重新拉取该店的审计记录 */
watchCurrentHotel(() => {
  page.value = 1
  void load()
})

onMounted(() => void load())

const isEmpty = computed(() => !loading.value && !loadError.value && items.value.length === 0)
</script>

<template>
  <section class="audit">
    <header class="audit__header">
      <h2 class="audit__title">审计日志</h2>
      <p class="audit__hint">
        记录管理后台写操作的操作人、目标与结果，用于交叉审计；详情已脱敏，不含密码。
      </p>
    </header>

    <div class="surface-card audit__filters">
      <label class="filter">
        <span class="filter__label">开始日期</span>
        <ElDatePicker
          v-model="dateFrom"
          type="date"
          value-format="YYYY-MM-DD"
          format="YYYY-MM-DD"
          placeholder="起始日"
          @change="applyFilters"
        />
      </label>

      <label class="filter">
        <span class="filter__label">结束日期</span>
        <ElDatePicker
          v-model="dateTo"
          type="date"
          value-format="YYYY-MM-DD"
          format="YYYY-MM-DD"
          placeholder="截止日"
          @change="applyFilters"
        />
      </label>

      <label class="filter">
        <span class="filter__label">资源类型</span>
        <ElSelect
          v-model="resourceType"
          placeholder="全部资源"
          clearable
          filterable
          @change="applyFilters"
        >
          <ElOption v-for="item in resourceTypes" :key="item" :label="item" :value="item" />
        </ElSelect>
      </label>

      <ElButton type="primary" :loading="loading" @click="load">刷新</ElButton>
      <ElButton
        :loading="exporting"
        :disabled="exporting"
        aria-label="导出当前筛选条件的审计日志 CSV"
        @click="handleExport"
      >
        导出 CSV
      </ElButton>
    </div>

    <div class="surface-card audit__body">
      <AsyncSection
        :loading="loading"
        :error="loadError"
        :empty="isEmpty"
        empty-text="该筛选条件下没有审计记录"
        :on-retry="load"
      >
        <div class="audit__table-wrap">
          <ElTable :data="items" row-key="id" stripe table-layout="auto">
            <ElTableColumn label="时间" min-width="150">
              <template #default="{ row }">{{ formatDateTime(row.createdAt) }}</template>
            </ElTableColumn>
            <ElTableColumn label="操作人" min-width="160">
              <template #default="{ row }">
                {{ row.actorUsername }}（{{ ROLE_LABELS[row.actorRole as StaffRole] }}）
              </template>
            </ElTableColumn>
            <ElTableColumn prop="action" label="动作" min-width="120" />
            <ElTableColumn label="路径" min-width="200">
              <template #default="{ row }">
                <span class="audit__path">{{ row.path }}</span>
              </template>
            </ElTableColumn>
            <ElTableColumn label="方法" min-width="90">
              <template #default="{ row }">
                <ElTag :type="methodColor(row.method as string)" disable-transitions>
                  {{ row.method }}
                </ElTag>
              </template>
            </ElTableColumn>
            <ElTableColumn label="状态码" min-width="90">
              <template #default="{ row }">
                <ElTag :type="row.statusCode < 400 ? 'success' : 'danger'" disable-transitions>
                  {{ row.statusCode }}
                </ElTag>
              </template>
            </ElTableColumn>
            <ElTableColumn label="详情" min-width="90">
              <template #default="{ row }">
                <ElButton
                  size="small"
                  text
                  type="primary"
                  :aria-label="`查看审计详情 ${row.action}`"
                  @click="openDetail(row as AuditLog)"
                >
                  查看
                </ElButton>
              </template>
            </ElTableColumn>
            <template #empty>
              <ElEmpty description="没有审计记录" />
            </template>
          </ElTable>
        </div>

        <div class="audit__pagination">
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

    <ElDialog v-model="detailVisible" title="审计详情" width="560px">
      <dl v-if="detailRecord" class="audit__detail">
        <div>
          <dt>操作人</dt>
          <dd>{{ detailRecord.actorUsername }}（{{ ROLE_LABELS[detailRecord.actorRole] }}）</dd>
        </div>
        <div>
          <dt>动作</dt>
          <dd>{{ detailRecord.action }}</dd>
        </div>
        <div>
          <dt>资源</dt>
          <dd>{{ detailRecord.resourceType }} / {{ detailRecord.resourceId ?? '—' }}</dd>
        </div>
        <div>
          <dt>请求</dt>
          <dd>{{ detailRecord.method }} {{ detailRecord.path }}</dd>
        </div>
        <div>
          <dt>状态码</dt>
          <dd>{{ detailRecord.statusCode }}</dd>
        </div>
        <div>
          <dt>时间</dt>
          <dd>{{ formatDateTime(detailRecord.createdAt) }}</dd>
        </div>
      </dl>
      <pre class="audit__json">{{ detailJson }}</pre>
    </ElDialog>
  </section>
</template>

<style scoped>
.audit {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.audit__header {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.audit__title {
  font-size: var(--font-size-title);
}

.audit__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.audit__filters {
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

.audit__body {
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.audit__table-wrap {
  width: 100%;
  overflow-x: auto;
}

.audit__path {
  word-break: break-all;
}

.audit__pagination {
  display: flex;
  justify-content: flex-end;
}

.audit__detail {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin: 0 0 var(--space-4);
}

.audit__detail dt {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.audit__detail dd {
  margin: 0;
  color: var(--color-text);
  word-break: break-all;
}

.audit__json {
  margin: 0;
  padding: var(--space-3);
  background-color: var(--color-page-bg);
  border-radius: var(--radius-container);
  font-size: var(--font-size-body-sm);
  overflow-x: auto;
  white-space: pre-wrap;
  word-break: break-all;
}
</style>
