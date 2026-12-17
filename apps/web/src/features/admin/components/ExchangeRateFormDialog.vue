<script setup lang="ts">
/**
 * 汇率编辑弹窗（`/admin/hotels` 下半部分）。
 *
 * `ratePerCny` 的语义是「1 CNY 可兑换的目标币种数量」，必须是正数且最多 6 位小数；
 * 写入走 `PUT /admin/exchange-rates/:currency`（幂等，等同新增或覆盖）。
 * 金额本身不做任何改写——汇率只影响展示折算。
 */
// 组合式 API：computed 派生标题与编辑态，reactive 保存表单，ref 保存实例与请求状态，watch 在打开时回填
import { computed, reactive, ref, watch } from 'vue'
// Element Plus 按需组件：按钮、弹窗、表单及其字段、输入框、数字输入框、消息提示
import {
  ElButton,
  ElDialog,
  ElForm,
  ElFormItem,
  ElInput,
  ElInputNumber,
  ElMessage,
} from 'element-plus'
// 表单实例与校验规则类型，用于手动触发校验
import type { FormInstance, FormRules } from 'element-plus'

// 统一的提交失败描述工具，把后端错误整理成可展示文案与字段错误
import { describeSubmitFailure } from '@/shared/form-errors'
// 汇率写入接口（PUT 语义，新增或覆盖同一币种的汇率）
import { updateExchangeRate } from '../api/admin-api'
// 汇率的领域类型
import type { ExchangeRate } from '../api/types'

// 组件入参：visible 控制显隐，rate 为编辑目标（null 表示新增币种）
const props = defineProps<{
  visible: boolean
  /** 编辑目标；`null` 表示新增币种 */
  rate: ExchangeRate | null
}>()

// 组件事件：close 请求关闭弹窗，saved 通知保存成功需刷新汇率列表
const emit = defineEmits<{
  (event: 'close'): void
  (event: 'saved'): void
}>()

// 表单字段结构：币种代码与「1 CNY 兑换数量」
interface FormState {
  currency: string
  ratePerCny: number
}

// 表单组件实例，用于提交前统一校验
const formRef = ref<FormInstance>()
// 保存请求进行中标记，用于按钮 loading 并防止重复提交
const submitting = ref(false)
// 整体保存失败提示文案
const errorMessage = ref<string | null>(null)
// 服务端返回的字段级错误，按字段名映射，回填到对应表单项
const fieldErrors = ref<Record<string, string>>({})

// 是否为编辑模式：传入记录即编辑，null 即新增
const isEdit = computed(() => props.rate !== null)
// 弹窗标题：编辑时带币种代码，新增时为固定文案
const title = computed(() => (isEdit.value ? `编辑汇率 ${props.rate?.currency}` : '新增汇率'))

// 生成空白表单：新增时默认汇率 0.1，仅作为输入起点，不附带业务含义
const createEmpty = (): FormState => ({ currency: '', ratePerCny: 0.1 })

// 响应式表单对象，模板直接绑定
const form = reactive<FormState>(createEmpty())

// 弹窗打开时清空错误并按传入记录回填表单
watch(
  // 监听 visible 变化
  () => props.visible,
  // 仅在打开时初始化
  (visible) => {
    if (!visible) {
      return
    }
    // 清空上一次的整单错误与字段错误
    errorMessage.value = null
    fieldErrors.value = {}
    // 编辑模式回填币种与汇率，新增模式重置为空白表单
    Object.assign(
      form,
      props.rate
        ? { currency: props.rate.currency, ratePerCny: props.rate.ratePerCny }
        : createEmpty(),
    )
  },
)

/** 小数位数：`ratePerCny` 最多 6 位，超过则前端先拦下 */
/**
 * 计算数字的小数位数。
 * @param value 待检查的数值
 * @returns 小数位数；整数返回 0
 * 说明：用字符串形式统计小数点后的位数，避免浮点运算带来的精度误差。
 */
function decimalPlaces(value: number): number {
  // 转成字符串后定位小数点
  const text = String(value)
  const dot = text.indexOf('.')
  // 无小数点说明是整数，小数位为 0
  return dot === -1 ? 0 : text.length - dot - 1
}

