<script setup lang="ts">
/**
 * 找回密码 `/forgot-password`（公开）。
 *
 * 接口固定返回 202 且不区分账号是否存在（避免枚举账号），响应体说明交付方式：
 * - `dev-token`：开发环境返回一次性令牌，直接展示并给出预填好账号与令牌的重置链接；
 * - `unavailable`：没有自动交付渠道（生产环境的常态），必须由门店经理或运维管理员协助重置，
 *   因此**不能**提示「已发送」，否则用户会等一条永远不会到来的通知。
 */
// 引入 Vue：computed 生成预填的重置链接，ref 管理表单与各种展示状态
import { computed, ref } from 'vue'
// 引入 Element Plus 组件：提示条、按钮、表单、表单域、输入框、全局消息
import { ElAlert, ElButton, ElForm, ElFormItem, ElInput, ElMessage } from 'element-plus'
// 引入表单类型：FormInstance 用于校验，FormRules 约束规则结构
import type { FormInstance, FormRules } from 'element-plus'

// 引入提交失败归一化工具：把异常转成面向用户的中文文案
import { describeSubmitFailure } from '@/shared/form-errors'
// 引入认证页通用卡片布局（居中卡片 + 插画 + 链接区）
import AuthCard from '../components/AuthCard.vue'
// 引入找回密码接口：返回交付方式与可选的开发环境令牌
import { requestPasswordReset } from '../session'

// 表单实例：提交前校验账号是否已填写
const formRef = ref<FormInstance>()
// 员工账号输入值
const username = ref('')
// 是否正在提交申请：禁用输入与按钮
const submitting = ref(false)
// 总体错误文案（红色错误条）；null 表示不展示
const errorMessage = ref<string | null>(null)
/** 已提交过申请（无论账号是否存在，文案一致） */
const submitted = ref(false)
/** 服务端说明的交付方式；null 表示尚未提交 */
const delivery = ref<'dev-token' | 'unavailable' | null>(null)
/** 开发环境返回的令牌；其他情况为 null */
const devToken = ref<string | null>(null)

// 校验规则：账号必填（找回密码需要知道是哪个账号）
const rules: FormRules = {
  username: [{ required: true, message: '请输入账号', trigger: 'blur' }],
}

/** 预填账号与令牌的重置链接，供开发环境直接点击 */
// 依据开发令牌拼出 /reset-password?username=...&token=...，省去用户手工复制粘贴
const resetLink = computed(() => {
  // 没有令牌时返回空串，模板里的链接也就不会显示有效地址
  if (!devToken.value) {
    return ''
  }
  // 用 URLSearchParams 做参数编码，避免账号或令牌中的特殊字符破坏查询串
  const query = new URLSearchParams({
    username: username.value.trim(),
    token: devToken.value,
  })
  // 拼成站内相对路径，交由路由处理
  return `/reset-password?${query.toString()}`
})

// 提交找回密码申请：先校验，再按服务端返回的交付方式给出不同指引
async function submit(): Promise<void> {
  // 提交中忽略重复点击，避免重复申请令牌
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
  // 清空上一轮的提示、令牌与交付方式，保证每次只展示本次结果
  errorMessage.value = null
  devToken.value = null
  delivery.value = null
  try {
    // 202 一律算成功提交；空正文或无法解析时 `requestPasswordReset` 返回 unavailable
    const result = await requestPasswordReset(username.value.trim())
    // 标记已提交：用于展示结果提示区
    submitted.value = true
    // 记录交付方式，模板据此选择展示「联系管理员」或「开发令牌」
    delivery.value = result.delivery
    // 只有 dev-token 交付方式才取令牌，其余情况保持 null
    devToken.value = result.delivery === 'dev-token' ? (result.devToken ?? null) : null
    if (devToken.value) {
      // 开发环境：令牌已生成，提示用户可以直接用下方链接重置
      ElMessage.success('已生成开发环境重置令牌')
    } else {
      // 生产环境常态：没有自动渠道，必须提示去找人协助，绝不能说「已发送」
      ElMessage.warning('请按提示联系门店经理或运维管理员重置密码')
    }
  } catch (error) {
    // 网络错误或服务端异常：展示归一化文案，兜底为通用失败提示
    errorMessage.value = describeSubmitFailure(error).message || '提交失败，请稍后重试'
  } finally {
    // 退出提交态，恢复表单可用
    submitting.value = false
  }
}
</script>

