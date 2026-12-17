<!--
  ForbiddenIllustration.vue —— 403 无权限装饰插画

  职责：
  1. 手写内联 SVG，表现「盾牌 + 锁」，用于无权限提示页；
  2. 颜色取自主题变量（含维护状态色），与全站状态色体系一致；
  3. 提供可覆盖的 label 供读屏播报，纯装饰场景由使用方加 aria-hidden。
-->
<script setup lang="ts">
/**
 * 无权限插画：盾牌 + 锁。
 * 手写内联 SVG，颜色取自主题变量。
 */
// 组件属性：label 可覆盖默认读屏文案，例如「无权限访问该功能」
const props = defineProps<{ label?: string }>()
</script>

<template>
  <svg
    class="illustration"
    viewBox="0 0 140 130"
    fill="none"
    role="img"
    :aria-label="props.label ?? '带锁的盾牌插画，表示没有访问权限'"
    xmlns="http://www.w3.org/2000/svg"
  >
    <!-- 无障碍标题：与 aria-label 保持一致，作为语义名的兜底来源 -->
    <title>{{ props.label ?? '带锁的盾牌插画，表示没有访问权限' }}</title>

    <!-- 盾牌 -->
    <path
      d="M70 18l38 12v30c0 24-16 40-38 48-22-8-38-24-38-48V30l38-12Z"
      stroke="currentColor"
      stroke-width="2.5"
      stroke-linejoin="round"
      fill="var(--color-status-maintenance)"
      fill-opacity="0.08"
    />
    <!-- 锁体 -->
    <rect
      x="54"
      y="60"
      width="32"
      height="26"
      rx="5"
      stroke="currentColor"
      stroke-width="2.5"
      fill="var(--color-surface)"
    />
    <!-- 锁梁 -->
    <path
      d="M60 60v-6a10 10 0 0 1 20 0v6"
      stroke="currentColor"
      stroke-width="2.5"
      stroke-linecap="round"
    />
    <!-- 锁孔 -->
    <path
      d="M70 70v6"
      stroke="var(--color-status-maintenance)"
      stroke-width="2.5"
      stroke-linecap="round"
    />
  </svg>
</template>

<style scoped>
/* 插画统一外观：宽度自适应、限宽居中，图形主色使用「维护」状态色表达受限语义 */
.illustration {
  /* 块级元素，避免行内基线留白 */
  display: block;
  /* 宽度跟随容器，做到响应式缩放 */
  width: 100%;
  /* 限宽 120px，保持插画在提示卡片中占比合理 */
  max-width: 120px;
  /* 高度自动，按 viewBox 等比缩放 */
  height: auto;
  /* 水平居中 */
  margin: 0 auto;
  /* 图形主色：维护/停用状态色，暗示「此功能当前不可访问」 */
  color: var(--color-status-maintenance);
}
</style>
