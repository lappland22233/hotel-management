<script setup lang="ts">
/*
 * 组件职责：生成员工邀请码弹窗，用于管理员邀请新员工自助注册。
 * - 入参：visible 控制显隐；actorRole 为当前操作人角色，用于限定可签发的角色范围。
 * - 出参：close 请求关闭；created 携带新邀请码，父级据此刷新邀请码列表。
 * - 交互：选角色 → 生成 → 展示邀请码、角色与有效期，并提供一键复制。
 * - 约束：经理无法签发运维管理员邀请码，服务端同样会拒绝越权签发。
 */
/**
 * 生成员工邀请码弹窗。
 *
 * 先选角色再签发：可选项由 `assignableRoles` 决定，经理的选项不含 `ops_admin`
 * （服务端同样拒绝越权签发）。签发成功后展示邀请码、角色与有效期，并提供复制按钮。
 */
// 引入 Vue 组合式 API：computed 派生可选角色、ref 保存禁用态与结果、watch 监听变化
import { computed, ref, watch } from 'vue'
// 引入 Element Plus 的提示、弹窗、表单、选择、按钮组件
import {
  ElAlert,
  ElButton,
  ElDialog,
  ElForm,
  ElFormItem,
  ElMessage,
  ElOption,
  ElSelect,
} from 'element-plus'

// 角色中文名映射与「当前身份可签发角色」查询函数
import { ROLE_LABELS, assignableRoles } from '@/features/auth/permissions'
// 员工角色类型，约束下拉与接口参数
import type { StaffRole } from '@/features/auth/api/types'
// 剪贴板工具：自动复制失败时返回 false，由调用方降级提示
import { copyToClipboard } from '@/shared/clipboard'
// 统一的失败描述工具，提取可读错误信息
import { describeSubmitFailure } from '@/shared/form-errors'
// 日期时间格式化：把过期时间戳转成本地可读时间
import { formatDateTime } from '@/shared/hotel-date'
// 邀请码签发接口
import { createStaffInvite } from '../api/admin-api'
// 邀请码实体类型
import type { Invite } from '../api/types'

// 组件属性：显隐控制与当前操作人角色
const props = defineProps<{
  // 弹窗是否可见
  visible: boolean
  /** 当前操作人的角色，用于确定可签发的角色范围 */
  actorRole: StaffRole
}>()

// 组件事件：close 请求关闭，created 携带新邀请码通知父级
const emit = defineEmits<{
  // 取消时触发，父级隐藏弹窗
  (event: 'close'): void
  /** 签发成功，父级据此刷新邀请列表 */
  (event: 'created', invite: Invite): void
}>()

// 本次要签发的角色，默认前台，最常见的岗位
const role = ref<StaffRole>('front_desk')
// 签发中标记：驱动按钮 loading 并阻止重复签发
const submitting = ref(false)
// 错误信息：签发失败时展示在表单内
const errorMessage = ref<string | null>(null)
// 签发结果：非空时展示邀请码与有效期区块
const created = ref<Invite | null>(null)

// 可选角色：完全由当前身份决定，经理的列表不含运维管理员
const roleOptions = computed(() => assignableRoles(props.actorRole))

/** 可签发角色变化（理论上随登录身份固定）时，保证默认值仍合法 */
// 监听可选角色变化：若当前选中值不在新列表内，回退到首项，避免提交越权角色
watch(roleOptions, (options) => {
  // 选中值不再合法时需要纠正
  if (!options.includes(role.value)) {
    // 优先取首项，列表为空时兜底为前台，保证下拉不为空
    role.value = options[0] ?? 'front_desk'
  }
})

// 监听可见性：每次打开时清空上一次的错误与邀请码结果
watch(
  // 监听源：弹窗可见性
  () => props.visible,
  // 回调：仅处理打开时机
  (visible) => {
    // 关闭时不处理
    if (!visible) {
      return
    }
    // 清空上次的错误信息
    errorMessage.value = null
    // 清空上次的邀请码结果，避免把旧邀请码当作新生成的
    created.value = null
  },
)

// 生成邀请码：按当前选中角色调用接口，成功后记录结果并通知父级
async function generate(): Promise<void> {
  // 已有请求在途则忽略
  if (submitting.value) {
    return
  }
  // 进入签发态
  submitting.value = true
  // 清空旧错误
  errorMessage.value = null
  // try/finally 保证签发态复位
  try {
    // 请求签发，角色以当前下拉值为准
    const invite = await createStaffInvite({ role: role.value })
    // 记录结果，界面随即展示邀请码区块
    created.value = invite
    // 提示有效期，提醒管理员尽快发送给新员工
    ElMessage.success('邀请码已生成，24 小时内有效')
    // 通知父级刷新邀请码列表
    emit('created', invite)
  } catch (error) {
    // 展示可读错误；取不到时给兜底文案
    errorMessage.value = describeSubmitFailure(error).message || '生成邀请码失败，请稍后重试'
  } finally {
    // 退出签发态
    submitting.value = false
  }
}

// 复制邀请码：调用剪贴板工具，成功与失败分别给出不同提示
async function copyCode(): Promise<void> {
  // 没有邀请码时无事可做
  if (!created.value) {
    return
  }
  // 尝试写入剪贴板，返回是否成功（浏览器可能因权限或非安全上下文拒绝）
  const copied = await copyToClipboard(created.value.code)
  // 复制成功提示
  if (copied) {
    ElMessage.success('邀请码已复制')
  } else {
    // 复制失败时引导用户手动选择文本，避免只报错不给出路
    ElMessage.warning('当前浏览器不允许自动复制，请手动选择邀请码复制')
  }
}

