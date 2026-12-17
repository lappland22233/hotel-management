<script setup lang="ts">
/**
 * 认证页统一卡片布局（登录 / 注册 / 找回密码 / 重置密码）。
 *
 * 与登录页保持同一视觉：`login-page` 居中容器 + `surface-card login-card` 卡片。
 * 插画只做装饰，已标注 `aria-hidden`，不参与标题层级；标题固定为卡片内唯一的 `h1`。
 */
// 引入登录插画组件：认证类页面共用同一张「前台接待台」插画，保证各页视觉一致
import LoginIllustration from '@/shared/illustrations/LoginIllustration.vue'

// 声明组件对外契约（带默认值）：
// - title：卡片主标题，最终渲染为卡片内唯一的 h1
// - hint：标题下方的辅助说明，缺省空串表示不渲染该段落
// - titleId：标题元素 id，供外层 section 的 aria-labelledby 关联，保证可访问性
// - illustration：是否显示装饰插画，缺省 true（认证页默认都带插画）
// 用 withDefaults 给可选 prop 兜底，避免模板中出现 undefined 分支
const props = withDefaults(
  defineProps<{
    /** 卡片标题，渲染为 `h1` */
    title: string
    /** 标题下方的说明文案 */
    hint?: string
    /** 标题元素 id，供 `aria-labelledby` 使用 */
    titleId: string
    /** 是否显示装饰插画，默认显示 */
    illustration?: boolean
  }>(),
  // 默认值：hint 为空串（不显示说明段落），插画默认显示
  { hint: '', illustration: true },
)
</script>

<template>
  <main class="login-page">
    <!-- 认证卡片：aria-labelledby 指向内部 h1 的 id，使读屏能播报「卡片名称」 -->
    <section class="surface-card login-card" :aria-labelledby="props.titleId">
      <!-- 卡片头部：插画、主标题、说明文案自上而下居中排列 -->
      <header class="login-card__header">
        <!-- 装饰插画：illustration 为 true 时才渲染；aria-hidden 让读屏忽略纯装饰图形 -->
        <LoginIllustration
          v-if="props.illustration"
          class="login-card__illustration"
          aria-hidden="true"
          label="前台接待台插画"
        />
        <!-- 页面主标题：id 由父组件传入，与 section 的 aria-labelledby 对应 -->
        <h1 :id="props.titleId" class="login-card__title">{{ props.title }}</h1>
        <!-- 辅助说明：hint 为空串时不渲染，避免页面上出现空白段落 -->
        <p v-if="props.hint" class="login-card__hint">{{ props.hint }}</p>
      </header>

      <!-- 默认插槽：由各认证页塞入自己的表单主体（登录表单 / 注册表单 / 找回密码表单等） -->
      <slot />

      <!-- 底部链接容器：父组件提供了 links 插槽时才渲染，未提供时不留多余间距 -->
      <div v-if="$slots.links" class="login-card__links">
        <!-- 具名插槽 links：各页面自行提供「忘记密码 / 使用邀请码注册 / 返回登录」等次要入口 -->
        <slot name="links" />
      </div>
    </section>
  </main>
</template>

<style scoped>
/* 认证页外层容器：铺满视口并让卡片水平垂直居中，形成整屏居中的登录观感 */
.login-page {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100vh;
  padding: var(--space-6) var(--space-4);
  background-color: var(--color-page-bg);
}

/* 认证卡片本体：定宽 400px 上限、纵向排列内容，与登录页卡片保持同一尺度 */
.login-card {
  width: 100%;
  max-width: 400px;
  padding: var(--space-8) var(--space-6);
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
}

/* 卡片头部：纵向堆叠插画、标题、说明并整体居中 */
.login-card__header {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  text-align: center;
}

/* 头部装饰插画：限制最大宽度，避免插画把标题挤出卡片视线中心 */
.login-card__illustration {
  max-width: 160px;
  margin-bottom: var(--space-1);
}

/* 卡片主标题字号：统一使用设计令牌里的标题级字号 */
.login-card__title {
  font-size: var(--font-size-title);
}

/* 标题下的说明文案：弱化颜色与字号，让主标题层级更明确 */
.login-card__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

/* 底部链接区：允许换行并居中对齐，链接较多时不会溢出卡片 */
.login-card__links {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--space-3);
  font-size: var(--font-size-body-sm);
}

/* 链接统一使用品牌色，用 :deep 穿透作用域样式影响插槽内的 <a> 元素 */
.login-card__links :deep(a) {
  color: var(--color-brand);
}
</style>
