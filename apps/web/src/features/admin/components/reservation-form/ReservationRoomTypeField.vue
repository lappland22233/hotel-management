<script setup lang="ts">
/**
 * 预订房型字段：整页新建与编辑弹窗共用。
 * 默认选项文案由 useReservationForm 的 formatter 提供，页面可传入带可售提示的变体。
 */
import { ElFormItem, ElOption, ElSelect } from 'element-plus'
import type { AdminRoomType } from '../../api/types'
import { formatReservationRoomTypeOption } from './useReservationForm'

const props = defineProps<{
  modelValue: string
  roomTypes: AdminRoomType[]
  error?: string
  disabled?: boolean
  optionLabel?: (item: AdminRoomType) => string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

function labelFor(item: AdminRoomType): string {
  return props.optionLabel ? props.optionLabel(item) : formatReservationRoomTypeOption(item)
}

function onChange(value: unknown): void {
  emit('update:modelValue', typeof value === 'string' ? value : '')
}
</script>

<template>
  <ElFormItem label="房型" prop="roomTypeId" :error="props.error">
    <ElSelect
      :model-value="props.modelValue"
      placeholder="请选择房型"
      filterable
      :disabled="props.disabled"
      @update:model-value="onChange"
    >
      <ElOption
        v-for="item in props.roomTypes"
        :key="item.id"
        :label="labelFor(item)"
        :value="item.id"
        :disabled="!item.enabled && item.id !== props.modelValue"
      />
    </ElSelect>
  </ElFormItem>
</template>
