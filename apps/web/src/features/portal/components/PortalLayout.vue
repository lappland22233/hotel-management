<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink, RouterView, useRoute } from 'vue-router'

import archUrl from '@/features/auth/assets/arch.svg'
import { hotelProfile, portalConfigError } from '../hotel-profile'

/**
 * 门户公开布局：导航、内容区、页脚。
 * 视觉延续认证页「伊德菲尔特酒店」的复古旅店风格：奶油纸底、深棕文字、黄铜金点缀。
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
        <RouterLink class="portal-brand" to="/" :aria-label="`${hotelProfile.name} 首页`">
          <span class="portal-brand__mark" aria-hidden="true">
            <img :src="archUrl" alt="" />
          </span>
          <span class="portal-brand__name">{{ hotelProfile.name }}</span>
        </RouterLink>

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
        <div class="portal-footer__brand">
          <p class="portal-footer__name">{{ hotelProfile.name }}</p>
          <p class="portal-footer__note">首版提供联系酒店预订，预订由前台在后台录入。</p>
        </div>
        <p class="portal-footer__copyright">© {{ currentYear }} {{ hotelProfile.name }}</p>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.portal-layout {
  /* 门户专属设计令牌：与认证页「伊德菲尔特酒店」视觉统一 */
  --portal-ink: #24191e;
  --portal-ink-soft: #4a3a36;
  --portal-muted: #7a6a5f;
  --portal-paper: #f7efe2;
  --portal-surface: #fffdf8;
  --portal-line: #e4d6c0;
  --portal-line-strong: #cdb593;
  --portal-gold: #a87833;
  --portal-gold-soft: #ddb482;
  --portal-green: #2f4a3c;
  --portal-green-dark: #243a2f;
  --portal-wine: #7c3a32;
  --portal-serif: 'Noto Serif SC', 'Noto Serif CJK SC', 'Songti SC', STSong, SimSun, serif;
  --portal-shadow: 0 16px 40px rgb(36 25 30 / 10%);
  --portal-radius: 12px;
  --portal-radius-sm: 8px;

  /* 门户内的 Element Plus 主题（墨绿主色，暖色边框） */
  --el-color-primary: #2f4a3c;
  --el-color-primary-light-3: #4d6b5a;
  --el-color-primary-light-5: #7b9485;
  --el-color-primary-light-7: #b3c4b9;
  --el-color-primary-light-8: #d5ded8;
  --el-color-primary-light-9: #eaf0ec;
  --el-color-primary-dark-2: #243a2f;
  --el-border-color: #d9c9b2;
  --el-border-color-light: #e6dac6;
  --el-text-color-primary: #24191e;
  --el-text-color-regular: #4a3a36;
  --el-text-color-secondary: #7a6a5f;
  --el-text-color-placeholder: #9c8b7c;
  --el-border-radius-base: 8px;

  display: flex;
  flex-direction: column;
  min-height: 100vh;
  color: var(--portal-ink);
  background-color: var(--portal-paper);
  background-image:
    radial-gradient(circle at 12% 8%, rgb(221 180 130 / 18%), transparent 42%),
    radial-gradient(circle at 88% 0%, rgb(47 74 60 / 10%), transparent 38%);
  font-family:
    system-ui,
    -apple-system,
    'PingFang SC',
    'Hiragino Sans GB',
    'Microsoft YaHei',
    'Noto Sans CJK SC',
    sans-serif;
}

.portal-header {
  position: sticky;
  top: 0;
  z-index: 20;
  background-color: rgb(251 246 236 / 92%);
  backdrop-filter: blur(10px);
  border-bottom: 1px solid var(--portal-line);
}

.portal-header::after {
  position: absolute;
  right: 0;
  bottom: -3px;
  left: 0;
  height: 1px;
  background: linear-gradient(
    90deg,
    transparent,
    var(--portal-gold-soft) 20%,
    var(--portal-gold-soft) 80%,
    transparent
  );
  content: '';
  opacity: 0.55;
}

.portal-header__inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: 58px;
}

.portal-brand {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  color: var(--portal-ink);
  text-decoration: none;
}

.portal-brand:hover {
  color: var(--portal-ink);
  text-decoration: none;
}

.portal-brand__mark {
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  width: 30px;
  height: 30px;
  background-color: var(--portal-ink);
  border: 1px solid var(--portal-gold-soft);
  border-radius: 7px;
}

.portal-brand__mark img {
  width: 17px;
  height: 19px;
}

