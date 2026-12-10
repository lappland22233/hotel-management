<script setup lang="ts">
/**
 * 汇率编辑弹窗（`/admin/hotels` 下半部分）。
 *
 * `ratePerCny` 的语义是「1 CNY 可兑换的目标币种数量」，必须是正数且最多 6 位小数；
 * 写入走 `PUT /admin/exchange-rates/:currency`（幂等，等同新增或覆盖）。
 * 金额本身不做任何改写——汇率只影响展示折算。
 */
import { computed, reactive, ref, watch } from 'vue'
import {
  ElButton,
  ElDialog,
  ElForm,
  ElFormItem,
  ElInput,
  ElInputNumber,
  ElMessage,
} from 'element-plus'
import type { FormInstance, FormRules } from 'element-plus'

import { describeSubmitFailure } from '@/shared/form-errors'
import { updateExchangeRate } from '../api/admin-api'
import type { ExchangeRate } from '../api/types'

const props = defineProps<{
  visible: boolean
  /** 编辑目标；`null` 表示新增币种 */
  rate: ExchangeRate | null
}>()

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'saved'): void
}>()

interface FormState {
  currency: string
  ratePerCny: number
}

const formRef = ref<FormInstance>()
const submitting = ref(false)
const errorMessage = ref<string | null>(null)
const fieldErrors = ref<Record<string, string>>({})

const isEdit = computed(() => props.rate !== null)
const title = computed(() => (isEdit.value ? `编辑汇率 ${props.rate?.currency}` : '新增汇率'))

const createEmpty = (): FormState => ({ currency: '', ratePerCny: 0.1 })

const form = reactive<FormState>(createEmpty())

watch(
  () => props.visible,
  (visible) => {
    if (!visible) {
      return
    }
    errorMessage.value = null
    fieldErrors.value = {}
    Object.assign(
      form,
      props.rate
        ? { currency: props.rate.currency, ratePerCny: props.rate.ratePerCny }
        : createEmpty(),
    )
  },
)

/** 小数位数：`ratePerCny` 最多 6 位，超过则前端先拦下 */
function decimalPlaces(value: number): number {
  const text = String(value)
  const dot = text.indexOf('.')
  return dot === -1 ? 0 : text.length - dot - 1
}

const rules: FormRules = {
  currency: [
    { required: true, message: '请输入币种', trigger: 'blur' },
    { pattern: /^[A-Z]{3}$/, message: '币种为三字母大写代码，例如 USD', trigger: 'blur' },
  ],
  ratePerCny: [
    {
      required: true,
      type: 'number',
      trigger: 'change',
      validator: (_rule, value: number, callback) => {
        if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
          callback(new Error('汇率需为正数'))
          return
        }
        if (decimalPlaces(value) > 6) {
          callback(new Error('汇率最多 6 位小数'))
          return
        }
        callback()
      },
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
    await updateExchangeRate(form.currency.trim().toUpperCase(), form.ratePerCny)
    ElMessage.success('汇率已保存')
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
    width="480px"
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
      <ElFormItem label="币种（ISO 4217）" prop="currency" :error="fieldErrors.currency">
        <ElInput
          v-model="form.currency"
          :disabled="isEdit"
          placeholder="USD"
          maxlength="3"
          @input="form.currency = String(form.currency).toUpperCase()"
        />
      </ElFormItem>

      <ElFormItem
        label="1 CNY 可兑换的目标币数量"
        prop="ratePerCny"
        :error="fieldErrors.ratePerCny"
      >
        <ElInputNumber
          v-model="form.ratePerCny"
          :min="0.000001"
          :step="0.01"
          :precision="6"
          controls-position="right"
          class="rate-input"
        />
      </ElFormItem>

      <p class="form-hint">
        汇率只用于展示折算与报表估算，不改写已记录的金额；1 CNY ≈
        {{ form.ratePerCny }} {{ form.currency || '目标币' }}。缺少汇率的币种不会被按 1:1 估算。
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
.rate-input {
  width: 100%;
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
