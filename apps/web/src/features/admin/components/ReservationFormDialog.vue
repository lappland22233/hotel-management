<script setup lang="ts">
/**
 * 预订表单弹窗。
 * 新建预订会携带幂等键，且同一内容重试复用同一个键；改动表单后换新键。
 * 幂等键生命周期：打开弹窗重建闸门 → 提交成功 `reset()` 并关闭 → 失败保留当前键供原样重试。
 * 这样连续两次「打开 → 填相同内容 → 提交」必然产生两个不同的键，不会被后端当成重放。
 * 编辑只允许修改 `reserved` 状态的预订，字段服务端同样校验。
 */
// 组合式 API：computed 派生房型/晚数/参考价，reactive 保存表单，ref 保存实例与请求状态，watch 在打开时初始化
import { computed, reactive, ref, watch } from 'vue'
// Element Plus 按需组件：提示、表单与消息提示
import { ElAlert, ElForm, ElMessage } from 'element-plus'
import FormDialog from '@/shared/FormDialog.vue'
// 表单实例类型，用于提交前统一校验
import type { FormInstance } from 'element-plus'
// 共享预订字段：新建整页与编辑弹窗共用同一份字段模板
import ReservationRoomTypeField from './reservation-form/ReservationRoomTypeField.vue'
import ReservationDateFields from './reservation-form/ReservationDateFields.vue'
import ReservationContactFields from './reservation-form/ReservationContactFields.vue'
import {
  createEmptyReservationForm,
  resetReservationForm,
  useReservationForm,
} from './reservation-form/useReservationForm'
import type { ReservationFormState } from './reservation-form/useReservationForm'

// 金额展示组件：按展示币种与汇率折算并标注估算
import MoneyText from '@/shared/MoneyText.vue'
// 统一的提交失败描述工具，把后端错误整理成可展示文案与字段错误
import { describeSubmitFailure } from '@/shared/form-errors'
// 预订接口：新建与更新预订
import { createReservation, updateReservation } from '../api/admin-api'
// 幂等闸门：新建预订时按表单内容生成幂等键，防止重复占用库存
import { createIdempotencyGate } from '../api/idempotency'
// 数据类型：后台房型与预订
import type { AdminRoomType, Reservation } from '../api/types'

// 组件入参：visible 控制显隐，reservation 为编辑目标（null 新建），roomTypes 为可选房型
const props = defineProps<{
  visible: boolean
  /** 编辑目标；`null` 表示新建 */
  reservation: Reservation | null
  /** 可选房型 */
  roomTypes: AdminRoomType[]
}>()

// 组件事件：close 请求关闭弹窗，saved 通知保存成功需刷新预订列表
const emit = defineEmits<{
  (event: 'close'): void
  (event: 'saved'): void
}>()

// 表单组件实例，用于提交前统一校验
const formRef = ref<FormInstance>()
// 保存请求进行中标记，用于按钮 loading 并防止重复提交
const submitting = ref(false)
// 整体保存失败提示文案
const errorMessage = ref<string | null>(null)
// 服务端返回的字段级错误，按字段名映射回填到对应表单项
const fieldErrors = ref<Record<string, string>>({})

/**
 * 新建预订的幂等键闸门。
 * 打开弹窗时重建（上一单的签名与键一律作废）；提交成功后 `reset()`；
 * 失败（校验/网络/409）保留当前键，用户原样重试复用；改动字段则签名变化自动换新键。
 */
// 用 let 保存闸门实例：每次打开弹窗都需要整体替换成新的闸门
let newReservationGate = createIdempotencyGate()

// 响应式表单对象：新建默认入住日为门店当地今天，人数默认 1，其余留空
const form = reactive<ReservationFormState>(
  createEmptyReservationForm({ defaultCheckinToday: true }),
)

// 是否为编辑模式：传入预订即编辑，null 即新建
const isEdit = computed(() => props.reservation !== null)
// 弹窗标题：编辑与新建使用不同文案
const title = computed(() => (isEdit.value ? '编辑预订' : '新建预订'))

// 共享表单逻辑：房型选择、晚数、参考价、人数上限、校验规则与提交载荷
const { nights, estimatedCents, estimatedCurrency, maxGuests, buildPayload, createRules } =
  useReservationForm(form, () => props.roomTypes)
