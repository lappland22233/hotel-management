<script setup lang="ts">
/*
 * 组件职责：房态看板中的「房态分布」卡片，呈现环形图 + 五态图例。
 * - 入参：counts 为当前页各状态房间数；active 为当前生效的状态筛选（用于图例高亮）。
 * - 出参：select 事件把被点击的状态抛给父组件，由父组件决定筛选 / 取消筛选。
 * - 注意：契约没有全店汇总字段，因此文案与无障碍标签都强调「本页」，避免被误读为全店总数。
 */
/**
 * 房态分布卡片：环形图 + 五态图例。
 *
 * 数据来自房态看板**当前页**的查询结果（契约没有全量汇总字段），
 * 因此标题与 `aria-label` 都显式标注「本页」，不让人误以为是全店总数。
 * 图例既是说明也是筛选入口：点击把状态筛选设为该状态，再次点击取消（由父组件处理）。
 */
// 引入 computed：把原始计数派生为图表数据、合计与无障碍描述
import { computed } from 'vue'

// 引入房态中文名映射，供图例与读屏文案使用
import { ROOM_STATUS_LABELS } from '../api/types'
// 引入房态枚举类型，约束 props 与事件参数的取值范围
import type { RoomStatus } from '../api/types'
// 复用通用环形图组件，本组件只负责房态语义与图例交互
import DonutChart from './charts/DonutChart.vue'
// 引入房态的顺序与配色，保证图例与环形图分片顺序、颜色一致
import { ROOM_STATUS_COLORS, ROOM_STATUS_ORDER } from './charts/theme-colors'

// 组件属性：当前页各状态计数与当前筛选状态
const props = withDefaults(
  defineProps<{
    /** 当前页各状态的房间数 */
    counts: Record<RoomStatus, number>
    /** 当前生效的状态筛选，用于图例高亮与 `aria-pressed` */
    active?: RoomStatus | ''
    /** 当前角色能否按状态筛选；保洁不可用时图例仅作说明 */
    interactive?: boolean
  }>(),
  { active: '', interactive: true },
)

// 组件事件：点击某个状态图例时抛出该状态，交由父组件切换筛选
const emit = defineEmits<{ select: [status: RoomStatus] }>()

// 图例数据：按固定顺序把「状态、中文名、颜色、数量」组合成渲染用数组
const items = computed(() =>
  // 按房态固定顺序遍历，保证环形图分片与图例行顺序稳定
  ROOM_STATUS_ORDER.map((status) => ({
    // 原始状态枚举值，作为 key、data-status 与事件参数
    status,
    // 状态中文名，用于图例文字与读屏描述
    label: ROOM_STATUS_LABELS[status],
    // 该状态对应的主题色，用于图例圆点与图表分片
    color: ROOM_STATUS_COLORS[status],
    // 当前页该状态的房间数；缺失时兜底为 0，避免出现 NaN
    count: props.counts[status] ?? 0,
  })),
)

// 当前页房间总数：环形图中心与读屏文案都依赖它
const total = computed(() => items.value.reduce((sum, item) => sum + item.count, 0))

// 传给环形图的分片数据：只保留图表需要的标签、数值与颜色
const segments = computed(() =>
  // 逐项映射，保持与图例相同的顺序与配色
  items.value.map((item) => ({ label: item.label, value: item.count, color: item.color })),
)

/** 读屏描述带上每一态的数量，不必看图也能拿到数据 */
// 无障碍标签：汇总总数并逐态列出「某状态 N 间」，供 DonutChart 的 ariaLabel 使用
const ariaLabel = computed(() => {
  // 逐态拼接「名称 + 千分位数量 + 间」，用顿号连接
  const detail = items.value
    .map((item) => `${item.label} ${item.count.toLocaleString('zh-CN')} 间`)
    .join('、')
  // 组装最终描述，明确标注这是「本页」数据
  return `房态分布环形图（本页 ${total.value.toLocaleString('zh-CN')} 间）：${detail}`
})

