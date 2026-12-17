<!--
  AsyncSection.vue —— 异步区域容器组件

  职责：
  1. 统一「加载中 / 失败可重试 / 空数据 / 正常内容」四种状态的渲染与文案；
  2. 约束后台所有异步列表与详情都包在此组件内，保证交互反馈一致；
  3. 通过默认插槽承载正常内容，通过 empty 具名插槽允许页面自定义空态。
-->
<script setup lang="ts">
/**
 * 异步区域容器：统一加载、空、失败与重试。
 * 所有后台异步列表/详情都应包在此组件内，保证一致反馈。
 */
// 按需引入 Element Plus 按钮，用于失败态的重试操作
import { ElButton } from 'element-plus'

// 引入空态装饰插画，仅在 emptyIllustration 显式开启时渲染
import EmptyIllustration from './illustrations/EmptyIllustration.vue'

// 组件属性定义：全部可选，调用方按状态传值即可
interface Props {
  /** 是否正在加载 */
  // 为真时展示加载指示器，并优先于错误/空态显示
  loading?: boolean
  /** 失败文案，传入即视为失败态 */
  // 非空字符串即进入失败分支，因此失败与成功状态互斥由文案本身表达
  error?: string | null
  /** 加载完成但无数据 */
  // 为真时展示空态（加载与失败都不成立时才会走到）
  empty?: boolean
  /** 空态文案 */
  // 默认「暂无数据」，页面可覆盖为更具体的业务文案
  emptyText?: string
  /**
   * 空态是否显示装饰插画。
   * 默认关闭，保持既有页面与测试的表现不变；需要时显式打开。
   */
  // 开关式属性：默认 false 以避免影响既有页面快照
  emptyIllustration?: boolean
  /** 重试回调；不传则不显示重试按钮 */
  // 传入函数即展示重试按钮，点击后由页面重新发起请求
  onRetry?: () => void
}

// 使用 withDefaults 为可选属性提供默认值，模板中即可直接读取而无需判空
const props = withDefaults(defineProps<Props>(), {
  // 默认不在加载中
  loading: false,
  // 默认无错误（null 表示没有失败信息）
  error: null,
  // 默认不是空态，即默认渲染插槽内容
  empty: false,
  // 空态默认文案，保证不传也能给出可读提示
  emptyText: '暂无数据',
  // 默认不展示插画，保持轻量且不改变既有页面表现
  emptyIllustration: false,
  // 默认没有重试回调，因此不渲染重试按钮
  onRetry: undefined,
})

// 重试按钮文案常量：抽出来便于统一修改与国际化替换
const retryText = '重试'
</script>

<template>
  <div class="async-section">
    <!-- 加载态：role=status + aria-live 让读屏软件播报「加载中」，不打断用户操作 -->
    <div v-if="props.loading" class="async-section__state" role="status" aria-live="polite">
      <!-- 纯装饰的旋转指示器，aria-hidden 避免读屏重复播报 -->
      <span class="async-section__spinner" aria-hidden="true"></span>
      <!-- 加载文案：使用省略号提示过程性状态 -->
      <p class="async-section__text">加载中…</p>
    </div>

    <!-- 失败态：role=alert 让错误立即被辅助技术播报；错误文案非空即命中该分支 -->
    <div v-else-if="props.error" class="async-section__state" role="alert">
      <!-- 固定标题，明确当前区域处于失败状态 -->
      <p class="async-section__title">请求失败</p>
      <!-- 展示具体失败原因（来自 ApiError 的可读文案），帮助用户判断是否可重试 -->
      <p class="async-section__text">{{ props.error }}</p>
      <!-- 仅在提供重试回调时展示按钮，避免出现点了没反应的按钮 -->
      <ElButton v-if="props.onRetry" type="primary" plain @click="props.onRetry()">
        <!-- 按钮文案：重试 -->
        {{ retryText }}
      </ElButton>
    </div>

    <!-- 空态：数据加载成功但结果为空，提示用户当前没有记录 -->
    <div v-else-if="props.empty" class="async-section__state">
      <!-- 插画只做装饰：不参与标题层级，读屏跳过；需要语义时用 `empty` 插槽自行提供 -->
      <!-- 仅在显式开启时渲染插画，避免影响既有页面与测试 -->
      <EmptyIllustration v-if="props.emptyIllustration" aria-hidden="true" label="暂无数据的插画" />
      <!-- empty 具名插槽：允许页面自定义空态内容；未提供时回落到默认文案 -->
      <slot name="empty">
        <!-- 默认空态文案（可由 emptyText 覆盖） -->
        <p class="async-section__text">{{ props.emptyText }}</p>
      </slot>
    </div>

    <!-- 正常态：以上状态都不成立时，直接渲染调用方传入的内容 -->
    <slot v-else />
  </div>
