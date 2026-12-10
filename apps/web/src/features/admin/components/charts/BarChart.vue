<script setup lang="ts">
/**
 * 按日金额柱状图（手写内联 SVG，不引入任何图表库）。
 *
 * - 自适应宽度：固定 `viewBox` + `width: 100%`，容器变窄整体等比缩放；
 * - Y 轴 4 段间隔 → 5 条参考线（含 0 基线），刻度文案交给 `valueFormatter`；
 * - X 轴稀疏标签：最多 8 个；跨度超过 60 天时只保留参考线，不画满刻度（避免糊成一片）；
 * - 每根柱子带 `<title>`，鼠标悬停与读屏都能拿到日期与金额；无数据时渲染空态而非空坐标轴。
 */
import { computed } from 'vue'

const props = defineProps<{
  /** 数据点：`label` 为横轴标签（通常是日期），`value` 为金额（分） */
  data: { label: string; value: number }[]
  /** 无障碍描述，必须包含关键数据；渲染为 SVG 的 `aria-label` 与 `<title>` */
  ariaLabel: string
  /** 刻度与柱子的数值格式化，默认按中文千分位 */
  valueFormatter?: (value: number) => string
  /** 无数据时的空态文案 */
  emptyText?: string
}>()

/** SVG 逻辑尺寸；实际宽度由 CSS 撑满，高度按比例自适应 */
const VIEW_WIDTH = 760
const VIEW_HEIGHT = 260
const PADDING = { top: 16, right: 16, bottom: 40, left: 76 }
/** Y 轴的段数：4 段 → 5 条参考线（0、1/4、2/4、3/4、4/4） */
const TICK_INTERVALS = 4
/** X 轴最多显示的标签数 */
const MAX_X_LABELS = 8
/** 超过该天数只保留参考线，不画 X 轴刻度标签 */
const MAX_DAYS_WITH_X_LABELS = 60

const points = computed(() => props.data ?? [])
const hasData = computed(() => points.value.length > 0)
const emptyLabel = computed(() => props.emptyText ?? '暂无数据')

/** 默认千分位；中文数字格式统一走 `toLocaleString('zh-CN')` */
function defaultFormat(value: number): string {
  return value.toLocaleString('zh-CN')
}

function format(value: number): string {
  return props.valueFormatter ? props.valueFormatter(value) : defaultFormat(value)
}

/**
 * 取「好看」的刻度步长：1、2、2.5、5、10 × 10^n。
 * 这样金额刻度不会出现 3333.33 之类的数字。
 */
function niceStep(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) {
    return 1
  }
  const exponent = Math.floor(Math.log10(raw))
  const magnitude = 10 ** exponent
  const residual = raw / magnitude
  let niceResidual = 10
  if (residual <= 1) {
    niceResidual = 1
  } else if (residual <= 2) {
    niceResidual = 2
  } else if (residual <= 2.5) {
    niceResidual = 2.5
  } else if (residual <= 5) {
    niceResidual = 5
  }
  return niceResidual * magnitude
}

const geometry = computed(() => {
  const plotWidth = VIEW_WIDTH - PADDING.left - PADDING.right
  const plotHeight = VIEW_HEIGHT - PADDING.top - PADDING.bottom
  const maxValue = points.value.reduce(
    (top, point) => (Number.isFinite(point.value) ? Math.max(top, point.value) : top),
    0,
  )
  const step = niceStep(maxValue / TICK_INTERVALS)
  // 顶部刻度取步长整数倍，保证所有柱子在绘图区内
  const top = step * TICK_INTERVALS
  const ticks = Array.from({ length: TICK_INTERVALS + 1 }, (_, index) => index * step)
  const band = points.value.length > 0 ? plotWidth / points.value.length : plotWidth
  const barWidth = Math.max(1, Math.min(band * 0.62, 48))
  return { plotWidth, plotHeight, top, ticks, band, barWidth }
})

