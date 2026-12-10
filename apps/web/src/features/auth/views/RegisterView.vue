<script setup lang="ts">
/**
 * 员工注册 `/register`（公开）。
 *
 * - 凭邀请码注册，角色与门店由邀请码决定；
 * - 密码不强制复杂度：只校验非空与两次输入一致，合法性以服务端为准；
 * - 成功后走与登录相同的会话落地逻辑（`session.register`），直接进入后台；
 * - 邀请码无效、账号重复按服务端 `fieldErrors` 回填到对应输入框，并保留已填内容。
 */
import { reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElAlert, ElButton, ElForm, ElFormItem, ElInput, ElMessage } from 'element-plus'
import type { FormInstance, FormRules } from 'element-plus'

import { describeSubmitFailure } from '@/shared/form-errors'
import AuthCard from '../components/AuthCard.vue'
import { register } from '../session'

const router = useRouter()

const formRef = ref<FormInstance>()
const submitting = ref(false)
const errorMessage = ref<string | null>(null)
const fieldErrors = ref<Record<string, string>>({})

interface FormState {
  inviteCode: string
  username: string
  displayName: string
  password: string
  confirmPassword: string
}

const form = reactive<FormState>({
  inviteCode: '',
  username: '',
  displayName: '',
  password: '',
  confirmPassword: '',
})

const rules: FormRules = {
  inviteCode: [{ required: true, message: '请输入邀请码', trigger: 'blur' }],
  username: [{ required: true, message: '请输入账号', trigger: 'blur' }],
  displayName: [{ required: true, message: '请输入姓名', trigger: 'blur' }],
  password: [{ required: true, message: '请输入密码', trigger: 'blur' }],
  confirmPassword: [
    { required: true, message: '请再次输入密码', trigger: 'blur' },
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
  fieldErrors.value = {}
  try {
    const user = await register({
      inviteCode: form.inviteCode.trim(),
      username: form.username.trim(),
      displayName: form.displayName.trim(),
      password: form.password,
    })
    ElMessage.success(`注册成功，欢迎 ${user.displayName}`)
    await router.replace('/admin')
  } catch (error) {
    const failure = describeSubmitFailure(error)
    fieldErrors.value = failure.fieldErrors
    errorMessage.value = failure.message || '注册失败，请检查邀请码后重试'
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <AuthCard
    title="注册员工账号"
    hint="请输入门店经理或运维管理员发放的邀请码完成注册"
    title-id="register-title"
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
      <ElFormItem label="邀请码" prop="inviteCode" :error="fieldErrors.inviteCode">
        <ElInput
          v-model="form.inviteCode"
          autocomplete="one-time-code"
          placeholder="请输入一次性邀请码"
          :disabled="submitting"
        />
      </ElFormItem>

      <ElFormItem label="账号" prop="username" :error="fieldErrors.username">
        <ElInput
          v-model="form.username"
          autocomplete="username"
          placeholder="请输入登录账号"
          :disabled="submitting"
        />
      </ElFormItem>

      <ElFormItem label="姓名" prop="displayName" :error="fieldErrors.displayName">
        <ElInput
          v-model="form.displayName"
          autocomplete="name"
          placeholder="请输入姓名"
          :disabled="submitting"
        />
      </ElFormItem>

      <ElFormItem label="密码" prop="password" :error="fieldErrors.password">
        <ElInput
          v-model="form.password"
          type="password"
          autocomplete="new-password"
          placeholder="请输入密码"
          show-password
          :disabled="submitting"
        />
      </ElFormItem>

      <ElFormItem label="确认密码" prop="confirmPassword" :error="fieldErrors.confirmPassword">
        <ElInput
          v-model="form.confirmPassword"
          type="password"
          autocomplete="new-password"
          placeholder="请再次输入密码"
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
        注册并登录
      </ElButton>
    </ElForm>

    <template #links>
      <a href="/login">已有账号？返回登录</a>
      <a href="/forgot-password">忘记密码</a>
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
