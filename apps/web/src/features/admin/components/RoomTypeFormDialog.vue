<script setup lang="ts">
/**
 * 房型表单弹窗。
 * 新建与编辑共用：传入 `roomType` 为编辑，`null` 为新建。
 * 金额按「元」输入，提交前换算为整数分；提交失败保留输入并回填字段错误。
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
  ElSwitch,
} from 'element-plus'
import type { FormInstance, FormRules } from 'element-plus'

import MoneyText from '@/shared/MoneyText.vue'
import { describeSubmitFailure } from '@/shared/form-errors'
import { centsToYuan, yuanToCents } from '@/shared/money'
import { createRoomType, updateRoomType } from '../api/admin-api'
import type { AdminRoomType, RoomTypeInput } from '../api/types'

const props = defineProps<{
  /** 可见性由父组件控制 */
  visible: boolean
  /** 编辑目标；`null` 表示新建 */
  roomType: AdminRoomType | null
}>()

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'saved'): void
}>()

interface FormState {
  name: string
  description: string
  bedType: string
  capacity: number
  nightlyRateYuan: number
  currency: string
  enabled: boolean
  amenities: string
  imageUrls: string
}

const formRef = ref<FormInstance>()
const submitting = ref(false)
const errorMessage = ref<string | null>(null)
const fieldErrors = ref<Record<string, string>>({})

const isEdit = computed(() => props.roomType !== null)
const title = computed(() => (isEdit.value ? '编辑房型' : '新建房型'))

const createEmpty = (): FormState => ({
  name: '',
  description: '',
  bedType: '',
  capacity: 1,
  nightlyRateYuan: 0,
  currency: 'CNY',
  enabled: true,
  amenities: '',
  imageUrls: '',
})

const form = reactive<FormState>(createEmpty())

/** 每次打开时按传入记录重置表单 */
function syncFromProps(): void {
  const source = props.roomType
  errorMessage.value = null
  fieldErrors.value = {}
  if (!source) {
    Object.assign(form, createEmpty())
    return
  }
  Object.assign(form, {
    name: source.name,
    description: source.description,
    bedType: source.bedType,
    capacity: source.capacity,
    nightlyRateYuan: centsToYuan(source.nightlyRateCents),
    currency: source.currency,
    enabled: source.enabled,
    amenities: source.amenities.join('\n'),
    imageUrls: source.imageUrls.join('\n'),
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
  name: [{ required: true, message: '请输入房型名称', trigger: 'blur' }],
  bedType: [{ required: true, message: '请输入床型', trigger: 'blur' }],
  capacity: [
    {
      required: true,
      type: 'number',
      min: 1,
      message: '入住人数需为不小于 1 的整数',
      trigger: 'change',
    },
  ],
  nightlyRateYuan: [
    {
      required: true,
      type: 'number',
      min: 0,
      message: '参考价需为非负数',
      trigger: 'change',
    },
  ],
  currency: [
    { required: true, message: '请输入币种', trigger: 'blur' },
    { pattern: /^[A-Z]{3}$/, message: '币种为三字母大写代码，例如 CNY', trigger: 'blur' },
  ],
}

/** 按行拆分多行文本，忽略空行 */
function splitLines(value: string): string[] {
  return value
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

function buildPayload(): RoomTypeInput {
  return {
    name: form.name.trim(),
    bedType: form.bedType.trim(),
    capacity: Math.trunc(form.capacity),
    nightlyRateCents: yuanToCents(form.nightlyRateYuan),
    currency: form.currency.trim().toUpperCase(),
    enabled: form.enabled,
    description: form.description.trim(),
    amenities: splitLines(form.amenities),
    imageUrls: splitLines(form.imageUrls),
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
    if (props.roomType) {
      await updateRoomType(props.roomType.id, payload)
      ElMessage.success('房型已更新')
    } else {
      await createRoomType(payload)
      ElMessage.success('房型已创建')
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

/** 预览金额换算结果，避免用户误填分值；币种按用户当前输入实时折算 */
const previewCents = computed(() => yuanToCents(form.nightlyRateYuan || 0))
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
      <ElFormItem label="房型名称" prop="name" :error="fieldErrors.name">
        <ElInput v-model="form.name" placeholder="例如：高级大床房" maxlength="60" />
      </ElFormItem>

      <ElFormItem label="床型" prop="bedType" :error="fieldErrors.bedType">
        <ElInput v-model="form.bedType" placeholder="例如：1 张大床" maxlength="60" />
      </ElFormItem>

      <div class="form-grid">
        <ElFormItem label="入住人数上限" prop="capacity" :error="fieldErrors.capacity">
          <ElInputNumber v-model="form.capacity" :min="1" :max="20" :step="1" step-strictly />
        </ElFormItem>

        <ElFormItem
          label="每晚参考价（元）"
          prop="nightlyRateYuan"
          :error="fieldErrors.nightlyRateCents"
        >
          <ElInputNumber
            v-model="form.nightlyRateYuan"
            :min="0"
            :step="10"
            :precision="2"
            controls-position="right"
          />
        </ElFormItem>

        <ElFormItem label="币种" prop="currency" :error="fieldErrors.currency">
          <ElInput v-model="form.currency" placeholder="CNY" maxlength="3" />
        </ElFormItem>

        <ElFormItem label="启用" prop="enabled">
          <ElSwitch v-model="form.enabled" active-text="已启用" inactive-text="已停用" />
        </ElFormItem>
      </div>

      <ElFormItem label="房型描述" prop="description" :error="fieldErrors.description">
        <ElInput
          v-model="form.description"
          type="textarea"
          :rows="2"
          maxlength="200"
          placeholder="可选，展示给住客的简介"
        />
      </ElFormItem>

      <ElFormItem label="设施（每行一项）" prop="amenities" :error="fieldErrors.amenities">
        <ElInput v-model="form.amenities" type="textarea" :rows="2" placeholder="免费无线网络" />
      </ElFormItem>

      <ElFormItem label="图片地址（每行一项）" prop="imageUrls" :error="fieldErrors.imageUrls">
        <ElInput
          v-model="form.imageUrls"
          type="textarea"
          :rows="2"
          placeholder="/images/room.jpg"
        />
      </ElFormItem>

      <p class="form-hint">
        保存后金额为
        <MoneyText
          :amount-cents="previewCents"
          :currency="form.currency"
        />／每晚（后端以整数分存储）。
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
