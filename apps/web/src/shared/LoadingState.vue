<script setup lang="ts">
/** 统一加载态：spinner + 状态文案，role=status 供读屏播报 */
withDefaults(
  defineProps<{
    label?: string
  }>(),
  { label: '加载中…' },
)
</script>

<template>
  <div class="loading-state" role="status" aria-live="polite" aria-busy="true">
    <span class="loading-state__spinner" aria-hidden="true"></span>
    <p class="loading-state__text">{{ label }}</p>
  </div>
</template>

<style scoped>
.loading-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-3);
  padding: var(--space-5) var(--space-4);
  color: var(--color-text-muted);
  text-align: center;
}

.loading-state__spinner {
  width: 20px;
  height: 20px;
  border: 2px solid var(--color-border);
  border-top-color: var(--color-brand);
  border-radius: 50%;
  animation: loading-spin 0.8s linear infinite;
}

.loading-state__text {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

@keyframes loading-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .loading-state__spinner {
    animation-duration: 2s;
  }
}
</style>