// 表单校验规则：币种为三字母大写代码，汇率必须为正数且最多 6 位小数
const rules: FormRules = {
  currency: [
    // 币种必填
    { required: true, message: '请输入币种', trigger: 'blur' },
    // 币种必须是 ISO 4217 风格的三位大写字母
    { pattern: /^[A-Z]{3}$/, message: '币种为三字母大写代码，例如 USD', trigger: 'blur' },
  ],
  ratePerCny: [
    {
      required: true,
      type: 'number',
      trigger: 'change',
      // 自定义校验：先确保是有限正数，再限制小数位不超过 6 位
      validator: (_rule, value: number, callback) => {
        // 非数字、无穷大或非正数一律拒绝
        if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
          callback(new Error('汇率需为正数'))
          return
        }
        // 小数位超过 6 位将导致展示折算精度失真，前端先行拦截
        if (decimalPlaces(value) > 6) {
          callback(new Error('汇率最多 6 位小数'))
          return
        }
        // 校验通过
        callback()
      },
    },
  ],
}

/**
 * 保存汇率。
 * @returns Promise，保存流程结束即 resolve
 * 副作用：校验表单、调用 PUT 接口写入汇率、成功提示并通知父组件刷新，失败回填字段与整单错误。
 */
async function submit(): Promise<void> {
  // 正在保存时忽略重复点击
  if (submitting.value) {
    return
  }
  // 触发全表单校验，校验异常时视为不通过
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) {
    return
  }

  // 进入提交态并清空旧错误
  submitting.value = true
  errorMessage.value = null
  fieldErrors.value = {}
  try {
    // 币种统一去空格并转大写，汇率按原值提交（接口为幂等写入）
    await updateExchangeRate(form.currency.trim().toUpperCase(), form.ratePerCny)
    // 保存成功提示并通知父组件刷新列表
    ElMessage.success('汇率已保存')
    emit('saved')
  } catch (error) {
    // 失败时把服务端字段错误与整体文案分别回填，便于用户定位
    const failure = describeSubmitFailure(error)
    fieldErrors.value = failure.fieldErrors
    errorMessage.value = failure.message
  } finally {
    // 复位提交态
    submitting.value = false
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
</script>

<template>
  <ElDialog
    :model-value="props.visible"
    :title="title"
    width="480px"
    :close-on-click-modal="false"
    @update:model-value="(value: boolean) => !value && close()"
  >
    <!-- 汇率表单：绑定表单对象与校验规则，标签置顶，回车提交时阻止默认刷新 -->
    <ElForm
      ref="formRef"
      :model="form"
      :rules="rules"
      label-position="top"
      @submit.prevent="submit"
    >
      <!-- 币种字段：编辑时禁用修改，新增时自动转大写；下方回显服务端字段错误 -->
      <ElFormItem label="币种（ISO 4217）" prop="currency" :error="fieldErrors.currency">
        <!-- 币种输入框：最多 3 位，输入即转大写，保证与后端代码格式一致 -->
        <ElInput
          v-model="form.currency"
          :disabled="isEdit"
          placeholder="USD"
          maxlength="3"
          @input="form.currency = String(form.currency).toUpperCase()"
        />
      </ElFormItem>

      <!-- 汇率字段：标签明确「1 CNY 兑换的目标币数量」，避免方向理解错误 -->
      <ElFormItem
        label="1 CNY 可兑换的目标币数量"
        prop="ratePerCny"
        :error="fieldErrors.ratePerCny"
      >
        <!-- 数字输入框：最小 1e-6、步进 0.01、固定 6 位精度，控件在右侧 -->
        <ElInputNumber
          v-model="form.ratePerCny"
          :min="0.000001"
          :step="0.01"
          :precision="6"
          controls-position="right"
          class="rate-input"
        />
      </ElFormItem>

      <!-- 说明文案：实时展示当前汇率方向，并强调只影响展示折算、不改写历史金额 -->
      <p class="form-hint">
        汇率只用于展示折算与报表估算，不改写已记录的金额；1 CNY ≈
        {{ form.ratePerCny }} {{ form.currency || '目标币' }}。缺少汇率的币种不会被按 1:1 估算。
      </p>

      <!-- 整体保存失败提示，role=alert 供读屏软件即时播报 -->
      <p v-if="errorMessage" class="form-error" role="alert">{{ errorMessage }}</p>
    </ElForm>

    <!-- 底部操作区：取消与保存 -->
    <template #footer>
      <!-- 取消按钮：保存中禁用 -->
      <ElButton :disabled="submitting" @click="close">取消</ElButton>
      <!-- 保存按钮：提交时显示 loading，防止重复写入 -->
      <ElButton type="primary" :loading="submitting" @click="submit">保存</ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
/* 汇率数字输入框占满整行宽度，便于查看 6 位小数 */
.rate-input {
  width: 100%;
}

/* 说明文案：弱化文本色与小号字，底部留出少量间距 */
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
