<script setup lang="ts">
/*
 * 组件职责：房间维护弹窗（新建 / 编辑房间），房态看板与房间管理页共用。
 * - 入参：visible 控制显隐；room 为编辑目标（null 表示新建）；roomTypes 提供房型下拉数据。
 * - 出参：close 请求父级关闭；saved 通知父级保存成功并刷新房间列表。
 * - 交互：打开时按 room 回填表单；提交前先做表单校验，再按「编辑 / 新建」调用对应接口；
 *   失败时把服务端字段级错误回填到对应表单项，整体错误显示在表单底部。
 */
/**
 * 房间表单弹窗。
 * 新建与编辑共用；房型下拉取自 `roomTypes`，仅经理与运维可提交。
 */
// 引入 Vue 组合式 API：computed 派生标题、reactive 维护表单、ref 保存局部状态、watch 监听弹窗打开
import { computed, reactive, ref, watch } from 'vue'
// 引入 Element Plus 的表单、弹窗、输入、选择、开关等基础组件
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
// 以类型方式引入表单实例与校验规则类型，仅用于编译期类型检查，不产生运行时依赖
import type { FormInstance, FormRules } from 'element-plus'

// 统一的提交失败描述工具：把接口错误拆成「整体信息 + 字段级错误」
import { describeSubmitFailure } from '@/shared/form-errors'
// 房间写接口：新建与更新，分别对应弹窗的两种模式
import { createRoom, updateRoom } from '../api/admin-api'
// 房型与房间相关的业务类型：下拉项、房间实体、房间提交载荷
import type { AdminRoomType, Room, RoomInput } from '../api/types'

// 组件属性定义：由父组件传入的显隐、编辑目标与房型选项
const props = defineProps<{
  // 弹窗是否可见，由父组件双向控制
  visible: boolean
  /** 编辑目标；`null` 表示新建 */
  room: Room | null
  /** 可选房型列表 */
  roomTypes: AdminRoomType[]
}>()

// 组件事件定义：close 通知父级关闭，saved 通知父级保存成功
const emit = defineEmits<{
  // 用户取消或点击遮罩以外的关闭路径时触发，父级负责把 visible 置为 false
  (event: 'close'): void
  // 新建或更新成功后触发，父级据此重新拉取房间列表
  (event: 'saved'): void
}>()

// 表单状态的内部形状：与接口载荷相比，这里保留原始输入值（如未 trim 的字符串）
interface FormState {
  // 房号，例如 0801
  roomNumber: string
  // 所属房型 ID，对应房型下拉的选中值
  roomTypeId: string
  // 楼层，允许 8 或 B1 这类写法
  floor: string
  // 是否启用（停用后不参与前台售卖，但保留历史记录）
  enabled: boolean
  // 是否处于维修中（维修中的房间不可办理入住）
  maintenance: boolean
}

// 表单实例引用，用于触发 validate() 做提交前校验
const formRef = ref<FormInstance>()
// 提交中标记：防止重复点击「保存」并驱动按钮 loading
const submitting = ref(false)
// 整体错误信息：接口失败且不属于字段级错误时展示在表单底部
const errorMessage = ref<string | null>(null)
// 字段级错误映射：键为字段名，值为服务端给出的错误文案，直接透传给 ElFormItem 的 error
const fieldErrors = ref<Record<string, string>>({})

// 是否为编辑模式：由是否存在编辑目标决定
const isEdit = computed(() => props.room !== null)
// 弹窗标题：随编辑 / 新建模式切换，避免用户混淆当前操作
const title = computed(() => (isEdit.value ? '编辑房间' : '新建房间'))

// 生成一份空白表单：新建或重置表单时使用，保证各字段有确定的初始值
const createEmpty = (): FormState => ({
  // 新建时房号为空，由用户填写
  roomNumber: '',
  // 新建时房型未选，需用户从下拉中选择
  roomTypeId: '',
  // 新建时楼层为空
  floor: '',
  // 默认启用，符合「新建房间即可售卖」的直觉
  enabled: true,
  // 默认非维修状态
  maintenance: false,
})

