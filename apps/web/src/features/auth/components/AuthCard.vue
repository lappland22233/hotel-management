<script setup lang="ts">
/**
 * 认证页统一卡片布局（登录 / 注册 / 找回密码 / 重置密码）。
 *
 * 与登录页保持同一视觉：`login-page` 居中容器 + `surface-card login-card` 卡片。
 * 插画只做装饰，已标注 `aria-hidden`，不参与标题层级；标题固定为卡片内唯一的 `h1`。
 */
import LoginIllustration from '@/shared/illustrations/LoginIllustration.vue'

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
  { hint: '', illustration: true },
)
</script>

<template>
  <main class="login-page">
    <section class="surface-card login-card" :aria-labelledby="props.titleId">
      <header class="login-card__header">
        <LoginIllustration
          v-if="props.illustration"
          class="login-card__illustration"
          aria-hidden="true"
          label="前台接待台插画"
        />
        <h1 :id="props.titleId" class="login-card__title">{{ props.title }}</h1>
        <p v-if="props.hint" class="login-card__hint">{{ props.hint }}</p>
      </header>

      <slot />

      <div v-if="$slots.links" class="login-card__links">
        <slot name="links" />
      </div>
    </section>
  </main>
</template>

<style scoped>
.login-page {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100vh;
  padding: var(--space-6) var(--space-4);
  background-color: var(--color-page-bg);
}

.login-card {
  width: 100%;
  max-width: 400px;
  padding: var(--space-8) var(--space-6);
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
}

.login-card__header {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  text-align: center;
}

.login-card__illustration {
  max-width: 160px;
  margin-bottom: var(--space-1);
}

.login-card__title {
  font-size: var(--font-size-title);
}

.login-card__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.login-card__links {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--space-3);
  font-size: var(--font-size-body-sm);
}

.login-card__links :deep(a) {
  color: var(--color-brand);
}
</style>
