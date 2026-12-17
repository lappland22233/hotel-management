<script setup lang="ts">
/**
 * 门店表单弹窗（`/admin/hotels`）。
 * 新建走 `POST /admin/hotels`，编辑走 `PATCH /admin/hotels/:id`。
 * 门店本币只能填三字母大写代码；时区填 IANA 名称，保存后用于房态看板的「今天」判定。
 */
// 组合式 API：computed 派生编辑态与标题，reactive 保存表单，ref 保存实例与请求状态，watch 在打开时同步数据
import { computed, reactive, ref, watch } from 'vue'
// Element Plus 按需组件：按钮、弹窗、表单及其字段、输入框、消息提示、开关
import { ElButton, ElDialog, ElForm, ElFormItem, ElInput, ElMessage, ElSwitch } from 'element-plus'
// 表单实例与校验规则类型，用于提交前统一校验
import type { FormInstance, FormRules } from 'element-plus'

// 统一的提交失败描述工具，把后端错误整理成可展示文案与字段错误
import { describeSubmitFailure } from '@/shared/form-errors'
// 门店接口：新建与更新门店
import { createHotel, updateHotel } from '../api/admin-api'
// 数据类型：门店记录与门店提交载荷
import type { Hotel, HotelInput } from '../api/types'

// 组件入参：visible 由父组件控制显隐，hotel 为编辑目标（null 表示新建）
const props = defineProps<{
  /** 可见性由父组件控制 */
  visible: boolean
  /** 编辑目标；`null` 表示新建 */
  hotel: Hotel | null
}>()

// 组件事件：close 请求关闭弹窗，saved 通知保存成功需刷新门店列表
const emit = defineEmits<{
  (event: 'close'): void
  (event: 'saved'): void
}>()

// 门店表单字段：名称、地址、时区、本币与启用状态
interface FormState {
  name: string
  address: string
  timeZone: string
  currency: string
  enabled: boolean
}

// 表单组件实例，用于提交前统一校验
const formRef = ref<FormInstance>()
// 保存请求进行中标记，用于按钮 loading 并防止重复提交
const submitting = ref(false)
// 整体保存失败提示文案
const errorMessage = ref<string | null>(null)
// 服务端返回的字段级错误，按字段名映射回填到对应表单项
const fieldErrors = ref<Record<string, string>>({})

// 是否为编辑模式：传入门店即编辑，null 即新建
const isEdit = computed(() => props.hotel !== null)
// 弹窗标题：编辑与新建使用不同文案
const title = computed(() => (isEdit.value ? '编辑门店' : '新建门店'))

// 生成空白表单：默认时区上海、本币 CNY、启用状态为真，减少新建时的手动输入
const createEmpty = (): FormState => ({
  name: '',
  address: '',
  timeZone: 'Asia/Shanghai',
  currency: 'CNY',
  enabled: true,
})

// 响应式表单对象，模板直接绑定
const form = reactive<FormState>(createEmpty())

/** 每次打开时按传入记录重置表单 */
/**
 * 按父组件传入的门店记录同步表单。
 * @returns 无返回值
 * 副作用：清空错误状态并覆盖 form 字段；未传记录时恢复新建默认值，避免残留上一次编辑内容。
 */
function syncFromProps(): void {
  // 清空上一次的整单错误与字段错误
  errorMessage.value = null
  fieldErrors.value = {}
  // 读取编辑目标
  const source = props.hotel
  // 新建模式：恢复默认空白表单
  if (!source) {
    Object.assign(form, createEmpty())
    return
  }
  // 编辑模式：逐字段回填门店现有数据
  Object.assign(form, {
    name: source.name,
    address: source.address,
    timeZone: source.timeZone,
    currency: source.currency,
    enabled: source.enabled,
  })
}

// 弹窗打开时同步表单数据
watch(
  // 监听 visible 变化
  () => props.visible,
  // 仅在打开时初始化，关闭时保留内容不影响下次覆盖
  (visible) => {
    if (visible) {
      syncFromProps()
    }
  },
)

// 表单校验规则：名称与地址必填，时区需为 IANA 形式，本币需为三字母大写代码
const rules: FormRules = {
  // 门店名称必填
  name: [{ required: true, message: '请输入门店名称', trigger: 'blur' }],
  // 门店地址必填
  address: [{ required: true, message: '请输入门店地址', trigger: 'blur' }],
  timeZone: [
    // 时区必填
    { required: true, message: '请输入时区', trigger: 'blur' },
    // 时区必须形如 Asia/Shanghai，供后端按 IANA 名称计算当地「今天」
    { pattern: /^[A-Za-z]+\/[A-Za-z_+-]+$/, message: '时区形如 Asia/Shanghai', trigger: 'blur' },
  ],
  currency: [
    // 本币必填
    { required: true, message: '请输入本币代码', trigger: 'blur' },
    // 本币必须是 ISO 4217 风格的三位大写字母
    { pattern: /^[A-Z]{3}$/, message: '本币为三字母大写代码，例如 CNY', trigger: 'blur' },
  ],
}

