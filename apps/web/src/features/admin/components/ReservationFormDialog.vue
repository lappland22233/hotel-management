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
// Element Plus 按需组件：提示、按钮、日期选择、弹窗、表单及其字段、输入框、数字输入框、消息提示、下拉与选项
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
// 表单实例与校验规则类型，用于提交前统一校验
import type { FormInstance, FormRules } from 'element-plus'

// 金额展示组件：按展示币种与汇率折算并标注估算
import MoneyText from '@/shared/MoneyText.vue'
// 统一的提交失败描述工具，把后端错误整理成可展示文案与字段错误
import { describeSubmitFailure } from '@/shared/form-errors'
// 日期工具：计算入住晚数、取门店当地的「今天」
import { countNights, hotelToday } from '@/shared/hotel-date'
// 金额格式化，仅用于下拉选项文案
import { formatCurrency } from '@/shared/money'
// 预订接口：新建与更新预订
import { createReservation, updateReservation } from '../api/admin-api'
// 幂等闸门：新建预订时按表单内容生成幂等键，防止重复占用库存
import { createIdempotencyGate } from '../api/idempotency'
// 数据类型：后台房型、预订、预订提交载荷
import type { AdminRoomType, Reservation, ReservationInput } from '../api/types'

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

// 预订表单字段：房型、入住/离店日期、人数与联系人信息
interface FormState {
  roomTypeId: string
  checkinDate: string
  checkoutDate: string
  guestCount: number
  contactName: string
  contactPhone: string
}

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

// 是否为编辑模式：传入预订即编辑，null 即新建
const isEdit = computed(() => props.reservation !== null)
// 弹窗标题：编辑与新建使用不同文案
const title = computed(() => (isEdit.value ? '编辑预订' : '新建预订'))

// 当前选中的房型对象，用于人数上限、参考价与币种计算
const selectedRoomType = computed(
  () => props.roomTypes.find((item) => item.id === form.roomTypeId) ?? null,
)
// 入住晚数：由入住日与离店日相减，非法区间返回 0 或负数
const nights = computed(() => countNights(form.checkinDate, form.checkoutDate))

/** 参考总价（分）与记账币种；展示交给 `MoneyText`，按设置汇率折算并标注估算 */
// 参考总价（分）：房型每晚价格 × 晚数；未选房型或晚数无效时为 null，界面不展示
const estimatedCents = computed(() => {
  // 取出当前房型
  const roomType = selectedRoomType.value
  // 缺少房型或晚数不合法时无法估价
  if (!roomType || nights.value <= 0) {
    return null
  }
  // 用「分」为单位计算，避免浮点误差
  return roomType.nightlyRateCents * nights.value
})
// 参考价币种：取房型记账币种，缺省回退 CNY
const estimatedCurrency = computed(() => selectedRoomType.value?.currency ?? 'CNY')

/** 下拉选项文案只能用字符串，本币金额在此保持原样；折算后的价格在下方 `MoneyText` 展示 */
/**
 * 生成房型下拉选项文案。
 * @param item 房型记录
 * @returns 「房型名（最多 N 人，价格／晚）」的字符串
 * 说明：下拉 label 只能是字符串，因此这里不折算汇率，折算展示交给下方 MoneyText。
 */
const roomTypeOptionLabel = (item: AdminRoomType): string =>
  `${item.name}（最多 ${item.capacity} 人，${formatCurrency(item.nightlyRateCents, item.currency)}／晚）`

// 生成新建预订的默认表单：入住日取门店当地今天，人数默认 1，其余留空
const createEmpty = (): FormState => ({
  roomTypeId: '',
  checkinDate: hotelToday(),
  checkoutDate: '',
  guestCount: 1,
  contactName: '',
  contactPhone: '',
})

// 响应式表单对象，模板直接绑定
const form = reactive<FormState>(createEmpty())

