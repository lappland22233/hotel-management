<script setup lang="ts">
/**
 * 预订表单弹窗。
 * 新建预订会携带幂等键，且同一内容重试复用同一个键；改动表单后换新键。
 * 幂等键生命周期：打开弹窗重建闸门 → 提交成功 `reset()` 并关闭 → 失败保留当前键供原样重试。
 * 这样连续两次「打开 → 填相同内容 → 提交」必然产生两个不同的键，不会被后端当成重放。
 * 编辑只允许修改 `reserved` 状态的预订，字段服务端同样校验。
 */
import { computed, reactive, ref, watch } from 'vue'
import {
  ElAlert,
  ElButton,
  ElDatePicker,
  ElDialog,
  ElForm,
  ElFormItem,
  ElInput,
  ElInputNumber,
  ElMessage,
  ElOption,
  ElSelect,
} from 'element-plus'
import type { FormInstance, FormRules } from 'element-plus'

import MoneyText from '@/shared/MoneyText.vue'
import { describeSubmitFailure } from '@/shared/form-errors'
import { countNights, hotelToday } from '@/shared/hotel-date'
import { formatCurrency } from '@/shared/money'
import { createReservation, updateReservation } from '../api/admin-api'
import { createIdempotencyGate } from '../api/idempotency'
import type { AdminRoomType, Reservation, ReservationInput } from '../api/types'

const props = defineProps<{
  visible: boolean
  /** 编辑目标；`null` 表示新建 */
  reservation: Reservation | null
  /** 可选房型 */
  roomTypes: AdminRoomType[]
}>()

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'saved'): void
}>()

interface FormState {
  roomTypeId: string
  checkinDate: string
  checkoutDate: string
  guestCount: number
  contactName: string
  contactPhone: string
}

const formRef = ref<FormInstance>()
const submitting = ref(false)
const errorMessage = ref<string | null>(null)
const fieldErrors = ref<Record<string, string>>({})

/**
 * 新建预订的幂等键闸门。
 * 打开弹窗时重建（上一单的签名与键一律作废）；提交成功后 `reset()`；
 * 失败（校验/网络/409）保留当前键，用户原样重试复用；改动字段则签名变化自动换新键。
 */
let newReservationGate = createIdempotencyGate()

const isEdit = computed(() => props.reservation !== null)
const title = computed(() => (isEdit.value ? '编辑预订' : '新建预订'))

const selectedRoomType = computed(
  () => props.roomTypes.find((item) => item.id === form.roomTypeId) ?? null,
)
const nights = computed(() => countNights(form.checkinDate, form.checkoutDate))

/** 参考总价（分）与记账币种；展示交给 `MoneyText`，按设置汇率折算并标注估算 */
const estimatedCents = computed(() => {
  const roomType = selectedRoomType.value
  if (!roomType || nights.value <= 0) {
    return null
  }
  return roomType.nightlyRateCents * nights.value
})
const estimatedCurrency = computed(() => selectedRoomType.value?.currency ?? 'CNY')

/** 下拉选项文案只能用字符串，本币金额在此保持原样；折算后的价格在下方 `MoneyText` 展示 */
const roomTypeOptionLabel = (item: AdminRoomType): string =>
  `${item.name}（最多 ${item.capacity} 人，${formatCurrency(item.nightlyRateCents, item.currency)}／晚）`

const createEmpty = (): FormState => ({
  roomTypeId: '',
  checkinDate: hotelToday(),
  checkoutDate: '',
  guestCount: 1,
  contactName: '',
  contactPhone: '',
})

const form = reactive<FormState>(createEmpty())

watch(
  () => props.visible,
  (visible) => {
    if (!visible) {
      return
    }
    // 每次打开都是一次新的业务动作：旧的签名与键必须丢弃，避免第二单被当成重放
    newReservationGate = createIdempotencyGate()
    errorMessage.value = null
    fieldErrors.value = {}
    const source = props.reservation
    if (!source) {
      Object.assign(form, createEmpty())
      return
    }
    Object.assign(form, {
      roomTypeId: source.roomTypeId,
      checkinDate: source.checkinDate,
      checkoutDate: source.checkoutDate,
      guestCount: source.guestCount,
      contactName: source.contactName,
      contactPhone: source.contactPhone,
    })
  },
)

