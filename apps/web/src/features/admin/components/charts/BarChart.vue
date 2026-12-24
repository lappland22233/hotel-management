<script setup lang="ts">
/**
 * 按日金额柱状图（手写内联 SVG，不引入任何图表库）。
 *
 * - 自适应宽度：固定 `viewBox` + `width: 100%`，容器变窄整体等比缩放；
 * - Y 轴 4 段间隔 → 5 条参考线（含 0 基线），刻度文案交给 `valueFormatter`；
 * - X 轴稀疏标签：最多 8 个；跨度超过 60 天时只保留参考线，不画满刻度（避免糊成一片）；
 * - 每根柱子带 `<title>`，鼠标悬停与读屏都能拿到日期与金额；无数据时渲染空态而非空坐标轴。
 */
// 引入 Vue 的 computed：绘图几何量全部由 props 派生，用计算属性缓存避免每次渲染重复计算
import { computed } from 'vue'

// 组件入参：报表数据 + 无障碍文案 + 格式器，全部只读，由仪表盘页面传入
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
// 逻辑高度：与固定宽度共同构成 viewBox，容器缩放时始终维持 760:260 的宽高比
const VIEW_HEIGHT = 260
// 绘图区内边距：左侧 76 留给金额刻度文案，底部 40 留给日期标签，其余为对称留白
const PADDING = { top: 16, right: 16, bottom: 40, left: 76 }
/** Y 轴的段数：4 段 → 5 条参考线（0、1/4、2/4、3/4、4/4） */
const TICK_INTERVALS = 4
/** X 轴最多显示的标签数 */
const MAX_X_LABELS = 8
/** 超过该天数只保留参考线，不画 X 轴刻度标签 */
const MAX_DAYS_WITH_X_LABELS = 60

// 数据源兜底：接口未返回或父级传 undefined 时统一成空数组，避免模板访问 .length 报错
const points = computed(() => props.data ?? [])
// 是否有数据：决定渲染 SVG 还是空态文案，0 个点时不留下一副空坐标轴
const hasData = computed(() => points.value.length > 0)
// 空态文案：允许父级按报表语境自定义（如「该区间没有入住金额」），默认「暂无数据」
const emptyLabel = computed(() => props.emptyText ?? '暂无数据')

/** 默认千分位；中文数字格式统一走 `toLocaleString('zh-CN')` */
function defaultFormat(value: number): string {
  return value.toLocaleString('zh-CN')
}

// 统一格式化入口：外部传入 formatter（如带「¥」前缀）时优先使用，否则回退到千分位
function format(value: number): string {
  return props.valueFormatter ? props.valueFormatter(value) : defaultFormat(value)
}

/**
 * 取「好看」的刻度步长：1、2、2.5、5、10 × 10^n。
 * 这样金额刻度不会出现 3333.33 之类的数字。
 */
function niceStep(raw: number): number {
  // 非法值或非正值（全 0 数据、NaN）没有可用数量级，退回最小步长 1，保证图表仍可绘制
  if (!Number.isFinite(raw) || raw <= 0) {
    return 1
  }
  // 拆出数量级与尾数：如 raw=3300 时 exponent=3、magnitude=1000、residual=3.3
  const exponent = Math.floor(Math.log10(raw))
  const magnitude = 10 ** exponent
  // 尾数归一化到 [1, 10)，再向上吸附到 1 / 2 / 2.5 / 5 / 10 这类「整数感」档位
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
  // 吸附后的尾数乘回数量级，得到可直接作为刻度间隔的数值
  return niceResidual * magnitude
}

