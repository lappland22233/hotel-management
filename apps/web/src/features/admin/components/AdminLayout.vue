<script setup lang="ts">
/**
 * 管理后台布局。
 * 结构：侧栏（按角色权限过滤菜单）+ 顶栏（当前员工与角色、退出登录）+ 内容区。
 * 窄屏侧栏折叠为抽屉，宽表格在内容区横向滚动。
 */
import { computed, ref } from 'vue'
import { RouterLink, RouterView, useRoute, useRouter } from 'vue-router'
import { ElButton, ElDrawer, ElMessage } from 'element-plus'

import { ROLE_LABELS } from '@/features/auth/permissions'
import { hasPermission } from '@/features/auth/permissions'
import { currentUser, logout, useSession } from '@/features/auth/session'
import { filterNavByPermissions } from '../nav'

const route = useRoute()
const router = useRouter()
const session = useSession()

const drawerOpen = ref(false)
const loggingOut = ref(false)

const user = computed(() => currentUser())
const roleLabel = computed(() => (user.value ? ROLE_LABELS[user.value.role] : '未登录'))

/** 当前角色可见的菜单 */
const navItems = computed(() => {
  const role = user.value?.role
  if (!role) {
    return []
  }
  return filterNavByPermissions((permission) => hasPermission(role, permission))
})

const currentTitle = computed(() => route.meta.title ?? '管理后台')

/** `/admin` 需要精确匹配，其余按前缀匹配高亮 */
function isActive(path: string): boolean {
  if (path === '/admin') {
    return route.path === '/admin'
  }
  return route.path === path || route.path.startsWith(`${path}/`)
}

async function handleLogout(): Promise<void> {
  if (loggingOut.value) {
    return
  }
  loggingOut.value = true
  try {
    await logout()
    ElMessage.success('已退出登录')
    await router.replace({ path: '/login' })
  } finally {
    loggingOut.value = false
  }
}

function closeDrawer(): void {
  drawerOpen.value = false
}
</script>

<template>
  <div class="admin-layout">
    <!-- 窄屏：侧栏折叠为抽屉 -->
    <ElDrawer
      v-model="drawerOpen"
      class="admin-layout__drawer"
      direction="ltr"
      size="240px"
      title="后台菜单"
    >
      <nav class="admin-nav" aria-label="后台菜单">
        <RouterLink
          v-for="item in navItems"
          :key="item.path"
          class="admin-nav__link"
          :class="{ 'admin-nav__link--active': isActive(item.path) }"
          :to="item.path"
          @click="closeDrawer"
        >
          {{ item.label }}
        </RouterLink>
      </nav>
    </ElDrawer>

    <aside class="admin-layout__sidebar" aria-label="后台导航">
      <div class="admin-layout__brand">
        <span class="admin-layout__brand-name">酒店管理后台</span>
      </div>
      <nav class="admin-nav" aria-label="后台菜单">
        <RouterLink
          v-for="item in navItems"
          :key="item.path"
          class="admin-nav__link"
          :class="{ 'admin-nav__link--active': isActive(item.path) }"
          :to="item.path"
        >
          {{ item.label }}
        </RouterLink>
      </nav>
    </aside>

    <div class="admin-layout__main">
      <header class="admin-layout__topbar">
        <div class="admin-layout__topbar-left">
          <ElButton
            class="admin-layout__menu-toggle"
            text
            aria-label="打开后台菜单"
            @click="drawerOpen = true"
          >
            菜单
          </ElButton>
          <h1 class="admin-layout__title">{{ currentTitle }}</h1>
        </div>
        <div class="admin-layout__topbar-right">
          <span v-if="user" class="admin-layout__user">
            {{ user.displayName }}· {{ roleLabel }}
          </span>
          <ElButton
            class="admin-layout__logout"
            text
            :loading="loggingOut"
            aria-label="退出登录"
            @click="handleLogout"
          >
            退出登录
          </ElButton>
        </div>
      </header>

      <main class="admin-layout__content">
        <RouterView v-if="session.status === 'authenticated'" />
      </main>
    </div>
  </div>
</template>

<style scoped>
.admin-layout {
  display: flex;
  min-height: 100vh;
  background-color: var(--color-page-bg);
}

.admin-layout__sidebar {
  display: none;
  flex: 0 0 220px;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-6) var(--space-3);
  background-color: var(--color-surface);
  border-right: 1px solid var(--color-border);
}

.admin-layout__brand {
  padding: 0 var(--space-2);
}

.admin-layout__brand-name {
  font-size: var(--font-size-body);
  font-weight: 600;
  color: var(--color-text);
}

.admin-nav {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.admin-nav__link {
  display: block;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-container);
  color: var(--color-text);
  font-size: var(--font-size-body-sm);
}

.admin-nav__link:hover {
  background-color: var(--el-color-primary-light-9);
  text-decoration: none;
}

.admin-nav__link--active {
  background-color: var(--el-color-primary-light-9);
  color: var(--color-brand);
  font-weight: 600;
}

.admin-layout__main {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  flex-direction: column;
}

.admin-layout__topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  background-color: var(--color-surface);
  border-bottom: 1px solid var(--color-border);
}

.admin-layout__topbar-left {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.admin-layout__topbar-right {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-shrink: 0;
}

.admin-layout__title {
  font-size: var(--font-size-body);
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.admin-layout__user {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.admin-layout__content {
  flex: 1 1 auto;
  padding: var(--space-4);
  min-width: 0;
  /* 宽表格在内容区横向滚动，不撑破布局 */
  overflow-x: auto;
}

@media (min-width: 900px) {
  .admin-layout__sidebar {
    display: flex;
  }

  .admin-layout__menu-toggle {
    display: none;
  }
}

@media (max-width: 899px) {
  .admin-layout__user {
    display: none;
  }
}
</style>