const rules: FormRules = {
  roomTypeId: [{ required: true, message: '请选择房型', trigger: 'change' }],
  checkinDate: [{ required: true, message: '请选择入住日', trigger: 'change' }],
  checkoutDate: [
    { required: true, message: '请选择离店日', trigger: 'change' },
    {
      validator: (_rule, value: string, callback) => {
        if (value && form.checkinDate && countNights(form.checkinDate, value) <= 0) {
          callback(new Error('离店日必须晚于入住日'))
          return
        }
        callback()
      },
      trigger: 'change',
    },
  ],
  guestCount: [
    {
      validator: (_rule, value: number, callback) => {
        if (!Number.isInteger(value) || value < 1) {
          callback(new Error('入住人数需为不小于 1 的整数'))
          return
        }
        const roomType = selectedRoomType.value
        if (roomType && value > roomType.capacity) {
          callback(new Error(`该房型最多入住 ${roomType.capacity} 人`))
          return
        }
        callback()
      },
      trigger: 'change',
    },
  ],
  contactName: [{ required: true, message: '请输入联系人', trigger: 'blur' }],
  contactPhone: [
    { required: true, message: '请输入联系电话', trigger: 'blur' },
    { pattern: /^[\d+\-\s()]{5,20}$/, message: '请输入有效的联系电话', trigger: 'blur' },
  ],
}

function buildPayload(): ReservationInput {
  return {
    roomTypeId: form.roomTypeId,
    checkinDate: form.checkinDate,
    checkoutDate: form.checkoutDate,
    guestCount: Math.trunc(form.guestCount),
    contactName: form.contactName.trim(),
    contactPhone: form.contactPhone.trim(),
  }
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
    const payload = buildPayload()
    if (props.reservation) {
      await updateReservation(props.reservation.id, payload)
      ElMessage.success('预订已更新')
    } else {
      // 同一表单内容重试复用同一幂等键，避免重复占用库存
      const key = newReservationGate(JSON.stringify(payload))
      await createReservation(payload, key)
      // 本次业务已成功，立刻作废该键：下一次提交（哪怕内容完全相同）必须换新键
      newReservationGate.reset()
      ElMessage.success('预订已创建')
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
      <ElAlert
        v-if="isEdit"
        class="form-alert"
        type="info"
        :closable="false"
        show-icon
        title="只有「已预订」状态的记录可以修改"
      />

      <ElFormItem label="房型" prop="roomTypeId" :error="fieldErrors.roomTypeId">
        <ElSelect v-model="form.roomTypeId" placeholder="请选择房型" filterable>
          <ElOption
            v-for="item in props.roomTypes"
            :key="item.id"
            :label="roomTypeOptionLabel(item as AdminRoomType)"
            :value="item.id"
            :disabled="!item.enabled && item.id !== form.roomTypeId"
          />
        </ElSelect>
      </ElFormItem>

      <div class="form-grid">
        <ElFormItem label="入住日" prop="checkinDate" :error="fieldErrors.checkinDate">
          <ElDatePicker
            v-model="form.checkinDate"
            type="date"
            value-format="YYYY-MM-DD"
            format="YYYY-MM-DD"
            placeholder="选择入住日"
          />
        </ElFormItem>

        <ElFormItem label="离店日" prop="checkoutDate" :error="fieldErrors.checkoutDate">
          <ElDatePicker
            v-model="form.checkoutDate"
            type="date"
            value-format="YYYY-MM-DD"
            format="YYYY-MM-DD"
            placeholder="选择离店日"
          />
        </ElFormItem>

        <ElFormItem label="入住人数" prop="guestCount" :error="fieldErrors.guestCount">
          <ElInputNumber v-model="form.guestCount" :min="1" :max="20" :step="1" step-strictly />
        </ElFormItem>
      </div>

      <div class="form-grid">
        <ElFormItem label="联系人" prop="contactName" :error="fieldErrors.contactName">
          <ElInput v-model="form.contactName" placeholder="请输入客人姓名" maxlength="40" />
        </ElFormItem>

        <ElFormItem label="联系电话" prop="contactPhone" :error="fieldErrors.contactPhone">
          <ElInput v-model="form.contactPhone" placeholder="请输入客人电话" maxlength="20" />
        </ElFormItem>
      </div>

      <p v-if="estimatedCents !== null" class="form-hint">
        共 {{ nights }} 晚，参考总价约
        <MoneyText
          :amount-cents="estimatedCents"
          :currency="estimatedCurrency"
        />（实际报价以酒店确认为准）。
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
