<script setup lang="ts">
/**
 * 门店表单弹窗（`/admin/hotels`）。
 * 新建走 `POST /admin/hotels`，编辑走 `PATCH /admin/hotels/:id`。
 * 门店本币只能填三字母大写代码；时区填 IANA 名称，保存后用于房态看板的「今天」判定。
 */
import { computed, reactive, ref, watch } from 'vue'
import { ElButton, ElDialog, ElForm, ElFormItem, ElInput, ElMessage, ElSwitch } from 'element-plus'
import type { FormInstance, FormRules } from 'element-plus'

import { describeSubmitFailure } from '@/shared/form-errors'
import { createHotel, updateHotel } from '../api/admin-api'
import type { Hotel, HotelInput } from '../api/types'

const props = defineProps<{
  /** 可见性由父组件控制 */
  visible: boolean
  /** 编辑目标；`null` 表示新建 */
  hotel: Hotel | null
}>()

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'saved'): void
}>()

interface FormState {
  name: string
  address: string
  timeZone: string
  currency: string
  enabled: boolean
}

const formRef = ref<FormInstance>()
const submitting = ref(false)
const errorMessage = ref<string | null>(null)
const fieldErrors = ref<Record<string, string>>({})

const isEdit = computed(() => props.hotel !== null)
const title = computed(() => (isEdit.value ? '编辑门店' : '新建门店'))

const createEmpty = (): FormState => ({
  name: '',
  address: '',
  timeZone: 'Asia/Shanghai',
  currency: 'CNY',
  enabled: true,
})

const form = reactive<FormState>(createEmpty())

/** 每次打开时按传入记录重置表单 */
function syncFromProps(): void {
  errorMessage.value = null
  fieldErrors.value = {}
  const source = props.hotel
  if (!source) {
    Object.assign(form, createEmpty())
    return
  }
  Object.assign(form, {
    name: source.name,
    address: source.address,
    timeZone: source.timeZone,
    currency: source.currency,
    enabled: source.enabled,
  })
}

watch(
  () => props.visible,
  (visible) => {
    if (visible) {
      syncFromProps()
    }
  },
)

const rules: FormRules = {
  name: [{ required: true, message: '请输入门店名称', trigger: 'blur' }],
  address: [{ required: true, message: '请输入门店地址', trigger: 'blur' }],
  timeZone: [
    { required: true, message: '请输入时区', trigger: 'blur' },
    { pattern: /^[A-Za-z]+\/[A-Za-z_+-]+$/, message: '时区形如 Asia/Shanghai', trigger: 'blur' },
  ],
  currency: [
    { required: true, message: '请输入本币代码', trigger: 'blur' },
    { pattern: /^[A-Z]{3}$/, message: '本币为三字母大写代码，例如 CNY', trigger: 'blur' },
  ],
}

function buildPayload(): HotelInput {
  return {
    name: form.name.trim(),
    address: form.address.trim(),
    timeZone: form.timeZone.trim(),
    currency: form.currency.trim().toUpperCase(),
    enabled: form.enabled,
  }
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
    const payload = buildPayload()
    if (props.hotel) {
      await updateHotel(props.hotel.id, payload)
      ElMessage.success('门店已更新')
    } else {
      await createHotel(payload)
      ElMessage.success('门店已创建')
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
    :title="title"
    width="560px"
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
      <ElFormItem label="门店名称" prop="name" :error="fieldErrors.name">
        <ElInput v-model="form.name" placeholder="例如：静安店" maxlength="60" />
      </ElFormItem>

      <ElFormItem label="地址" prop="address" :error="fieldErrors.address">
        <ElInput
          v-model="form.address"
          placeholder="例如：上海市静安区南京西路 1 号"
          maxlength="120"
        />
      </ElFormItem>

      <div class="form-grid">
        <ElFormItem label="时区" prop="timeZone" :error="fieldErrors.timeZone">
          <ElInput v-model="form.timeZone" placeholder="Asia/Shanghai" maxlength="64" />
        </ElFormItem>

        <ElFormItem label="本币（ISO 4217）" prop="currency" :error="fieldErrors.currency">
          <ElInput v-model="form.currency" placeholder="CNY" maxlength="3" />
        </ElFormItem>

        <ElFormItem label="启用" prop="enabled">
          <ElSwitch v-model="form.enabled" active-text="已启用" inactive-text="已停用" />
        </ElFormItem>
      </div>

      <p class="form-hint">
        门店本币决定该店房型与预订金额的记账币种；改本币不会重算历史金额。停用最后一家门店会被服务端拒绝。
      </p>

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
