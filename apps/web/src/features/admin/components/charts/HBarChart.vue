<script setup lang="ts">
/**
 * 按房型的横向条形图（手写内联 SVG，不引入任何图表库）。
 *
 * - 左侧房型名称、右侧金额标签，按金额降序；
 * - 最多展示 8 条，其余聚合为「其他」（金额求和），避免房型多时挤成一团；
 * - 每一行带 `<title>`，样式宽度由 `viewBox` + `width: 100%` 自适应。
 */
// 引入 computed：排序、聚合与坐标计算都由 props 派生，需要缓存避免重复计算
import { computed } from 'vue'

// 组件入参：房型金额数据 + 无障碍文案 + 格式器 + 展示条数上限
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

// SVG 逻辑宽度：实际宽度由 CSS 撑满，高度按行数动态计算
const VIEW_WIDTH = 760
// 每行占用的纵向高度（含行间空隙），决定整体高度
const ROW_HEIGHT = 34
// 条形本体的高度：比行高小，上下留白让相邻条形不粘连
const BAR_HEIGHT = 16
/** 左侧名称区宽度 */
const LABEL_WIDTH = 180
/** 右侧金额标签区宽度 */
const VALUE_WIDTH = 130
// 条形绘图区宽度：总宽减去左右两侧的文字区
const PLOT_WIDTH = VIEW_WIDTH - LABEL_WIDTH - VALUE_WIDTH
// 顶部留白：避免第一行条形贴边
const TOP = 8
// 底部留白：避免最后一行条形贴边
const BOTTOM = 8

// 展示条数上限：默认 8 条，允许父级按卡片高度调整
const maxItems = computed(() => props.maxItems ?? 8)
// 空态文案：允许父级按业务语境覆盖（如「该区间没有房型收入」）
const emptyLabel = computed(() => props.emptyText ?? '暂无数据')

// 默认格式化：中文千分位，与仪表盘其他数字口径一致
function defaultFormat(value: number): string {
  return value.toLocaleString('zh-CN')
}

// 统一格式化入口：有外部 formatter（如带货币符号）时优先，否则回退到千分位
function format(value: number): string {
  return props.valueFormatter ? props.valueFormatter(value) : defaultFormat(value)
}

// 名称截断：超过 12 个字符时截断并加省略号，防止长房型名压到条形区域
function truncate(label: string, max = 12): string {
  return label.length > max ? `${label.slice(0, max)}…` : label
}

// 表格行模型：聚合后的一行数据，isOther 标记「其他」汇总行以套用中性色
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
  // 先清洗非法金额（NaN/Infinity 归 0），再按金额从大到小排序，突出主力房型
  const sorted = source
    .map((item) => ({
      label: item.label,
      value: Number.isFinite(item.value) ? item.value : 0,
    }))
    .sort((left, right) => right.value - left.value)

  // 条数未超上限：原样输出，每行 key 用「下标 + 房型名」保证唯一
  if (sorted.length <= limit) {
    return sorted.map((item, index) => ({
      key: `${index}-${item.label}`,
      label: item.label,
      value: item.value,
      isOther: false,
    }))
  }

  // 超过上限：取金额最高的前 limit 条
  const head = sorted.slice(0, limit).map((item, index) => ({
    key: `${index}-${item.label}`,
    label: item.label,
    value: item.value,
    isOther: false,
  }))
  // 其余房型金额求和，聚合成一行「其他」，保证合计仍等于全量
  const restTotal = sorted.slice(limit).reduce((sum, item) => sum + item.value, 0)
  // 追加聚合行，key 固定为 other，便于样式与测试定位
  return [...head, { key: 'other', label: '其他', value: restTotal, isOther: true }]
}

// 最终展示行：数据或上限变化时重新排序聚合
const rows = computed(() => aggregate(props.data ?? [], maxItems.value))
// 是否有数据：决定渲染 SVG 还是空态文案
const hasData = computed(() => rows.value.length > 0)
// 逻辑高度：上下留白 + 行数 × 行高，行数越多画布越高（保持条形厚度不变）
const viewHeight = computed(() => TOP + BOTTOM + rows.value.length * ROW_HEIGHT)
// 行内最大金额：作为条形长度的分母，最大的一条永远铺满绘图区
const maxValue = computed(() => rows.value.reduce((top, row) => Math.max(top, row.value), 0))

