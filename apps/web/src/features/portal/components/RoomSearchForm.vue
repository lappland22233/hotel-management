<script setup lang="ts">
// 引入 Vue 能力：computed 计算房晚数、reactive 管理查询表单、ref 保存表单实例、watch 同步外部初始值
import { computed, reactive, ref, watch } from 'vue'
// 引入 Element Plus 组件：按钮、日期选择、表单、表单域、数字输入
import { ElButton, ElDatePicker, ElForm, ElFormItem, ElInputNumber } from 'element-plus'
// 引入表单与日期选择器类型：FormInstance 用于校验，DatePickerProps 约束禁用日期函数签名，FormRules 约束规则结构
import type { DatePickerProps, FormInstance, FormRules } from 'element-plus'

// 引入酒店时区相关工具：countNights 计算房晚数，hotelToday 取酒店当地「今天」避免跨时区错日
import { countNights, hotelToday } from '@/shared/hotel-date'

// 引入本地日期工具：addDays 顺延日期，formatLocalDate 把 Date 转成 YYYY-MM-DD 便于比较
import { addDays, formatLocalDate } from '../date'
// 引入日期与筛选条件类型：LocalDate 为 YYYY-MM-DD 字符串，RoomTypeFilters 是查询条件契约
import type { LocalDate, RoomTypeFilters } from '../api/types'

/**
 * 房型查询表单：按入住日、离店日和人数筛选。
 * 离店日必须晚于入住日。
 */
// 导出查询结果类型：三个筛选字段都必填，保证提交出去的查询条件完整
export type RoomSearchValues = Required<RoomTypeFilters>

// 组件 props：初始查询值、是否查询中、服务端字段错误
const props = defineProps<{
  /** 初始查询值 */
  initialValues: RoomSearchValues
  /** 是否正在查询，用于禁用提交并展示进度 */
  submitting: boolean
  fieldErrors?: Record<string, string>
}>()

// 组件事件：search 携带完整查询条件，由父页面负责请求与路由同步
const emit = defineEmits<{
  search: [values: RoomSearchValues]
}>()

// 表单实例：提交前统一校验（离店日必须晚于入住日）
const formRef = ref<FormInstance>()

// 表单本地状态：以 props 初始值初始化，用户修改只影响本地，提交时才通过事件外传
const form = reactive<RoomSearchValues>({
  checkinDate: props.initialValues.checkinDate,
  checkoutDate: props.initialValues.checkoutDate,
  guestCount: props.initialValues.guestCount,
})

// 监听外部初始值变化：用户在地址栏改查询串或点了别的筛选时，把新值同步回表单
watch(
  () => props.initialValues,
  (next) => {
    // 同步入住日
    form.checkinDate = next.checkinDate
    // 同步离店日
    form.checkoutDate = next.checkoutDate
    // 同步入住人数
    form.guestCount = next.guestCount
    // 路由同步过来的值代表一次有效查询，旧日期的校验错误不再适用
    formRef.value?.clearValidate()
  },
  { deep: true },
)

// 房晚数：由入住日与离店日实时推导，用于展示「共 N 晚」并参与总价估算
const nights = computed(() => countNights(form.checkinDate, form.checkoutDate))

// 日期禁用规则：早于酒店当地今天的日期不可选，防止用户选择过去的入住日
const disabledDate: DatePickerProps['disabledDate'] = (date: Date) =>
  formatLocalDate(date) < hotelToday()

// 校验规则：三个字段必填，离店日额外校验必须晚于入住日（跨日数为正）
const rules: FormRules<RoomSearchValues> = {
  checkinDate: [{ required: true, message: '请选择入住日', trigger: 'change' }],
  checkoutDate: [
    { required: true, message: '请选择离店日', trigger: 'change' },
    {
      // 自定义校验：用 countNights 判断先后关系，避免只比较字符串时忽略同一天的情况
      validator: (_rule, value: LocalDate, callback) => {
        if (value && form.checkinDate && countNights(form.checkinDate, value) <= 0) {
          // 离店日等于或早于入住日：提示必须晚于入住日
          callback(new Error('离店日必须晚于入住日'))
          return
        }
        // 校验通过：必须调用 callback 结束校验
        callback()
      },
      trigger: 'change',
    },
  ],
  guestCount: [{ required: true, message: '请填写入住人数', trigger: 'change' }],
}

