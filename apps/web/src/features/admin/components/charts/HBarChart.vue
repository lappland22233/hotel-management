<script setup lang="ts">
/**
 * 按房型的横向条形图（手写内联 SVG，不引入任何图表库）。
 *
 * - 左侧房型名称、右侧金额标签，按金额降序；
 * - 最多展示 8 条，其余聚合为「其他」（金额求和），避免房型多时挤成一团；
 * - 每一行带 `<title>`，样式宽度由 `viewBox` + `width: 100%` 自适应。
 */
import { computed } from 'vue'

const props = defineProps<{
  /** 数据点：`label` 为房型名，`value` 为金额（分） */
  data: { label: string; value: number }[]
  /** 无障碍描述，必须包含关键数据 */
  ariaLabel: string
  /** 数值格式化，默认按中文千分位 */
  valueFormatter?: (value: number) => string
  /** 无数据时的空态文案 */
  emptyText?: string
  /** 最多展示的条目数，超出的聚合为「其他」 */
  maxItems?: number
}>()

const VIEW_WIDTH = 760
const ROW_HEIGHT = 34
const BAR_HEIGHT = 16
/** 左侧名称区宽度 */
const LABEL_WIDTH = 180
/** 右侧金额标签区宽度 */
const VALUE_WIDTH = 130
const PLOT_WIDTH = VIEW_WIDTH - LABEL_WIDTH - VALUE_WIDTH
const TOP = 8
const BOTTOM = 8

const maxItems = computed(() => props.maxItems ?? 8)
const emptyLabel = computed(() => props.emptyText ?? '暂无数据')

function defaultFormat(value: number): string {
  return value.toLocaleString('zh-CN')
}

function format(value: number): string {
  return props.valueFormatter ? props.valueFormatter(value) : defaultFormat(value)
}

function truncate(label: string, max = 12): string {
  return label.length > max ? `${label.slice(0, max)}…` : label
}

interface Row {
  key: string
  label: string
  value: number
  isOther: boolean
}

/**
 * 降序排序 + 「其他」聚合。
 * 聚合行的金额是其余各行之**和**（而不是平均值），保证总览数字仍然对得上。
 */
function aggregate(source: { label: string; value: number }[], limit: number): Row[] {
  const sorted = source
    .map((item) => ({
      label: item.label,
      value: Number.isFinite(item.value) ? item.value : 0,
    }))
    .sort((left, right) => right.value - left.value)

  if (sorted.length <= limit) {
    return sorted.map((item, index) => ({
      key: `${index}-${item.label}`,
      label: item.label,
      value: item.value,
      isOther: false,
    }))
  }

  const head = sorted.slice(0, limit).map((item, index) => ({
    key: `${index}-${item.label}`,
    label: item.label,
    value: item.value,
    isOther: false,
  }))
  const restTotal = sorted.slice(limit).reduce((sum, item) => sum + item.value, 0)
  return [...head, { key: 'other', label: '其他', value: restTotal, isOther: true }]
}

const rows = computed(() => aggregate(props.data ?? [], maxItems.value))
const hasData = computed(() => rows.value.length > 0)
const viewHeight = computed(() => TOP + BOTTOM + rows.value.length * ROW_HEIGHT)
const maxValue = computed(() => rows.value.reduce((top, row) => Math.max(top, row.value), 0))

const bars = computed(() =>
  rows.value.map((row, index) => {
    const ratio = maxValue.value > 0 ? row.value / maxValue.value : 0
    const y = TOP + index * ROW_HEIGHT + (ROW_HEIGHT - BAR_HEIGHT) / 2
    return {
      ...row,
      title: `${row.label}：${format(row.value)}`,
      y,
      trackWidth: PLOT_WIDTH,
      width: Math.max(row.value > 0 ? 2 : 0, ratio * PLOT_WIDTH),
      centerY: y + BAR_HEIGHT / 2,
    }
  }),
)
</script>

<template>
  <div class="hbar-chart">
    <p v-if="!hasData" class="hbar-chart__empty" role="status">{{ emptyLabel }}</p>

    <svg
      v-else
      class="hbar-chart__svg"
      :viewBox="`0 0 ${VIEW_WIDTH} ${viewHeight}`"
      preserveAspectRatio="xMidYMid meet"
      role="img"
      :aria-label="props.ariaLabel"
      xmlns="http://www.w3.org/2000/svg"
    >
      <title>{{ props.ariaLabel }}</title>

      <g v-for="bar in bars" :key="bar.key">
        <text class="hbar-chart__label" :x="0" :y="bar.centerY" dominant-baseline="middle">
          {{ truncate(bar.label) }}
        </text>
        <rect
          class="hbar-chart__track"
          :x="LABEL_WIDTH"
          :y="bar.y"
          :width="bar.trackWidth"
          :height="BAR_HEIGHT"
          rx="4"
          ry="4"
        />
        <rect
          class="hbar-chart__bar"
          :class="{ 'hbar-chart__bar--other': bar.isOther }"
          :x="LABEL_WIDTH"
          :y="bar.y"
          :width="bar.width"
          :height="BAR_HEIGHT"
          rx="4"
          ry="4"
        >
          <title>{{ bar.title }}</title>
        </rect>
        <text
          class="hbar-chart__value"
          :x="VIEW_WIDTH"
          :y="bar.centerY"
          text-anchor="end"
          dominant-baseline="middle"
        >
          {{ format(bar.value) }}
        </text>
      </g>
    </svg>
  </div>
</template>

<style scoped>
.hbar-chart {
  width: 100%;
}

.hbar-chart__svg {
  display: block;
  width: 100%;
  height: auto;
}

.hbar-chart__label {
  fill: var(--color-text);
  font-size: 12px;
}

.hbar-chart__value {
  fill: var(--color-text);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.hbar-chart__track {
  fill: var(--color-page-bg);
}

.hbar-chart__bar {
  fill: var(--color-brand);
}

/* 「其他」用中性色，避免与具体房型混为一谈 */
.hbar-chart__bar--other {
  fill: var(--color-text-muted);
  opacity: 0.55;
}

.hbar-chart__empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 160px;
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}
</style>
