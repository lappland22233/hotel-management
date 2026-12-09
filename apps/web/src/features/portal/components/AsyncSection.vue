<script setup lang="ts">
import { ElButton } from 'element-plus'

/**
 * 异步区域状态反馈：加载、空状态、失败与重试入口。
 * 门户各异步区域统一使用，保证加载、失败和重试体验一致。
 */
withDefaults(
  defineProps<{
    /** 是否加载中 */
    loading: boolean
    /** 加载中展示的文案 */
    loadingText?: string
    /** 失败时的可展示文案，为空视为未失败 */
    errorMessage?: string
    /** 是否为空状态 */
    empty?: boolean
    /** 空状态标题 */
    emptyTitle?: string
    /** 空状态说明 */
    emptyDescription?: string
    /** 失败态重试按钮文案 */
    retryText?: string
  }>(),
  {
    loadingText: '加载中…',
    errorMessage: '',
    empty: false,
    emptyTitle: '暂无内容',
    emptyDescription: '',
    retryText: '重试',
  },
)

const emit = defineEmits<{
  retry: []
}>()
</script>

<template>
  <div class="async-section">
    <div v-if="loading" class="async-section__state" role="status" aria-live="polite">
      <span class="async-section__spinner" aria-hidden="true" />
      <p class="async-section__text">{{ loadingText }}</p>
    </div>

    <div v-else-if="errorMessage" class="async-section__state" role="alert">
      <p class="async-section__title">请求失败</p>
      <p class="async-section__text">{{ errorMessage }}</p>
      <ElButton type="primary" plain @click="emit('retry')">{{ retryText }}</ElButton>
    </div>

    <div v-else-if="empty" class="async-section__state">
      <p class="async-section__title">{{ emptyTitle }}</p>
      <p v-if="emptyDescription" class="async-section__text">{{ emptyDescription }}</p>
      <slot name="empty-action" />
    </div>

    <div v-else>
      <slot />
    </div>
  </div>
</template>

<style scoped>
.async-section__state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-8) var(--space-4);
  text-align: center;
  background-color: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-container);
}

.async-section__title {
  font-size: var(--font-size-body);
  font-weight: 600;
  color: var(--color-text);
}

.async-section__text {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
  max-width: 32em;
}

.async-section__spinner {
  width: 24px;
  height: 24px;
  border: 2px solid var(--color-border);
  border-top-color: var(--color-brand);
  border-radius: 50%;
  animation: async-section-spin 0.8s linear infinite;
}

@keyframes async-section-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .async-section__spinner {
    animation-duration: 2.4s;
  }
}
</style>
