<script setup lang="ts">
/**
 * 房态标签。
 * 颜色使用主题变量（可用绿、已预订蓝、入住中紫、待清洁橙、维修中红），
 * 且始终同时显示中文文字，不依赖颜色单独传达状态。
 */
import { computed } from 'vue'

import { ROOM_STATUS_LABELS } from '../api/types'
import type { RoomStatus } from '../api/types'
import { ROOM_STATUS_COLORS } from './charts/theme-colors'

const props = defineProps<{ status: RoomStatus }>()

const label = computed(() => ROOM_STATUS_LABELS[props.status])
/** 与环形图共用同一份主题色映射，避免两处色值漂移 */
const colorValue = computed(() => ROOM_STATUS_COLORS[props.status] ?? 'var(--color-text-muted)')
</script>

<template>
  <span class="status-tag" :style="{ '--status-color': colorValue }">
    <span class="status-tag__dot" aria-hidden="true"></span>
    <span class="status-tag__text">{{ label }}</span>
  </span>
</template>

<style scoped>
.status-tag {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: 2px var(--space-2);
  border: 1px solid var(--status-color);
  border-radius: var(--radius-container);
  color: var(--status-color);
  font-size: var(--font-size-body-sm);
  line-height: 1.4;
  white-space: nowrap;
}

.status-tag__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background-color: var(--status-color);
}

.status-tag__text {
  font-weight: 500;
}
</style>
