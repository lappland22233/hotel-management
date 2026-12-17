<!--
  LoginIllustration.vue —— 登录页装饰插画

  职责：
  1. 手写内联 SVG，表现「前台接待台 + 房卡 + 钥匙 + 服务铃」，用于登录/注册页左侧视觉区；
  2. 颜色全部使用主题变量与 currentColor，跟随主题色变化；
  3. 提供可覆盖的 label 供读屏播报，纯装饰场景由使用方加 aria-hidden。
-->
<script setup lang="ts">
/**
 * 登录/注册插画：前台接待台 + 房卡 + 钥匙。
 * 全部为手写内联 SVG，颜色取自主题变量（`currentColor` 由使用方设置）。
 */
// 组件属性：label 可覆盖默认读屏文案，例如「欢迎回到酒店管理后台」
const props = defineProps<{
  /** 读屏文案，默认适配登录页 */
  // 未传时使用下方模板中的默认描述，保证任何时候都有可读的无障碍名称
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
    <!-- 无障碍标题：与 aria-label 一致的兜底语义名 -->
    <title>{{ props.label ?? '前台接待台与房间钥匙的线性插画' }}</title>

    <!-- 背景光晕 -->
    <circle cx="100" cy="62" r="46" fill="var(--color-brand)" opacity="0.06" />
    <!-- 说明：极低透明度的品牌色圆形作为背景光斑，使前景线条更突出而不抢焦点 -->

    <!-- 接待台 -->
    <path
      d="M32 92h136"
      stroke="currentColor"
      stroke-width="2.5"
      stroke-linecap="round"
      opacity="0.35"
    />
    <!-- 台面下沿与柜体轮廓：构成前台立面的两条水平/折线路径 -->
    <path d="M52 92V70h96v22" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round" />
    <!-- 柜体内嵌框线：表现台面下方的装饰凹槽 -->
    <path d="M64 92V78h72v14" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
    <!-- 柜体中线：把前台分成左右两个工位，低透明度做次要线条 -->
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
    <!-- 房卡磁条/卡片正文线：表现卡片上的文字示意 -->
    <path d="M79 60h16" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
    <!-- 房卡第二行文字：更短且更淡，模拟次要信息 -->
    <path
      d="M79 65h9"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      opacity="0.5"
    />

    <!-- 钥匙串 -->
    <circle cx="130" cy="52" r="7" stroke="currentColor" stroke-width="2" />
    <!-- 钥匙环内芯：品牌色实心小圆点，作为视觉焦点之一 -->
    <circle cx="130" cy="52" r="2.5" fill="var(--color-brand)" stroke="none" />
    <!-- 钥匙杆：从钥匙环向下的竖线 -->
    <path d="M130 59v13" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
    <!-- 钥匙齿：向右侧伸出的短横线 -->
    <path d="M130 68h7" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
    <!-- 钥匙齿细节：另一处短横线，透明度较低以区分层级 -->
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
    <!-- 服务铃底座线：让铃身与台面产生接触关系 -->
    <path d="M40 70h18" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
    <!-- 服务铃按钮：铃顶的小竖线，暗示可按压 -->
    <path d="M49 57v-3" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
  </svg>
</template>

<style scoped>
/* 插画统一外观：宽度自适应、限宽 200px 居中，图形主色使用品牌色 */
.illustration {
  /* 块级元素，避免行内基线留白 */
  display: block;
  /* 宽度跟随容器，保证响应式缩放 */
  width: 100%;
  /* 限宽 200px，契合登录页左右分栏的视觉比例 */
  max-width: 200px;
  /* 高度自动，按 viewBox 等比缩放 */
  height: auto;
  /* 水平居中 */
  margin: 0 auto;
  /* 图形主色：品牌色，使登录页插画与主色按钮形成统一识别 */
  color: var(--color-brand);
}
</style>
