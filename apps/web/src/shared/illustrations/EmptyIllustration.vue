<script setup lang="ts">
/**
 * 空状态插画：空置的客房房门 + 衣架，用于列表与图表的空态。
 * 手写内联 SVG，颜色取自主题变量。
 */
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
    <title>{{ props.label ?? '空置客房的线性插画，表示暂无数据' }}</title>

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
.illustration {
  display: block;
  width: 100%;
  max-width: 160px;
  height: auto;
  margin: 0 auto;
  color: var(--color-text-muted);
}
</style>
