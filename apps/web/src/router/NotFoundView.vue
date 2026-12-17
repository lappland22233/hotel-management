<!--
  NotFoundView.vue —— 兜底 404 页面

  职责：
  1. 承接路由表中 `/:pathMatch(.*)*` 通配规则，用于所有未匹配地址；
  2. 明确提示「地址不存在或已移除」，避免用户看到空白页面；
  3. 提供两个出口：「返回后台」与「前往登录」，覆盖已登录/未登录两类用户的常见诉求。
-->
<script setup lang="ts">
/**
 * 兜底 404 页。
 * 供未匹配任何路由的地址使用，提供返回后台与返回登录的入口。
 */
// 引入路由钩子，用于在按钮点击时执行编程式导航
import { useRouter } from 'vue-router'
// 按需引入 Element Plus 按钮组件，避免整库打包
import { ElButton } from 'element-plus'

// 引入 404 插画组件，提升页面可读性与视觉引导（纯装饰，对读屏隐藏）
import NotFoundIllustration from '@/shared/illustrations/NotFoundIllustration.vue'

// 获取路由实例：模板中的按钮点击需要调用 replace 做跳转
const router = useRouter()
</script>

<template>
  <main class="not-found">
    <!-- 内容卡片：aria-labelledby 关联标题 id，便于读屏软件识别该区域的主题 -->
    <section class="surface-card not-found__card" aria-labelledby="not-found-title">
      <!-- 装饰插画：aria-hidden 让辅助技术跳过纯装饰元素 -->
      <NotFoundIllustration class="not-found__illustration" aria-hidden="true" />
      <!-- 错误码大字展示，强化「页面不存在」的识别度 -->
      <p class="not-found__code">404</p>
      <!-- 页面标题，其 id 被上方 section 的 aria-labelledby 引用 -->
      <h1 id="not-found-title">页面不存在</h1>
      <!-- 解释文案：说明可能原因并给出下一步建议，避免用户困惑 -->
      <p class="not-found__text">访问的地址不存在或已移除，请从后台菜单重新进入。</p>
      <!-- 操作区：集中放置两个跳转按钮 -->
      <div class="not-found__actions">
        <!-- 主按钮：replace 导航到后台首页，不新增历史记录，避免后退又回到 404 -->
        <ElButton type="primary" @click="router.replace({ path: '/admin' })">返回后台</ElButton>
        <!-- 次按钮：前往登录页，适用于会话失效或未登录的用户 -->
        <ElButton @click="router.replace({ path: '/login' })">前往登录</ElButton>
      </div>
    </section>
  </main>
</template>

<style scoped>
/* 整页容器：用 flex 居中内容，并撑满视口高度，保证 404 页在小屏也不出现错位 */
.not-found {
  /* 采用弹性布局，便于水平垂直双向居中 */
  display: flex;
  /* 交叉轴（垂直方向）居中 */
  align-items: center;
  /* 主轴（水平方向）居中 */
  justify-content: center;
  /* 至少占满一屏高度，避免内容过少时卡片贴顶 */
  min-height: 100vh;
  /* 上下留出较大间距、左右较小间距，兼顾移动端窄屏 */
  padding: var(--space-6) var(--space-4);
  /* 使用统一页面底色变量，保持与全站视觉一致 */
  background-color: var(--color-page-bg);
}

/* 卡片容器：限制最大宽度并纵向排列内容，形成居中的信息块 */
.not-found__card {
  /* 占满父容器可用宽度，配合 max-width 在窄屏自适应 */
  width: 100%;
  /* 限制最大宽度，避免大屏上文字行过长影响阅读 */
  max-width: 440px;
  /* 卡片内边距：上下更宽松，左右稍窄 */
  padding: var(--space-8) var(--space-6);
  /* 纵向弹性布局，让插画、标题、文案、按钮自上而下排列 */
  display: flex;
  /* 主轴改为纵向 */
  flex-direction: column;
  /* 元素间距使用间距变量，保持全站节奏一致 */
  gap: var(--space-3);
  /* 文本整体居中，契合居中卡片的视觉结构 */
  text-align: center;
}

/* 404 错误码样式：使用品牌色与大字号突出显示 */
.not-found__code {
  /* 品牌主色，强调视觉重心 */
  color: var(--color-brand);
  /* 使用标题级字号变量，形成层级对比 */
  font-size: var(--font-size-title);
  /* 半粗字重，比常规文字更醒目但不过重 */
  font-weight: 600;
}

/* 插画尺寸限制：控制装饰图形占比，避免挤压文字信息 */
.not-found__illustration {
  /* 限制最大宽度，保证插画不会在卡片中被放大失真 */
  max-width: 140px;
}

/* 说明文字样式：使用弱化色，形成次要信息层级 */
.not-found__text {
  /* 次要文字颜色，降低视觉权重 */
  color: var(--color-text-muted);
}

/* 操作按钮区：水平居中排列，并在上方保留额外间距与正文分开 */
.not-found__actions {
  /* 横向弹性布局，让按钮并排显示 */
  display: flex;
  /* 按钮整体在卡片中水平居中 */
  justify-content: center;
  /* 按钮之间保持较小间距 */
  gap: var(--space-2);
  /* 与上方文字拉开距离，避免视觉拥挤 */
  margin-top: var(--space-2);
}
</style>
