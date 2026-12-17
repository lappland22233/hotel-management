<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink, RouterView, useRoute } from 'vue-router'

import { hotelProfile, portalConfigError } from '../hotel-profile'

/**
 * 门户公开布局：导航、内容区、页脚。
 * 移动端优先，桌面端限宽居中。
 */
const route = useRoute()

const navItems = [
  { name: 'portal-home', label: '首页', to: '/' },
  { name: 'portal-room-list', label: '房型', to: '/rooms' },
] as const

const currentYear = new Date().getFullYear()

const isActive = computed(() => (name: string) => route.name === name)
</script>

<template>
  <div class="portal-layout">
    <header class="portal-header">
      <div class="page-container portal-header__inner">
        <RouterLink class="portal-brand" to="/">{{ hotelProfile.name }}</RouterLink>

        <nav class="portal-nav" aria-label="主导航">
          <RouterLink
            v-for="item in navItems"
            :key="item.name"
            class="portal-nav__link"
            :class="{ 'is-active': isActive(item.name) }"
            :to="item.to"
            :aria-current="isActive(item.name) ? 'page' : undefined"
          >
            {{ item.label }}
          </RouterLink>
          <a class="portal-nav__link portal-nav__login" href="/login">员工登录</a>
        </nav>
      </div>
    </header>

    <main class="portal-main">
      <div class="page-container">
        <p v-if="portalConfigError" class="portal-config-error" role="alert">
          {{ portalConfigError }}
        </p>
        <RouterView v-else />
      </div>
    </main>

    <footer class="portal-footer">
      <div class="page-container portal-footer__inner">
        <p class="portal-footer__note">首版提供联系酒店预订，预订由前台在后台录入。</p>
        <p class="portal-footer__copyright">© {{ currentYear }} {{ hotelProfile.name }}</p>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.portal-layout {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
}

.portal-header {
  position: sticky;
  top: 0;
  z-index: 10;
  background-color: var(--color-surface);
  border-bottom: 1px solid var(--color-border);
}

.portal-header__inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  min-height: 56px;
}

.portal-brand {
  font-size: 18px;
  font-weight: 600;
  color: var(--color-text);
  text-decoration: none;
}

.portal-brand:hover {
  text-decoration: none;
  color: var(--color-brand);
}

.portal-nav {
  display: flex;
  align-items: center;
  gap: var(--space-4);
}

.portal-nav__link {
  padding: var(--space-2) 0;
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
  text-decoration: none;
  border-bottom: 2px solid transparent;
}

.portal-nav__link:hover {
  color: var(--color-brand);
  text-decoration: none;
}

.portal-nav__link.is-active {
  color: var(--color-brand);
  font-weight: 600;
  border-bottom-color: var(--color-brand);
}

.portal-nav__login {
  padding: var(--space-1) var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-container);
}

.portal-nav__login:hover {
  border-color: var(--color-brand);
}

.portal-main {
  flex: 1;
  padding: var(--space-6) 0 var(--space-8);
}

.portal-config-error {
  padding: var(--space-4);
  font-size: var(--font-size-body);
  color: var(--color-text);
  background-color: var(--color-surface);
  border: 1px solid var(--color-border);
  border-left: 4px solid var(--color-status-maintenance);
  border-radius: var(--radius-container);
}

.portal-footer {
  background-color: var(--color-surface);
  border-top: 1px solid var(--color-border);
}

.portal-footer__inner {
  padding-top: var(--space-6);
  padding-bottom: var(--space-6);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.portal-footer__note {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
}

.portal-footer__copyright {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
}

@media (min-width: 768px) {
  .portal-header__inner {
    min-height: 64px;
  }

  .portal-brand {
    font-size: 20px;
  }

  .portal-nav {
    gap: var(--space-6);
  }

  .portal-footer__inner {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
  }
}
</style>
