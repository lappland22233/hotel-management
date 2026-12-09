<script setup lang="ts">
/**
 * 员工登录页。
 * 字段标签、密码显隐、Enter 提交、提交中禁用、凭据错误与 429 等待提示、
 * 会话恢复失败（网络不可用）提示与重试。
 * 同一失败原因只保留一处主提示：会话恢复失败只用黄色警示卡，提交失败只用红色错误条。
 */
import { computed, onBeforeUnmount, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElAlert, ElButton, ElForm, ElFormItem, ElInput, ElMessage } from 'element-plus'
import type { FormInstance, FormRules } from 'element-plus'

import { toApiError } from '@/shared/api-client'
import LoginIllustration from '@/shared/illustrations/LoginIllustration.vue'
import {
  NETWORK_UNAVAILABLE_MESSAGE,
  RESTORE_FAILED_MESSAGE,
  describeLoginError,
  isRateLimited,
} from '../login-error'
import { login, restoreSession, useSession } from '../session'
import { safeRedirectPath } from '@/router/guard'

const router = useRouter()
const route = useRoute()
const session = useSession()

const formRef = ref<FormInstance>()
const username = ref('')
const password = ref('')
const submitting = ref(false)
const errorMessage = ref<string | null>(null)
/** 429 剩余等待秒数，倒计时结束后允许再次提交 */
const retryAfter = ref<number | null>(null)
const restoring = ref(false)

let countdownTimer: ReturnType<typeof setInterval> | null = null

/** 会话恢复失败原因：网络不可用 */
const restoreUnavailable = computed(() => route.query.reason === 'unavailable')
const restoreFailed = computed(() => restoreUnavailable.value || session.status === 'error')

/** 警示卡文案：区分「连不上服务」与「读到了失败响应」，两种都给重试入口 */
const restoreNotice = computed(() =>
  restoreUnavailable.value ? NETWORK_UNAVAILABLE_MESSAGE : RESTORE_FAILED_MESSAGE,
)

const rules: FormRules = {
  username: [{ required: true, message: '请输入账号', trigger: 'blur' }],
  password: [{ required: true, message: '请输入密码', trigger: 'blur' }],
}

const nextPath = computed(() => safeRedirectPath(readQuery(route.query.next)))

/** 限流提示文案，等待期间随倒计时更新 */
const rateLimitHint = computed(() =>
  retryAfter.value && retryAfter.value > 0
    ? `登录尝试过于频繁，请等待 ${retryAfter.value} 秒后重试`
    : '登录尝试过于频繁，请稍后重试',
)

function readQuery(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value
  }
  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0]
  }
  return undefined
}

/** 启动 429 倒计时，结束后解除提交禁用并清理提示 */
function startCountdown(seconds: number | undefined): void {
  stopCountdown()
  if (!seconds || seconds <= 0) {
    // 代理只返回 HTTP 日期或未提供 Retry-After 时，按保守的 30 秒处理
    retryAfter.value = 30
  } else {
    retryAfter.value = seconds
  }
  errorMessage.value = rateLimitHint.value

  countdownTimer = setInterval(() => {
    const remaining = (retryAfter.value ?? 0) - 1
    if (remaining <= 0) {
      stopCountdown()
      retryAfter.value = null
      errorMessage.value = null
      return
    }
    retryAfter.value = remaining
    errorMessage.value = rateLimitHint.value
  }, 1000)
}

function stopCountdown(): void {
  if (countdownTimer !== null) {
    clearInterval(countdownTimer)
    countdownTimer = null
  }
}

onBeforeUnmount(stopCountdown)

