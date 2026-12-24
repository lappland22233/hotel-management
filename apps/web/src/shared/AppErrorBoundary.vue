<script setup lang="ts">
/**
 * 全局渲染错误边界：捕获子树渲染异常，展示可恢复的兜底页。
 * 路由切换或点击「重试」会卸载并重建子内容，避免局部坏状态导致整页空白。
 */
import { onErrorCaptured, ref, watch } from 'vue'
import { ElButton } from 'element-plus'

const props = withDefaults(
  defineProps<{
    resetKey?: string
  }>(),
  { resetKey: '' },
)

const error = ref<Error | null>(null)

onErrorCaptured((err) => {
  error.value = err instanceof Error ? err : new Error(String(err))
  console.error('[AppErrorBoundary]', err)
  return false
})

watch(
  () => props.resetKey,
  () => {
    error.value = null
  },
)

function retry(): void {
  error.value = null
}

function goHome(): void {
  window.location.assign('/')
}
</script>

<template>
  <slot v-if="!error" />
  <main v-else class="app-error" role="alert">
    <section class="surface-card app-error__card" aria-labelledby="app-error-title">
      <p class="app-error__code" aria-hidden="true">!</p>
      <h1 id="app-error-title" class="app-error__title">页面遇到问题</h1>
      <p class="app-error__hint">
        当前页面未能正常显示。可以重试一次；若仍失败，请返回首页或联系管理员。
      </p>
      <div class="app-error__actions">
        <ElButton type="primary" @click="retry">重试</ElButton>
        <ElButton @click="goHome">返回首页</ElButton>
      </div>
    </section>
  </main>
</template>

<style scoped>
.app-error {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100vh;
  padding: var(--space-6) var(--space-4);
  background-color: var(--color-page-bg);
}

.app-error__card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
  width: min(100%, 460px);
  padding: var(--space-8) var(--space-6);
  text-align: center;
}

.app-error__code {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  color: var(--color-danger);
  background-color: var(--color-danger-bg);
  border: 1px solid color-mix(in srgb, var(--color-danger) 30%, transparent);
  border-radius: var(--radius-pill);
  font-size: var(--font-size-title-sm);
  font-weight: var(--font-weight-bold);
}

.app-error__title {
  font-size: var(--font-size-title);
}

.app-error__hint {
  max-width: 36ch;
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
  line-height: var(--line-height-base);
}

.app-error__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--space-2);
  margin-top: var(--space-2);
}
</style>
