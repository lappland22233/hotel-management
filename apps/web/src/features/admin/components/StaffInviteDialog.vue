<script setup lang="ts">
/**
 * 生成员工邀请码弹窗。
 *
 * 先选角色再签发：可选项由 `assignableRoles` 决定，经理的选项不含 `ops_admin`
 * （服务端同样拒绝越权签发）。签发成功后展示邀请码、角色与有效期，并提供复制按钮。
 */
import { computed, ref, watch } from 'vue'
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

import { ROLE_LABELS, assignableRoles } from '@/features/auth/permissions'
import type { StaffRole } from '@/features/auth/api/types'
import { copyToClipboard } from '@/shared/clipboard'
import { describeSubmitFailure } from '@/shared/form-errors'
import { formatDateTime } from '@/shared/hotel-date'
import { createStaffInvite } from '../api/admin-api'
import type { Invite } from '../api/types'

const props = defineProps<{
  visible: boolean
  /** 当前操作人的角色，用于确定可签发的角色范围 */
  actorRole: StaffRole
}>()

const emit = defineEmits<{
  (event: 'close'): void
  /** 签发成功，父级据此刷新邀请列表 */
  (event: 'created', invite: Invite): void
}>()

const role = ref<StaffRole>('front_desk')
const submitting = ref(false)
const errorMessage = ref<string | null>(null)
const created = ref<Invite | null>(null)

const roleOptions = computed(() => assignableRoles(props.actorRole))

/** 可签发角色变化（理论上随登录身份固定）时，保证默认值仍合法 */
watch(roleOptions, (options) => {
  if (!options.includes(role.value)) {
    role.value = options[0] ?? 'front_desk'
  }
})

watch(
  () => props.visible,
  (visible) => {
    if (!visible) {
      return
    }
    errorMessage.value = null
    created.value = null
  },
)

async function generate(): Promise<void> {
  if (submitting.value) {
    return
  }
  submitting.value = true
  errorMessage.value = null
  try {
    const invite = await createStaffInvite({ role: role.value })
    created.value = invite
    ElMessage.success('邀请码已生成，24 小时内有效')
    emit('created', invite)
  } catch (error) {
    errorMessage.value = describeSubmitFailure(error).message || '生成邀请码失败，请稍后重试'
  } finally {
    submitting.value = false
  }
}

async function copyCode(): Promise<void> {
  if (!created.value) {
    return
  }
  const copied = await copyToClipboard(created.value.code)
  if (copied) {
    ElMessage.success('邀请码已复制')
  } else {
    ElMessage.warning('当前浏览器不允许自动复制，请手动选择邀请码复制')
  }
}

function close(): void {
  if (submitting.value) {
    return
  }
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
    <ElForm label-position="top" @submit.prevent="generate">
      <ElAlert
        class="invite-alert"
        type="info"
        :closable="false"
        show-icon
        title="邀请码一次性使用，24 小时内有效；员工凭码注册后角色与门店即按此设定。"
      />

      <ElFormItem label="角色" prop="role">
        <ElSelect v-model="role" placeholder="请选择角色" :disabled="submitting">
          <ElOption
            v-for="option in roleOptions"
            :key="option"
            :label="ROLE_LABELS[option]"
            :value="option"
          />
        </ElSelect>
      </ElFormItem>

      <p v-if="errorMessage" class="invite-error" role="alert">{{ errorMessage }}</p>

      <div v-if="created" class="invite-result">
        <p class="invite-result__label">邀请码</p>
        <div class="invite-result__code-row">
          <code class="invite-result__code">{{ created.code }}</code>
          <ElButton size="small" @click="copyCode">复制</ElButton>
        </div>
        <dl class="invite-result__meta">
          <div>
            <dt>角色</dt>
            <dd>{{ ROLE_LABELS[created.role] }}</dd>
          </div>
          <div>
            <dt>有效期至</dt>
            <dd>{{ formatDateTime(created.expiresAt) }}</dd>
          </div>
        </dl>
        <p class="invite-result__hint">
          请把邀请码与注册地址 <code>/register</code> 一并发送给新员工。
        </p>
      </div>
    </ElForm>

    <template #footer>
      <ElButton :disabled="submitting" @click="close">关闭</ElButton>
      <ElButton type="primary" :loading="submitting" @click="generate">
        {{ created ? '再生成一个' : '生成邀请码' }}
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.invite-alert {
  margin-bottom: var(--space-3);
}

.invite-error {
  color: var(--color-status-maintenance);
  font-size: var(--font-size-body-sm);
}

.invite-result {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-container);
}

.invite-result__label {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.invite-result__code-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.invite-result__code {
  padding: var(--space-1) var(--space-2);
  border-radius: var(--radius-container);
  background-color: var(--color-page-bg);
  font-family: ui-monospace, monospace;
  word-break: break-all;
}

.invite-result__meta {
  display: flex;
  gap: var(--space-6);
  margin: 0;
}

.invite-result__meta dt {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.invite-result__meta dd {
  margin: 0;
}

.invite-result__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}
</style>