async function submit(): Promise<void> {
  if (submitting.value || (retryAfter.value ?? 0) > 0) {
    return
  }
  const form = formRef.value
  if (!form) {
    return
  }
  const valid = await form.validate().catch(() => false)
  if (!valid) {
    return
  }

  submitting.value = true
  errorMessage.value = null
  stopCountdown()
  retryAfter.value = null
  try {
    await login(username.value.trim(), password.value)
    ElMessage.success('登录成功')
    await router.replace(nextPath.value)
  } catch (error) {
    const apiError = toApiError(error)
    // 429 的文案由 startCountdown 接管倒计时，其余原因用可指导操作的统一文案
    if (isRateLimited(apiError)) {
      startCountdown(apiError.retryAfterSeconds)
    } else {
      errorMessage.value = describeLoginError(apiError)
    }
  } finally {
    submitting.value = false
  }
}

/**
 * 会话恢复失败后允许用户重试。
 * 失败时只让警示卡随会话状态更新，不再叠加全局 toast，避免同一原因重复提示。
 */
async function retryRestore(): Promise<void> {
  if (restoring.value) {
    return
  }
  restoring.value = true
  try {
    await restoreSession()
    if (useSession().status === 'authenticated') {
      await router.replace(nextPath.value)
    }
  } finally {
    restoring.value = false
  }
}
</script>

<template>
  <main class="login-page">
    <section class="surface-card login-card" aria-labelledby="login-title">
      <header class="login-card__header">
        <LoginIllustration
          class="login-card__illustration"
          aria-hidden="true"
          label="前台接待台插画"
        />
        <h1 id="login-title">员工登录</h1>
        <p class="login-card__hint">请使用酒店分配的员工账号登录管理后台</p>
      </header>

      <ElAlert
        v-if="restoreFailed"
        class="login-card__alert login-card__restore"
        type="warning"
        :closable="false"
        show-icon
        :title="restoreNotice"
      >
        <ElButton
          class="login-card__retry"
          size="small"
          type="primary"
          plain
          :loading="restoring"
          @click="retryRestore"
        >
          重试读取会话
        </ElButton>
      </ElAlert>

      <ElAlert
        v-if="errorMessage"
        class="login-card__alert login-card__submit-error"
        type="error"
        :closable="false"
        show-icon
        :title="errorMessage"
      />

      <ElForm
        ref="formRef"
        class="login-form"
        :model="{ username, password }"
        :rules="rules"
        label-position="top"
        @submit.prevent="submit"
      >
        <ElFormItem label="账号" prop="username">
          <ElInput
            v-model="username"
            autocomplete="username"
            placeholder="请输入员工账号"
            :disabled="submitting"
            @keyup.enter="submit"
          />
        </ElFormItem>

        <ElFormItem label="密码" prop="password">
          <ElInput
            v-model="password"
            type="password"
            autocomplete="current-password"
            placeholder="请输入密码"
            show-password
            :disabled="submitting"
            @keyup.enter="submit"
          />
        </ElFormItem>

        <ElButton
          class="login-form__submit"
          type="primary"
          native-type="submit"
          :loading="submitting"
          :disabled="submitting || retryAfter !== null"
        >
          登录
        </ElButton>
      </ElForm>

      <!-- 公开入口：注册（需邀请码）与找回密码，均可在未登录时访问 -->
      <nav class="login-card__links" aria-label="登录相关入口">
        <a href="/forgot-password">忘记密码</a>
        <a href="/register">使用邀请码注册</a>
      </nav>
    </section>
  </main>
</template>

<style scoped>
.login-page {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100vh;
  padding: var(--space-6) var(--space-4);
  background-color: var(--color-page-bg);
}

.login-card {
  width: 100%;
  max-width: 400px;
  padding: var(--space-8) var(--space-6);
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
}

.login-card__header {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  text-align: center;
}

.login-card__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.login-card__illustration {
  max-width: 160px;
  margin-bottom: var(--space-1);
}

.login-card__links {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--space-3);
  font-size: var(--font-size-body-sm);
}

.login-card__links a {
  color: var(--color-brand);
}

.login-card__alert {
  margin: 0;
}

.login-card__retry {
  margin-top: var(--space-2);
}

.login-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.login-form__submit {
  width: 100%;
  margin-top: var(--space-2);
}
</style>
