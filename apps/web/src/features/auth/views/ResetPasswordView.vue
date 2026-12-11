<script setup lang="ts">
/**
 * 重置密码 `/reset-password`（公开）。
 *
 * 账号与令牌可从查询串预填（`?username=...&token=...`），也可手动填写；
 * 令牌一次性、15 分钟有效，失败一律提示「令牌无效或已过期」，避免泄露账号状态。
 */
import { reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElAlert, ElButton, ElForm, ElFormItem, ElInput, ElMessage } from 'element-plus'
import type { FormInstance, FormRules } from 'element-plus'

import AuthCard from '../components/AuthCard.vue'
import { confirmPasswordReset } from '../session'

const router = useRouter()
const route = useRoute()

const INVALID_TOKEN_MESSAGE = '令牌无效或已过期，请重新申请找回密码'

const formRef = ref<FormInstance>()
const submitting = ref(false)
const errorMessage = ref<string | null>(null)

/** 查询串里的同名参数只取第一个字符串值 */
function readQuery(value: unknown): string {
  if (typeof value === 'string') {
    return value
  }
  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0]
  }
  return ''
}

interface FormState {
  username: string
  token: string
  password: string
  confirmPassword: string
}

const form = reactive<FormState>({
  username: readQuery(route.query.username),
  token: readQuery(route.query.token),
  password: '',
  confirmPassword: '',
})

const rules: FormRules = {
  username: [{ required: true, message: '请输入账号', trigger: 'blur' }],
  token: [{ required: true, message: '请输入重置令牌', trigger: 'blur' }],
  password: [{ required: true, message: '请输入新密码', trigger: 'blur' }],
  confirmPassword: [
    { required: true, message: '请再次输入新密码', trigger: 'blur' },
    {
      validator: (_rule, value: string, callback) => {
        if (value && value !== form.password) {
          callback(new Error('两次输入的密码不一致'))
          return
        }
        callback()
      },
      trigger: 'blur',
    },
  ],
}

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
  try {
    await confirmPasswordReset({
      username: form.username.trim(),
      token: form.token.trim(),
      password: form.password,
    })
    ElMessage.success('密码已重置，请使用新密码登录')
    await router.replace('/login')
  } catch {
    // 任何失败都按同一文案提示：不区分「令牌错误」与「账号不存在」
    errorMessage.value = INVALID_TOKEN_MESSAGE
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <AuthCard
    title="重置密码"
    hint="请输入账号与重置令牌，并设置新密码"
    title-id="reset-password-title"
  >
    <ElAlert
      v-if="errorMessage"
      class="auth-alert"
      type="error"
      :closable="false"
      show-icon
      :title="errorMessage"
    />

    <ElForm
      ref="formRef"
      class="auth-form"
      :model="form"
      :rules="rules"
      label-position="top"
      @submit.prevent="submit"
    >
      <ElFormItem label="账号" prop="username">
        <ElInput
          v-model="form.username"
          autocomplete="username"
          placeholder="请输入员工账号"
          :disabled="submitting"
        />
      </ElFormItem>

      <ElFormItem label="重置令牌" prop="token">
        <ElInput
          v-model="form.token"
          placeholder="请输入重置令牌"
          :disabled="submitting"
          autocomplete="off"
        />
      </ElFormItem>

      <ElFormItem label="新密码" prop="password">
        <ElInput
          v-model="form.password"
          type="password"
          autocomplete="new-password"
          placeholder="请输入新密码"
          show-password
          :disabled="submitting"
        />
      </ElFormItem>

      <ElFormItem label="确认新密码" prop="confirmPassword">
        <ElInput
          v-model="form.confirmPassword"
          type="password"
          autocomplete="new-password"
          placeholder="请再次输入新密码"
          show-password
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
        重置密码
      </ElButton>
    </ElForm>

    <template #links>
      <a href="/login">返回登录</a>
      <a href="/forgot-password">重新申请令牌</a>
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
</style>
