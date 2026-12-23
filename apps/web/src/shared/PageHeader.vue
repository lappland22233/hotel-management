<script setup lang="ts">
/** 页面头：每页唯一的 h1 + 说明 + 操作区 */
defineProps<{
  title: string
  hint?: string
  titleId?: string
}>()
</script>

<template>
  <header class="page-header">
    <div class="page-header__copy">
      <h1 :id="titleId" class="page-header__title">{{ title }}</h1>
      <p v-if="hint" class="page-header__hint">{{ hint }}</p>
    </div>
    <div v-if="$slots.actions" class="page-header__actions">
      <slot name="actions" />
    </div>
  </header>
</template>

<style scoped>
.page-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-3);
}

.page-header__copy {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}

.page-header__title {
  color: var(--color-text);
  font-size: var(--font-size-title);
  font-weight: var(--font-weight-bold);
  line-height: var(--line-height-tight);
}

.page-header__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
  line-height: var(--line-height-base);
}

.page-header__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
</style>