// 条形几何（计算属性）：每行换算成轨道、条形位置与宽度，以及文字行高中心
const bars = computed(() =>
  rows.value.map((row, index) => {
    // 长度比例：最大值为 0（全 0 数据）时按 0 处理，避免除零得到 NaN
    const ratio = maxValue.value > 0 ? row.value / maxValue.value : 0
    // 条形 y：行顶部 + 行内垂直居中偏移，视觉上文字与条形对齐
    const y = TOP + index * ROW_HEIGHT + (ROW_HEIGHT - BAR_HEIGHT) / 2
    return {
      ...row,
      // 悬停提示：房型名 + 格式化金额
      title: `${row.label}：${format(row.value)}`,
      y,
      // 轨道宽度等于绘图区宽度，作为「满格」参照系
      trackWidth: PLOT_WIDTH,
      // 条形宽度：按比例缩放，非 0 值至少 2px，保证极小金额也有一条可见的细线
      width: Math.max(row.value > 0 ? 2 : 0, ratio * PLOT_WIDTH),
      // 条形垂直中心：左侧房型名与右侧金额文案都以此为基线居中
      centerY: y + BAR_HEIGHT / 2,
    }
  }),
)
</script>

<template>
  <div class="hbar-chart">
    <!-- 空态：没有任何房型数据时显示文案，不渲染空画布（role="status" 供读屏播报） -->
    <p v-if="!hasData" class="hbar-chart__empty" role="status">{{ emptyLabel }}</p>

    <!-- 图表主体：宽度固定 760，高度随行数变化，容器缩放时整体等比 -->
    <svg
      v-else
      class="hbar-chart__svg"
      :viewBox="`0 0 ${VIEW_WIDTH} ${viewHeight}`"
      preserveAspectRatio="xMidYMid meet"
      role="img"
      :aria-label="props.ariaLabel"
      xmlns="http://www.w3.org/2000/svg"
    >
      <!-- SVG 名称：读屏进入图形时朗读，内容由父级保证含关键数据（总收入/区间） -->
      <title>{{ props.ariaLabel }}</title>

      <!-- 逐行渲染：每行 = 房型名 + 灰色轨道 + 彩色条形 + 右侧金额 -->
      <g v-for="bar in bars" :key="bar.key">
        <!-- 左侧房型名：超长截断，垂直居中对齐该行条形 -->
        <text class="hbar-chart__label" :x="0" :y="bar.centerY" dominant-baseline="middle">
          {{ truncate(bar.label) }}
        </text>
        <!-- 背景轨道：整行满格宽度，作为占比的视觉参照（页面底色，弱于条形） -->
        <rect
          class="hbar-chart__track"
          :x="LABEL_WIDTH"
          :y="bar.y"
          :width="bar.trackWidth"
          :height="BAR_HEIGHT"
          rx="4"
          ry="4"
        />
        <!-- 数据条形：长度按金额比例，圆角 4px；「其他」行额外套用中性色 -->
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
          <!-- 单行提示：房型与金额，悬停可见 -->
          <title>{{ bar.title }}</title>
        </rect>
        <!-- 右侧金额文案：右对齐贴在画布右边缘，与条形垂直居中 -->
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
/* 根容器：占满父级宽度，实际像素尺寸由卡片决定 */
.hbar-chart {
  width: 100%;
}

/* SVG 画布：块级消除行内空隙，宽度铺满、高度按 viewBox 比例自适应 */
.hbar-chart__svg {
  display: block;
  width: 100%;
  height: auto;
}

/* 左侧房型名：主文字色 + 12px，保证长名称在 180px 区域内仍可读 */
.hbar-chart__label {
  fill: var(--color-text);
  font-size: var(--font-size-caption);
}

/* 右侧金额：主文字色 + 等宽数字，保证多行数字右对齐不抖动 */
.hbar-chart__value {
  fill: var(--color-text);
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
}

/* 背景轨道：页面底色，比条形更弱，只暗示「满格」边界 */
.hbar-chart__track {
  fill: var(--color-page-bg);
}

/* 数据条形：品牌主色，与仪表盘其他图表的强调色保持一致 */
.hbar-chart__bar {
  fill: var(--color-brand);
}

/* 「其他」用中性色，避免与具体房型混为一谈 */
.hbar-chart__bar--other {
  fill: var(--color-text-muted);
  opacity: 0.55;
}

/* 空态：居中占位，最小高度略低于柱状图，避免卡片高度塌陷 */
.hbar-chart__empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 160px;
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}
</style>