// 点击图例时把状态交给父组件：本组件不持有筛选状态，保持单一数据源
function select(status: RoomStatus): void {
  // 抛出 select 事件，父组件负责切换或取消筛选
  emit('select', status)
}
</script>

<template>
  <div class="room-status-donut">
    <!-- 环形图：传入分片数据、中心文案与无障碍描述；无数据时展示空态文案 -->
    <DonutChart
      :segments="segments"
      :center-label="`本页 ${total.toLocaleString('zh-CN')} 间`"
      center-value="房态"
      :ariaLabel="ariaLabel"
      empty-text="当前页没有房间"
    />

    <!-- 图例列表：每个房态一行，既是说明也是筛选按钮 -->
    <ul class="room-status-donut__legend">
      <!-- 遍历图例项：以状态枚举值作为 key，保证增删时节点稳定 -->
      <li v-for="item in items" :key="item.status">
        <!-- 可交互角色渲染为按钮；无状态筛选权限时退化为纯说明文本 -->
        <component
          :is="props.interactive ? 'button' : 'span'"
          :type="props.interactive ? 'button' : undefined"
          class="room-status-donut__legend-item"
          :class="{ 'room-status-donut__legend-item--active': props.active === item.status }"
          :aria-pressed="props.interactive ? props.active === item.status : undefined"
          :data-status="item.status"
          :aria-label="
            props.interactive
              ? `按房态「${item.label}」筛选（${item.count.toLocaleString('zh-CN')} 间）`
              : undefined
          "
          @click="props.interactive ? select(item.status) : undefined"
        >
          <!-- 颜色圆点：与环形图分片同色，纯装饰故对读屏隐藏 -->
          <span
            class="room-status-donut__dot"
            :style="{ backgroundColor: item.color }"
            aria-hidden="true"
          ></span>
          <!-- 状态名称文字：与圆点颜色共同承担区分职责 -->
          <span class="room-status-donut__label">{{ item.label }}</span>
          <!-- 数量文字：千分位格式化，右对齐便于纵向比较 -->
          <span class="room-status-donut__count">{{ item.count.toLocaleString('zh-CN') }}</span>
        </component>
      </li>
    </ul>
  </div>
</template>

<style scoped>
/* 卡片整体：环形图与图例横向排列，空间不足时换行并保持间距 */
.room-status-donut {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-6);
}

/* 图例列表：纵向排列，去掉列表默认样式，并给一个最小宽度避免文字被挤压 */
.room-status-donut__legend {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  margin: 0;
  padding: 0;
  list-style: none;
  min-width: 200px;
}

/* 图例行按钮：铺满整行、左对齐，透明边框预留选中态描边宽度避免抖动 */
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
  text-align: left;
}

button.room-status-donut__legend-item {
  cursor: pointer;
}

button.room-status-donut__legend-item:focus-visible {
  outline: 2px solid var(--color-focus);
  outline-offset: 2px;
}

/* 悬停反馈：用页面底色填充，提示该行可点击 */
.room-status-donut__legend-item:hover {
  background-color: var(--color-page-bg);
}

/* 选中态：品牌色描边 + 浅主色底，与 aria-pressed 同步表达当前筛选 */
.room-status-donut__legend-item--active {
  border-color: var(--color-brand);
  background-color: var(--el-color-primary-light-9);
}

/* 状态色圆点：固定尺寸的圆形，不参与伸缩 */
.room-status-donut__dot {
  flex: 0 0 auto;
  width: 10px;
  height: 10px;
  border-radius: 50%;
}

/* 状态名称：占据剩余宽度，把数量推到行尾 */
.room-status-donut__label {
  flex: 1 1 auto;
}

/* 数量：等宽数字并弱化颜色，方便多行数字对齐阅读 */
.room-status-donut__count {
  font-variant-numeric: tabular-nums;
  color: var(--color-text-muted);
}
</style>
