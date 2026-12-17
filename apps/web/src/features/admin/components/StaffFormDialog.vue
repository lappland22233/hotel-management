<script setup lang="ts">
/*
 * 组件职责：员工账号维护弹窗（新建 / 编辑员工）。
 * - 入参：visible 控制显隐；staff 为编辑目标（null 表示新建）。
 * - 出参：close 请求关闭；saved 通知父级保存成功并刷新员工列表。
 * - 规则差异：新建时密码必填作为初始密码；编辑时密码选填，留空表示不修改。
 * - 权限差异：角色下拉由当前登录人角色决定，经理看不到运维管理员，避免越权提权。
 */
/**
 * 员工账号表单弹窗。
 * 新建时密码必填；编辑时密码选填，留空表示不修改。
 * 系统不强制密码复杂度（见 docs/roles-and-permissions.md），只要求非空。
 * 角色下拉：经理只看到业务角色，运维管理员额外可选运维管理员。
 */
// 引入 Vue 组合式 API：computed 派生角色选项与提示、reactive 表单、ref 状态、watch 监听打开
import { computed, reactive, ref, watch } from 'vue'
// 引入 Element Plus 的提示、弹窗、表单、输入、选择、开关组件
import {
  ElAlert,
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
// 以类型方式引入表单实例与校验规则类型
import type { FormInstance, FormRules } from 'element-plus'

// 员工角色类型：front_desk / manager / ops_admin 等业务角色枚举
import type { StaffRole } from '@/features/auth/api/types'
// 角色展示名映射与「当前身份可分配的角色」查询函数
import { ROLE_LABELS, assignableRoles } from '@/features/auth/permissions'
// 读取当前登录用户的会话信息，用于确定可选角色范围
import { currentUser } from '@/features/auth/session'
// 统一的提交失败描述工具：拆出整体信息与字段级错误
import { describeSubmitFailure } from '@/shared/form-errors'
// 员工写接口：新建与更新
import { createStaff, updateStaff } from '../api/admin-api'
// 员工实体与提交载荷类型
import type { Staff, StaffInput } from '../api/types'

// 组件属性：显隐控制与编辑目标
const props = defineProps<{
  // 弹窗是否可见
  visible: boolean
  /** 编辑目标；`null` 表示新建 */
  staff: Staff | null
}>()

// 组件事件：close 请求关闭，saved 通知保存成功
const emit = defineEmits<{
  // 取消时触发，父级隐藏弹窗
  (event: 'close'): void
  // 新建或更新成功后触发，父级刷新员工列表
  (event: 'saved'): void
}>()

// 表单状态：密码只保存用户本次输入，编辑时留空即不提交
interface FormState {
  // 登录账号，创建后通常不再变更
  username: string
  // 员工显示姓名
  displayName: string
  // 角色，决定该员工可见的功能范围
  role: StaffRole
  // 是否启用；停用会立即使其会话失效
  enabled: boolean
  // 密码：新建必填，编辑留空表示不修改
  password: string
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
const isEdit = computed(() => props.staff !== null)
// 弹窗标题：随编辑 / 新建切换
const title = computed(() => (isEdit.value ? '编辑员工' : '新建员工'))

/** 当前会话角色决定可选目标角色 */
// 当前操作人角色：读到会话则用其角色，读不到时兜底为前台，保证至少有一项可选
const role = currentUser()?.role ?? 'front_desk'
// 角色下拉选项：按当前身份过滤出可分配角色，并映射为中文标签
const roleOptions = computed(() =>
  // assignableRoles 已排除越权角色，这里只做「值 → 选项」的映射
  assignableRoles(role).map((value) => ({ value, label: ROLE_LABELS[value] })),
)
// 顶部提示文案：按当前身份说明可维护的角色范围与审计行为
const managerHint = computed(() =>
  // 经理视角：强调不能创建或提权为运维管理员
  role === 'manager'
    ? '经理只能创建和维护业务角色，不能创建或提权为运维管理员。'
    // 运维视角：强调可维护全部角色且操作会被审计
    : '运维管理员可维护全部角色，操作会被审计。',
)

// 生成空白表单：新建与重置时使用
const createEmpty = (): FormState => ({
  // 账号为空，由用户填写
  username: '',
  // 姓名为空，由用户填写
  displayName: '',
  // 默认前台角色，最常用的岗位
  role: 'front_desk',
  // 默认启用，新建即可登录
  enabled: true,
  // 新建时密码为空，由用户填写初始密码
  password: '',
})

// 响应式表单对象：模板各输入组件通过 v-model 绑定
const form = reactive<FormState>(createEmpty())

// 监听弹窗可见性：每次打开时重置错误并按编辑目标回填
watch(
  // 监听源：弹窗可见性
  () => props.visible,
  // 回调：仅处理打开时机
  (visible) => {
    // 关闭时不处理，避免无意义重置
    if (!visible) {
      return
    }
    // 清空旧的整体错误
    errorMessage.value = null
    // 清空旧的字段错误
    fieldErrors.value = {}
    // 取出编辑目标
    const source = props.staff
    // 新建模式：重置为空白表单
    if (!source) {
      Object.assign(form, createEmpty())
      return
    }
    // 编辑模式：回填员工信息
    Object.assign(form, {
      // 账号回填；是否可改由服务端决定，界面不额外限制
      username: source.username,
      // 姓名回填
      displayName: source.displayName,
      // 角色回填，使下拉显示当前角色
      role: source.role,
      // 启用状态回填
      enabled: source.enabled,
      // 密码始终留空：不展示原密码，留空即不修改
      password: '',
    })
  },
)

// 前端校验规则：账号格式、必填项与「新建必填密码」的差异化校验
const rules: FormRules = {
  // 账号：非空 + 3–40 位非空白字符
  username: [
    // 非空校验
    { required: true, message: '请输入账号', trigger: 'blur' },
    // 格式校验：不允许空白字符，长度 3–40
    { pattern: /^\S{3,40}$/, message: '账号为 3–40 位非空字符', trigger: 'blur' },
  ],
  // 姓名必填
  displayName: [{ required: true, message: '请输入姓名', trigger: 'blur' }],
  // 角色必填，选择变化时校验
  role: [{ required: true, message: '请选择角色', trigger: 'change' }],
  // 密码：用自定义校验器实现「新建必填、编辑可空」
  password: [
    {
      // 自定义校验：仅新建模式要求非空
      validator: (_rule, value: string, callback) => {
        // 新建且密码为空时报错，要求设置初始密码
        if (!isEdit.value && !value) {
          callback(new Error('新建员工必须设置初始密码'))
          return
        }
        // 其余情况通过
        callback()
      },
      // 失焦时触发校验
      trigger: 'blur',
    },
  ],
}

// 组装接口载荷：创建时带上密码，编辑时仅在用户填写了新密码时才提交
function buildPayload(): StaffInput {
  // 先组装公共字段
  const payload: StaffInput = {
    // 账号去首尾空格
    username: form.username.trim(),
    // 姓名去首尾空格
    displayName: form.displayName.trim(),
    // 角色原样提交
    role: form.role,
    // 启用状态原样提交
    enabled: form.enabled,
  }
  // 只有用户确实输入了新密码才带上该字段，避免编辑时误清空密码
  if (form.password) {
    payload.password = form.password
  }
  // 返回最终载荷
  return payload
}

// 关闭弹窗：提交中禁止关闭，避免请求未完成时组件被卸载
function close(): void {
  // 提交中忽略关闭请求
  if (submitting.value) {
    return
  }
  // 通知父级隐藏弹窗
  emit('close')
}

// 提交表单：校验通过后按模式调用新建 / 更新接口，并处理提示与错误回填
async function submit(): Promise<void> {
  // 已有提交在途则忽略
  if (submitting.value) {
    return
  }
  // 触发校验，catch 兜底把异常视为校验失败
  const valid = await formRef.value?.validate().catch(() => false)
  // 校验未通过直接返回
  if (!valid) {
    return
  }

  // 进入提交态
  submitting.value = true
  // 清空旧的整体错误
  errorMessage.value = null
  // 清空旧的字段错误
  fieldErrors.value = {}
  // try/finally 保证提交态复位
  try {
    // 编辑模式：调用更新接口
    if (props.staff) {
      await updateStaff(props.staff.id, buildPayload())
      // 更新成功轻提示
      ElMessage.success('员工信息已更新')
    } else {
      // 新建模式：调用创建接口
      await createStaff(buildPayload())
      // 创建成功轻提示
      ElMessage.success('员工已创建')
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
</script>

<template>
  <ElDialog
    :model-value="props.visible"
    :title="title"
    width="520px"
    :close-on-click-modal="false"
    @update:model-value="(value: boolean) => !value && close()"
  >
    <!-- 员工表单：绑定实例、模型与规则；阻止默认提交后走自定义逻辑 -->
    <ElForm
      ref="formRef"
      :model="form"
      :rules="rules"
      label-position="top"
      @submit.prevent="submit"
    >
      <!-- 身份提示：说明当前登录人可维护的角色范围 -->
      <ElAlert class="form-alert" type="info" :closable="false" show-icon :title="managerHint" />

      <!-- 第一行网格：账号与姓名并排 -->
      <div class="form-grid">
        <!-- 账号项：prop 关联校验，error 透传服务端「账号已存在」等错误 -->
        <ElFormItem label="账号" prop="username" :error="fieldErrors.username">
          <!-- 账号输入框：限制 40 字符 -->
          <ElInput v-model="form.username" placeholder="登录账号" maxlength="40" />
        </ElFormItem>

        <!-- 姓名项：用于列表展示与识别 -->
        <ElFormItem label="姓名" prop="displayName" :error="fieldErrors.displayName">
          <!-- 姓名输入框：限制 40 字符 -->
          <ElInput v-model="form.displayName" placeholder="员工姓名" maxlength="40" />
        </ElFormItem>
      </div>

      <!-- 第二行网格：角色与启用并排 -->
      <div class="form-grid">
        <!-- 角色项：选项已按当前身份过滤，避免越权选择 -->
        <ElFormItem label="角色" prop="role" :error="fieldErrors.role">
          <!-- 角色下拉：双向绑定表单角色 -->
          <ElSelect v-model="form.role" placeholder="请选择角色">
            <!-- 遍历可分配角色：值为角色枚举，标签为中文名 -->
            <ElOption
              v-for="item in roleOptions"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </ElSelect>
        </ElFormItem>

        <!-- 启用项：停用后该员工会话立即失效 -->
        <ElFormItem label="启用" prop="enabled">
          <!-- 启用开关：开为「已启用」，关为「已停用」 -->
          <ElSwitch v-model="form.enabled" active-text="已启用" inactive-text="已停用" />
        </ElFormItem>
      </div>

      <!-- 密码项：标签与占位随模式变化，编辑时明确「留空表示不修改」 -->
      <ElFormItem
        :label="isEdit ? '重置密码（留空表示不修改）' : '初始密码'"
        prop="password"
        :error="fieldErrors.password"
      >
        <!-- 密码输入框：可切换明文查看；autocomplete 提示浏览器这是新密码，避免自动填充旧密码 -->
        <ElInput
          v-model="form.password"
          type="password"
          show-password
          autocomplete="new-password"
          :placeholder="isEdit ? '留空则不修改密码' : '请设置初始密码'"
        />
      </ElFormItem>

      <!-- 业务说明：解释停用与改密对会话和登录的影响 -->
      <p class="form-hint">停用账号会立即使该员工的所有会话失效。修改密码只影响后续登录。</p>

      <!-- 整体错误提示：仅在有错误时渲染，role=alert 便于读屏播报 -->
      <p v-if="errorMessage" class="form-error" role="alert">{{ errorMessage }}</p>
    </ElForm>

    <!-- 底部按钮插槽：取消与保存 -->
    <template #footer>
      <!-- 取消按钮：提交中禁用 -->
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

/* 身份提示条：底部留白，与表单字段分隔 */
.form-alert {
  margin-bottom: var(--space-3);
}

/* 表单辅助说明：弱化颜色与字号，底部留白避免贴住下个元素 */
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
