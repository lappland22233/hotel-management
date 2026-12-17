<script setup lang="ts">
/**
 * 重置密码 `/reset-password`（公开）。
 *
 * 账号与令牌可从查询串预填（`?username=...&token=...`），也可手动填写；
 * 令牌一次性、15 分钟有效，失败一律提示「令牌无效或已过期」，避免泄露账号状态。
 */
// 引入 Vue：reactive 管理表单对象，ref 管理校验实例与提交/错误状态
import { reactive, ref } from 'vue'
// 引入路由：useRoute 读取查询串预填，useRouter 在重置成功后跳回登录页
import { useRoute, useRouter } from 'vue-router'
// 引入 Element Plus 组件：提示条、按钮、表单、表单域、输入框、全局消息
import { ElAlert, ElButton, ElForm, ElFormItem, ElInput, ElMessage } from 'element-plus'
// 引入表单类型：FormInstance 用于校验，FormRules 约束规则结构
import type { FormInstance, FormRules } from 'element-plus'

// 引入认证页通用卡片布局（居中卡片 + 插画 + 链接区）
import AuthCard from '../components/AuthCard.vue'
// 引入重置密码接口：提交账号、令牌与新密码
import { confirmPasswordReset } from '../session'

// 路由实例：重置成功后 replace 到登录页
const router = useRouter()
// 当前路由：读取 username/token 查询参数做预填
const route = useRoute()

// 统一失败文案：不区分「令牌错误」与「账号不存在」，防止被用来探测账号是否存在
const INVALID_TOKEN_MESSAGE = '令牌无效或已过期，请重新申请找回密码'

// 表单实例：提交前统一校验
const formRef = ref<FormInstance>()
// 是否正在提交重置请求：禁用输入与按钮
const submitting = ref(false)
// 错误文案（红色错误条）；null 表示不展示
const errorMessage = ref<string | null>(null)

/** 查询串里的同名参数只取第一个字符串值 */
function readQuery(value: unknown): string {
  // 普通情况：查询参数就是字符串
  if (typeof value === 'string') {
    return value
  }
  // 同名参数出现多次时 Router 会给数组，取第一个字符串值
  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0]
  }
  // 未提供或类型异常：返回空串，表单留空由用户手填
  return ''
}

// 重置表单的数据结构：账号 + 一次性令牌 + 新密码与确认
interface FormState {
  username: string
  token: string
  password: string
  confirmPassword: string
}

// 表单响应式对象：账号与令牌尽量从 URL 预填（来自找回密码页生成的链接），密码留空必填
const form = reactive<FormState>({
  username: readQuery(route.query.username),
  token: readQuery(route.query.token),
  password: '',
  confirmPassword: '',
})

// 校验规则：四个字段均必填，确认密码额外校验与密码一致
const rules: FormRules = {
  username: [{ required: true, message: '请输入账号', trigger: 'blur' }],
  token: [{ required: true, message: '请输入重置令牌', trigger: 'blur' }],
  password: [{ required: true, message: '请输入新密码', trigger: 'blur' }],
  confirmPassword: [
    { required: true, message: '请再次输入新密码', trigger: 'blur' },
    {
      // 自定义校验：已填写但与新密码不一致时报错，一致时放行
      validator: (_rule, value: string, callback) => {
        if (value && value !== form.password) {
          // 两次输入不一致：给出可操作的中文提示
          callback(new Error('两次输入的密码不一致'))
          return
        }
        // 校验通过：必须调用 callback 结束校验
        callback()
      },
      trigger: 'blur',
    },
  ],
}

// 提交重置：校验 → 调接口 → 成功后回登录页，任何失败都统一提示令牌问题
async function submit(): Promise<void> {
  // 提交中忽略重复点击，避免令牌被重复消费导致误判为失效
  if (submitting.value) {
    return
  }
  // 校验失败会 reject，catch 成 false 后直接返回（错误由字段下方渲染）
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) {
    return
  }

  // 进入提交态：禁用输入与按钮
  submitting.value = true
  // 清空上一轮错误提示
  errorMessage.value = null
  try {
    // 提交重置：账号与令牌 trim 去掉复制带来的首尾空白，密码保持原样
    await confirmPasswordReset({
      username: form.username.trim(),
      token: form.token.trim(),
      password: form.password,
    })
    // 重置成功：提示用新密码登录，并跳回登录页（replace 不保留重置页历史）
    ElMessage.success('密码已重置，请使用新密码登录')
    await router.replace('/login')
  } catch {
    // 任何失败都按同一文案提示：不区分「令牌错误」与「账号不存在」
    errorMessage.value = INVALID_TOKEN_MESSAGE
  } finally {
    // 退出提交态，恢复表单可用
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
    <!-- 错误提示条：令牌无效/过期或网络异常时展示，文案不区分具体原因 -->
    <ElAlert
      v-if="errorMessage"
      class="auth-alert"
      type="error"
      :closable="false"
      show-icon
      :title="errorMessage"
    />

    <!-- 重置表单：标签置顶，回车与按钮统一走 submit -->
    <ElForm
      ref="formRef"
      class="auth-form"
      :model="form"
      :rules="rules"
      label-position="top"
      @submit.prevent="submit"
    >
      <!-- 账号字段：可能已由 URL 预填，也允许用户手动修改 -->
      <ElFormItem label="账号" prop="username">
        <ElInput
          v-model="form.username"
          autocomplete="username"
          placeholder="请输入员工账号"
          :disabled="submitting"
        />
      </ElFormItem>

      <!-- 重置令牌字段：autocomplete=off 防止浏览器把它当作密码类字段自动填充 -->
      <ElFormItem label="重置令牌" prop="token">
        <ElInput
          v-model="form.token"
          placeholder="请输入重置令牌"
          :disabled="submitting"
          autocomplete="off"
        />
      </ElFormItem>

      <!-- 新密码字段：使用 Element Plus 内置 show-password 提供显隐切换 -->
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

      <!-- 确认新密码字段：回车即提交，避免用户还要移动到按钮 -->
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

      <!-- 提交按钮：loading 与禁用都由 submitting 驱动 -->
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

    <!-- 底部链接插槽：返回登录，或令牌过期后重新申请 -->
    <template #links>
      <a href="/login">返回登录</a>
      <a href="/forgot-password">重新申请令牌</a>
    </template>
  </AuthCard>
</template>

<style scoped>
/* 错误提示条贴近卡片内容：清掉默认外边距 */
.auth-alert {
  margin: 0;
}

/* 表单纵向排布，用 gap 统一字段与按钮间距 */
.auth-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

/* 提交按钮撑满卡片宽度并留出与上方字段的间距 */
.auth-form__submit {
  width: 100%;
  margin-top: var(--space-2);
}
</style>
