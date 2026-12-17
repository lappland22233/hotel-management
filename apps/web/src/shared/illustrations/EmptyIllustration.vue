<!--
  EmptyIllustration.vue —— 空状态装饰插画

  职责：
  1. 手写内联 SVG，表现「空置客房门 + 衣架」，用于列表、图表等空态场景；
  2. 颜色全部取自主题变量（currentColor 由使用方设置），自动适配深浅主题；
  3. 提供可覆盖的 label，用于读屏播报；纯装饰场景应由使用方加 aria-hidden。
-->
<script setup lang="ts">
/**
 * 空状态插画：空置的客房房门 + 衣架，用于列表与图表的空态。
 * 手写内联 SVG，颜色取自主题变量。
 */
// 组件属性：label 可覆盖默认读屏文案，未传时用内置的「暂无数据」描述
const props = defineProps<{ label?: string }>()
</script>

<template>
  <svg
    class="illustration"
    viewBox="0 0 160 120"
    fill="none"
    role="img"
    :aria-label="props.label ?? '空置客房的线性插画，表示暂无数据'"
    xmlns="http://www.w3.org/2000/svg"
  >
    <!-- SVG 内的 <title> 作为无障碍名称的补充，鼠标悬停时部分浏览器也会提示 -->
    <title>{{ props.label ?? '空置客房的线性插画，表示暂无数据' }}</title>

    <!-- 地面线：提供视觉落脚点，低透明度使其退居背景 -->
    <path
      d="M30 100h100"
      stroke="currentColor"
      stroke-width="2.5"
      stroke-linecap="round"
      opacity="0.35"
    />

    <!-- 门框 -->
    <path
      d="M48 100V32a4 4 0 0 1 4-4h56a4 4 0 0 1 4 4v68"
      stroke="currentColor"
      stroke-width="2.5"
      stroke-linejoin="round"
    />
    <!-- 门把手 -->
    <circle cx="102" cy="64" r="3" stroke="currentColor" stroke-width="2" />
    <!-- 门上的衣架图标 -->
    <path
      d="M80 42v-3a4 4 0 0 1 8 0"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
    />
    <!-- 衣架三角形本体：用品牌色低透明度填充，作为画面唯一的彩色点缀 -->
    <path
      d="M80 46l-14 9h28l-14-9Z"
      stroke="currentColor"
      stroke-width="2"
      stroke-linejoin="round"
      fill="var(--color-brand)"
      fill-opacity="0.1"
    />

    <!-- 虚线提示：暂无内容 -->
    <path
      d="M26 76h10M124 76h10"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-dasharray="3 5"
      opacity="0.5"
    />
  </svg>
</template>

<style scoped>
/* 插画统一外观：块级、宽度自适应、最大宽度受限并在容器内水平居中 */
.illustration {
  /* 块级元素，避免行内元素基线留白 */
  display: block;
  /* 宽度跟随容器，便于在不同卡片宽度下等比缩放 */
  width: 100%;
  /* 限制最大宽度，避免插画过大挤压文字 */
  max-width: 160px;
  /* 高度自动，保持 viewBox 的等比缩放不失真 */
  height: auto;
  /* 左右自动外边距，实现水平居中 */
  margin: 0 auto;
  /* 图形主色：使用弱化文字色，使插画不喧宾夺主（SVG 内 currentColor 取此值） */
  color: var(--color-text-muted);
}
</style>
