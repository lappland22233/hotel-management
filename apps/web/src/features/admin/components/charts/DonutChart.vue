<script setup lang="ts">
/**
 * 环形图（手写内联 SVG，不引入任何图表库）。
 *
 * - 用 `stroke-dasharray` + `stroke-dashoffset` 把圆按占比切成多段，避免路径计算；
 * - 图例由父组件渲染（便于与筛选联动），本组件通过 `select` 事件抛出被点击的分段；
 * - 无数据（或全部为 0）时渲染空态，不画空环。
 */
import { computed } from 'vue'

const props = defineProps<{
  /** 分段：颜色取自主题变量的 CSS 变量表达式 */
  segments: { label: string; value: number; color: string }[]
  /** 圆环中心上方的小字，例如「本页房间」 */
  centerLabel?: string
  /** 圆环中心下方的大字，例如总数 */
  centerValue?: string
  /** 无障碍描述；不传时按分段自动生成（含各段数量） */
  ariaLabel?: string
  /** 无数据时的空态文案 */
  emptyText?: string
}>()

const emit = defineEmits<{ select: [label: string] }>()

const SIZE = 180
const CENTER = SIZE / 2
const RADIUS = 68
const THICKNESS = 22
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

const segments = computed(() => props.segments ?? [])
const total = computed(() =>
  segments.value.reduce(
    (sum, segment) => sum + (Number.isFinite(segment.value) ? Math.max(0, segment.value) : 0),
    0,
  ),
)
const hasData = computed(() => segments.value.length > 0 && total.value > 0)
const emptyLabel = computed(() => props.emptyText ?? '暂无数据')

const arcs = computed(() => {
  const circumference = CIRCUMFERENCE
  const single = segments.value.length === 1
  let offset = 0
  return segments.value.map((segment, index) => {
    const value = Number.isFinite(segment.value) ? Math.max(0, segment.value) : 0
    const fraction = total.value > 0 ? value / total.value : 0
    const length = fraction * circumference
    const arc = {
      key: `${index}-${segment.label}`,
      label: segment.label,
      value,
      color: segment.color,
      /** 单段时整体是一个圆，直接不写 dasharray，避免部分浏览器把 `x 0` 渲染成空 */
      dashArray: single ? undefined : `${length} ${circumference - length}`,
      dashOffset: -offset,
      title: `${segment.label}：${value.toLocaleString('zh-CN')}（${Math.round(fraction * 100)}%）`,
    }
    offset += length
    return arc
  })
})

/** 自动生成的无障碍描述：包含每一段的数量，读屏无需看图也能拿到数据 */
const ariaText = computed(() => {
  if (props.ariaLabel) {
    return props.ariaLabel
  }
  const detail = segments.value
    .map((segment) => `${segment.label} ${Math.max(0, segment.value).toLocaleString('zh-CN')}`)
    .join('、')
  return `环形图：共 ${total.value.toLocaleString('zh-CN')}，${detail}`
})

function handleSelect(label: string): void {
  emit('select', label)
}
</script>

<template>
  <div class="donut-chart">
    <p v-if="!hasData" class="donut-chart__empty" role="status">{{ emptyLabel }}</p>

    <svg
      v-else
      class="donut-chart__svg"
      :viewBox="`0 0 ${SIZE} ${SIZE}`"
      preserveAspectRatio="xMidYMid meet"
      role="img"
      :aria-label="ariaText"
      xmlns="http://www.w3.org/2000/svg"
    >
      <title>{{ ariaText }}</title>

      <circle
        v-for="arc in arcs"
        :key="arc.key"
        class="donut-chart__segment"
        :cx="CENTER"
        :cy="CENTER"
        :r="RADIUS"
        fill="none"
        :stroke="arc.color"
        :stroke-width="THICKNESS"
        :stroke-dasharray="arc.dashArray"
        :stroke-dashoffset="arc.dashOffset"
        :transform="`rotate(-90 ${CENTER} ${CENTER})`"
        @click="handleSelect(arc.label)"
      >
        <title>{{ arc.title }}</title>
      </circle>

      <text
        v-if="props.centerLabel"
        class="donut-chart__center-label"
        :x="CENTER"
        :y="CENTER - 6"
        text-anchor="middle"
        dominant-baseline="middle"
      >
        {{ props.centerLabel }}
      </text>
      <text
        v-if="props.centerValue"
        class="donut-chart__center-value"
        :x="CENTER"
        :y="CENTER + 18"
        text-anchor="middle"
        dominant-baseline="middle"
      >
        {{ props.centerValue }}
      </text>
    </svg>
  </div>
</template>

<style scoped>
.donut-chart {
  width: 100%;
  max-width: 200px;
}

.donut-chart__svg {
  display: block;
  width: 100%;
  height: auto;
}

.donut-chart__segment {
  /* 分段可点：与图例共用同一套筛选行为 */
  cursor: pointer;
  transition: opacity 0.15s ease;
}

.donut-chart__segment:hover {
  opacity: 0.82;
}

.donut-chart__center-label {
  fill: var(--color-text-muted);
  font-size: 11px;
}

.donut-chart__center-value {
  fill: var(--color-text);
  font-size: 20px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.donut-chart__empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 180px;
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}
</style>
