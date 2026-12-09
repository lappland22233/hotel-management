<script setup lang="ts">
/**
 * 登录/注册插画：前台接待台 + 房卡 + 钥匙。
 * 全部为手写内联 SVG，颜色取自主题变量（`currentColor` 由使用方设置）。
 */
const props = defineProps<{
  /** 读屏文案，默认适配登录页 */
  label?: string
}>()
</script>

<template>
  <svg
    class="illustration"
    viewBox="0 0 200 120"
    fill="none"
    role="img"
    :aria-label="props.label ?? '前台接待台与房间钥匙的线性插画'"
    xmlns="http://www.w3.org/2000/svg"
  >
    <title>{{ props.label ?? '前台接待台与房间钥匙的线性插画' }}</title>

    <!-- 背景光晕 -->
    <circle cx="100" cy="62" r="46" fill="var(--color-brand)" opacity="0.06" />

    <!-- 接待台 -->
    <path
      d="M32 92h136"
      stroke="currentColor"
      stroke-width="2.5"
      stroke-linecap="round"
      opacity="0.35"
    />
    <path d="M52 92V70h96v22" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round" />
    <path d="M64 92V78h72v14" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
    <path d="M100 78v14" stroke="currentColor" stroke-width="2" opacity="0.5" />

    <!-- 台面上的房卡 -->
    <rect
      x="72"
      y="52"
      width="34"
      height="20"
      rx="3"
      stroke="currentColor"
      stroke-width="2"
      fill="var(--color-surface)"
    />
    <path d="M79 60h16" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
    <path
      d="M79 65h9"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      opacity="0.5"
    />

    <!-- 钥匙串 -->
    <circle cx="130" cy="52" r="7" stroke="currentColor" stroke-width="2" />
    <circle cx="130" cy="52" r="2.5" fill="var(--color-brand)" stroke="none" />
    <path d="M130 59v13" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
    <path d="M130 68h7" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
    <path
      d="M130 63h5"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      opacity="0.6"
    />

    <!-- 服务铃 -->
    <path
      d="M40 70a9 9 0 0 1 18 0Z"
      stroke="currentColor"
      stroke-width="2"
      stroke-linejoin="round"
      fill="var(--color-brand)"
      fill-opacity="0.12"
    />
    <path d="M40 70h18" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
    <path d="M49 57v-3" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
  </svg>
</template>

<style scoped>
.illustration {
  display: block;
  width: 100%;
  max-width: 200px;
  height: auto;
  margin: 0 auto;
  color: var(--color-brand);
}
</style>