// 弹窗打开时重建幂等闸门、清空错误并按传入预订回填
watch(
  // 监听 visible 变化
  () => props.visible,
  // 仅在打开时初始化
  (visible) => {
    if (!visible) {
      return
    }
    // 每次打开都是一次新的业务动作：旧的签名与键必须丢弃，避免第二单被当成重放
    newReservationGate = createIdempotencyGate()
    // 清空上一次的错误状态
    errorMessage.value = null
    fieldErrors.value = {}
    // 读取编辑目标
    const source = props.reservation
    // 新建模式：恢复默认表单
    if (!source) {
      Object.assign(form, createEmpty())
      return
    }
    // 编辑模式：逐字段回填现有预订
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

// 表单校验规则：房型/日期/人数/联系人必填，离店晚于入住、人数不超过房型容量
const rules: FormRules = {
  // 房型必选：库存与价格都依赖房型
  roomTypeId: [{ required: true, message: '请选择房型', trigger: 'change' }],
  // 入住日必填
  checkinDate: [{ required: true, message: '请选择入住日', trigger: 'change' }],
  checkoutDate: [
    // 离店日必填
    { required: true, message: '请选择离店日', trigger: 'change' },
    {
      // 自定义校验：离店日必须晚于入住日，至少住一晚
      validator: (_rule, value: string, callback) => {
        // 两个日期都存在但晚数不大于 0 时判为非法区间
        if (value && form.checkinDate && countNights(form.checkinDate, value) <= 0) {
          callback(new Error('离店日必须晚于入住日'))
          return
        }
        // 校验通过
        callback()
      },
      trigger: 'change',
    },
  ],
  guestCount: [
    {
      // 自定义校验：人数必须是正整数，且不超过所选房型容量
      validator: (_rule, value: number, callback) => {
        // 非整数或小于 1 直接拒绝
        if (!Number.isInteger(value) || value < 1) {
          callback(new Error('入住人数需为不小于 1 的整数'))
          return
        }
        // 已选房型时再校验容量上限
        const roomType = selectedRoomType.value
        if (roomType && value > roomType.capacity) {
          callback(new Error(`该房型最多入住 ${roomType.capacity} 人`))
          return
        }
        // 校验通过
        callback()
      },
      trigger: 'change',
    },
  ],
  // 联系人必填，用于入住登记与联系
  contactName: [{ required: true, message: '请输入联系人', trigger: 'blur' }],
  contactPhone: [
    // 联系电话必填
    { required: true, message: '请输入联系电话', trigger: 'blur' },
    // 电话只允许数字、加号、横线、空格与括号，长度 5-20
    { pattern: /^[\d+\-\s()]{5,20}$/, message: '请输入有效的联系电话', trigger: 'blur' },
  ],
}

/**
 * 组装提交给后端的预订载荷。
 * @returns 规范化后的预订字段
 * 说明：人数向下取整、文本去空格，避免前端控件产生小数或多余空白。
 */
function buildPayload(): ReservationInput {
  return {
    // 房型 id 原样提交
    roomTypeId: form.roomTypeId,
    // 入住日（YYYY-MM-DD）
    checkinDate: form.checkinDate,
    // 离店日（YYYY-MM-DD）
    checkoutDate: form.checkoutDate,
    // 人数取整，防止数字输入框遗留小数
    guestCount: Math.trunc(form.guestCount),
    // 联系人去空格
    contactName: form.contactName.trim(),
    // 联系电话去空格
    contactPhone: form.contactPhone.trim(),
  }
}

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
  <ElDialog
    :model-value="props.visible"
    :title="title"
    width="560px"
    :close-on-click-modal="false"
    @update:model-value="(value: boolean) => !value && close()"
  >
    <!-- 预订表单：绑定表单对象与校验规则，标签置顶，回车提交时阻止默认刷新 -->
    <ElForm
      ref="formRef"
      :model="form"
      :rules="rules"
      label-position="top"
      @submit.prevent="submit"
    >
      <!-- 编辑模式提示：只有「已预订」状态可改，已入住/已取消的记录需走其他流程 -->
      <ElAlert
        v-if="isEdit"
        class="form-alert"
        type="info"
        :closable="false"
        show-icon
        title="只有「已预订」状态的记录可以修改"
      />

      <!-- 房型选择：必选，选项展示容量与每晚价格；已停用房型仅在当前已选中时保留可选 -->
      <ElFormItem label="房型" prop="roomTypeId" :error="fieldErrors.roomTypeId">
        <!-- 房型下拉：支持搜索，选项文案由 roomTypeOptionLabel 统一生成 -->
        <ElSelect v-model="form.roomTypeId" placeholder="请选择房型" filterable>
          <!-- 遍历可选房型：停用房型禁用，但当前预订已选中的房型仍允许保留 -->
          <ElOption
            v-for="item in props.roomTypes"
            :key="item.id"
            :label="roomTypeOptionLabel(item as AdminRoomType)"
            :value="item.id"
            :disabled="!item.enabled && item.id !== form.roomTypeId"
          />
        </ElSelect>
      </ElFormItem>

      <!-- 日期与人数网格：入住日、离店日与入住人数并排 -->
      <div class="form-grid">
        <!-- 入住日：日期选择器，值格式固定为 YYYY-MM-DD -->
        <ElFormItem label="入住日" prop="checkinDate" :error="fieldErrors.checkinDate">
          <!-- 入住日期选择器，默认值为门店当地今天 -->
          <ElDatePicker
            v-model="form.checkinDate"
            type="date"
            value-format="YYYY-MM-DD"
            format="YYYY-MM-DD"
            placeholder="选择入住日"
          />
        </ElFormItem>

        <!-- 离店日：必须晚于入住日，校验规则在 rules 中实现 -->
        <ElFormItem label="离店日" prop="checkoutDate" :error="fieldErrors.checkoutDate">
          <!-- 离店日期选择器，与入住日使用相同的日期格式 -->
          <ElDatePicker
            v-model="form.checkoutDate"
            type="date"
            value-format="YYYY-MM-DD"
            format="YYYY-MM-DD"
            placeholder="选择离店日"
          />
        </ElFormItem>

        <!-- 入住人数：最小 1、最大 20，只允许整数步进，房型容量另由校验器限制 -->
        <ElFormItem label="入住人数" prop="guestCount" :error="fieldErrors.guestCount">
          <!-- 人数数字输入框：step-strictly 保证不会出现小数 -->
          <ElInputNumber v-model="form.guestCount" :min="1" :max="20" :step="1" step-strictly />
        </ElFormItem>
      </div>

      <!-- 联系人网格：姓名与电话并排，均用于入住登记 -->
      <div class="form-grid">
        <!-- 联系人姓名：必填，最多 40 字 -->
        <ElFormItem label="联系人" prop="contactName" :error="fieldErrors.contactName">
          <!-- 联系人输入框 -->
          <ElInput v-model="form.contactName" placeholder="请输入客人姓名" maxlength="40" />
        </ElFormItem>

        <!-- 联系电话：必填并按规则校验格式，最多 20 字 -->
        <ElFormItem label="联系电话" prop="contactPhone" :error="fieldErrors.contactPhone">
          <!-- 电话输入框 -->
          <ElInput v-model="form.contactPhone" placeholder="请输入客人电话" maxlength="20" />
        </ElFormItem>
      </div>

      <!-- 参考总价：选好房型与有效日期区间后展示，MoneyText 负责按展示币种折算并标注估算 -->
      <p v-if="estimatedCents !== null" class="form-hint">
        共 {{ nights }} 晚，参考总价约
        <!-- 用 MoneyText 展示按当前展示币种折算后的参考总价，并明确标注为估算 -->
        <MoneyText
          :amount-cents="estimatedCents"
          :currency="estimatedCurrency"
        />（实际报价以酒店确认为准）。
      </p>

      <!-- 整体保存失败提示，role=alert 供读屏软件即时播报 -->
      <p v-if="errorMessage" class="form-error" role="alert">{{ errorMessage }}</p>
    </ElForm>

    <!-- 底部操作区：取消与保存 -->
    <template #footer>
      <!-- 取消按钮：保存中禁用 -->
      <ElButton :disabled="submitting" @click="close">取消</ElButton>
      <!-- 保存按钮：提交时显示 loading，防止重复创建或更新 -->
      <ElButton type="primary" :loading="submitting" @click="submit">保存</ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
/* 双列表单网格：每列最小 160px，自适应换行，横向间距由 gap 控制 */
.form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 0 var(--space-4);
}

/* 编辑模式提示条：与下方表单字段保持间距 */
.form-alert {
  margin-bottom: var(--space-3);
}

/* 参考价说明：弱化文本色与小号字，底部留出少量间距 */
.form-hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
  margin-bottom: var(--space-2);
}

/* 错误文案：使用警示红突出保存失败 */
.form-error {
  color: var(--color-status-maintenance);
  font-size: var(--font-size-body-sm);
}
</style>
