<script setup lang="ts">
/** 统一空态：插画 + 文案，不引入额外标题层级，避免打乱文档大纲 */
import EmptyIllustration from './illustrations/EmptyIllustration.vue'

withDefaults(
  defineProps<{
    title?: string
    description?: string
    illustration?: boolean
  }>(),
  {
    title: '暂无数据',
    description: '',
    illustration: true,
  },
)
</script>

<template>
  <div class="empty-state">
    <EmptyIllustration v-if="illustration" class="empty-state__art" aria-hidden="true" />
    <p class="empty-state__title">{{ title }}</p>
    <p v-if="description" class="empty-state__description">{{ description }}</p>
  </div>
</template>

<style scoped>
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-6) var(--space-4);
  text-align: center;
}

.empty-state__art {
  max-width: 132px;
}

.empty-state__title {
  color: var(--color-text);
  font-size: var(--font-size-body-sm);
  font-weight: var(--font-weight-semibold);
}

.empty-state__description {
  max-width: 42ch;
  color: var(--color-text-muted);
  font-size: var(--font-size-caption);
  line-height: var(--line-height-base);
}
</style>