// 绘图几何（计算属性）：数据变化时只算一次，模板中的参考线与柱子共用同一份度量
const geometry = computed(() => {
  // 绘图区宽高 = 逻辑尺寸减去四周内边距
  const plotWidth = VIEW_WIDTH - PADDING.left - PADDING.right
  const plotHeight = VIEW_HEIGHT - PADDING.top - PADDING.bottom
  // 全区间最大金额：过滤 NaN/Infinity，空数组时归 0，作为 Y 轴顶端依据
  const maxValue = points.value.reduce(
    (top, point) => (Number.isFinite(point.value) ? Math.max(top, point.value) : top),
    0,
  )
  // 把最大值均分成 4 段后再吸附成「好看」的步长，避免刻度出现小数尾巴
  const step = niceStep(maxValue / TICK_INTERVALS)
  // 顶部刻度取步长整数倍，保证所有柱子在绘图区内
  const top = step * TICK_INTERVALS
  // 刻度序列：0、step、2step…共 5 个值，参考线与 Y 轴文案共用
  const ticks = Array.from({ length: TICK_INTERVALS + 1 }, (_, index) => index * step)
  // 每个数据点占用的横向带宽；无数据时退化为整宽，避免除零
  const band = points.value.length > 0 ? plotWidth / points.value.length : plotWidth
  // 柱宽：带宽的 62%，并夹在 1~48px 之间——日期多时不会细成线，日期少时不会粗成色块
  const barWidth = Math.max(1, Math.min(band * 0.62, 48))
  return { plotWidth, plotHeight, top, ticks, band, barWidth }
})

/** 数值 → 绘图区 Y 坐标 */
function scaleY(value: number): number {
  // 顶部刻度为 0（全部金额为 0）时无法按比例换算，统一落在基线上
  if (geometry.value.top <= 0) {
    return PADDING.top + geometry.value.plotHeight
  }
  // 线性映射：SVG 的 y 轴向下增长，因此比例取 1 - value/top，金额越大柱子越高
  return PADDING.top + geometry.value.plotHeight * (1 - value / geometry.value.top)
}

// 柱子几何（计算属性）：把每个数据点换算成 rect 的 x/y/宽/高，并生成悬停提示文案
const bars = computed(() =>
  points.value.map((point, index) => {
    // 负值与非法值按 0 处理：经营报表不画「负柱子」，避免图表语义失真
    const value = Number.isFinite(point.value) && point.value > 0 ? point.value : 0
    // 基线 y：绘图区底边，即 0 值柱子的落脚点
    const baseline = PADDING.top + geometry.value.plotHeight
    // 柱高：0 值不占高度；非 0 至少 1px，保证极小金额也能被看见
    const height = value > 0 ? Math.max(1, baseline - scaleY(value)) : 0
    return {
      // key 用「下标 + 日期」：同一天可能出现重复标签，拼上下标保证唯一
      key: `${index}-${point.label}`,
      // 悬停/读屏提示：日期 + 格式化后的金额，金额取原始值以保留真实数值
      title: `${point.label}：${format(point.value)}`,
      // x：落在所属带状区域内并居中，阅读时柱子与横轴标签能对齐
      x:
        PADDING.left +
        geometry.value.band * index +
        (geometry.value.band - geometry.value.barWidth) / 2,
      // rect 的 y 是左上角，需要从基线往上推一个柱高
      y: baseline - height,
      width: geometry.value.barWidth,
      height,
    }
  }),
)

/** 超过 60 天时只显示参考线 */
const showXLabels = computed(() => hasData.value && points.value.length <= MAX_DAYS_WITH_X_LABELS)

