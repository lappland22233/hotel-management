<script setup lang="ts">
/**
 * 业务状态徽标：圆点 + 文案 + 浅底描边。
 * 只接收登记表给出的 label/tone，不自行映射业务枚举；始终显示文字，不依赖颜色单独传达。
 */
import type { StatusTone } from './status'

defineProps<{
  label: string
  tone: StatusTone
}>()
</script>

<template>
  <span class="status-badge" :data-tone="tone">
    <span class="status-badge__dot" aria-hidden="true"></span>
    <span class="status-badge__text">{{ label }}</span>
  </span>
</template>

<style scoped>
.status-badge {
  --status-fg: var(--tone-neutral-fg);
  --status-bg: var(--tone-neutral-bg);
  --status-border: var(--tone-neutral-border);

  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: 2px var(--space-2);
  color: var(--status-fg);
  background-color: var(--status-bg);
  border: 1px solid var(--status-border);
  border-radius: var(--radius-pill);
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-medium);
  line-height: 1.6;
  white-space: nowrap;
}

.status-badge[data-tone='positive'] {
  --status-fg: var(--tone-positive-fg);
  --status-bg: var(--tone-positive-bg);
  --status-border: var(--tone-positive-border);
}

.status-badge[data-tone='info'] {
  --status-fg: var(--tone-info-fg);
  --status-bg: var(--tone-info-bg);
  --status-border: var(--tone-info-border);
}

.status-badge[data-tone='active'] {
  --status-fg: var(--tone-active-fg);
  --status-bg: var(--tone-active-bg);
  --status-border: var(--tone-active-border);
}

.status-badge[data-tone='attention'] {
  --status-fg: var(--tone-attention-fg);
  --status-bg: var(--tone-attention-bg);
  --status-border: var(--tone-attention-border);
}

.status-badge[data-tone='critical'] {
  --status-fg: var(--tone-critical-fg);
  --status-bg: var(--tone-critical-bg);
  --status-border: var(--tone-critical-border);
}

.status-badge__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background-color: var(--status-fg);
}

.status-badge__text {
  line-height: 1.4;
}
</style>