<template>
  <AuthCard
    title="找回密码"
    hint="输入员工账号，我们会说明如何完成密码重置"
    title-id="forgot-password-title"
  >
    <!-- 提交失败错误条：网络异常或服务端故障时展示 -->
    <ElAlert
      v-if="errorMessage"
      class="auth-alert"
      type="error"
      :closable="false"
      show-icon
      :title="errorMessage"
    />

    <!-- 没有自动交付渠道：必须讲清楚下一步找谁，不能说「已发送」 -->
    <ElAlert
      v-if="submitted && delivery === 'unavailable'"
      class="auth-alert"
      type="warning"
      :closable="false"
      show-icon
      title="请联系门店经理或运维管理员协助重置密码"
    >
      <!-- 补充说明：解释为什么没有邮件/短信，以及需要人工核验身份 -->
      <p class="auth-hint">
        系统暂不支持自动发送重置指引，需由门店经理或运维管理员核实身份后重置。
      </p>
    </ElAlert>

    <!-- 开发环境令牌提示卡：仅当服务端以 dev-token 方式交付时展示 -->
    <ElAlert
      v-if="devToken"
      class="auth-alert"
      type="info"
      :closable="false"
      show-icon
      title="开发环境令牌"
    >
      <!-- 令牌有效期与一次性说明：避免用户误以为可长期复用 -->
      <p class="auth-hint">该令牌仅开发环境返回，15 分钟内有效且只能使用一次：</p>
      <!-- 令牌原文：等宽字体 + 可换行展示，方便复制 -->
      <code class="auth-code">{{ devToken }}</code>
      <!-- 一键前往重置页：链接已预填账号与令牌，用户无需手抄 -->
      <p class="auth-hint">
        <a :href="resetLink">前往重置密码</a>
      </p>
    </ElAlert>

    <!-- 申请表单：只有一个账号字段，标签置顶 -->
    <ElForm
      ref="formRef"
      class="auth-form"
      :model="{ username }"
      :rules="rules"
      label-position="top"
      @submit.prevent="submit"
    >
      <!-- 账号字段：回车即提交，提交中禁用输入 -->
      <ElFormItem label="账号" prop="username">
        <ElInput
          v-model="username"
          autocomplete="username"
          placeholder="请输入员工账号"
          :disabled="submitting"
          @keyup.enter="submit"
        />
      </ElFormItem>

      <!-- 提交按钮：loading 与禁用都由 submitting 驱动，避免重复申请 -->
      <ElButton
        class="auth-form__submit"
        type="primary"
        native-type="submit"
        :loading="submitting"
        :disabled="submitting"
      >
        申请重置密码
      </ElButton>
    </ElForm>

    <!-- 底部链接插槽：可返回登录，或改用邀请码注册新账号 -->
    <template #links>
      <a href="/login">返回登录</a>
      <a href="/register">使用邀请码注册</a>
    </template>
  </AuthCard>
</template>

<style scoped>
/* 提示条贴近卡片内容：清掉默认外边距 */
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

/* 提示卡内的说明文字：稍小字号，作为标题的补充说明 */
.auth-hint {
  margin: var(--space-1) 0;
  font-size: var(--font-size-body-sm);
}

/* 令牌展示块：等宽字体 + 浅底 + 允许任意断行，长令牌不会撑破卡片 */
.auth-code {
  display: block;
  padding: var(--space-2);
  border-radius: var(--radius-container);
  background-color: var(--color-page-bg);
  font-family: ui-monospace, monospace;
  word-break: break-all;
}
</style>
