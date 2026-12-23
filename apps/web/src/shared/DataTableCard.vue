<script setup lang="ts">
/** 数据表格卡片：统一异步状态、横向滚动容器与分页 */
import { ElPagination } from 'element-plus'
import AsyncSection from './AsyncSection.vue'

withDefaults(
  defineProps<{
    loading?: boolean
    error?: string | null
    empty?: boolean
    emptyText?: string
    onRetry?: () => void
    page?: number
    pageSize?: number
    total?: number
    showPagination?: boolean
    flat?: boolean
  }>(),
  {
    loading: false,
    error: null,
    empty: false,
    emptyText: '暂无数据',
    onRetry: undefined,
    page: 1,
    pageSize: 20,
    total: 0,
    showPagination: true,
    flat: false,
  },
)

const emit = defineEmits<{
  'update:page': [page: number]
  'update:pageSize': [pageSize: number]
}>()
</script>

<template>
  <div class="data-table-card" :class="{ 'data-table-card--flat': flat }">
    <AsyncSection
      :loading="loading"
      :error="error"
      :empty="empty"
      :empty-text="emptyText"
      :on-retry="onRetry"
    >
      <div class="data-table-card__body">
        <div class="data-table-card__scroll">
          <slot />
        </div>
        <div v-if="showPagination" class="data-table-card__footer">
          <ElPagination
            :current-page="page"
            :page-size="pageSize"
            :total="total"
            :page-sizes="[10, 20, 50, 100]"
            layout="total, sizes, prev, pager, next"
            background
            @update:current-page="emit('update:page', $event)"
            @update:page-size="emit('update:pageSize', $event)"
          />
        </div>
      </div>
    </AsyncSection>
  </div>
</template>

<style scoped>
.data-table-card {
  padding: var(--space-4);
  background-color: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-container);
}

.data-table-card--flat {
  padding: var(--space-3) 0 0;
  background-color: transparent;
  border: 0;
  border-radius: 0;
}

.data-table-card__body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.data-table-card__scroll {
  width: 100%;
  overflow-x: auto;
}

.data-table-card__footer {
  display: flex;
  justify-content: flex-end;
}
</style>
