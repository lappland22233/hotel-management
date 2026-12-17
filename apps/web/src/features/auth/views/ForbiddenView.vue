<script setup lang="ts">
/**
 * 无权限页。
 * 说明当前账号无法访问该功能，并提供返回后台或退出登录的入口。
 * 退出登录区分「服务端已确认注销」与「只退出了本机」，后者必须提示会话可能仍有效。
 */
// 引入 Vue 的 ref：标记退出登录请求是否进行中
import { ref } from 'vue'
// 引入路由：返回后台或退出后跳回登录页
import { useRouter } from 'vue-router'
// 引入 Element Plus：操作按钮与全局消息反馈
import { ElButton, ElMessage } from 'element-plus'

// 引入 403 插画：与认证页同一套视觉语言，降低「被拒绝」的生硬感
import ForbiddenIllustration from '@/shared/illustrations/ForbiddenIllustration.vue'
// 引入角色中文名映射：把后端角色标识翻译成用户能看懂的称谓
import { ROLE_LABELS } from '../permissions'
// 引入会话能力：LOGOUT_PARTIAL_MESSAGE 为「仅本机退出」的提示文案，currentUser 读当前用户，logout 执行退出，useSession 拿响应式会话
import { LOGOUT_PARTIAL_MESSAGE, currentUser, logout, useSession } from '../session'

// 路由实例：按钮点击后做页面跳转
const router = useRouter()
// 全局会话状态：模板中用 session.user 判断是否已登录并展示账号信息
const session = useSession()
// 是否正在退出登录：驱动按钮 loading，防止重复点击
const loggingOut = ref(false)

// 计算当前用户角色对应的中文名：无用户（未登录）时显示「访客」
const roleLabel = () => {
  // 读取内存中的当前用户快照，可能为 null
  const user = currentUser()
  // 有用户则查角色映射表，否则回落到「访客」，保证文案不出现 undefined
  return user ? ROLE_LABELS[user.role] : '访客'
}

// 退出登录：先尝试服务端注销，再根据结果给出不同提示，最后回登录页
async function handleLogout(): Promise<void> {
  // 退出进行中忽略重复点击
  if (loggingOut.value) {
    return
  }
  // 进入退出态：按钮显示 loading
  loggingOut.value = true
  try {
    // 调用退出接口：remoteRevoked 表示服务端是否确认注销成功
    const { remoteRevoked } = await logout()
    if (remoteRevoked) {
      // 服务端已确认注销：会话凭证失效，可以放心提示「已退出」
      ElMessage.success('已退出登录')
    } else {
      // 仅清除了本机会话：必须告知用户服务端会话可能仍有效，避免安全隐患
      ElMessage.warning(LOGOUT_PARTIAL_MESSAGE)
    }
    // 无论哪种结果都回登录页，用 replace 避免返回键回到 403 页面
    await router.replace({ path: '/login' })
  } finally {
    // 结束退出态，恢复按钮可用
    loggingOut.value = false
  }
}
</script>

<template>
  <main class="forbidden-page">
    <!-- 权限拒绝卡片：aria-labelledby 指向内部 h1，读屏可播报页面主题 -->
    <section class="surface-card forbidden-card" aria-labelledby="forbidden-title">
      <!-- 装饰插画：aria-hidden 让读屏忽略，避免重复描述「无权限」这一信息 -->
      <ForbiddenIllustration class="forbidden-card__illustration" aria-hidden="true" />
      <!-- 状态码：用醒目颜色直观表明这是 403 权限拒绝 -->
      <p class="forbidden-card__code">403</p>
      <!-- 页面主标题：明确告诉用户「没有访问权限」这个结论 -->
      <h1 id="forbidden-title">没有访问权限</h1>
      <!-- 原因说明：插入当前角色中文名，并给出解决路径（找管理员调整角色） -->
      <p class="forbidden-card__text">
        当前账号的角色为「{{
          roleLabel()
        }}」，无权访问该页面。如需处理该业务，请联系门店经理或运维管理员调整角色。
      </p>
      <!-- 已登录账号信息：便于用户确认是不是用错了账号登录 -->
      <p v-if="session.user" class="forbidden-card__text">
        已登录账号：{{ session.user.displayName }}（{{ session.user.username }}）
      </p>

      <!-- 操作区：主操作返回后台，次操作退出登录 -->
      <div class="forbidden-card__actions">
        <!-- 返回后台：多数角色都有可访问的后台首页，先退回到可用范围 -->
        <ElButton type="primary" @click="router.replace({ path: '/admin' })">返回后台</ElButton>
        <!-- 退出登录：loading 由 loggingOut 驱动，防止重复注销 -->
        <ElButton :loading="loggingOut" @click="handleLogout">退出登录</ElButton>
      </div>
    </section>
  </main>
</template>

<style scoped>
/* 页面容器：铺满视口并居中卡片，与其他认证页保持一致的版式 */
.forbidden-page {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100vh;
  padding: var(--space-6) var(--space-4);
  background-color: var(--color-page-bg);
}

/* 403 卡片：限宽 480px、纵向居中排布，让文案阅读视线集中 */
.forbidden-card {
  width: 100%;
  max-width: 480px;
  padding: var(--space-8) var(--space-6);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  text-align: center;
}

/* 状态码文字：用「维护」语义色突出 403，与页面主色区分 */
.forbidden-card__code {
  color: var(--color-status-maintenance);
  font-size: var(--font-size-title);
  font-weight: 600;
}

/* 插画尺寸：限制最大宽度，避免在卡片中过于抢眼 */
.forbidden-card__illustration {
  max-width: 120px;
}

/* 说明文字：弱化颜色，让标题与操作按钮成为视觉重点 */
.forbidden-card__text {
  color: var(--color-text-muted);
}

/* 操作区：两个按钮水平居中并留出间距 */
.forbidden-card__actions {
  display: flex;
  justify-content: center;
  gap: var(--space-2);
  margin-top: var(--space-2);
}
</style>
