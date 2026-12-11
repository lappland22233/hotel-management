<script setup lang="ts">
/**
 * 异步区域容器：统一加载、空、失败与重试。
 * 所有后台异步列表/详情都应包在此组件内，保证一致反馈。
 */
import { ElButton } from 'element-plus'

import EmptyIllustration from './illustrations/EmptyIllustration.vue'

interface Props {
  /** 是否正在加载 */
  loading?: boolean
  /** 失败文案，传入即视为失败态 */
  error?: string | null
  /** 加载完成但无数据 */
  empty?: boolean
  /** 空态文案 */
  emptyText?: string
  /**
   * 空态是否显示装饰插画。
   * 默认关闭，保持既有页面与测试的表现不变；需要时显式打开。
   */
  emptyIllustration?: boolean
  /** 重试回调；不传则不显示重试按钮 */
  onRetry?: () => void
}

const props = withDefaults(defineProps<Props>(), {
  loading: false,
  error: null,
  empty: false,
  emptyText: '暂无数据',
  emptyIllustration: false,
  onRetry: undefined,
})

const retryText = '重试'
</script>

<template>
  <div class="async-section">
    <div v-if="props.loading" class="async-section__state" role="status" aria-live="polite">
      <span class="async-section__spinner" aria-hidden="true"></span>
      <p class="async-section__text">加载中…</p>
    </div>

    <div v-else-if="props.error" class="async-section__state" role="alert">
      <p class="async-section__title">请求失败</p>
      <p class="async-section__text">{{ props.error }}</p>
      <ElButton v-if="props.onRetry" type="primary" plain @click="props.onRetry()">
        {{ retryText }}
      </ElButton>
    </div>

    <div v-else-if="props.empty" class="async-section__state">
      <!-- 插画只做装饰：不参与标题层级，读屏跳过；需要语义时用 `empty` 插槽自行提供 -->
      <EmptyIllustration v-if="props.emptyIllustration" aria-hidden="true" label="暂无数据的插画" />
      <slot name="empty">
        <p class="async-section__text">{{ props.emptyText }}</p>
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
  text-align: center;
  color: var(--color-text-muted);
}

.async-section__title {
  color: var(--color-text);
  font-size: var(--font-size-body);
}

.async-section__text {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
}

.async-section__spinner {
  width: 20px;
  height: 20px;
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
    animation-duration: 2s;
  }
}
</style>
