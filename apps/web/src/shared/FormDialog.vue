<script setup lang="ts">
/** 标准表单弹窗：统一 v-model、宽度档位、底部按钮和响应式上限 */
import { computed } from 'vue'
import { ElButton, ElDialog } from 'element-plus'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    title: string
    description?: string
    size?: 'sm' | 'md' | 'lg'
    loading?: boolean
    submitLabel?: string
    cancelLabel?: string
    submitDisabled?: boolean
    closeOnClickModal?: boolean
    destroyOnClose?: boolean
  }>(),
  {
    description: '',
    size: 'md',
    loading: false,
    submitLabel: '保存',
    cancelLabel: '取消',
    submitDisabled: false,
    closeOnClickModal: false,
    destroyOnClose: true,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  submit: []
  cancel: []
}>()

const width = computed(() => {
  const token = {
    sm: 'var(--dialog-width-sm)',
    md: 'var(--dialog-width-md)',
    lg: 'var(--dialog-width-lg)',
  }[props.size]
  return `min(${token}, calc(100vw - var(--space-8)))`
})

function cancel(): void {
  if (props.loading) return
  emit('update:modelValue', false)
  emit('cancel')
}

function onModelValue(value: boolean): void {
  if (!value && props.loading) return
  emit('update:modelValue', value)
}
</script>

<template>
  <ElDialog
    :model-value="modelValue"
    :title="title"
    :width="width"
    :close-on-click-modal="closeOnClickModal"
    :close-on-press-escape="!loading"
    :show-close="!loading"
    :destroy-on-close="destroyOnClose"
    class="ui-dialog"
    @update:model-value="onModelValue"
  >
    <p v-if="description" class="ui-dialog__description">{{ description }}</p>
    <slot />
    <template #footer>
      <div class="ui-dialog__footer">
        <ElButton :disabled="loading" @click="cancel">{{ cancelLabel }}</ElButton>
        <ElButton
          type="primary"
          :loading="loading"
          :disabled="loading || submitDisabled"
          @click="emit('submit')"
        >
          {{ submitLabel }}
        </ElButton>
      </div>
    </template>
  </ElDialog>
</template>

<style scoped>
.ui-dialog__description {
  margin-bottom: var(--space-4);
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
  line-height: var(--line-height-base);
}

.ui-dialog__footer {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--space-2);
}
</style>
