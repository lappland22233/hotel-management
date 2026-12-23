<script setup lang="ts">
/**
 * 员工注册 `/register`（公开）。
 *
 * - 凭邀请码注册，角色与门店由邀请码决定；
 * - 密码不强制复杂度：只校验非空与两次输入一致，合法性以服务端为准；
 * - 成功后走与登录相同的会话落地逻辑（`session.register`），直接进入后台；
 * - 邀请码无效、账号重复按服务端 `fieldErrors` 回填到对应输入框，并保留已填内容。
 */
// 引入 Vue：reactive 管理整张表单对象，ref 管理校验实例、提交态与错误文案
import { reactive, ref } from 'vue'
// 引入路由：注册成功后跳转后台
import { useRouter } from 'vue-router'
// 引入 Element Plus 组件：错误提示条、按钮、表单、表单域、输入框、全局消息
import { ElAlert, ElButton, ElForm, ElFormItem, ElInput, ElMessage } from 'element-plus'
// 引入表单类型：FormInstance 用于 validate，FormRules 约束规则结构
import type { FormInstance, FormRules } from 'element-plus'

// 引入提交失败归一化工具：把异常拆成「总体文案 + 字段级错误」两部分
import { describeSubmitFailure } from '@/shared/form-errors'
// 引入认证页唯一外壳
import AuthShell from '../components/AuthShell.vue'
// 引入带显隐切换的密码输入组件：注册时设置新密码更安全
import PasswordInput from '../components/PasswordInput.vue'
// 引入彩蛋口令判定：避免注册出与彩蛋相同的账号密码组合而引发歧义
import { opensLittleDays } from '../little-days/entry'
// 引入注册接口：成功后内部会写入会话，等同登录
import { register } from '../session'

// 路由实例：注册成功后跳转到 /admin
const router = useRouter()

// 表单实例：提交前统一校验
const formRef = ref<FormInstance>()
// 是否正在提交注册请求：禁用输入、按钮进入 loading
const submitting = ref(false)
// 总体错误文案（红色错误条）；null 表示不展示
const errorMessage = ref<string | null>(null)
// 服务端返回的字段级错误：键为字段名，值为提示文案，直接挂到对应表单项
const fieldErrors = ref<Record<string, string>>({})

// 注册表单的数据结构定义：邀请码决定角色与门店，其余为员工基本信息与密码
interface FormState {
  inviteCode: string
  username: string
  displayName: string
  password: string
  confirmPassword: string
}

// 表单响应式对象：初始全空，由用户逐项填写
const form = reactive<FormState>({
  inviteCode: '',
  username: '',
  displayName: '',
  password: '',
  confirmPassword: '',
})

// 校验规则：各字段必填（账号/邀请码/姓名不允许纯空格），确认密码额外校验与密码一致
const rules: FormRules = {
  inviteCode: [{ required: true, whitespace: true, message: '请输入邀请码', trigger: 'blur' }],
  username: [{ required: true, whitespace: true, message: '请输入账号', trigger: 'blur' }],
  displayName: [{ required: true, whitespace: true, message: '请输入姓名', trigger: 'blur' }],
  password: [{ required: true, message: '请输入密码', trigger: 'blur' }],
  confirmPassword: [
    { required: true, message: '请再次输入密码', trigger: 'blur' },
    {
      // 自定义校验：只在用户已填写且与密码不一致时报错，保持一致时正常放行
      validator: (_rule, value: string, callback) => {
        if (value && value !== form.password) {
          // 两次输入不一致：直接给出可操作的中文提示
          callback(new Error('两次输入的密码不一致'))
          return
        }
        // 校验通过：必须调用 callback 否则表单会一直挂起
        callback()
      },
      trigger: 'blur',
    },
  ],
}