// X 轴日期标签（计算属性）：按步长抽样，最多 MAX_X_LABELS 个，防止标签互相压字
const xLabels = computed(() => {
  // 无数据或跨度过大时不画横轴文案，只保留参考线，声明式地降级为趋势图
  if (!showXLabels.value) {
    return []
  }
  const count = points.value.length
  // 抽样步长：向上取整，保证最终标签数不超过 MAX_X_LABELS
  const stride = Math.max(1, Math.ceil(count / MAX_X_LABELS))
  const labels: { key: string; label: string; x: number }[] = []
  for (let index = 0; index < count; index += stride) {
    const point = points.value[index]
    // 索引越界兜底（理论上不会发生），跳过而不是抛错中断渲染
    if (!point) {
      continue
    }
    labels.push({
      key: `x-${index}`,
      // 标签过长（如带年份的完整时间戳）截断到 10 个字符并加省略号，避免相邻标签重叠
      label: point.label.length > 10 ? `${point.label.slice(0, 10)}…` : point.label,
      // 标签居中于柱子的带状区域（+0.5 即取带宽中点）
      x: PADDING.left + geometry.value.band * (index + 0.5),
    })
  }
  return labels
})
</script>

<template>
  <div class="bar-chart">
    <!-- 空态：该区间没有任何数据点时只显示文案，不渲染空坐标轴（role="status" 让读屏播报） -->
    <p v-if="!hasData" class="bar-chart__empty" role="status">{{ emptyLabel }}</p>

    <!-- 图表主体：固定 viewBox + 100% 宽度，容器变窄时整体等比缩放，无需监听 resize -->
    <svg
      v-else
      class="bar-chart__svg"
      :viewBox="`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`"
      preserveAspectRatio="xMidYMid meet"
      role="img"
      :aria-label="props.ariaLabel"
      xmlns="http://www.w3.org/2000/svg"
    >
      <!-- SVG 名称：读屏进入图形时朗读，内容由父级保证含关键数据（总额/区间） -->
      <title>{{ props.ariaLabel }}</title>

      <!-- 参考线与 Y 轴刻度：纯装饰，数据由柱子与 aria-label 提供 -->
      <g aria-hidden="true">
        <!-- 逐档刻度：每档包含一条水平参考线与左侧的金额文案 -->
        <g v-for="(tick, index) in geometry.ticks" :key="`tick-${index}`">
          <!-- 水平参考线：横跨绘图区，帮助目测柱子对应的金额档位 -->
          <line
            class="bar-chart__gridline"
            :x1="PADDING.left"
            :x2="VIEW_WIDTH - PADDING.right"
            :y1="scaleY(tick)"
            :y2="scaleY(tick)"
          />
          <!-- 刻度文案：右对齐贴在左侧内边距边缘，与参考线垂直居中对齐 -->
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

      <!-- 柱子集合：每根柱子对应一天的金额，圆角 2px，内部 <title> 提供悬停提示 -->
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
        <!-- 单柱提示：日期与金额，鼠标悬停可见，读屏聚焦时也会朗读 -->
        <title>{{ bar.title }}</title>
      </rect>

      <!-- X 轴日期标签组：超过 60 天时整组不渲染，只保留参考线（aria-hidden 避免重复朗读） -->
      <g v-if="showXLabels" aria-hidden="true">
        <!-- 单个日期标签：水平居中于所属柱子下方，位于底部内边距内 -->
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
/* 根容器：占满父级宽度，由父级卡片控制实际像素宽度 */
.bar-chart {
  width: 100%;
}

/* SVG 画布：块级显示消除行内基线空隙，宽度 100% + 高度 auto 保持 viewBox 比例 */
.bar-chart__svg {
  display: block;
  width: 100%;
  height: auto;
}

/* 参考线：使用主题边框色、1px 细线，保持与卡片分隔线一致的视觉层级 */
.bar-chart__gridline {
  stroke: var(--color-border);
  stroke-width: 1;
}

/* 刻度与横轴文案共用样式：弱化文字色 + 11px + 等宽数字，避免数值跳动时抖动 */
.bar-chart__tick,
.bar-chart__xlabel {
  fill: var(--color-text-muted);
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
}

/* 柱子：品牌主色填充，与仪表盘强调色统一 */
.bar-chart__bar {
  fill: var(--color-brand);
}

/* 空态：居中占位，最小高度与有数据时的图表接近，避免卡片高度突然塌陷 */
.bar-chart__empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 180px;
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}
</style>
