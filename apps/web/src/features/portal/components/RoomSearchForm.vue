<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElButton, ElDatePicker, ElForm, ElFormItem, ElInputNumber } from 'element-plus'
import type { DatePickerProps, FormInstance, FormRules } from 'element-plus'

import { countNights, hotelToday } from '@/shared/hotel-date'

import { addDays, formatLocalDate } from '../date'
import type { LocalDate, RoomTypeFilters } from '../api/types'

/**
 * 房型查询表单：按入住日、离店日和人数筛选。
 * 离店日必须晚于入住日。
 */
export type RoomSearchValues = Required<RoomTypeFilters>

const props = defineProps<{
  /** 初始查询值 */
  initialValues: RoomSearchValues
  /** 是否正在查询，用于禁用提交并展示进度 */
  submitting: boolean
  fieldErrors?: Record<string, string>
}>()

const emit = defineEmits<{
  search: [values: RoomSearchValues]
}>()

const formRef = ref<FormInstance>()

const form = reactive<RoomSearchValues>({
  checkinDate: props.initialValues.checkinDate,
  checkoutDate: props.initialValues.checkoutDate,
  guestCount: props.initialValues.guestCount,
})

watch(
  () => props.initialValues,
  (next) => {
    form.checkinDate = next.checkinDate
    form.checkoutDate = next.checkoutDate
    form.guestCount = next.guestCount
    // 路由同步过来的值代表一次有效查询，旧日期的校验错误不再适用
    formRef.value?.clearValidate()
  },
  { deep: true },
)

const nights = computed(() => countNights(form.checkinDate, form.checkoutDate))

const disabledDate: DatePickerProps['disabledDate'] = (date: Date) =>
  formatLocalDate(date) < hotelToday()

const rules: FormRules<RoomSearchValues> = {
  checkinDate: [{ required: true, message: '请选择入住日', trigger: 'change' }],
  checkoutDate: [
    { required: true, message: '请选择离店日', trigger: 'change' },
    {
      validator: (_rule, value: LocalDate, callback) => {
        if (value && form.checkinDate && countNights(form.checkinDate, value) <= 0) {
          callback(new Error('离店日必须晚于入住日'))
          return
        }
        callback()
      },
      trigger: 'change',
    },
  ],
  guestCount: [{ required: true, message: '请填写入住人数', trigger: 'change' }],
}

function handleCheckInChange(value: LocalDate | null): void {
  if (!value) {
    return
  }
  // 入住日变更后若离店日不再有效，自动顺延一晚
  if (countNights(value, form.checkoutDate) <= 0) {
    form.checkoutDate = addDays(value, 1)
  }
}

async function handleSubmit(): Promise<void> {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) {
    return
  }
  emit('search', {
    checkinDate: form.checkinDate,
    checkoutDate: form.checkoutDate,
    guestCount: form.guestCount,
  })
}

function handleReset(): void {
  const start = hotelToday()
  form.checkinDate = start
  form.checkoutDate = addDays(start, 1)
  form.guestCount = 2
  formRef.value?.clearValidate()
  emit('search', {
    checkinDate: form.checkinDate,
    checkoutDate: form.checkoutDate,
    guestCount: form.guestCount,
  })
}
</script>

