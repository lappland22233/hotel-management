<script setup lang="ts">
/**
 * 无权限页。
 * 说明当前账号无法访问该功能，并提供返回后台或退出登录的入口。
 * 退出登录区分「服务端已确认注销」与「只退出了本机」，后者必须提示会话可能仍有效。
 */
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElButton, ElMessage } from 'element-plus'

import ForbiddenIllustration from '@/shared/illustrations/ForbiddenIllustration.vue'
import { ROLE_LABELS } from '../permissions'
import { LOGOUT_PARTIAL_MESSAGE, currentUser, logout, useSession } from '../session'

const router = useRouter()
const session = useSession()
const loggingOut = ref(false)

const roleLabel = () => {
  const user = currentUser()
  return user ? ROLE_LABELS[user.role] : '访客'
}

async function handleLogout(): Promise<void> {
  if (loggingOut.value) {
    return
  }
  loggingOut.value = true
  try {
    const { remoteRevoked } = await logout()
    if (remoteRevoked) {
      ElMessage.success('已退出登录')
    } else {
      ElMessage.warning(LOGOUT_PARTIAL_MESSAGE)
    }
    await router.replace({ path: '/login' })
  } finally {
    loggingOut.value = false
  }
}
</script>

<template>
  <main class="forbidden-page">
    <section class="surface-card forbidden-card" aria-labelledby="forbidden-title">
      <ForbiddenIllustration class="forbidden-card__illustration" aria-hidden="true" />
      <p class="forbidden-card__code">403</p>
      <h1 id="forbidden-title">没有访问权限</h1>
      <p class="forbidden-card__text">
        当前账号的角色为「{{
          roleLabel()
        }}」，无权访问该页面。如需处理该业务，请联系门店经理或运维管理员调整角色。
      </p>
      <p v-if="session.user" class="forbidden-card__text">
        已登录账号：{{ session.user.displayName }}（{{ session.user.username }}）
      </p>

      <div class="forbidden-card__actions">
        <ElButton type="primary" @click="router.replace({ path: '/admin' })">返回后台</ElButton>
        <ElButton :loading="loggingOut" @click="handleLogout">退出登录</ElButton>
      </div>
    </section>
  </main>
</template>

<style scoped>
.forbidden-page {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100vh;
  padding: var(--space-6) var(--space-4);
  background-color: var(--color-page-bg);
}

.forbidden-card {
  width: 100%;
  max-width: 480px;
  padding: var(--space-8) var(--space-6);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  text-align: center;
}

.forbidden-card__code {
  color: var(--color-status-maintenance);
  font-size: var(--font-size-title);
  font-weight: 600;
}

.forbidden-card__illustration {
  max-width: 120px;
}

.forbidden-card__text {
  color: var(--color-text-muted);
}

.forbidden-card__actions {
  display: flex;
  justify-content: center;
  gap: var(--space-2);
  margin-top: var(--space-2);
}
</style>