.portal-brand__name {
  overflow: hidden;
  font-family: var(--portal-serif);
  font-size: 16px;
  font-weight: 700;
  line-height: 1.2;
  letter-spacing: 0.02em;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.portal-nav {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  flex: 0 0 auto;
}

.portal-nav__link {
  padding: var(--space-2) 0;
  font-size: 13px;
  color: var(--portal-ink-soft);
  text-decoration: none;
  border-bottom: 2px solid transparent;
  white-space: nowrap;
}

.portal-nav__link:hover {
  color: var(--portal-green);
  text-decoration: none;
}

.portal-nav__link.is-active {
  color: var(--portal-ink);
  font-weight: 600;
  border-bottom-color: var(--portal-gold);
}

.portal-nav__login {
  padding: 4px 10px;
  color: var(--portal-ink);
  border: 1px solid var(--portal-line-strong);
  border-radius: 999px;
  background-color: rgb(255 253 248 / 70%);
  transition:
    background-color 0.15s ease,
    color 0.15s ease,
    border-color 0.15s ease;
}

.portal-nav__login:hover {
  color: #fbf3e4;
  background-color: var(--portal-ink);
  border-color: var(--portal-ink);
}

.portal-main {
  flex: 1;
  padding: var(--space-5) 0 var(--space-8);
}

.portal-config-error {
  padding: var(--space-4);
  font-size: var(--font-size-body);
  color: var(--portal-ink);
  background-color: var(--portal-surface);
  border: 1px solid var(--portal-line);
  border-left: 4px solid var(--portal-wine);
  border-radius: var(--portal-radius-sm);
}

.portal-footer {
  color: #efe0cc;
  background-color: var(--portal-ink);
  border-top: 3px solid var(--portal-gold);
}

.portal-footer__inner {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding-top: var(--space-6);
  padding-bottom: var(--space-6);
}

.portal-footer__brand {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.portal-footer__name {
  font-family: var(--portal-serif);
  font-size: 18px;
  font-weight: 700;
  color: #fffaf0;
  letter-spacing: 0.04em;
}

.portal-footer__note {
  font-size: 13px;
  color: rgb(239 224 204 / 78%);
}

.portal-footer__copyright {
  font-size: 12px;
  color: rgb(239 224 204 / 60%);
  letter-spacing: 0.04em;
}

@media (min-width: 768px) {
  .portal-header__inner {
    min-height: 68px;
  }

  .portal-brand__mark {
    width: 36px;
    height: 36px;
    border-radius: 8px;
  }

  .portal-brand__mark img {
    width: 20px;
    height: 22px;
  }

  .portal-brand__name {
    font-size: 19px;
  }

  .portal-nav {
    gap: var(--space-6);
  }

  .portal-nav__link {
    font-size: 14px;
  }

  .portal-nav__login {
    padding: 6px 16px;
  }

  .portal-main {
    padding: var(--space-8) 0 var(--space-8);
  }

  .portal-footer__inner {
    flex-direction: row;
    align-items: flex-end;
    justify-content: space-between;
    padding-top: var(--space-8);
    padding-bottom: var(--space-8);
  }

  .portal-footer__name {
    font-size: 20px;
  }
}
</style>

<style>
/* 日期弹层挂载在 body 下，需以独立类名限定门户风格，避免影响后台 */
.portal-date-popper.el-picker__popper {
  border-color: #d9c9b2;
  border-radius: 12px;
  box-shadow: 0 16px 40px rgb(36 25 30 / 16%);
}

.portal-date-popper .el-picker-panel {
  background-color: #fffdf8;
  border-radius: 12px;
  color: #4a3a36;
}

.portal-date-popper .el-date-picker__header-label,
.portal-date-popper .el-picker-panel__icon-btn {
  color: #4a3a36;
}

.portal-date-popper .el-date-picker__header-label:hover,
.portal-date-popper .el-picker-panel__icon-btn:hover {
  color: #2f4a3c;
}

.portal-date-popper .el-date-table th {
  color: #7a6a5f;
  border-bottom-color: #e6dac6;
}

.portal-date-popper .el-date-table td.available:hover {
  color: #2f4a3c;
}

.portal-date-popper .el-date-table td.today .el-date-table-cell__text {
  color: #a87833;
  font-weight: 700;
}

.portal-date-popper .el-date-table td.current:not(.disabled) .el-date-table-cell__text {
  color: #fffaf0;
  background-color: #2f4a3c;
}

.portal-date-popper .el-picker-panel__footer {
  background-color: #fffdf8;
  border-top-color: #e6dac6;
}
</style>
