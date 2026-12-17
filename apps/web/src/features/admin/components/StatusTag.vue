<script setup lang="ts">
/**
 * 房态标签。
 * 颜色使用主题变量（可用绿、已预订蓝、入住中紫、待清洁橙、维修中红），
 * 且始终同时显示中文文字，不依赖颜色单独传达状态。
 *
 * 组件职责：把后端返回的房态枚举（RoomStatus）渲染成「圆点 + 中文文案」的描边小标签，
 * 供房态看板、房间列表、预订列表等多处复用，保证全站房态视觉与文案口径一致。
 * 该组件是纯展示组件：不持有状态、不发网络请求、不派发事件，一切由 props 驱动。
 */
// 引入 computed：把入参房态派生为「中文文案」「主题色」两个随 props 自动更新的只读计算值
import { computed } from 'vue'

// 引入房态中文文案映射表：房态枚举 → 面向用户的中文名称（如待清洁、维修中）
import { ROOM_STATUS_LABELS } from '../api/types'
// 以 type 方式引入房态类型，仅参与编译期类型检查，约束 props.status 只能取约定枚举值
import type { RoomStatus } from '../api/types'
// 引入房态主题色映射：与房态环形图共用同一份色板，避免同一状态在两处呈现不同颜色
import { ROOM_STATUS_COLORS } from './charts/theme-colors'

// 声明组件入参：status 为必填房态枚举，由父组件（如房态看板、房间列表的行）传入
const props = defineProps<{ status: RoomStatus }>()

// 由房态枚举派生中文文案；房态变化时自动重算，模板里直接插值展示
const label = computed(() => ROOM_STATUS_LABELS[props.status])
/** 与环形图共用同一份主题色映射，避免两处色值漂移 */
// 由房态枚举派生 CSS 颜色值；映射缺失时回退中性灰，保证样式降级后依然可读
const colorValue = computed(() => ROOM_STATUS_COLORS[props.status] ?? 'var(--color-text-muted)')
</script>

<template>
  <span class="status-tag" :style="{ '--status-color': colorValue }">
    <!-- 状态圆点：纯装饰元素，aria-hidden 避免读屏软件把它当内容朗读 -->
    <span class="status-tag__dot" aria-hidden="true"></span>
    <!-- 状态中文文案：必须始终可见，确保色觉障碍用户不依赖颜色也能识别房态 -->
    <span class="status-tag__text">{{ label }}</span>
  </span>
</template>

<style scoped>
/* 标签外框：横向弹性排列圆点与文案，边框与文字同色，形成「描边胶囊」视觉 */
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

/* 状态圆点：6px 实心圆，颜色继承父级下发的 --status-color */
.status-tag__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background-color: var(--status-color);
}

/* 状态文案：中等字重，与表格中的普通文本形成层级区分 */
.status-tag__text {
  font-weight: 500;
}
</style>