<template>
  <ElForm
    ref="formRef"
    class="room-search"
    :model="form"
    :rules="rules"
    label-position="top"
    @submit.prevent="handleSubmit"
  >
    <div class="room-search__fields">
      <ElFormItem label="入住日" prop="checkinDate" :error="fieldErrors?.checkinDate">
        <ElDatePicker
          v-model="form.checkinDate"
          type="date"
          value-format="YYYY-MM-DD"
          placeholder="选择入住日"
          :disabled-date="disabledDate"
          :clearable="false"
          popper-class="portal-date-popper"
          class="room-search__control"
          @change="handleCheckInChange"
        />
      </ElFormItem>

      <ElFormItem label="离店日" prop="checkoutDate" :error="fieldErrors?.checkoutDate">
        <ElDatePicker
          v-model="form.checkoutDate"
          type="date"
          value-format="YYYY-MM-DD"
          placeholder="选择离店日"
          :disabled-date="disabledDate"
          :clearable="false"
          popper-class="portal-date-popper"
          class="room-search__control"
        />
      </ElFormItem>

      <ElFormItem label="入住人数" prop="guestCount" :error="fieldErrors?.guestCount">
        <ElInputNumber
          v-model="form.guestCount"
          :min="1"
          :step="1"
          step-strictly
          class="room-search__control"
        />
      </ElFormItem>
    </div>

    <div class="room-search__actions">
      <p class="room-search__nights">
        <template v-if="nights > 0">
          共 <strong>{{ nights }}</strong> 晚
        </template>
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
  padding: var(--space-5) var(--space-4);
  background-color: var(--portal-surface);
  border: 1px solid var(--portal-line);
  border-radius: var(--portal-radius);
  box-shadow: 0 10px 30px rgb(36 25 30 / 6%);
}

.room-search__fields {
  display: grid;
  gap: var(--space-3);
}

.room-search__control {
  width: 100%;
}

.room-search :deep(.el-form-item) {
  margin-bottom: 0;
}

.room-search :deep(.el-form-item__label) {
  height: auto;
  margin-bottom: var(--space-2);
  font-size: 12px;
  font-weight: 600;
  color: var(--portal-ink-soft);
  letter-spacing: 0.1em;
}

.room-search :deep(.el-input__wrapper),
.room-search :deep(.el-select__wrapper) {
  min-height: 44px;
  padding: 0 var(--space-3);
  background-color: #ffffff;
  border-radius: var(--portal-radius-sm);
  box-shadow: 0 0 0 1px #d9c9b2 inset;
  transition:
    box-shadow 0.15s ease,
    background-color 0.15s ease;
}

.room-search :deep(.el-input__wrapper:hover),
.room-search :deep(.el-select__wrapper:hover) {
  box-shadow: 0 0 0 1px #b8873f inset;
}

.room-search :deep(.el-input__wrapper.is-focus),
.room-search :deep(.el-select__wrapper.is-focused) {
  box-shadow:
    0 0 0 1px var(--portal-green) inset,
    0 0 0 3px rgb(47 74 60 / 12%);
}

.room-search :deep(.el-input-number) {
  width: 100%;
}

/* 步进按钮绝对定位在两侧，保留足够内边距避免遮住数值 */
.room-search :deep(.el-input-number .el-input__wrapper) {
  padding-right: 44px;
  padding-left: 44px;
}

.room-search :deep(.el-input-number .el-input__inner) {
  text-align: center;
}

.room-search :deep(.el-button) {
  min-height: 42px;
  padding: 0 22px;
  font-weight: 600;
  letter-spacing: 0.04em;
  border-radius: 999px;
}

.room-search :deep(.el-button:not(.el-button--primary)) {
  color: var(--portal-ink-soft);
  background-color: transparent;
  border-color: var(--portal-line-strong);
}

.room-search :deep(.el-button:not(.el-button--primary):hover) {
  color: var(--portal-green);
  background-color: #f3efe4;
  border-color: var(--portal-green);
}

.room-search__actions {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding-top: var(--space-3);
  border-top: 1px dashed var(--portal-line);
}

.room-search__nights {
  font-size: 13px;
  color: var(--portal-muted);
}

.room-search__nights strong {
  font-family: var(--portal-serif);
  font-size: 18px;
  color: var(--portal-ink);
}

.room-search__buttons {
  display: flex;
  gap: var(--space-2);
  justify-content: flex-end;
}

@media (min-width: 768px) {
  .room-search {
    padding: var(--space-6);
  }

  .room-search__fields {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--space-4);
  }

  .room-search__actions {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
  }
}
</style>
