<script setup lang="ts">
defineProps<{ title: string; hint: string; titleId: string }>()
</script>

<template>
  <main class="staff-access">
    <aside class="brand" aria-label="酒馆管理系统">
      <div class="brand-mark"><img src="../assets/arch.svg" alt="" /></div>
      <img class="art" src="../assets/hotel.png" alt="伊德菲尔特酒店的员工们" />
      <div class="brand-copy">
        <p class="brand-name">酒馆管理系统</p>
        <p>员工工作台</p>
        <p class="brand-note">仅供授权员工使用</p>
      </div>
    </aside>
    <div class="form-area">
      <section class="surface-card login-card" :aria-labelledby="titleId">
        <header>
          <h1 :id="titleId">{{ title }}</h1>
          <p>{{ hint }}</p>
        </header>
        <slot />
        <nav class="links" aria-label="登录相关入口">
          <slot name="links" />
        </nav>
      </section>
    </div>
  </main>
</template>

<style scoped>
.staff-access {
  display: grid;
  grid-template-columns: minmax(0, 77fr) minmax(544px, 103fr);
  min-height: 100vh;
  min-height: 100dvh;
  line-height: 1.5;
}

.brand {
  position: sticky;
  top: 0;
  height: 100vh;
  height: 100dvh;
  min-height: 540px;
  isolation: isolate;
  overflow: hidden;
  color: #efe0cc;
  background: #24191e;
  font-size: var(--font-size-body);
  font-weight: 500;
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
  border: 1px solid #f7e9d34d;
  background: #241910a1;
  border-radius: var(--radius-container);
}

.art {
  position: absolute;
  top: 43.7%;
  left: 50%;
  width: min(100%, 68.44vh);
  transform: translate(-50%, -50%);
  box-shadow: 0 8px 28px #16090945;
}

.brand-copy {
  position: absolute;
  inset: auto var(--indent) 3.22%;
}

.brand-copy::before {
  display: block;
  width: 40px;
  height: 2px;
  background: #ddb482;
  margin-bottom: min(2vh, 18px);
  content: '';
}

.brand-name {
  margin-bottom: min(2.22vh, 20px);
  color: #fffaf0;
  font:
    bold min(3.61vw, 5.78vh, 64px) / 1.385 'Noto Serif SC',
    'Songti SC',
    SimSun,
    serif;
  letter-spacing: 0.01em;
}

.brand-note {
  margin-top: min(2.67vh, 24px);
  padding-top: min(2.33vh, 21px);
  border-top: 1px solid #fae5c54a;
  font-size: var(--font-size-body-sm);
  font-weight: 400;
}

.form-area {
  display: grid;
  place-items: center;
  padding: 32px;
}

.login-card {
  display: grid;
  gap: var(--space-6);
  width: min(100%, 480px);
  min-width: 0;
  padding: var(--space-8);
  border: 0;
  outline: 1px solid #e2e8f0;
  box-shadow: 0 12px 32px #10213d12;
  --el-border-color: #aab5c4;
  --el-text-color-placeholder: #64748b;
}

h1 {
  font-size: var(--font-size-title);
  line-height: 36px;
  margin-bottom: var(--space-2);
}

header p {
  color: var(--el-text-color-regular);
}

.login-card :deep(.el-form) {
  display: grid;
  gap: var(--space-4);
}

.login-card :deep(.el-form-item) {
  display: block;
  margin-bottom: 0;
}

.login-card :deep(.el-form-item__label) {
  color: var(--color-text);
  line-height: 21px;
  height: auto;
  margin: 0 0 var(--space-2);
  font-weight: 500;
}

.login-card :deep(.el-form-item__error) {
  position: static;
  width: 100%;
  padding-top: var(--space-1);
  line-height: 18px;
}

.login-card :deep(.el-input__wrapper),
.login-card :deep(.el-select__wrapper) {
  min-height: 48px;
  padding: 0 var(--space-4);
  border-radius: var(--radius-container);
}

.login-card :deep(.el-button[type='submit']) {
  width: 100%;
  height: 48px;
}

.links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  min-height: 36px;
  gap: var(--space-2);
  color: var(--el-text-color-regular);
}

.links :deep(a) {
  display: inline-flex;
  align-items: center;
  min-height: 36px;
  padding-inline: var(--space-1);
  font-weight: 500;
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
    margin-top: 12px;
    padding-top: 12px;
  }
  .brand-name,
  .brand-copy::before {
    margin-bottom: 8px;
  }
}

@media (max-width: 900px) {
  .staff-access {
    display: flex;
    flex-direction: column;
  }
  .brand {
    position: relative;
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 16px;
    min-height: 0;
    height: auto;
    padding: 20px 16px;
  }
  .brand-mark,
  .brand-copy {
    position: static;
  }
  .brand-copy {
    font-size: 12px;
  }
  .brand-name {
    font-size: 24px;
    margin-bottom: 0;
  }
  .brand-note,
  .brand-copy::before,
  .art {
    display: none;
  }
  .form-area {
    flex: 1;
    padding: 24px 16px;
  }
  .login-card {
    padding: clamp(16px, 5vw, 32px);
  }
}

@media (max-width: 480px) {
  .login-card :deep(.el-input__inner) {
    font-size: 16px;
  }
}
</style>
