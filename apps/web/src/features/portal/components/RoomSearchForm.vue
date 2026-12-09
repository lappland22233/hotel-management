<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElButton, ElDatePicker, ElForm, ElFormItem, ElInputNumber } from 'element-plus'
import type { DatePickerProps, FormInstance, FormRules } from 'element-plus'

import { addDays, countNights, today } from '../api/date-price'
import type { LocalDate } from '../api/types'

/**
 * 房型查询表单：按入住日、离店日和人数筛选。
 * 离店日必须晚于入住日。
 */
export interface RoomSearchValues {
  checkInDate: LocalDate
  checkOutDate: LocalDate
  guests: number
}

const props = defineProps<{
  /** 初始查询值 */
  initialValues: RoomSearchValues
  /** 是否正在查询，用于禁用提交并展示进度 */
  submitting: boolean
}>()

const emit = defineEmits<{
  search: [values: RoomSearchValues]
}>()

const formRef = ref<FormInstance>()

const form = reactive<RoomSearchValues>({
  checkInDate: props.initialValues.checkInDate,
  checkOutDate: props.initialValues.checkOutDate,
  guests: props.initialValues.guests,
})

watch(
  () => props.initialValues,
  (next) => {
    form.checkInDate = next.checkInDate
    form.checkOutDate = next.checkOutDate
    form.guests = next.guests
  },
  { deep: true },
)

const nights = computed(() => countNights(form.checkInDate, form.checkOutDate))

const disabledDate: DatePickerProps['disabledDate'] = (date: Date) => {
  // 入住日不可早于今天
  const startOfToday = new Date()
  startOfToday.setHours(0, 0, 0, 0)
  return date.getTime() < startOfToday.getTime()
}

const rules: FormRules<RoomSearchValues> = {
  checkInDate: [{ required: true, message: '请选择入住日', trigger: 'change' }],
  checkOutDate: [
    { required: true, message: '请选择离店日', trigger: 'change' },
    {
      validator: (_rule, value: LocalDate, callback) => {
        if (value && form.checkInDate && countNights(form.checkInDate, value) <= 0) {
          callback(new Error('离店日必须晚于入住日'))
          return
        }
        callback()
      },
      trigger: 'change',
    },
  ],
  guests: [{ required: true, message: '请填写入住人数', trigger: 'change' }],
}

function handleCheckInChange(value: LocalDate | null): void {
  if (!value) {
    return
  }
  // 入住日变更后若离店日不再有效，自动顺延一晚
  if (countNights(value, form.checkOutDate) <= 0) {
    form.checkOutDate = addDays(value, 1)
  }
}

async function handleSubmit(): Promise<void> {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) {
    return
  }
  emit('search', {
    checkInDate: form.checkInDate,
    checkOutDate: form.checkOutDate,
    guests: form.guests,
  })
}

function handleReset(): void {
  const start = today()
  form.checkInDate = start
  form.checkOutDate = addDays(start, 1)
  form.guests = 2
  emit('search', {
    checkInDate: form.checkInDate,
    checkOutDate: form.checkOutDate,
    guests: form.guests,
  })
}
</script>

<template>
  <ElForm
    ref="formRef"
    class="room-search surface-card"
    :model="form"
    :rules="rules"
    label-position="top"
    @submit.prevent="handleSubmit"
  >
    <div class="room-search__fields">
      <ElFormItem label="入住日" prop="checkInDate">
        <ElDatePicker
          v-model="form.checkInDate"
          type="date"
          value-format="YYYY-MM-DD"
          placeholder="选择入住日"
          :disabled-date="disabledDate"
          :clearable="false"
          class="room-search__control"
          @change="handleCheckInChange"
        />
      </ElFormItem>

      <ElFormItem label="离店日" prop="checkOutDate">
        <ElDatePicker
          v-model="form.checkOutDate"
          type="date"
          value-format="YYYY-MM-DD"
          placeholder="选择离店日"
          :disabled-date="disabledDate"
          :clearable="false"
          class="room-search__control"
        />
      </ElFormItem>

      <ElFormItem label="入住人数" prop="guests">
        <ElInputNumber
          v-model="form.guests"
          :min="1"
          :max="10"
          :step="1"
          class="room-search__control"
        />
      </ElFormItem>
    </div>

    <div class="room-search__actions">
      <p class="room-search__nights">
        <template v-if="nights > 0">共 {{ nights }} 晚</template>
        <template v-else>离店日必须晚于入住日</template>
      </p>
      <div class="room-search__buttons">
        <ElButton :disabled="submitting" @click="handleReset">重置</ElButton>
        <ElButton type="primary" native-type="submit" :loading="submitting">查询房型</ElButton>
      </div>
    </div>
  </ElForm>
</template>

<style scoped>
.room-search {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-4);
}

.room-search__fields {
  display: grid;
  gap: var(--space-3);
}

.room-search__control {
  width: 100%;
}

.room-search__actions {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.room-search__nights {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
}

.room-search__buttons {
  display: flex;
  gap: var(--space-2);
  justify-content: flex-end;
}

@media (min-width: 768px) {
  .room-search__fields {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .room-search__actions {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
  }
}
</style>
