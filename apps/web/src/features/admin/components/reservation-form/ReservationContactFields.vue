<script setup lang="ts">
/** 预订联系人字段：新建整页与编辑弹窗共用标签、占位符、长度与误差展示 */
import { ElFormItem, ElInput } from 'element-plus'

const props = withDefaults(
  defineProps<{
    contactName: string
    contactPhone: string
    nameError?: string
    phoneError?: string
    disabled?: boolean
  }>(),
  { nameError: undefined, phoneError: undefined, disabled: false },
)

const emit = defineEmits<{
  'update:contactName': [value: string]
  'update:contactPhone': [value: string]
}>()

function toText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}
</script>

<template>
  <div class="ui-form-grid reservation-contact-fields">
    <ElFormItem label="联系人" prop="contactName" :error="props.nameError">
      <ElInput
        :model-value="props.contactName"
        placeholder="请输入联系人姓名"
        maxlength="40"
        :disabled="props.disabled"
        @update:model-value="emit('update:contactName', toText($event))"
      />
    </ElFormItem>

    <ElFormItem label="联系电话" prop="contactPhone" :error="props.phoneError">
      <ElInput
        :model-value="props.contactPhone"
        placeholder="请输入联系人电话"
        maxlength="20"
        :disabled="props.disabled"
        @update:model-value="emit('update:contactPhone', toText($event))"
      />
    </ElFormItem>
  </div>
</template>