/**
 * 组装提交给后端的门店载荷。
 * @returns 去除首尾空格、本币转大写后的门店字段
 * 说明：前端先做规范化，减少因空格或小写币种导致的校验失败。
 */
function buildPayload(): HotelInput {
  return {
    // 名称去空格
    name: form.name.trim(),
    // 地址去空格
    address: form.address.trim(),
    // 时区去空格
    timeZone: form.timeZone.trim(),
    // 币种去空格并转大写，保证符合后端三字母大写要求
    currency: form.currency.trim().toUpperCase(),
    // 启用状态按布尔值原样提交
    enabled: form.enabled,
  }
}

/**
 * 保存门店。
 * @returns Promise，保存流程结束即 resolve
 * 副作用：校验表单、按编辑/新建调用不同接口、成功提示并通知父组件刷新，失败回填字段与整单错误。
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
    // 编辑模式走 PATCH 更新，新建模式走 POST 创建
    if (props.hotel) {
      await updateHotel(props.hotel.id, payload)
      ElMessage.success('门店已更新')
    } else {
      await createHotel(payload)
      ElMessage.success('门店已创建')
    }
    // 通知父组件刷新门店列表
    emit('saved')
  } catch (error) {
    // 失败时回填服务端字段错误与整体文案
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
    width="560px"
    :close-on-click-modal="false"
    @update:model-value="(value: boolean) => !value && close()"
  >
    <!-- 门店表单：绑定表单对象与校验规则，标签置顶，回车提交时阻止默认刷新 -->
    <ElForm
      ref="formRef"
      :model="form"
      :rules="rules"
      label-position="top"
      @submit.prevent="submit"
    >
      <!-- 门店名称：必填，最多 60 字，服务端错误回显在字段下方 -->
      <ElFormItem label="门店名称" prop="name" :error="fieldErrors.name">
        <!-- 名称输入框，提示示例便于运营按城市/商圈命名 -->
        <ElInput v-model="form.name" placeholder="例如：静安店" maxlength="60" />
      </ElFormItem>

      <!-- 门店地址：必填，最多 120 字 -->
      <ElFormItem label="地址" prop="address" :error="fieldErrors.address">
        <!-- 地址输入框，提示完整门牌格式 -->
        <ElInput
          v-model="form.address"
          placeholder="例如：上海市静安区南京西路 1 号"
          maxlength="120"
        />
      </ElFormItem>

      <!-- 三列自适应网格：时区、本币与启用状态并排展示 -->
      <div class="form-grid">
        <!-- 时区：IANA 名称，保存后用于房态看板判断当地「今天」 -->
        <ElFormItem label="时区" prop="timeZone" :error="fieldErrors.timeZone">
          <!-- 时区输入框，占位给出标准 IANA 名称示例 -->
          <ElInput v-model="form.timeZone" placeholder="Asia/Shanghai" maxlength="64" />
        </ElFormItem>

        <!-- 本币：决定该门店房型与预订金额的记账币种 -->
        <ElFormItem label="本币（ISO 4217）" prop="currency" :error="fieldErrors.currency">
          <!-- 本币输入框，最多 3 位，提交时会统一转大写 -->
          <ElInput v-model="form.currency" placeholder="CNY" maxlength="3" />
        </ElFormItem>

        <!-- 启用状态：停用门店将不再出现在可切换列表中，但历史数据保留 -->
        <ElFormItem label="启用" prop="enabled">
          <!-- 开关控件，两侧文案明确当前状态 -->
          <ElSwitch v-model="form.enabled" active-text="已启用" inactive-text="已停用" />
        </ElFormItem>
      </div>

      <!-- 说明文案：解释本币对历史金额的影响，并提示最后一家门店不可停用 -->
      <p class="form-hint">
        门店本币决定该店房型与预订金额的记账币种；改本币不会重算历史金额。停用最后一家门店会被服务端拒绝。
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
/* 三列表单网格：每列最小 160px，自适应换行，横向间距由 gap 控制、纵向不留额外间距 */
.form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 0 var(--space-4);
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
