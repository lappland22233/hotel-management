<script setup lang="ts">
/**
 * 预订日期与人数字段：支持整页的入住区间选择器与弹窗的两个独立日期选择器。
 * 仅负责字段模板与受控事件，校验规则与表单模型由 useReservationForm 统一维护。
 */
import { computed } from 'vue'
import { ElDatePicker, ElFormItem, ElInputNumber } from 'element-plus'
import type { ReservationDateMode } from './useReservationForm'

const props = withDefaults(
  defineProps<{
    mode: ReservationDateMode
    checkinDate: string
    checkoutDate: string
    guestCount: number
    maxGuests: number
    checkinError?: string
    checkoutError?: string
    guestError?: string
    disabled?: boolean
  }>(),
  {
    checkinError: undefined,
    checkoutError: undefined,
    guestError: undefined,
    disabled: false,
  },
)

const emit = defineEmits<{
  'update:checkinDate': [value: string]
  'update:checkoutDate': [value: string]
  'update:guestCount': [value: number]
}>()

const rangeValue = computed<[string, string] | null>(() =>
  props.checkinDate && props.checkoutDate ? [props.checkinDate, props.checkoutDate] : null,
)

const rangeError = computed(() => props.checkinError ?? props.checkoutError)

function toDateText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function onRangeChange(value: unknown): void {
  const list = Array.isArray(value) ? value : []
  emit('update:checkinDate', toDateText(list[0]))
  emit('update:checkoutDate', toDateText(list[1]))
}

function onCheckinChange(value: unknown): void {
  emit('update:checkinDate', toDateText(value))
}

function onCheckoutChange(value: unknown): void {
  emit('update:checkoutDate', toDateText(value))
}

function onGuestChange(value: number | undefined): void {
  emit('update:guestCount', value ?? 1)
}
</script>

<template>
  <div class="ui-form-grid reservation-date-fields">
    <template v-if="props.mode === 'range'">
      <ElFormItem label="入住区间" prop="checkinDate" :error="rangeError">
        <ElDatePicker
          :model-value="rangeValue"
          type="daterange"
          value-format="YYYY-MM-DD"
          format="YYYY-MM-DD"
          range-separator="至"
          start-placeholder="入住日"
          end-placeholder="离店日"
          :disabled="props.disabled"
          @update:model-value="onRangeChange"
        />
      </ElFormItem>
    </template>
    <template v-else>
      <ElFormItem label="入住日" prop="checkinDate" :error="props.checkinError">
        <ElDatePicker
          :model-value="props.checkinDate"
          type="date"
          value-format="YYYY-MM-DD"
          format="YYYY-MM-DD"
          placeholder="选择入住日"
          :disabled="props.disabled"
          @update:model-value="onCheckinChange"
        />
      </ElFormItem>
      <ElFormItem label="离店日" prop="checkoutDate" :error="props.checkoutError">
        <ElDatePicker
          :model-value="props.checkoutDate"
          type="date"
          value-format="YYYY-MM-DD"
          format="YYYY-MM-DD"
          placeholder="选择离店日"
          :disabled="props.disabled"
          @update:model-value="onCheckoutChange"
        />
      </ElFormItem>
    </template>

    <ElFormItem label="入住人数" prop="guestCount" :error="props.guestError">
      <ElInputNumber
        :model-value="props.guestCount"
        :min="1"
        :max="props.maxGuests"
        :step="1"
        step-strictly
        :disabled="props.disabled"
        @update:model-value="onGuestChange"
      />
    </ElFormItem>
  </div>
</template>

<style scoped>
.reservation-date-fields :deep(.el-date-editor),
.reservation-date-fields :deep(.el-input-number) {
  width: 100%;
  min-width: 0;
}
</style>