// 响应式表单对象：模板通过 v-model 双向绑定到各个输入组件
const form = reactive<FormState>(createEmpty())

// 监听弹窗可见性：每次打开时重置错误并按编辑目标回填，保证打开即展示最新数据
watch(
  // 监听源：只关心 visible 的布尔变化
  () => props.visible,
  // 变化回调：visible 为 true 时才执行回填，关闭时无需处理
  (visible) => {
    // 弹窗关闭时直接返回，避免在隐藏状态下做无意义的重置
    if (!visible) {
      return
    }
    // 清空上一次遗留的整体错误信息
    errorMessage.value = null
    // 清空上一次遗留的字段级错误
    fieldErrors.value = {}
    // 取出编辑目标，后续根据是否存在决定回填路径
    const source = props.room
    // 无编辑目标即新建模式：整体重置为空白表单
    if (!source) {
      Object.assign(form, createEmpty())
      return
    }
    // 编辑模式：把房间实体的字段逐个复制到表单，保持提交结构一致
    Object.assign(form, {
      // 直接复用服务端房号字符串
      roomNumber: source.roomNumber,
      // 回填房型 ID，使下拉显示当前房型
      roomTypeId: source.roomTypeId,
      // 回填楼层
      floor: source.floor,
      // 回填启用状态
      enabled: source.enabled,
      // 回填维修状态
      maintenance: source.maintenance,
    })
  },
)

// 前端校验规则：只拦截明显的空值，业务合法性以服务端校验为准
const rules: FormRules = {
  // 房号必填，失焦时校验
  roomNumber: [{ required: true, message: '请输入房号', trigger: 'blur' }],
  // 房型必填，选择变化时立即校验
  roomTypeId: [{ required: true, message: '请选择房型', trigger: 'change' }],
  // 楼层必填，提示支持 1 或 B1 这类写法
  floor: [{ required: true, message: '请输入楼层，例如 1 或 B1', trigger: 'blur' }],
}

// 关闭弹窗：提交过程中禁止关闭，避免请求未完成时组件被卸载
function close(): void {
  // 提交中直接忽略关闭请求
  if (submitting.value) {
    return
  }
  // 通知父级把 visible 置为 false
  emit('close')
}

