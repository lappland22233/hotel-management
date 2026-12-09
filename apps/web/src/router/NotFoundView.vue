<script setup lang="ts">
/**
 * 兜底 404 页。
 * 供未匹配任何路由的地址使用，提供返回后台与返回登录的入口。
 */
import { useRouter } from 'vue-router'
import { ElButton } from 'element-plus'

import NotFoundIllustration from '@/shared/illustrations/NotFoundIllustration.vue'

const router = useRouter()
</script>

<template>
  <main class="not-found">
    <section class="surface-card not-found__card" aria-labelledby="not-found-title">
      <NotFoundIllustration class="not-found__illustration" aria-hidden="true" />
      <p class="not-found__code">404</p>
      <h1 id="not-found-title">页面不存在</h1>
      <p class="not-found__text">访问的地址不存在或已移除，请从后台菜单重新进入。</p>
      <div class="not-found__actions">
        <ElButton type="primary" @click="router.replace({ path: '/admin' })">返回后台</ElButton>
        <ElButton @click="router.replace({ path: '/login' })">前往登录</ElButton>
      </div>
    </section>
  </main>
</template>

<style scoped>
.not-found {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100vh;
  padding: var(--space-6) var(--space-4);
  background-color: var(--color-page-bg);
}

.not-found__card {
  width: 100%;
  max-width: 440px;
  padding: var(--space-8) var(--space-6);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  text-align: center;
}

.not-found__code {
  color: var(--color-brand);
  font-size: var(--font-size-title);
  font-weight: 600;
}

.not-found__illustration {
  max-width: 140px;
}

.not-found__text {
  color: var(--color-text-muted);
}

.not-found__actions {
  display: flex;
  justify-content: center;
  gap: var(--space-2);
  margin-top: var(--space-2);
}
</style>
