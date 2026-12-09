<script setup lang="ts">
import { RouterLink } from 'vue-router'
import { ElButton } from 'element-plus'
</script>

<template>
  <div class="not-found-view">
    <h1>页面不存在</h1>
    <p class="not-found-view__desc">你访问的页面不存在或已下线。</p>
    <div class="not-found-view__actions">
      <RouterLink to="/">
        <ElButton type="primary">返回首页</ElButton>
      </RouterLink>
      <RouterLink to="/rooms">
        <ElButton plain>查看房型</ElButton>
      </RouterLink>
    </div>
  </div>
</template>

<style scoped>
.not-found-view {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-4);
  padding: var(--space-8) var(--space-4);
}

.not-found-view__desc {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
}

.not-found-view__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
</style>