// 关闭弹窗：签发过程中禁止关闭，避免请求未完成时结果丢失
function close(): void {
  // 签发中忽略关闭请求
  if (submitting.value) {
    return
  }
  // 通知父级隐藏弹窗
  emit('close')
}
</script>

<template>
  <ElDialog
    :model-value="props.visible"
    title="生成邀请码"
    width="520px"
    :close-on-click-modal="false"
    @update:model-value="(value: boolean) => !value && close()"
  >
    <!-- 邀请码表单：阻止默认提交后走签发逻辑 -->
    <ElForm label-position="top" @submit.prevent="generate">
      <!-- 使用说明：强调一次性、24 小时有效期以及注册后角色与门店的绑定方式 -->
      <ElAlert
        class="invite-alert"
        type="info"
        :closable="false"
        show-icon
        title="邀请码一次性使用，24 小时内有效；员工凭码注册后角色与门店即按此设定。"
      />

      <!-- 角色选择项：选项已按操作人身份过滤；签发中禁用避免结果与选择不一致 -->
      <ElFormItem label="角色" prop="role">
        <!-- 角色下拉：值为角色枚举，显示中文名，签发中禁用 -->
        <ElSelect v-model="role" placeholder="请选择角色" :disabled="submitting">
          <!-- 遍历可签发角色：以角色枚举作为 key 与值 -->
          <ElOption
            v-for="option in roleOptions"
            :key="option"
            :label="ROLE_LABELS[option]"
            :value="option"
          />
        </ElSelect>
      </ElFormItem>

      <!-- 错误提示：签发失败时展示，role=alert 便于读屏播报 -->
      <p v-if="errorMessage" class="invite-error" role="alert">{{ errorMessage }}</p>

      <!-- 结果区块：仅在签发成功后渲染 -->
      <div v-if="created" class="invite-result">
        <!-- 邀请码标签 -->
        <p class="invite-result__label">邀请码</p>
        <!-- 邀请码与复制按钮：横向排列，窄屏时换行 -->
        <div class="invite-result__code-row">
          <!-- 邀请码文本：等宽字体展示，便于逐字核对与手动抄录 -->
          <code class="invite-result__code">{{ created.code }}</code>
          <!-- 复制按钮：点击写入剪贴板，失败时降级提示手动复制 -->
          <ElButton size="small" @click="copyCode">复制</ElButton>
        </div>
        <!-- 元信息列表：展示角色与有效期，帮助管理员核对本次签发内容 -->
        <dl class="invite-result__meta">
          <!-- 角色分组：说明新员工凭码注册后将获得的角色，管理员据此核对是否超出自己的授权范围 -->
          <div>
            <!-- 角色字段名 -->
            <dt>角色</dt>
            <!-- 角色中文名，由枚举映射而来 -->
            <dd>{{ ROLE_LABELS[created.role] }}</dd>
          </div>
          <!-- 有效期分组：说明邀请码的失效时刻，便于管理员判断是否还来得及发给新员工 -->
          <div>
            <!-- 有效期字段名 -->
            <dt>有效期至</dt>
            <!-- 过期时间：格式化为本地可读时间 -->
            <dd>{{ formatDateTime(created.expiresAt) }}</dd>
          </div>
        </dl>
        <!-- 使用提示：告知管理员需连同注册地址一起发送给新员工 -->
        <p class="invite-result__hint">
          请把邀请码与注册地址 <code>/register</code> 一并发送给新员工。
        </p>
      </div>
    </ElForm>

    <!-- 底部按钮插槽：关闭与生成 -->
    <template #footer>
      <!-- 关闭按钮：签发中禁用 -->
      <ElButton :disabled="submitting" @click="close">关闭</ElButton>
      <!-- 生成按钮：主按钮，签发中显示 loading；生成过之后文案变为「再生成一个」 -->
      <ElButton type="primary" :loading="submitting" @click="generate">
        {{ created ? '再生成一个' : '生成邀请码' }}
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
/* 使用说明提示条：底部留白，与角色选择区分隔 */
.invite-alert {
  margin-bottom: var(--space-3);
}

/* 错误文字：使用维修状态的告警色，字号与说明文字一致 */
.invite-error {
  color: var(--color-status-maintenance);
  font-size: var(--font-size-body-sm);
}

/* 结果区块：纵向排列，加边框与内边距，与表单区视觉分隔 */
.invite-result {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-container);
}

/* 邀请码标签：弱化色小字，说明下方是邀请码 */
.invite-result__label {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

/* 邀请码行：横向排列并在空间不足时换行，避免按钮溢出 */
.invite-result__code-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

/* 邀请码文本：底色衬托、等宽字体，长码允许任意位置换行避免撑破容器 */
.invite-result__code {
  padding: var(--space-1) var(--space-2);
  border-radius: var(--radius-container);
  background-color: var(--color-page-bg);
  font-family: ui-monospace, monospace;
  word-break: break-all;
}

/* 元信息：横向排列角色与有效期，去掉 dl 默认外边距 */
.invite-result__meta {
  display: flex;
  gap: var(--space-6);
  margin: 0;
}

/* 元信息字段名：弱化色小字 */
.invite-result__meta dt {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

/* 元信息字段值：去掉 dd 默认缩进 */
.invite-result__meta dd {
  margin: 0;
}

/* 使用提示：弱化色小字，作为结果区块的补充说明 */
.invite-result__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}
</style>
