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
import StaffAccess from '../components/StaffAccess.vue'
import PasswordInput from '../components/PasswordInput.vue'
import { opensLittleDays } from '../little-days/entry'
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
  inviteCode: [{ required: true, whitespace: true, message: '请输入邀请码', trigger: 'blur' }],
  username: [{ required: true, whitespace: true, message: '请输入账号', trigger: 'blur' }],
  displayName: [{ required: true, whitespace: true, message: '请输入姓名', trigger: 'blur' }],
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
  submitting.value = true
  errorMessage.value = null
  fieldErrors.value = {}
  try {
    const valid = await formRef.value?.validate().catch(() => false)
    if (!valid) return
    if (opensLittleDays(form.username.trim(), form.password)) {
      fieldErrors.value = { password: '该账号与密码组合不可用，请更换密码' }
      return
    }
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
  <StaffAccess
    title="注册员工账号"
    hint="请输入门店经理或运维管理员发放的一次性邀请码。"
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
      hide-required-asterisk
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
        <PasswordInput
          v-model="form.password"
          autocomplete="new-password"
          placeholder="请输入密码"
          :disabled="submitting"
        />
      </ElFormItem>

      <ElFormItem label="确认密码" prop="confirmPassword" :error="fieldErrors.confirmPassword">
        <PasswordInput
          v-model="form.confirmPassword"
          label="确认密码"
          autocomplete="new-password"
          placeholder="请再次输入密码"
          :disabled="submitting"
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
      <span>已有账号？<a href="/login">返回登录</a></span>
      <a href="/forgot-password">忘记密码</a>
    </template>
  </StaffAccess>
</template>

<style scoped>
.auth-alert {
  margin: 0;
}
</style>
