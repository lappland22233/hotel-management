<script setup lang="ts">
/**
 * 无权限插画：盾牌 + 锁。
 * 手写内联 SVG，颜色取自主题变量。
 */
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
.illustration {
  display: block;
  width: 100%;
  max-width: 120px;
  height: auto;
  margin: 0 auto;
  color: var(--color-status-maintenance);
}
</style>