// 提交注册：校验 → 彩蛋口令冲突检查 → 调注册接口 → 分类处理失败
async function submit(): Promise<void> {
  // 提交中直接忽略重复提交，避免重复创建账号
  if (submitting.value) {
    return
  }
  // 进入提交态：禁用输入与按钮
  submitting.value = true
  // 清空上一轮错误，保证本次失败原因唯一
  errorMessage.value = null
  fieldErrors.value = {}
  try {
    // validate 失败会 reject，catch 成 false 走统一分支
    const valid = await formRef.value?.validate().catch(() => false)
    // 校验不通过：错误由 Element Plus 渲染在字段下方
    if (!valid) return
    // 该账号密码若命中登录页彩蛋口令，则不允许注册，否则登录时会进入游戏而非系统
    if (opensLittleDays(form.username.trim(), form.password)) {
      fieldErrors.value = { password: '该账号与密码组合不可用，请更换密码' }
      return
    }
    // 调用注册接口：role/门店由邀请码决定；trim 去掉账号、姓名、邀请码首尾空白
    const user = await register({
      inviteCode: form.inviteCode.trim(),
      username: form.username.trim(),
      displayName: form.displayName.trim(),
      password: form.password,
    })
    // 注册成功即已建立会话，直接提示并跳转后台，无需再登录一次
    ElMessage.success(`注册成功，欢迎 ${user.displayName}`)
    await router.replace('/admin')
  } catch (error) {
    // 归一化失败信息：字段级错误回填输入框，总体文案落到顶部错误条
    const failure = describeSubmitFailure(error)
    fieldErrors.value = failure.fieldErrors
    // 服务端未给文案时用兜底提示，避免用户面对静默失败
    errorMessage.value = failure.message || '注册失败，请检查邀请码后重试'
  } finally {
    // 退出提交态，恢复表单可用
    submitting.value = false
  }
}
</script>

<template>
  <AuthShell
    title="注册员工账号"
    hint="请输入门店经理或运维管理员发放的一次性邀请码。"
    title-id="register-title"
  >
    <!-- 总体错误条：邀请码无效、账号重复等失败原因的统一展示位置 -->
    <ElAlert
      v-if="errorMessage"
      class="auth-alert"
      type="error"
      :closable="false"
      show-icon
      :title="errorMessage"
    />

    <!-- 注册表单：标签置顶、隐藏必填星号，回车与按钮统一走 submit -->
    <ElForm
      ref="formRef"
      class="ui-form auth-form"
      :model="form"
      :rules="rules"
      label-position="top"
      hide-required-asterisk
      @submit.prevent="submit"
    >
      <!-- 邀请码字段：autocomplete=one-time-code 提示浏览器按一次性验证码处理；服务端错误回填到此处 -->
      <ElFormItem label="邀请码" prop="inviteCode" :error="fieldErrors.inviteCode">
        <ElInput
          v-model="form.inviteCode"
          autocomplete="one-time-code"
          placeholder="请输入一次性邀请码"
          :disabled="submitting"
        />
      </ElFormItem>

      <!-- 账号字段：登录用账号，服务端校验唯一性，重复时错误回填此处 -->
      <ElFormItem label="账号" prop="username" :error="fieldErrors.username">
        <ElInput
          v-model="form.username"
          autocomplete="username"
          placeholder="请输入登录账号"
          :disabled="submitting"
        />
      </ElFormItem>

      <!-- 姓名字段：用于后台展示的真实姓名，autocomplete=name 便于浏览器回填 -->
      <ElFormItem label="姓名" prop="displayName" :error="fieldErrors.displayName">
        <ElInput
          v-model="form.displayName"
          autocomplete="name"
          placeholder="请输入姓名"
          :disabled="submitting"
        />
      </ElFormItem>

      <!-- 密码字段：新密码用 PasswordInput 提供显隐切换，autocomplete=new-password -->
      <ElFormItem label="密码" prop="password" :error="fieldErrors.password">
        <PasswordInput
          v-model="form.password"
          autocomplete="new-password"
          placeholder="请输入密码"
          :disabled="submitting"
        />
      </ElFormItem>

      <!-- 确认密码字段：label 传入「确认密码」让读屏按钮文案变成「显示确认密码」 -->
      <ElFormItem label="确认密码" prop="confirmPassword" :error="fieldErrors.confirmPassword">
        <PasswordInput
          v-model="form.confirmPassword"
          label="确认密码"
          autocomplete="new-password"
          placeholder="请再次输入密码"
          :disabled="submitting"
        />
      </ElFormItem>

      <!-- 提交按钮：注册成功后会自动登录，所以文案直接写明「注册并登录」 -->
      <ElButton
        class="ui-form__submit auth-form__submit"
        type="primary"
        native-type="submit"
        :loading="submitting"
        :disabled="submitting"
      >
        注册并登录
      </ElButton>
    </ElForm>

    <!-- 底部链接插槽：返回已有账号登录，或转去走找回密码流程 -->
    <template #links>
      <span>已有账号？<RouterLink to="/login">返回登录</RouterLink></span>
      <RouterLink to="/forgot-password">忘记密码</RouterLink>
    </template>
  </AuthShell>
</template>

<style scoped>
/* 错误提示条贴近卡片内容：清掉默认外边距 */
.auth-alert {
  margin: 0;
}
</style>
