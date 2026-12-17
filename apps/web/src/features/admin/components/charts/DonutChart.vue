<script setup lang="ts">
/**
 * 环形图（手写内联 SVG，不引入任何图表库）。
 *
 * - 用 `stroke-dasharray` + `stroke-dashoffset` 把圆按占比切成多段，避免路径计算；
 * - 图例由父组件渲染（便于与筛选联动），本组件通过 `select` 事件抛出被点击的分段；
 * - 无数据（或全部为 0）时渲染空态，不画空环。
 */
// 引入 computed：分段占比、弧长、无障碍文案都由 props 派生，需要缓存
import { computed } from 'vue'

// 组件入参：分段数据（房态/来源占比）+ 圆心文案 + 无障碍描述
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

// 组件事件：点击某一段时向上抛出该段名称，由父级联动图例/筛选，组件自身不持有筛选状态
const emit = defineEmits<{ select: [label: string] }>()

// SVG 逻辑画布边长：正方形，保证圆环不变形
const SIZE = 180
// 圆心坐标：正方形中心
const CENTER = SIZE / 2
// 圆环半径（取描边中线）：留出描边宽度后仍不超出画布
const RADIUS = 68
// 描边宽度即环的厚度：22px 在 180 画布内视觉厚度适中
const THICKNESS = 22
// 整圆周长：dasharray 的分段长度与偏移都以此为基准
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

// 分段兜底：父级数据未就绪时按空数组处理，避免访问 undefined
const segments = computed(() => props.segments ?? [])
// 总量：过滤 NaN 并把负值当 0，作为占比分母与圆心总数校验依据
const total = computed(() =>
  segments.value.reduce(
    (sum, segment) => sum + (Number.isFinite(segment.value) ? Math.max(0, segment.value) : 0),
    0,
  ),
)
// 是否有可画的数据：至少要有一段且总量大于 0，否则画出来是一个空环，不如直接给空态
const hasData = computed(() => segments.value.length > 0 && total.value > 0)
// 空态文案：允许父级按业务语境覆盖（如「暂无房态数据」）
const emptyLabel = computed(() => props.emptyText ?? '暂无数据')

// 弧段（计算属性）：把每段数值换算成 dasharray 长度与 dashoffset 起点
const arcs = computed(() => {
  // 局部缓存周长，减少属性访问
  const circumference = CIRCUMFERENCE
  // 只有一段时整体是一个闭合圆环，需要特殊处理（不写 dasharray）
  const single = segments.value.length === 1
  // 累计已占用长度：决定下一段在圆周上的起始偏移
  let offset = 0
  return segments.value.map((segment, index) => {
    // 同样做 NaN/负值清洗，保证长度不为负
    const value = Number.isFinite(segment.value) ? Math.max(0, segment.value) : 0
    // 占比：分母为 0 时按 0 处理，避免 NaN 传到 SVG 属性
    const fraction = total.value > 0 ? value / total.value : 0
    // 该段在圆周上占据的长度
    const length = fraction * circumference
    const arc = {
      // key 用「下标 + 名称」：同名分段（数据异常）也能保持唯一
      key: `${index}-${segment.label}`,
      label: segment.label,
      value,
      color: segment.color,
      /** 单段时整体是一个圆，直接不写 dasharray，避免部分浏览器把 `x 0` 渲染成空 */
      dashArray: single ? undefined : `${length} ${circumference - length}`,
      // 负偏移把该段旋转到累计起点，视觉上首尾相接
      dashOffset: -offset,
      // 悬停提示：段名 + 数量 + 百分比，百分比四舍五入到整数便于阅读
      title: `${segment.label}：${value.toLocaleString('zh-CN')}（${Math.round(fraction * 100)}%）`,
    }
    // 累加本段长度，供下一段计算起始偏移
    offset += length
    return arc
  })
})

/** 自动生成的无障碍描述：包含每一段的数量，读屏无需看图也能拿到数据 */
const ariaText = computed(() => {
  // 父级显式给了描述就用父级的（通常已包含业务口径）
  if (props.ariaLabel) {
    return props.ariaLabel
  }
  // 逐段拼成「房型 12、房型 8」的明细，负值按 0 展示，与图形保持一致
  const detail = segments.value
    .map((segment) => `${segment.label} ${Math.max(0, segment.value).toLocaleString('zh-CN')}`)
    .join('、')
  // 汇总成一句：总数 + 各段明细，读屏逐字播报即可理解占比
  return `环形图：共 ${total.value.toLocaleString('zh-CN')}，${detail}`
})

// 分段点击处理：仅做事件转发，筛选状态由父级（图例/列表）统一维护
function handleSelect(label: string): void {
  emit('select', label)
}
</script>

<template>
  <div class="donut-chart">
    <!-- 空态（无分段或总量为 0）：只显示文案，不画空环（role="status" 供读屏播报） -->
    <p v-if="!hasData" class="donut-chart__empty" role="status">{{ emptyLabel }}</p>

    <!-- 图表主体：固定正方形 viewBox，容器缩放时圆环等比缩放 -->
    <svg
      v-else
      class="donut-chart__svg"
      :viewBox="`0 0 ${SIZE} ${SIZE}`"
      preserveAspectRatio="xMidYMid meet"
      role="img"
      :aria-label="ariaText"
      xmlns="http://www.w3.org/2000/svg"
    >
      <!-- SVG 名称：读屏进入图形时朗读分段总量与明细 -->
      <title>{{ ariaText }}</title>

      <!-- 弧段集合：同一圆心、同一半径的圆，用 dasharray/dashoffset 截出各段占比 -->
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
        <!-- 单段提示：名称、数量与百分比，悬停可见 -->
        <title>{{ arc.title }}</title>
      </circle>

      <!-- 圆心上方小字：说明下方数字的口径，如「本页房间」（不传则不渲染） -->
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
      <!-- 圆心下方大字：总数等关键指标，字号更大形成视觉焦点 -->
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
/* 根容器：宽度自适应但最多 200px，避免环形图在宽卡片里被拉得过大 */
.donut-chart {
  width: 100%;
  max-width: 200px;
}

/* SVG 画布：块级显示消除行内空隙，宽度铺满、高度按 viewBox 等比 */
.donut-chart__svg {
  display: block;
  width: 100%;
  height: auto;
}

/* 分段描边样式：可点击 + 透明度过渡，悬停时给轻反馈 */
.donut-chart__segment {
  /* 分段可点：与图例共用同一套筛选行为 */
  cursor: pointer;
  transition: opacity 0.15s ease;
}

/* 悬停淡出：降低不透明度提示当前分段被指向，不改变布局 */
.donut-chart__segment:hover {
  opacity: 0.82;
}

/* 圆心小字：弱化色 + 11px，只作口径说明不抢数字焦点 */
.donut-chart__center-label {
  fill: var(--color-text-muted);
  font-size: 11px;
}

/* 圆心大字：主文字色 + 20px 半粗 + 等宽数字，保证总数对齐不跳动 */
.donut-chart__center-value {
  fill: var(--color-text);
  font-size: 20px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

/* 空态：居中占位，最小高度与有数据时的图表接近，避免卡片高度塌陷 */
.donut-chart__empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 180px;
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}
</style>