</template>

<style scoped>
/* 容器：块级布局，宽度由父级决定，不干扰内部内容的排版 */
.async-section {
  /* 块级元素，占满父容器宽度 */
  display: block;
}

/* 三种状态提示区（加载/失败/空）共用的居中纵向布局 */
.async-section__state {
  /* 使用弹性布局便于居中 */
  display: flex;
  /* 纵向排列图标/标题/文案/按钮 */
  flex-direction: column;
  /* 交叉轴居中，使各元素水平对齐 */
  align-items: center;
  /* 主轴居中，使内容在提示区内垂直居中 */
  justify-content: center;
  /* 元素之间统一间距，保持节奏一致 */
  gap: var(--space-3);
  /* 上下留较大内边距，左右稍小以适应窄屏 */
  padding: var(--space-8) var(--space-4);
  /* 文案居中，契合居中的状态提示版式 */
  text-align: center;
  /* 状态提示默认使用弱化文字色，降低视觉权重 */
  color: var(--color-text-muted);
}

/* 状态标题（如「请求失败」）：比正文更醒目 */
.async-section__title {
  /* 使用主文字色，与弱化的说明文字形成层级对比 */
  color: var(--color-text);
  /* 正文级字号，保持后台整体字号体系 */
  font-size: var(--font-size-body);
}

/* 状态说明文字：次要信息，使用较小字号 */
.async-section__text {
  /* 小一号的正文字号，适合说明性文字 */
  font-size: var(--font-size-body-sm);
  /* 弱化颜色，避免与主要内容争夺注意力 */
  color: var(--color-text-muted);
}

/* 加载指示器：用边框上色 + 旋转动画模拟 spinner，无需图片资源 */
.async-section__spinner {
  /* 固定宽高，保证不同容器中尺寸一致 */
  width: 20px;
  /* 与宽度相同，保证正圆 */
  height: 20px;
  /* 2px 边框作为圆环主体，使用边框色弱化显示 */
  border: 2px solid var(--color-border);
  /* 仅顶边使用品牌色，形成「缺口」从而在旋转时可见运动 */
  border-top-color: var(--color-brand);
  /* 圆形：半径 50% 使方形变正圆 */
  border-radius: 50%;
  /* 线性无限旋转，产生持续加载的视觉暗示 */
  animation: async-section-spin 0.8s linear infinite;
}

/* 旋转关键帧：从 0 度转到 360 度，循环形成连续转动 */
@keyframes async-section-spin {
  /* 终态：旋转一整圈 */
  to {
    /* 旋转 360 度（与 0 度视觉一致，便于无缝循环） */
    transform: rotate(360deg);
  }
}

/* 无障碍适配：用户开启「减少动态效果」时降低动画速度而非完全静止，兼顾感知与舒适度 */
@media (prefers-reduced-motion: reduce) {
  /* 目标仍是 spinner 元素 */
  .async-section__spinner {
    /* 放慢旋转（2 秒一圈），显著降低视觉刺激 */
    animation-duration: 2s;
  }
}
</style>
