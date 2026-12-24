<script setup lang="ts">
/** 筛选栏：统一响应式字段排列与操作区 */
withDefaults(
  defineProps<{
    label?: string
  }>(),
  { label: '筛选条件' },
)
</script>

<template>
  <section class="surface-card filter-bar" :aria-label="label">
    <div class="filter-bar__fields">
      <slot />
    </div>
    <div v-if="$slots.actions" class="filter-bar__actions">
      <slot name="actions" />
    </div>
  </section>
</template>

<style scoped>
.filter-bar {
  display: flex;
  align-items: flex-end;
  flex-wrap: wrap;
  gap: var(--space-3);
  padding: var(--space-4);
}

.filter-bar__fields {
  display: flex;
  flex: 1 1 auto;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--space-3);
  min-width: 0;
}

.filter-bar__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

@media (max-width: 480px) {
  .filter-bar,
  .filter-bar__fields {
    align-items: stretch;
    flex-direction: column;
  }
}
</style>
