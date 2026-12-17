<script setup lang="ts">
/*
 * 组件职责：房型维护弹窗（新建 / 编辑房型）。
 * - 入参：visible 控制显隐；roomType 为编辑目标（null 表示新建）。
 * - 出参：close 请求关闭；saved 通知父级保存成功并刷新房型列表。
 * - 金额处理：界面按「元」输入，提交前转换成整数「分」，避免浮点误差；编辑回填时反向换算。
 * - 多值字段：设施与图片地址用「每行一项」的文本域编辑，提交时拆成字符串数组。
 */
/**
 * 房型表单弹窗。
 * 新建与编辑共用：传入 `roomType` 为编辑，`null` 为新建。
 * 金额按「元」输入，提交前换算为整数分；提交失败保留输入并回填字段错误。
 */
// 引入 Vue 组合式 API：computed 派生标题与金额预览、reactive 表单、ref 局部状态、watch 监听打开
import { computed, reactive, ref, watch } from 'vue'
// 引入 Element Plus 弹窗、表单、输入、数字输入等组件
import {
  ElButton,
  ElDialog,
  ElForm,
  ElFormItem,
  ElInput,
  ElInputNumber,
  ElMessage,
  ElSwitch,
} from 'element-plus'
// 以类型方式引入表单实例与校验规则类型，仅用于编译期类型检查
import type { FormInstance, FormRules } from 'element-plus'

// 金额展示组件：把整数分格式化为带币种的金额文案
import MoneyText from '@/shared/MoneyText.vue'
// 统一的提交失败描述工具：拆出整体信息与字段级错误
import { describeSubmitFailure } from '@/shared/form-errors'
// 金额换算工具：分转元用于回填，元转分用于提交
import { centsToYuan, yuanToCents } from '@/shared/money'
// 房型写接口：新建与更新
import { createRoomType, updateRoomType } from '../api/admin-api'
// 房型实体与提交载荷类型
import type { AdminRoomType, RoomTypeInput } from '../api/types'

// 组件属性：显隐控制与编辑目标
const props = defineProps<{
  /** 可见性由父组件控制 */
  visible: boolean
  /** 编辑目标；`null` 表示新建 */
  roomType: AdminRoomType | null
}>()

// 组件事件：close 请求关闭，saved 通知保存成功
const emit = defineEmits<{
  // 取消或外部关闭时触发，父级据此隐藏弹窗
  (event: 'close'): void
  // 新建或更新成功后触发，父级据此刷新房型列表
  (event: 'saved'): void
}>()

// 表单状态：金额以「元」为单位保存，设施与图片以多行文本保存
interface FormState {
  // 房型名称，例如「高级大床房」
  name: string
  // 房型描述，展示给住客的简介
  description: string
  // 床型描述，例如「1 张大床」
  bedType: string
  // 入住人数上限
  capacity: number
  // 每晚参考价（元），提交时换算为分
  nightlyRateYuan: number
  // 币种代码，例如 CNY
  currency: string
  // 是否启用
  enabled: boolean
  // 设施列表，编辑态为每行一项的文本
  amenities: string
  // 图片地址列表，编辑态为每行一项的文本
  imageUrls: string
}

// 表单实例引用，用于提交前触发 validate()
const formRef = ref<FormInstance>()
// 提交中标记：驱动按钮 loading 并阻止重复提交
const submitting = ref(false)
// 整体错误信息：非字段级错误时展示在表单底部
const errorMessage = ref<string | null>(null)
// 字段级错误映射：键为字段名，值为服务端错误文案
const fieldErrors = ref<Record<string, string>>({})

// 是否为编辑模式：由是否存在编辑目标决定
const isEdit = computed(() => props.roomType !== null)
// 弹窗标题：随编辑 / 新建切换
const title = computed(() => (isEdit.value ? '编辑房型' : '新建房型'))

// 生成空白表单：新建与重置时使用，保证字段初始值确定
const createEmpty = (): FormState => ({
  // 名称为空，必须由用户填写
  name: '',
  // 描述可选，默认空
  description: '',
  // 床型为空，必须由用户填写
  bedType: '',
  // 入住人数默认 1，满足最小合法值
  capacity: 1,
  // 参考价默认 0 元
  nightlyRateYuan: 0,
  // 币种默认人民币
  currency: 'CNY',
  // 默认启用，新建即可售卖
  enabled: true,
  // 设施默认为空
  amenities: '',
  // 图片地址默认为空
  imageUrls: '',
})