// 入住日变更处理：传入新入住日（可能为 null，表示被清空）
function handleCheckInChange(value: LocalDate | null): void {
  // 清空选择时不做自动调整，交给校验规则提示
  if (!value) {
    return
  }
  // 入住日变更后若离店日不再有效，自动顺延一晚
  if (countNights(value, form.checkoutDate) <= 0) {
    form.checkoutDate = addDays(value, 1)
  }
}

// 提交查询：先校验，通过后把三个筛选值抛给父页面
async function handleSubmit(): Promise<void> {
  // 校验失败会 reject，catch 成 false（错误由字段下方渲染）
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) {
    return
  }
  // 只外传纯数据，父页面据此请求房型并同步到地址栏
  emit('search', {
    checkinDate: form.checkinDate,
    checkoutDate: form.checkoutDate,
    guestCount: form.guestCount,
  })
}

// 重置筛选：回到「今天入住、明天离店、2 人」这一默认查询并立即触发查询
function handleReset(): void {
  // 起点取酒店当地今天，避免用户所在时区不同导致选到过去的日期
  const start = hotelToday()
  // 入住日设为今天
  form.checkinDate = start
  // 离店日设为明天，保证是有效的一晚
  form.checkoutDate = addDays(start, 1)
  // 入住人数回到最常见的双人
  form.guestCount = 2
  // 清掉重置前的校验错误，避免旧提示残留
  formRef.value?.clearValidate()
  // 重置即视为一次新的查询，直接把默认条件抛给父页面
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
    <!-- 字段区：移动端单列堆叠，桌面端由媒体查询改为三列并排 -->
    <div class="room-search__fields">
      <!-- 入住日字段：服务端字段错误会显示在控件下方 -->
      <ElFormItem label="入住日" prop="checkinDate" :error="fieldErrors?.checkinDate">
        <ElDatePicker
          v-model="form.checkinDate"
          type="date"
          value-format="YYYY-MM-DD"
          placeholder="选择入住日"
          :disabled-date="disabledDate"
          :clearable="false"
          class="room-search__control"
          @change="handleCheckInChange"
        />
      </ElFormItem>

      <!-- 离店日字段：同样禁用过去日期，并受「晚于入住日」规则约束 -->
      <ElFormItem label="离店日" prop="checkoutDate" :error="fieldErrors?.checkoutDate">
        <ElDatePicker
          v-model="form.checkoutDate"
          type="date"
          value-format="YYYY-MM-DD"
          placeholder="选择离店日"
          :disabled-date="disabledDate"
          :clearable="false"
          class="room-search__control"
        />
      </ElFormItem>

      <!-- 入住人数字段：最少 1 人、整数步进，避免出现 0 人或小数 -->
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

    <!-- 操作区：左侧展示房晚数提示，右侧放重置与查询按钮 -->
    <div class="room-search__actions">
      <!-- 房晚数提示：有效时显示「共 N 晚」，无效时提示日期先后关系，帮助用户自查 -->
      <p class="room-search__nights">
        <template v-if="nights > 0">
          共 <strong>{{ nights }}</strong> 晚
        </template>
        <template v-else>离店日必须晚于入住日</template>
      </p>
      <!-- 按钮组：重置为次要操作、查询为主操作 -->
      <div class="room-search__buttons">
        <!-- 重置按钮：查询中禁用，避免与进行中的请求冲突 -->
        <ElButton :disabled="submitting" @click="handleReset">重置</ElButton>
        <!-- 查询按钮：submit 类型让回车也能触发，loading 由 submitting 驱动 -->
        <ElButton type="primary" native-type="submit" :loading="submitting">查询房型</ElButton>
      </div>
    </div>
  </ElForm>
</template>

<style scoped>
/* 表单外壳：白底卡片 + 暖色描边与轻投影，作为查询区的主容器 */
.room-search {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-5) var(--space-4);
  background-color: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-card-large);
  box-shadow: var(--shadow-sm);
}

/* 字段区：移动端单列纵向排列，字段之间用间距令牌统一留白 */
.room-search__fields {
  display: grid;
  gap: var(--space-3);
}

/* 日期与数字控件统一撑满列宽，保证三列布局时宽度一致 */
.room-search__control {
  width: 100%;
}

/* 表单项：清掉 Element 默认下边距，改由父级 gap 统一控制间距 */
.room-search :deep(.el-form-item) {
  margin-bottom: 0;
}

