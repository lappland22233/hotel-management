<script setup lang="ts">
/**
 * 404 插画：门牌号 + 放大镜，表示地址不存在。
 * 手写内联 SVG，颜色取自主题变量。
 */
const props = defineProps<{ label?: string }>()
</script>

<template>
  <svg
    class="illustration"
    viewBox="0 0 150 120"
    fill="none"
    role="img"
    :aria-label="props.label ?? '带有门牌与放大镜的插画，表示页面不存在'"
    xmlns="http://www.w3.org/2000/svg"
  >
    <title>{{ props.label ?? '带有门牌与放大镜的插画，表示页面不存在' }}</title>

    <!-- 门牌 -->
    <rect
      x="26"
      y="34"
      width="62"
      height="42"
      rx="6"
      stroke="currentColor"
      stroke-width="2.5"
      transform="rotate(-6 26 34)"
      fill="var(--color-brand)"
      fill-opacity="0.08"
    />
    <path
      d="M42 54l8 8M50 54l-8 8"
      stroke="currentColor"
      stroke-width="2.5"
      stroke-linecap="round"
    />
    <path
      d="M64 50h12M64 58h12"
      stroke="currentColor"
      stroke-width="2.5"
      stroke-linecap="round"
      opacity="0.6"
    />
    <!-- 挂绳 -->
    <path
      d="M58 34V24h8"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      opacity="0.5"
    />

    <!-- 放大镜 -->
    <circle cx="98" cy="70" r="18" stroke="currentColor" stroke-width="2.5" />
    <path d="M111 83l12 12" stroke="currentColor" stroke-width="3" stroke-linecap="round" />
    <path
      d="M90 70h16"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      opacity="0.6"
    />

    <!-- 地面 -->
    <path
      d="M22 104h106"
      stroke="currentColor"
      stroke-width="2.5"
      stroke-linecap="round"
      opacity="0.35"
    />
  </svg>
</template>

<style scoped>
.illustration {
  display: block;
  width: 100%;
  max-width: 140px;
  height: auto;
  margin: 0 auto;
  color: var(--color-brand);
}
</style>