// 弹窗使用两个独立日期选择器，校验规则按 separate 模式生成
const rules = createRules('separate')

// 弹窗打开时重建幂等闸门、清空错误并按传入预订回填（新建回落到默认表单）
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
    resetReservationForm(form, props.reservation, { defaultCheckinToday: true })
  },
)

// 关闭弹窗：保存过程中禁止关闭，避免请求结果丢失
function close(): void {
  // 保存进行中忽略关闭动作
  if (submitting.value) {
    return
  }
  // 通知父组件关闭
  emit('close')
}

/**
 * 保存预订。
 * @returns Promise，保存流程结束即 resolve
 * 副作用：校验表单、按编辑/新建调用不同接口、成功提示并通知父组件刷新，失败回填字段与整单错误；
 * 新建成功后立即 reset 幂等闸门，保证下一单不会复用旧键。
 */
async function submit(): Promise<void> {
  // 正在保存时忽略重复点击
  if (submitting.value) {
    return
  }
  // 触发全表单校验，校验异常视为不通过
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) {
    return
  }

  // 进入提交态并清空旧错误
  submitting.value = true
  errorMessage.value = null
  fieldErrors.value = {}
  try {
    // 组装规范化后的提交载荷
    const payload = buildPayload()
    // 编辑模式走更新接口，新建模式走创建接口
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
    // 通知父组件刷新预订列表
    emit('saved')
  } catch (error) {
    // 失败时回填服务端字段错误与整体文案，保留当前幂等键供原样重试
    const failure = describeSubmitFailure(error)
    fieldErrors.value = failure.fieldErrors
    errorMessage.value = failure.message
  } finally {
    // 复位提交态
    submitting.value = false
  }
}
</script>

<template>
  <FormDialog
    :model-value="props.visible"
    :title="title"
    size="md"
    :loading="submitting"
    @update:model-value="(value: boolean) => !value && close()"
    @submit="submit"
  >
    <!-- 预订表单：绑定表单对象与校验规则，标签置顶，回车提交时阻止默认刷新 -->
    <ElForm
      class="ui-form"
      ref="formRef"
      :model="form"
      :rules="rules"
      label-position="top"
      @submit.prevent="submit"
    >
      <!-- 编辑模式提示：只有「已预订」状态可改，已入住/已取消的记录需走其他流程 -->
      <ElAlert
        v-if="isEdit"
        type="info"
        :closable="false"
        show-icon
        title="只有「已预订」状态的记录可以修改"
      />

      <!-- 房型选择：共享字段，停用房型在当前已选中时保留可选 -->
      <ReservationRoomTypeField
        v-model="form.roomTypeId"
        :room-types="props.roomTypes"
        :error="fieldErrors.roomTypeId"
        :disabled="submitting"
      />

      <!-- 日期与人数：共享字段，弹窗使用两个独立日期选择器 -->
      <ReservationDateFields
        mode="separate"
        v-model:checkinDate="form.checkinDate"
        v-model:checkoutDate="form.checkoutDate"
        v-model:guestCount="form.guestCount"
        :max-guests="maxGuests"
        :checkin-error="fieldErrors.checkinDate"
        :checkout-error="fieldErrors.checkoutDate"
        :guest-error="fieldErrors.guestCount"
        :disabled="submitting"
      />

      <!-- 联系人：共享字段 -->
      <ReservationContactFields
        v-model:contactName="form.contactName"
        v-model:contactPhone="form.contactPhone"
        :name-error="fieldErrors.contactName"
        :phone-error="fieldErrors.contactPhone"
        :disabled="submitting"
      />

      <!-- 参考总价：选好房型与有效日期区间后展示，MoneyText 负责按展示币种折算并标注估算 -->
      <p v-if="estimatedCents !== null" class="ui-form-hint">
        共 {{ nights }} 晚，参考总价约
        <!-- 用 MoneyText 展示按当前展示币种折算后的参考总价，并明确标注为估算 -->
        <MoneyText
          :amount-cents="estimatedCents"
          :currency="estimatedCurrency"
        />（实际报价以酒店确认为准）。
      </p>

      <!-- 整体保存失败提示，role=alert 供读屏软件即时播报 -->
      <p v-if="errorMessage" class="ui-form-error" role="alert">{{ errorMessage }}</p>
    </ElForm>

    <!-- 底部操作区：取消与保存 -->
  </FormDialog>
</template>