// 提交表单：校验通过后按模式调用新建 / 更新接口，并处理成功提示与失败回填
async function submit(): Promise<void> {
  // 已有提交在途则忽略重复点击
  if (submitting.value) {
    return
  }
  // 触发 Element Plus 校验；catch 兜底把校验异常视为失败，避免中断提交流程
  const valid = await formRef.value?.validate().catch(() => false)
  // 校验未通过：Element Plus 已在各表单项下展示错误，直接返回
  if (!valid) {
    return
  }

  // 组装接口载荷：字符串去掉首尾空白，避免服务端出现「看起来重复」的房号
  const payload: RoomInput = {
    // 房号去除首尾空格
    roomNumber: form.roomNumber.trim(),
    // 房型 ID 原样提交
    roomTypeId: form.roomTypeId,
    // 楼层去除首尾空格，兼容「 8 」这类输入
    floor: form.floor.trim(),
    // 启用状态原样提交
    enabled: form.enabled,
    // 维修状态原样提交
    maintenance: form.maintenance,
  }

  // 进入提交态：按钮显示 loading 且禁止重复提交
  submitting.value = true
  // 提交前清空旧的错误提示，避免过期信息误导用户
  errorMessage.value = null
  // 提交前清空旧的字段错误
  fieldErrors.value = {}
  // 用 try/finally 保证无论成功失败都复位提交态
  try {
    // 编辑模式：调用更新接口
    if (props.room) {
      await updateRoom(props.room.id, payload)
      // 更新成功的轻提示
      ElMessage.success('房间已更新')
    } else {
      // 新建模式：调用创建接口
      await createRoom(payload)
      // 创建成功的轻提示
      ElMessage.success('房间已创建')
    }
    // 通知父级保存成功，父级负责关闭弹窗并刷新列表
    emit('saved')
  } catch (error) {
    // 把异常拆成整体信息与字段级错误，便于分别展示
    const failure = describeSubmitFailure(error)
    // 回填字段级错误，表单项下方会直接显示
    fieldErrors.value = failure.fieldErrors
    // 记录整体错误，表单底部整段展示
    errorMessage.value = failure.message
  } finally {
    // 退出提交态，恢复按钮可点击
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
    <!-- 房间表单：绑定表单实例、数据模型与校验规则；submit 事件阻止默认刷新后走提交逻辑 -->
    <ElForm
      ref="formRef"
      :model="form"
      :rules="rules"
      label-position="top"
      @submit.prevent="submit"
    >
      <!-- 房号输入项：label 为显示名，prop 关联校验规则，error 透传服务端字段错误 -->
      <ElFormItem label="房号" prop="roomNumber" :error="fieldErrors.roomNumber">
        <!-- 房号输入框：双向绑定表单房号，限制最长 20 字符 -->
        <ElInput v-model="form.roomNumber" placeholder="例如：0801" maxlength="20" />
      </ElFormItem>

      <!-- 房型选择项：prop 关联校验，error 透传服务端「房型无效」等错误 -->
      <ElFormItem label="房型" prop="roomTypeId" :error="fieldErrors.roomTypeId">
        <!-- 房型下拉：支持关键词过滤，便于房型较多时快速定位 -->
        <ElSelect v-model="form.roomTypeId" placeholder="请选择房型" filterable>
          <!-- 遍历父级传入的房型：label 对停用房型追加提示，value 用房型 ID -->
          <ElOption
            v-for="item in props.roomTypes"
            :key="item.id"
            :label="`${item.name}${item.enabled ? '' : '（已停用）'}`"
            :value="item.id"
          />
        </ElSelect>
      </ElFormItem>

      <!-- 楼层输入项：允许手写，故用文本输入而非数字框 -->
      <ElFormItem label="楼层" prop="floor" :error="fieldErrors.floor">
        <!-- 楼层输入框：提示支持 8 或 B1 形式，最长 10 字符 -->
        <ElInput v-model="form.floor" placeholder="例如：8 或 B1" maxlength="10" />
      </ElFormItem>

      <!-- 启用开关项：停用房间仍保留历史记录，仅不再参与售卖 -->
      <ElFormItem label="启用" prop="enabled">
        <!-- 启用开关：开为「已启用」，关为「已停用」，双向绑定表单状态 -->
        <ElSwitch v-model="form.enabled" active-text="已启用" inactive-text="已停用" />
      </ElFormItem>

      <!-- 维修开关项：维修中的房间不可办理入住 -->
      <ElFormItem label="维修中" prop="maintenance" :error="fieldErrors.maintenance">
        <!-- 维修开关：开为「维修中」，关为「正常」，双向绑定表单状态 -->
        <ElSwitch v-model="form.maintenance" active-text="维修中" inactive-text="正常" />
      </ElFormItem>

      <!-- 业务说明：解释维修与启用两个状态对入住与历史记录的影响 -->
      <p class="form-hint">维修中的房间不能办理入住；停用会保留历史记录。</p>

      <!-- 整体错误提示：仅在有错误时渲染，role=alert 便于读屏立即播报 -->
      <p v-if="errorMessage" class="form-error" role="alert">{{ errorMessage }}</p>
    </ElForm>

    <!-- 底部按钮插槽：取消与保存，保存按钮在提交中显示 loading -->
    <template #footer>
      <!-- 取消按钮：提交中禁用，点击走统一的关闭流程 -->
      <ElButton :disabled="submitting" @click="close">取消</ElButton>
      <!-- 保存按钮：主按钮样式，提交中显示 loading 并阻止重复点击 -->
      <ElButton type="primary" :loading="submitting" @click="submit">保存</ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
/* 表单辅助说明文字：弱化颜色与字号，与表单主体区分；底部留出间距避免贴住下个元素 */
.form-hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
  margin-bottom: var(--space-2);
}

/* 表单整体错误文字：使用维修状态的告警色，字号与说明文字一致 */
.form-error {
  color: var(--color-status-maintenance);
  font-size: var(--font-size-body-sm);
}
</style>
