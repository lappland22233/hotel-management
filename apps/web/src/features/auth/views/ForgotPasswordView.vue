<script setup lang="ts">
/**
 * 找回密码 `/forgot-password`（公开）。
 *
 * 接口固定返回 202，避免枚举账号，因此无论账号是否存在都提示同一句话；
 * 开发环境服务端额外返回 `devToken`，此时直接展示令牌并给出预填好账号与令牌的重置链接，
 * 便于本地联调（生产环境不会返回该字段）。
 */
import { computed, ref } from 'vue'
import { ElAlert, ElButton, ElForm, ElFormItem, ElInput, ElMessage } from 'element-plus'
import type { FormInstance, FormRules } from 'element-plus'

import { describeSubmitFailure } from '@/shared/form-errors'
import AuthCard from '../components/AuthCard.vue'
import { requestPasswordReset } from '../session'

const formRef = ref<FormInstance>()
const username = ref('')
const submitting = ref(false)
const errorMessage = ref<string | null>(null)
/** 已提交过申请（无论账号是否存在，文案一致） */
const submitted = ref(false)
/** 开发环境返回的令牌；生产环境为 null */
const devToken = ref<string | null>(null)

const rules: FormRules = {
  username: [{ required: true, message: '请输入账号', trigger: 'blur' }],
}

/** 预填账号与令牌的重置链接，供开发环境直接点击 */
const resetLink = computed(() => {
  if (!devToken.value) {
    return ''
  }
  const query = new URLSearchParams({
    username: username.value.trim(),
    token: devToken.value,
  })
  return `/reset-password?${query.toString()}`
})

async function submit(): Promise<void> {
  if (submitting.value) {
    return
  }
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) {
    return
  }

  submitting.value = true
  errorMessage.value = null
  devToken.value = null
  try {
    const result = await requestPasswordReset(username.value.trim())
    submitted.value = true
    devToken.value = result.devToken ?? null
    if (devToken.value) {
      ElMessage.success('已生成开发环境重置令牌')
    } else {
      ElMessage.success('若账号存在，重置指引已发送')
    }
  } catch (error) {
    errorMessage.value = describeSubmitFailure(error).message || '提交失败，请稍后重试'
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <AuthCard
    title="找回密码"
    hint="输入员工账号，我们会给出重置密码的指引"
    title-id="forgot-password-title"
  >
    <ElAlert
      v-if="errorMessage"
      class="auth-alert"
      type="error"
      :closable="false"
      show-icon
      :title="errorMessage"
    />

    <ElAlert
      v-if="submitted && !devToken"
      class="auth-alert"
      type="success"
      :closable="false"
      show-icon
      title="若账号存在，重置指引已发送"
    />

    <ElAlert
      v-if="devToken"
      class="auth-alert"
      type="info"
      :closable="false"
      show-icon
      title="开发环境令牌"
    >
      <p class="auth-hint">该令牌 15 分钟内有效且只能使用一次：</p>
      <code class="auth-code">{{ devToken }}</code>
      <p class="auth-hint">
        <a :href="resetLink">前往重置密码</a>
      </p>
    </ElAlert>

    <ElForm
      ref="formRef"
      class="auth-form"
      :model="{ username }"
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

      <ElButton
        class="auth-form__submit"
        type="primary"
        native-type="submit"
        :loading="submitting"
        :disabled="submitting"
      >
        发送重置指引
      </ElButton>
    </ElForm>

    <template #links>
      <a href="/login">返回登录</a>
      <a href="/register">使用邀请码注册</a>
    </template>
  </AuthCard>
</template>

<style scoped>
.auth-alert {
  margin: 0;
}

.auth-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.auth-form__submit {
  width: 100%;
  margin-top: var(--space-2);
}

.auth-hint {
  margin: var(--space-1) 0;
  font-size: var(--font-size-body-sm);
}

.auth-code {
  display: block;
  padding: var(--space-2);
  border-radius: var(--radius-container);
  background-color: var(--color-page-bg);
  font-family: ui-monospace, monospace;
  word-break: break-all;
}
</style>
