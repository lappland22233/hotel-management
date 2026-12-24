<script setup lang="ts">
/**
 * 异步区域容器：统一加载、空、失败与重试。
 * 加载用 LoadingState，空态默认 EmptyState（统一插画），失败保留可读原因与重试入口。
 */
import { ElButton } from 'element-plus'
import EmptyState from './EmptyState.vue'
import LoadingState from './LoadingState.vue'

interface Props {
  loading?: boolean
  error?: string | null
  empty?: boolean
  emptyText?: string
  emptyDescription?: string
  onRetry?: () => void
}

const props = withDefaults(defineProps<Props>(), {
  loading: false,
  error: null,
  empty: false,
  emptyText: '暂无数据',
  emptyDescription: '',
  onRetry: undefined,
})

const retryText = '重试'
</script>

<template>
  <div class="async-section">
    <LoadingState v-if="props.loading" />

    <div v-else-if="props.error" class="async-section__state" role="alert">
      <p class="async-section__title">请求失败</p>
      <p class="async-section__text">{{ props.error }}</p>
      <ElButton v-if="props.onRetry" type="primary" plain @click="props.onRetry()">
        {{ retryText }}
      </ElButton>
    </div>

    <div v-else-if="props.empty" class="async-section__state">
      <slot name="empty">
        <EmptyState :title="props.emptyText" :description="props.emptyDescription" />
      </slot>
    </div>

    <slot v-else />
  </div>
</template>

<style scoped>
.async-section {
  display: block;
}

.async-section__state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-3);
  padding: var(--space-8) var(--space-4);
  color: var(--color-text-muted);
  text-align: center;
}

.async-section__title {
  color: var(--color-text);
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-semibold);
}

.async-section__text {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}
</style>