// 响应式表单对象：模板各输入组件通过 v-model 绑定
const form = reactive<FormState>(createEmpty())

/** 每次打开时按传入记录重置表单 */
// 按 props 同步表单：编辑时回填并做分→元、数组→多行文本的转换，新建时清空
function syncFromProps(): void {
  // 取出编辑目标，用于判断回填路径
  const source = props.roomType
  // 清除旧的整体错误
  errorMessage.value = null
  // 清除旧的字段错误
  fieldErrors.value = {}
  // 无编辑目标：新建模式，重置为空白表单
  if (!source) {
    Object.assign(form, createEmpty())
    return
  }
  // 编辑模式：逐字段回填，并在回填时完成单位与格式转换
  Object.assign(form, {
    // 名称直接复用
    name: source.name,
    // 描述直接复用
    description: source.description,
    // 床型直接复用
    bedType: source.bedType,
    // 人数上限直接复用
    capacity: source.capacity,
    // 金额由「分」换算为「元」，使输入框显示人类可读的数值
    nightlyRateYuan: centsToYuan(source.nightlyRateCents),
    // 币种直接复用
    currency: source.currency,
    // 启用状态直接复用
    enabled: source.enabled,
    // 设施数组用换行连接，方便在「每行一项」的文本域中编辑
    amenities: source.amenities.join('\n'),
    // 图片地址数组同样用换行连接
    imageUrls: source.imageUrls.join('\n'),
  })
}

// 监听弹窗可见性：仅在打开时同步表单，避免关闭瞬间做无用功
watch(
  // 监听源：弹窗可见性
  () => props.visible,
  // 回调：可见时执行表单同步
  (visible) => {
    // 只有打开时才需要回填或重置
    if (visible) {
      syncFromProps()
    }
  },
)

// 前端校验规则：拦截必填与格式明显错误，业务规则以服务端为准
const rules: FormRules = {
  // 房型名称必填，失焦校验
  name: [{ required: true, message: '请输入房型名称', trigger: 'blur' }],
  // 床型必填，失焦校验
  bedType: [{ required: true, message: '请输入床型', trigger: 'blur' }],
  // 入住人数为数字且不小于 1
  capacity: [
    {
      // 必填
      required: true,
      // 声明为数字类型，避免字符串参与比较
      type: 'number',
      // 最小值为 1
      min: 1,
      // 校验失败文案
      message: '入住人数需为不小于 1 的整数',
      // 数字框变化时即校验
      trigger: 'change',
    },
  ],
  // 参考价（元）为数字且非负
  nightlyRateYuan: [
    {
      // 必填
      required: true,
      // 声明为数字类型
      type: 'number',
      // 最小值为 0，允许免费房型
      min: 0,
      // 校验失败文案
      message: '参考价需为非负数',
      // 数字框变化时即校验
      trigger: 'change',
    },
  ],
  // 币种必填且为三字母大写代码
  currency: [
    // 非空校验
    { required: true, message: '请输入币种', trigger: 'blur' },
    // 格式校验：三位大写字母，如 CNY / USD
    { pattern: /^[A-Z]{3}$/, message: '币种为三字母大写代码，例如 CNY', trigger: 'blur' },
  ],
}