/* 表单标签：小字号 + 大写字距，形成复古票券式的字段标签 */
.room-search :deep(.el-form-item__label) {
  height: auto;
  margin-bottom: var(--space-2);
  font-size: var(--font-size-caption);
  font-weight: 600;
  color: var(--color-text-secondary);
  letter-spacing: 0.1em;
}

/* 输入类控件外壳：44px 高度 + 暖米色内描边，替换 Element 默认冷灰描边 */
.room-search :deep(.el-input__wrapper),
.room-search :deep(.el-select__wrapper) {
  min-height: 44px;
  padding: 0 var(--space-3);
  background-color: var(--color-surface);
  border-radius: var(--radius-control);
  box-shadow: 0 0 0 1px var(--color-border) inset;
  transition:
    box-shadow 0.15s ease,
    background-color 0.15s ease;
}

/* 悬停态：描边转为黄铜金，提示控件可交互 */
.room-search :deep(.el-input__wrapper:hover),
.room-search :deep(.el-select__wrapper:hover) {
  box-shadow: 0 0 0 1px var(--color-accent) inset;
}

/* 聚焦态：墨绿描边 + 3px 柔光外环，与门户主色呼应且满足可见焦点要求 */
.room-search :deep(.el-input__wrapper.is-focus),
.room-search :deep(.el-select__wrapper.is-focused) {
  box-shadow:
    0 0 0 1px var(--color-brand) inset,
    0 0 0 3px color-mix(in srgb, var(--color-brand) 12%, transparent);
}

/* 数字输入撑满列宽，避免在栅格中比日期框窄一截 */
.room-search :deep(.el-input-number) {
  width: 100%;
}

/* 步进按钮绝对定位在两侧，保留足够内边距避免遮住数值 */
.room-search :deep(.el-input-number .el-input__wrapper) {
  padding-right: 44px;
  padding-left: 44px;
}

/* 数字居中显示，符合「人数」这类短数值的阅读习惯 */
.room-search :deep(.el-input-number .el-input__inner) {
  text-align: center;
}

/* 按钮基础样式：42px 高度 + 胶囊圆角 + 字间距，统一重置与查询两个按钮 */
.room-search :deep(.el-button) {
  min-height: 42px;
  padding: 0 22px;
  font-weight: 600;
  letter-spacing: 0.04em;
  border-radius: var(--radius-pill);
}

/* 次要按钮（重置）：透明底 + 强描边，视觉上弱于主按钮 */
.room-search :deep(.el-button:not(.el-button--primary)) {
  color: var(--color-text-secondary);
  background-color: transparent;
  border-color: var(--color-border-strong);
}

/* 次要按钮悬停：转为米色底 + 墨绿字与描边，给出明确反馈 */
.room-search :deep(.el-button:not(.el-button--primary):hover) {
  color: var(--color-brand);
  background-color: var(--color-surface-subtle);
  border-color: var(--color-brand);
}

/* 操作区：移动端纵向排列，上方用虚线分隔字段区，形成票根式分割 */
.room-search__actions {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding-top: var(--space-3);
  border-top: 1px dashed var(--color-border);
}

/* 房晚数提示：小字弱化，只在用户需要核对时提供信息 */
.room-search__nights {
  font-size: var(--font-size-meta);
  color: var(--color-text-muted);
}

/* 房晚数数字：衬线加大字号强调，让「共 N 晚」一眼可见 */
.room-search__nights strong {
  font-family: var(--font-family-display);
  font-size: var(--font-size-title-sm);
  color: var(--color-text);
}

/* 按钮组：右对齐排列，符合「主要操作在右下」的阅读习惯 */
.room-search__buttons {
  display: flex;
  gap: var(--space-2);
  justify-content: flex-end;
}

/* 桌面端（≥768px）：内边距加大，字段改为三列并排，操作区横向两端对齐 */
@media (min-width: 768px) {
  /* 卡片内边距放大，桌面端更舒展 */
  .room-search {
    padding: var(--space-6);
  }

  /* 入住日 / 离店日 / 人数三列等宽并排，减少纵向高度 */
  .room-search__fields {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--space-4);
  }

  /* 操作区改为横向：房晚数在左、按钮组在右 */
  .room-search__actions {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
  }
}
</style>
