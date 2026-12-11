<script setup lang="ts">
/**
 * 房态分布卡片：环形图 + 五态图例。
 *
 * 数据来自房态看板**当前页**的查询结果（契约没有全量汇总字段），
 * 因此标题与 `aria-label` 都显式标注「本页」，不让人误以为是全店总数。
 * 图例既是说明也是筛选入口：点击把状态筛选设为该状态，再次点击取消（由父组件处理）。
 */
import { computed } from 'vue'

import { ROOM_STATUS_LABELS } from '../api/types'
import type { RoomStatus } from '../api/types'
import DonutChart from './charts/DonutChart.vue'
import { ROOM_STATUS_COLORS, ROOM_STATUS_ORDER } from './charts/theme-colors'

const props = defineProps<{
  /** 当前页各状态的房间数 */
  counts: Record<RoomStatus, number>
  /** 当前生效的状态筛选，用于图例高亮与 `aria-pressed` */
  active?: RoomStatus | ''
}>()

const emit = defineEmits<{ select: [status: RoomStatus] }>()

const items = computed(() =>
  ROOM_STATUS_ORDER.map((status) => ({
    status,
    label: ROOM_STATUS_LABELS[status],
    color: ROOM_STATUS_COLORS[status],
    count: props.counts[status] ?? 0,
  })),
)

const total = computed(() => items.value.reduce((sum, item) => sum + item.count, 0))

const segments = computed(() =>
  items.value.map((item) => ({ label: item.label, value: item.count, color: item.color })),
)

/** 读屏描述带上每一态的数量，不必看图也能拿到数据 */
const ariaLabel = computed(() => {
  const detail = items.value
    .map((item) => `${item.label} ${item.count.toLocaleString('zh-CN')} 间`)
    .join('、')
  return `房态分布环形图（本页 ${total.value.toLocaleString('zh-CN')} 间）：${detail}`
})

function select(status: RoomStatus): void {
  emit('select', status)
}
</script>

<template>
  <div class="room-status-donut">
    <DonutChart
      :segments="segments"
      :center-label="`本页 ${total.toLocaleString('zh-CN')} 间`"
      center-value="房态"
      :ariaLabel="ariaLabel"
      empty-text="当前页没有房间"
    />

    <ul class="room-status-donut__legend">
      <li v-for="item in items" :key="item.status">
        <button
          type="button"
          class="room-status-donut__legend-item"
          :class="{ 'room-status-donut__legend-item--active': props.active === item.status }"
          :aria-pressed="props.active === item.status"
          :data-status="item.status"
          :aria-label="`按房态「${item.label}」筛选（${item.count.toLocaleString('zh-CN')} 间）`"
          @click="select(item.status)"
        >
          <span
            class="room-status-donut__dot"
            :style="{ backgroundColor: item.color }"
            aria-hidden="true"
          ></span>
          <span class="room-status-donut__label">{{ item.label }}</span>
          <span class="room-status-donut__count">{{ item.count.toLocaleString('zh-CN') }}</span>
        </button>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.room-status-donut {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-6);
}

.room-status-donut__legend {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  margin: 0;
  padding: 0;
  list-style: none;
  min-width: 200px;
}

.room-status-donut__legend-item {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  padding: var(--space-1) var(--space-2);
  border: 1px solid transparent;
  border-radius: var(--radius-container);
  background: none;
  color: var(--color-text);
  font: inherit;
  font-size: var(--font-size-body-sm);
  cursor: pointer;
  text-align: left;
}

.room-status-donut__legend-item:hover {
  background-color: var(--color-page-bg);
}

.room-status-donut__legend-item--active {
  border-color: var(--color-brand);
  background-color: var(--el-color-primary-light-9);
}

.room-status-donut__dot {
  flex: 0 0 auto;
  width: 10px;
  height: 10px;
  border-radius: 50%;
}

.room-status-donut__label {
  flex: 1 1 auto;
}

.room-status-donut__count {
  font-variant-numeric: tabular-nums;
  color: var(--color-text-muted);
}
</style>