/** 按行拆分多行文本，忽略空行 */
// 把「每行一项」的文本域内容拆成数组：逐行去空白并过滤空行，避免提交空项
function splitLines(value: string): string[] {
  // 先按换行切分，再逐行裁剪空白，最后丢弃空字符串
  return value
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

// 组装接口载荷：完成 trim、取整、元→分与多行文本→数组等转换
function buildPayload(): RoomTypeInput {
  return {
    // 名称去首尾空格
    name: form.name.trim(),
    // 床型去首尾空格
    bedType: form.bedType.trim(),
    // 人数取整，防止用户输入小数导致后端校验失败
    capacity: Math.trunc(form.capacity),
    // 金额由元换算为整数分，交由后端以最小货币单位存储
    nightlyRateCents: yuanToCents(form.nightlyRateYuan),
    // 币种去空格并转大写，统一存储格式
    currency: form.currency.trim().toUpperCase(),
    // 启用状态原样提交
    enabled: form.enabled,
    // 描述去首尾空格
    description: form.description.trim(),
    // 设施多行文本拆成数组
    amenities: splitLines(form.amenities),
    // 图片地址多行文本拆成数组
    imageUrls: splitLines(form.imageUrls),
  }
}

// 提交表单：校验通过后按模式调用新建 / 更新接口，并处理提示与错误回填
async function submit(): Promise<void> {
  // 已有提交在途则忽略
  if (submitting.value) {
    return
  }
  // 触发校验，catch 兜底把异常视为校验失败
  const valid = await formRef.value?.validate().catch(() => false)
  // 校验未通过直接返回，错误由表单项自行展示
  if (!valid) {
    return
  }

  // 进入提交态
  submitting.value = true
  // 清空旧的整体错误
  errorMessage.value = null
  // 清空旧的字段错误
  fieldErrors.value = {}
  // try/finally 保证提交态一定复位
  try {
    // 先构建载荷，避免在两个分支里重复组装
    const payload = buildPayload()
    // 编辑模式：调用更新接口
    if (props.roomType) {
      await updateRoomType(props.roomType.id, payload)
      // 更新成功轻提示
      ElMessage.success('房型已更新')
    } else {
      // 新建模式：调用创建接口
      await createRoomType(payload)
      // 创建成功轻提示
      ElMessage.success('房型已创建')
    }
    // 通知父级保存成功，由父级关闭弹窗并刷新列表
    emit('saved')
  } catch (error) {
    // 拆解异常为整体信息与字段级错误
    const failure = describeSubmitFailure(error)
    // 回填字段级错误
    fieldErrors.value = failure.fieldErrors
    // 记录整体错误信息
    errorMessage.value = failure.message
  } finally {
    // 退出提交态
    submitting.value = false
  }
}

// 关闭弹窗：提交中禁止关闭，避免请求未完成时内容丢失
function close(): void {
  // 提交中忽略关闭请求
  if (submitting.value) {
    return
  }
  // 通知父级隐藏弹窗
  emit('close')
}

/** 预览金额换算结果，避免用户误填分值；币种按用户当前输入实时折算 */
// 金额预览：随输入实时把「元」换算成「分」并由 MoneyText 展示，帮助用户确认最终存储值
const previewCents = computed(() => yuanToCents(form.nightlyRateYuan || 0))
</script>

<template>
  <ElDialog
    :model-value="props.visible"
    :title="title"
    width="560px"
    :close-on-click-modal="false"
    @update:model-value="(value: boolean) => !value && close()"
  >
    <!-- 房型表单：绑定实例、模型与规则；阻止默认提交后走自定义提交逻辑 -->
    <ElForm
      ref="formRef"
      :model="form"
      :rules="rules"
      label-position="top"
      @submit.prevent="submit"
    >
      <!-- 房型名称输入项：prop 关联校验，error 透传服务端字段错误 -->
      <ElFormItem label="房型名称" prop="name" :error="fieldErrors.name">
        <!-- 名称输入框：双向绑定，限制 60 字符并给出示例 -->
        <ElInput v-model="form.name" placeholder="例如：高级大床房" maxlength="60" />
      </ElFormItem>

      <!-- 床型输入项：文本输入，容纳「1 张大床」这类描述 -->
      <ElFormItem label="床型" prop="bedType" :error="fieldErrors.bedType">
        <!-- 床型输入框：双向绑定，限制 60 字符 -->
        <ElInput v-model="form.bedType" placeholder="例如：1 张大床" maxlength="60" />
      </ElFormItem>

      <!-- 网格容器：把人数、价格、币种、启用四个短字段并排，节省纵向空间 -->
      <div class="form-grid">
        <!-- 入住人数：数字框限定 1–20 且必须为整数 -->
        <ElFormItem label="入住人数上限" prop="capacity" :error="fieldErrors.capacity">
          <!-- 人数数字框：最小 1、最大 20、步长 1，step-strictly 禁止非整数输入 -->
          <ElInputNumber v-model="form.capacity" :min="1" :max="20" :step="1" step-strictly />
        </ElFormItem>

        <!-- 参考价：按元输入、两位小数；服务端字段名为 nightlyRateCents，故 error 映射到该键 -->
        <ElFormItem
          label="每晚参考价（元）"
          prop="nightlyRateYuan"
          :error="fieldErrors.nightlyRateCents"
        >
          <!-- 价格数字框：非负、步长 10、保留两位小数，控件按钮放右侧避免遮挡 -->
          <ElInputNumber
            v-model="form.nightlyRateYuan"
            :min="0"
            :step="10"
            :precision="2"
            controls-position="right"
          />
        </ElFormItem>

        <!-- 币种：三字母大写代码，格式校验见 rules -->
        <ElFormItem label="币种" prop="currency" :error="fieldErrors.currency">
          <!-- 币种输入框：限制 3 字符并以 CNY 作为示例占位 -->
          <ElInput v-model="form.currency" placeholder="CNY" maxlength="3" />
        </ElFormItem>

        <!-- 启用开关：控制该房型是否可被售卖 -->
        <ElFormItem label="启用" prop="enabled">
          <!-- 启用开关：开为「已启用」，关为「已停用」 -->
          <ElSwitch v-model="form.enabled" active-text="已启用" inactive-text="已停用" />
        </ElFormItem>
      </div>

      <!-- 房型描述：可选多行文本，面向住客展示 -->
      <ElFormItem label="房型描述" prop="description" :error="fieldErrors.description">
        <!-- 描述文本域：两行高度，限制 200 字 -->
        <ElInput
          v-model="form.description"
          type="textarea"
          :rows="2"
          maxlength="200"
          placeholder="可选，展示给住客的简介"
        />
      </ElFormItem>

      <!-- 设施：每行一项的文本域，提交时拆成数组 -->
      <ElFormItem label="设施（每行一项）" prop="amenities" :error="fieldErrors.amenities">
        <!-- 设施文本域：两行高度，占位示例说明填写格式 -->
        <ElInput v-model="form.amenities" type="textarea" :rows="2" placeholder="免费无线网络" />
      </ElFormItem>

      <!-- 图片地址：每行一项的文本域，提交时拆成数组 -->
      <ElFormItem label="图片地址（每行一项）" prop="imageUrls" :error="fieldErrors.imageUrls">
        <!-- 图片地址文本域：两行高度，占位示例为相对路径 -->
        <ElInput
          v-model="form.imageUrls"
          type="textarea"
          :rows="2"
          placeholder="/images/room.jpg"
        />
      </ElFormItem>

      <!-- 金额预览说明：展示换算后的分值，说明后端以整数分存储 -->
      <p class="form-hint">
        保存后金额为
        <!-- 金额展示：把预览分值按当前币种格式化，帮助用户确认最终存储金额 -->
        <MoneyText
          :amount-cents="previewCents"
          :currency="form.currency"
        />／每晚（后端以整数分存储）。
      </p>

      <!-- 整体错误提示：仅在有错误时渲染，role=alert 便于读屏播报 -->
      <p v-if="errorMessage" class="form-error" role="alert">{{ errorMessage }}</p>
    </ElForm>

    <!-- 底部按钮插槽：取消与保存 -->
    <template #footer>
      <!-- 取消按钮：提交中禁用，点击走统一关闭流程 -->
      <ElButton :disabled="submitting" @click="close">取消</ElButton>
      <!-- 保存按钮：主按钮，提交中显示 loading -->
      <ElButton type="primary" :loading="submitting" @click="submit">保存</ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
/* 短字段网格：自适应列宽，每列至少 160px，空间足够时自动多列排布 */
.form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 0 var(--space-4);
}

/* 表单辅助说明：弱化颜色与字号，底部留白避免与下个元素贴在一起 */
.form-hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
  margin-bottom: var(--space-2);
}

/* 整体错误文字：使用维修状态的告警色，字号与说明文字一致 */
.form-error {
  color: var(--color-status-maintenance);
  font-size: var(--font-size-body-sm);
}
</style>
