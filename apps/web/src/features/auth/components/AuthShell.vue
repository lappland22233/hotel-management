<script setup lang="ts">
/**
 * 认证页唯一外壳（登录 / 注册 / 找回密码 / 重置密码）。
 * 桌面端左右分栏：左侧品牌区，右侧表单卡；窄屏（≤960px）改为顶部品牌条 + 表单。
 * 颜色、字体、阴影、圆角全部来自公共场景主题 token；Element 控件样式由全局 element.css 统一。
 */
defineProps<{ title: string; hint: string; titleId: string }>()
</script>

<template>
  <main class="auth-shell">
    <aside class="brand" aria-label="酒店管理系统">
      <div class="brand-mark"><img src="../assets/arch.svg" alt="" /></div>
      <img class="art" src="../assets/hotel.png" alt="酒店员工在工作台前" />
      <div class="brand-copy">
        <p class="brand-name">酒店管理系统</p>
        <p>员工工作台</p>
        <p class="brand-note">仅供授权员工使用</p>
      </div>
    </aside>
    <div class="form-area">
      <section class="surface-card login-card" :aria-labelledby="titleId">
        <header class="login-card__header">
          <h1 :id="titleId">{{ title }}</h1>
          <p class="login-card__hint">{{ hint }}</p>
        </header>
        <slot />
        <nav v-if="$slots.links" class="links" aria-label="登录相关入口">
          <slot name="links" />
        </nav>
      </section>
    </div>
  </main>
</template>

<style scoped>
.auth-shell {
  display: grid;
  grid-template-columns: minmax(0, 77fr) minmax(544px, 103fr);
  min-height: 100vh;
  min-height: 100dvh;
  line-height: var(--line-height-base);
  background-color: var(--color-page-bg);
}

.brand {
  position: sticky;
  top: 0;
  height: 100vh;
  height: 100dvh;
  min-height: 540px;
  isolation: isolate;
  overflow: hidden;
  color: var(--color-on-inverse);
  background-color: var(--color-surface-inverse);
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-medium);
  --indent: min(9.09%, 72px);
}

.brand::before {
  position: absolute;
  inset: -80px;
  z-index: -1;
  background: url('../assets/hotel.png') center / cover;
  opacity: 0.33;
  filter: blur(36px);
  content: '';
}

.brand-mark {
  display: grid;
  place-items: center;
  position: absolute;
  left: var(--indent);
  top: 5.78%;
  width: 56px;
  height: 56px;
  border: 1px solid color-mix(in srgb, var(--color-accent-highlight) 35%, transparent);
  background-color: color-mix(in srgb, var(--color-surface-inverse) 72%, transparent);
  border-radius: var(--radius-container);
}

.art {
  position: absolute;
  top: 43.7%;
  left: 50%;
  width: min(100%, 68.44vh);
  box-shadow: var(--shadow-md);
  transform: translate(-50%, -50%);
}

.brand-copy {
  position: absolute;
  inset: auto var(--indent) 3.22%;
}

.brand-copy::before {
  display: block;
  width: 40px;
  height: 2px;
  background-color: var(--color-accent-highlight);
  margin-bottom: min(2vh, 18px);
  content: '';
}

.brand-name {
  margin-bottom: min(2.22vh, 20px);
  color: var(--color-on-inverse);
  font-family: var(--font-family-display);
  font-size: clamp(var(--font-size-display-sm), 5vw, var(--font-size-display));
  font-weight: var(--font-weight-bold);
  line-height: 1.3;
  letter-spacing: 0.01em;
}

.brand-note {
  margin-top: min(2.67vh, 24px);
  padding-top: min(2.33vh, 21px);
  border-top: 1px solid color-mix(in srgb, var(--color-accent-highlight) 32%, transparent);
  font-size: var(--font-size-body-sm);
  font-weight: var(--font-weight-regular);
  color: color-mix(in srgb, var(--color-on-inverse) 78%, transparent);
}

.form-area {
  display: grid;
  place-items: center;
  padding: var(--space-8);
}

.login-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
  width: min(100%, 480px);
  min-width: 0;
  padding: var(--space-8);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-card-large);
  box-shadow: var(--shadow-md);
}

.login-card__header {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.login-card__header h1 {
  margin: 0;
}

.login-card__hint {
  color: var(--color-text-secondary);
  font-size: var(--font-size-body-sm);
  line-height: var(--line-height-base);
}

.links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  min-height: 36px;
  color: var(--color-text-secondary);
}

.links :deep(a) {
  display: inline-flex;
  align-items: center;
  min-height: 36px;
  padding-inline: var(--space-1);
  color: var(--color-link);
  font-weight: var(--font-weight-medium);
}

@media (max-height: 760px) {
  .brand-mark {
    top: 4%;
    width: 48px;
    height: 48px;
  }
  .art {
    top: 41%;
    width: min(100%, 62vh);
  }
  .brand-note {
    margin-top: var(--space-3);
    padding-top: var(--space-3);
  }
  .brand-name,
  .brand-copy::before {
    margin-bottom: var(--space-2);
  }
}

@media (max-width: 960px) {
  .auth-shell {
    display: flex;
    flex-direction: column;
  }
  .brand {
    position: relative;
    display: flex;
    justify-content: center;
    align-items: center;
    gap: var(--space-4);
    min-height: 0;
    height: auto;
    padding: var(--space-5) var(--space-4);
  }
  .brand-mark,
  .brand-copy {
    position: static;
  }
  .brand-copy {
    font-size: var(--font-size-caption);
  }
  .brand-name {
    font-size: var(--font-size-title);
    margin-bottom: 0;
  }
  .brand-note,
  .brand-copy::before,
  .art {
    display: none;
  }
  .form-area {
    flex: 1;
    padding: var(--space-6) var(--space-4);
  }
  .login-card {
    padding: var(--space-6);
  }
}

@media (max-width: 480px) {
  .login-card {
    padding: var(--space-5) var(--space-4);
  }
}
</style>
