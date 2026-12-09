<script setup lang="ts">
/**
 * 房间表单弹窗。
 * 新建与编辑共用；房型下拉取自 `roomTypes`，仅经理与运维可提交。
 */
import { computed, reactive, ref, watch } from 'vue'
import {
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

import { describeSubmitFailure } from '@/shared/form-errors'
import { createRoom, updateRoom } from '../api/admin-api'
import type { AdminRoomType, Room, RoomInput } from '../api/types'

const props = defineProps<{
  visible: boolean
  /** 编辑目标；`null` 表示新建 */
  room: Room | null
  /** 可选房型列表 */
  roomTypes: AdminRoomType[]
}>()

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'saved'): void
}>()

interface FormState {
  roomNumber: string
  roomTypeId: string
  floor: string
  enabled: boolean
  maintenance: boolean
}

const formRef = ref<FormInstance>()
const submitting = ref(false)
const errorMessage = ref<string | null>(null)
const fieldErrors = ref<Record<string, string>>({})

const isEdit = computed(() => props.room !== null)
const title = computed(() => (isEdit.value ? '编辑房间' : '新建房间'))

const createEmpty = (): FormState => ({
  roomNumber: '',
  roomTypeId: '',
  floor: '',
  enabled: true,
  maintenance: false,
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
    const source = props.room
    if (!source) {
      Object.assign(form, createEmpty())
      return
    }
    Object.assign(form, {
      roomNumber: source.roomNumber,
      roomTypeId: source.roomTypeId,
      floor: source.floor,
      enabled: source.enabled,
      maintenance: source.maintenance,
    })
  },
)

const rules: FormRules = {
  roomNumber: [{ required: true, message: '请输入房号', trigger: 'blur' }],
  roomTypeId: [{ required: true, message: '请选择房型', trigger: 'change' }],
  floor: [{ required: true, message: '请输入楼层，例如 1 或 B1', trigger: 'blur' }],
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

  const payload: RoomInput = {
    roomNumber: form.roomNumber.trim(),
    roomTypeId: form.roomTypeId,
    floor: form.floor.trim(),
    enabled: form.enabled,
    maintenance: form.maintenance,
  }

  submitting.value = true
  errorMessage.value = null
  fieldErrors.value = {}
  try {
    if (props.room) {
      await updateRoom(props.room.id, payload)
      ElMessage.success('房间已更新')
    } else {
      await createRoom(payload)
      ElMessage.success('房间已创建')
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
      <ElFormItem label="房号" prop="roomNumber" :error="fieldErrors.roomNumber">
        <ElInput v-model="form.roomNumber" placeholder="例如：0801" maxlength="20" />
      </ElFormItem>

      <ElFormItem label="房型" prop="roomTypeId" :error="fieldErrors.roomTypeId">
        <ElSelect v-model="form.roomTypeId" placeholder="请选择房型" filterable>
          <ElOption
            v-for="item in props.roomTypes"
            :key="item.id"
            :label="`${item.name}${item.enabled ? '' : '（已停用）'}`"
            :value="item.id"
          />
        </ElSelect>
      </ElFormItem>

      <ElFormItem label="楼层" prop="floor" :error="fieldErrors.floor">
        <ElInput v-model="form.floor" placeholder="例如：8 或 B1" maxlength="10" />
      </ElFormItem>

      <ElFormItem label="启用" prop="enabled">
        <ElSwitch v-model="form.enabled" active-text="已启用" inactive-text="已停用" />
      </ElFormItem>

      <ElFormItem label="维修中" prop="maintenance" :error="fieldErrors.maintenance">
        <ElSwitch v-model="form.maintenance" active-text="维修中" inactive-text="正常" />
      </ElFormItem>

      <p class="form-hint">维修中的房间不能办理入住；停用会保留历史记录。</p>

      <p v-if="errorMessage" class="form-error" role="alert">{{ errorMessage }}</p>
    </ElForm>

    <template #footer>
      <ElButton :disabled="submitting" @click="close">取消</ElButton>
      <ElButton type="primary" :loading="submitting" @click="submit">保存</ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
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
