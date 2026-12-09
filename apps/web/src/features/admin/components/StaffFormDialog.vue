<script setup lang="ts">
/**
 * 员工账号表单弹窗。
 * 新建时密码必填；编辑时密码选填，留空表示不修改。
 * 系统不强制密码复杂度（见 docs/roles-and-permissions.md），只要求非空。
 * 角色下拉：经理只看到业务角色，运维管理员额外可选运维管理员。
 */
import { computed, reactive, ref, watch } from 'vue'
import {
  ElAlert,
  ElButton,
  ElDialog,
  ElForm,
  ElFormItem,
  ElInput,
  ElMessage,
  ElOption,
  ElSelect,
  ElSwitch,
} from 'element-plus'
import type { FormInstance, FormRules } from 'element-plus'

import type { StaffRole } from '@/features/auth/api/types'
import { ROLE_LABELS, assignableRoles } from '@/features/auth/permissions'
import { currentUser } from '@/features/auth/session'
import { describeSubmitFailure } from '@/shared/form-errors'
import { createStaff, updateStaff } from '../api/admin-api'
import type { Staff, StaffInput } from '../api/types'

const props = defineProps<{
  visible: boolean
  /** 编辑目标；`null` 表示新建 */
  staff: Staff | null
}>()

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'saved'): void
}>()

interface FormState {
  username: string
  displayName: string
  role: StaffRole
  enabled: boolean
  password: string
}

const formRef = ref<FormInstance>()
const submitting = ref(false)
const errorMessage = ref<string | null>(null)
const fieldErrors = ref<Record<string, string>>({})

const isEdit = computed(() => props.staff !== null)
const title = computed(() => (isEdit.value ? '编辑员工' : '新建员工'))

/** 当前会话角色决定可选目标角色 */
const role = currentUser()?.role ?? 'front_desk'
const roleOptions = computed(() =>
  assignableRoles(role).map((value) => ({ value, label: ROLE_LABELS[value] })),
)
const managerHint = computed(() =>
  role === 'manager'
    ? '经理只能创建和维护业务角色，不能创建或提权为运维管理员。'
    : '运维管理员可维护全部角色，操作会被审计。',
)

const createEmpty = (): FormState => ({
  username: '',
  displayName: '',
  role: 'front_desk',
  enabled: true,
  password: '',
})

const form = reactive<FormState>(createEmpty())

watch(
  () => props.visible,
  (visible) => {
    if (!visible) {
      return
    }
    errorMessage.value = null
    fieldErrors.value = {}
    const source = props.staff
    if (!source) {
      Object.assign(form, createEmpty())
      return
    }
    Object.assign(form, {
      username: source.username,
      displayName: source.displayName,
      role: source.role,
      enabled: source.enabled,
      password: '',
    })
  },
)

const rules: FormRules = {
  username: [
    { required: true, message: '请输入账号', trigger: 'blur' },
    { pattern: /^\S{3,40}$/, message: '账号为 3–40 位非空字符', trigger: 'blur' },
  ],
  displayName: [{ required: true, message: '请输入姓名', trigger: 'blur' }],
  role: [{ required: true, message: '请选择角色', trigger: 'change' }],
  password: [
    {
      validator: (_rule, value: string, callback) => {
        if (!isEdit.value && !value) {
          callback(new Error('新建员工必须设置初始密码'))
          return
        }
        callback()
      },
      trigger: 'blur',
    },
  ],
}

function buildPayload(): StaffInput {
  const payload: StaffInput = {
    username: form.username.trim(),
    displayName: form.displayName.trim(),
    role: form.role,
    enabled: form.enabled,
  }
  if (form.password) {
    payload.password = form.password
  }
  return payload
}

function close(): void {
  if (submitting.value) {
    return
  }
  emit('close')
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
    if (props.staff) {
      await updateStaff(props.staff.id, buildPayload())
      ElMessage.success('员工信息已更新')
    } else {
      await createStaff(buildPayload())
      ElMessage.success('员工已创建')
    }
    emit('saved')
  } catch (error) {
    const failure = describeSubmitFailure(error)
    fieldErrors.value = failure.fieldErrors
    errorMessage.value = failure.message
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <ElDialog
    :model-value="props.visible"
    :title="title"
    width="520px"
    :close-on-click-modal="false"
    @update:model-value="(value: boolean) => !value && close()"
  >
    <ElForm
      ref="formRef"
      :model="form"
      :rules="rules"
      label-position="top"
      @submit.prevent="submit"
    >
      <ElAlert class="form-alert" type="info" :closable="false" show-icon :title="managerHint" />

      <div class="form-grid">
        <ElFormItem label="账号" prop="username" :error="fieldErrors.username">
          <ElInput v-model="form.username" placeholder="登录账号" maxlength="40" />
        </ElFormItem>

        <ElFormItem label="姓名" prop="displayName" :error="fieldErrors.displayName">
          <ElInput v-model="form.displayName" placeholder="员工姓名" maxlength="40" />
        </ElFormItem>
      </div>

      <div class="form-grid">
        <ElFormItem label="角色" prop="role" :error="fieldErrors.role">
          <ElSelect v-model="form.role" placeholder="请选择角色">
            <ElOption
              v-for="item in roleOptions"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </ElSelect>
        </ElFormItem>

        <ElFormItem label="启用" prop="enabled">
          <ElSwitch v-model="form.enabled" active-text="已启用" inactive-text="已停用" />
        </ElFormItem>
      </div>

      <ElFormItem
        :label="isEdit ? '重置密码（留空表示不修改）' : '初始密码'"
        prop="password"
        :error="fieldErrors.password"
      >
        <ElInput
          v-model="form.password"
          type="password"
          show-password
          autocomplete="new-password"
          :placeholder="isEdit ? '留空则不修改密码' : '请设置初始密码'"
        />
      </ElFormItem>

      <p class="form-hint">停用账号会立即使该员工的所有会话失效。修改密码只影响后续登录。</p>

      <p v-if="errorMessage" class="form-error" role="alert">{{ errorMessage }}</p>
    </ElForm>

    <template #footer>
      <ElButton :disabled="submitting" @click="close">取消</ElButton>
      <ElButton type="primary" :loading="submitting" @click="submit">保存</ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 0 var(--space-4);
}

.form-alert {
  margin-bottom: var(--space-3);
}

.form-hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
  margin-bottom: var(--space-2);
}

.form-error {
  color: var(--color-status-maintenance);
  font-size: var(--font-size-body-sm);
}
</style>
