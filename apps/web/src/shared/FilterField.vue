<script setup lang="ts">
/** 筛选字段：标签 + 控件，宽度在主容器内自适应 */
defineProps<{
  label: string
  wide?: boolean
}>()
</script>

<template>
  <label class="ui-filter-field filter-field" :class="{ 'filter-field--wide': wide }">
    <span class="filter-field__label">{{ label }}</span>
    <span class="filter-field__control"><slot /></span>
  </label>
</template>

<style scoped>
.filter-field {
  display: flex;
  flex: 1 1 180px;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}

.filter-field--wide {
  flex: 2 1 320px;
}

.filter-field__label {
  color: var(--color-text-secondary);
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-medium);
  line-height: 1.5;
}

.filter-field__control {
  display: block;
  min-width: 0;
}
</style>