/** 数值 → 绘图区 Y 坐标 */
function scaleY(value: number): number {
  if (geometry.value.top <= 0) {
    return PADDING.top + geometry.value.plotHeight
  }
  return PADDING.top + geometry.value.plotHeight * (1 - value / geometry.value.top)
}

const bars = computed(() =>
  points.value.map((point, index) => {
    const value = Number.isFinite(point.value) && point.value > 0 ? point.value : 0
    const baseline = PADDING.top + geometry.value.plotHeight
    const height = value > 0 ? Math.max(1, baseline - scaleY(value)) : 0
    return {
      key: `${index}-${point.label}`,
      title: `${point.label}：${format(point.value)}`,
      x:
        PADDING.left +
        geometry.value.band * index +
        (geometry.value.band - geometry.value.barWidth) / 2,
      y: baseline - height,
      width: geometry.value.barWidth,
      height,
    }
  }),
)

/** 超过 60 天时只显示参考线 */
const showXLabels = computed(() => hasData.value && points.value.length <= MAX_DAYS_WITH_X_LABELS)

const xLabels = computed(() => {
  if (!showXLabels.value) {
    return []
  }
  const count = points.value.length
  const stride = Math.max(1, Math.ceil(count / MAX_X_LABELS))
  const labels: { key: string; label: string; x: number }[] = []
  for (let index = 0; index < count; index += stride) {
    const point = points.value[index]
    if (!point) {
      continue
    }
    labels.push({
      key: `x-${index}`,
      label: point.label.length > 10 ? `${point.label.slice(0, 10)}…` : point.label,
      x: PADDING.left + geometry.value.band * (index + 0.5),
    })
  }
  return labels
})
</script>

<template>
  <div class="bar-chart">
    <p v-if="!hasData" class="bar-chart__empty" role="status">{{ emptyLabel }}</p>

    <svg
      v-else
      class="bar-chart__svg"
      :viewBox="`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`"
      preserveAspectRatio="xMidYMid meet"
      role="img"
      :aria-label="props.ariaLabel"
      xmlns="http://www.w3.org/2000/svg"
    >
      <title>{{ props.ariaLabel }}</title>

      <!-- 参考线与 Y 轴刻度：纯装饰，数据由柱子与 aria-label 提供 -->
      <g aria-hidden="true">
        <g v-for="(tick, index) in geometry.ticks" :key="`tick-${index}`">
          <line
            class="bar-chart__gridline"
            :x1="PADDING.left"
            :x2="VIEW_WIDTH - PADDING.right"
            :y1="scaleY(tick)"
            :y2="scaleY(tick)"
          />
          <text
            class="bar-chart__tick"
            :x="PADDING.left - 10"
            :y="scaleY(tick)"
            text-anchor="end"
            dominant-baseline="middle"
          >
            {{ format(tick) }}
          </text>
        </g>
      </g>

      <rect
        v-for="bar in bars"
        :key="bar.key"
        class="bar-chart__bar"
        :x="bar.x"
        :y="bar.y"
        :width="bar.width"
        :height="bar.height"
        rx="2"
        ry="2"
      >
        <title>{{ bar.title }}</title>
      </rect>

      <g v-if="showXLabels" aria-hidden="true">
        <text
          v-for="label in xLabels"
          :key="label.key"
          class="bar-chart__xlabel"
          :x="label.x"
          :y="VIEW_HEIGHT - PADDING.bottom + 22"
          text-anchor="middle"
        >
          {{ label.label }}
        </text>
      </g>
    </svg>
  </div>
</template>

<style scoped>
.bar-chart {
  width: 100%;
}

.bar-chart__svg {
  display: block;
  width: 100%;
  height: auto;
}

.bar-chart__gridline {
  stroke: var(--color-border);
  stroke-width: 1;
}

.bar-chart__tick,
.bar-chart__xlabel {
  fill: var(--color-text-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.bar-chart__bar {
  fill: var(--color-brand);
}

.bar-chart__empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 180px;
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}
</style>
