<!--
  NotFoundIllustration.vue —— 404 页面装饰插画

  职责：
  1. 手写内联 SVG，表现「门牌 + 放大镜」，用于「页面不存在」提示页；
  2. 颜色取自主题变量与 currentColor，随主题变化；
  3. 提供可覆盖的 label 供读屏播报，纯装饰场景由使用方加 aria-hidden。
-->
<script setup lang="ts">
/**
 * 404 插画：门牌号 + 放大镜，表示地址不存在。
 * 手写内联 SVG，颜色取自主题变量。
 */
// 组件属性：label 可覆盖默认读屏文案，例如「找不到您访问的页面」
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
    <!-- 无障碍标题：与 aria-label 一致的兜底语义名 -->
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
    <!-- 说明：轻微旋转让门牌呈现「歪挂」感，强化「不对劲/找不到」的语义 -->
    <!-- 门牌上的叉号：两条交叉短线，直观表达「无效/不存在」 -->
    <path
      d="M42 54l8 8M50 54l-8 8"
      stroke="currentColor"
      stroke-width="2.5"
      stroke-linecap="round"
    />
    <!-- 门牌上的文字示意线：两条横线模拟被划掉的门牌文字 -->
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
    <!-- 放大镜手柄：从镜圈右下角向外延伸，线宽略粗以体现握柄 -->
    <path d="M111 83l12 12" stroke="currentColor" stroke-width="3" stroke-linecap="round" />
    <!-- 镜面高光/搜索痕迹：镜内的一条短横线，低透明度表现玻璃反光 -->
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
/* 插画统一外观：宽度自适应、限宽 140px 居中，图形主色使用品牌色 */
.illustration {
  /* 块级元素，避免行内基线留白 */
  display: block;
  /* 宽度跟随容器，保证响应式缩放 */
  width: 100%;
  /* 限宽 140px，与 404 卡片宽度配合形成合适视觉比重 */
  max-width: 140px;
  /* 高度自动，按 viewBox 等比缩放 */
  height: auto;
  /* 水平居中 */
  margin: 0 auto;
  /* 图形主色：品牌色，与 404 错误码大字颜色呼应 */
  color: var(--color-brand);
}
</style>
