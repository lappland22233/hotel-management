<script setup lang="ts">
/**
 * 员工登录页。
 * 字段标签、密码显隐、Enter 提交、提交中禁用、凭据错误与 429 等待提示、
 * 会话恢复失败提示与重试（按原因区分「连不上服务」与「服务端故障」）。
 * 同一失败原因只保留一处主提示：会话恢复失败只用黄色警示卡，提交失败只用红色错误条。
 *
 * 门店：账号在门店内唯一、跨店可同名，所以登录前要先确定门店。
 * 挂载时读取公开门店列表（`includeDisabled=true`，停用门店一并列出）：多家时显示下拉且**默认不选**
 * （选择是可选而非必填），一家时隐藏下拉，但只有该门店启用时才自动带上该 ID；
 * 列表拿不到不阻塞登录（不带 `hotelId`，由服务端按唯一账号处理）。
 *
 * 为什么要把停用门店也列出来：服务端按「密码匹配的账号集合」判定，运维所属门店可能已被停用，
 * 而唯一启用门店里恰有同名同密码的前台。若下拉只列启用门店，用户就没有可选项去指定停用门店，
 * 服务端只能一直回 400「请选择门店」。停用门店因此标注「（已停用）」但**允许选择**——
 * 选择在这里只表示账号归属，不代表门店可用（能否写由各管理接口判定）。
 *
 * 多店为什么不预选第一家：门店按名称排序，默认选中会把员工投到别家门店，
 * 服务端只能回 401「账号或密码错误」，用户几乎无法意识到是门店选错。
 * 因此默认让 `hotelId` 为空，由服务端对「同名账号跨店」返回 400 `fieldErrors.hotelId`，
 * 页面再把提示挂到门店下拉并聚焦它。
 */
// 引入 Vue 组合式 API：computed 派生状态、nextTick 等 DOM 更新、onMounted/onBeforeUnmount 管理加载与倒计时清理、ref 存响应式变量
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
// 引入路由：useRoute 读取 reason/next 等查询参数，useRouter 做登录成功后的跳转
import { useRoute, useRouter } from 'vue-router'
// 引入 Element Plus 组件：提示条、按钮、表单、表单域、输入框、全局消息、下拉选项、下拉选择
import {
  ElAlert,
  ElButton,
  ElForm,
  ElFormItem,
  ElInput,
  ElMessage,
  ElOption,
  ElSelect,
} from 'element-plus'
// 引入 Element Plus 表单类型：FormInstance 用于拿到 validate/clearValidate，FormRules 约束校验规则结构
import type { FormInstance, FormRules } from 'element-plus'

// 引入统一错误归一化工具：把各种异常（网络、HTTP、业务码）转成带 retryAfter 等信息的 ApiError
import { toApiError } from '@/shared/api-client'
// 引入员工入口外壳布局组件：左品牌右表单
import StaffAccess from '../components/StaffAccess.vue'
// 引入密码输入组件：带显隐切换按钮
import PasswordInput from '../components/PasswordInput.vue'
// 引入小游戏彩蛋组件：命中特定账号密码时替换登录界面
import LittleDays from '../components/LittleDays.vue'
// 引入彩蛋入口判定函数：命中则只开游戏、不发起认证
import { opensLittleDays } from '../little-days/entry'
// 引入登录失败原因类型：区分「连不上服务」与「服务端故障」
import type { LoginReason } from '@/router/guard'
// 引入公开门店接口：登录前拉取门店列表（含停用门店）用于同名账号区分
import { fetchPublicHotels } from '../api/public-hotels'
// 引入公开门店数据类型
import type { PublicHotel } from '../api/types'
// 引入登录错误文案工具：网络/服务不可用文案、错误描述、门店字段错误提取、是否 429 判定
import {
  NETWORK_UNAVAILABLE_MESSAGE,
  SERVER_UNAVAILABLE_MESSAGE,
  describeLoginError,
  hotelSelectionError,
  isRateLimited,
} from '../login-error'
// 引入会话能力：login 提交登录、restoreSession 重试恢复会话、useSession 读取全局会话状态
import { login, restoreSession, useSession } from '../session'
// 引入跳转安全工具：isSafeRedirectPath 校验来源地址、safeRedirectPath 生成安全的登录后落地路径
import { isSafeRedirectPath, safeRedirectPath } from '@/router/guard'

// 路由实例：登录成功后执行跳转（replace 避免返回键回到登录页）
const router = useRouter()
// 当前路由：读取 reason（会话恢复失败原因）与 next（登录后目标页）
const route = useRoute()
// 全局会话状态：status（loading/error/authenticated/anonymous）与 errorKind（网络/服务端）
const session = useSession()

// 表单实例：提交前调用 validate() 做统一校验
const formRef = ref<FormInstance>()
// 员工账号输入值
const username = ref('')
// 密码输入值：不 trim，密码中的空格属于有效字符
const password = ref('')
// 是否正在提交登录请求：用于禁用输入与按钮、显示 loading
const submitting = ref(false)
// 是否处于小游戏彩蛋模式：为 true 时整页替换为 LittleDays
const playing = ref(false)
// 账号输入框实例：关闭彩蛋后把焦点送回这里，用户可立即继续输入
const accountInput = ref<InstanceType<typeof ElInput>>()
// 提交失败的主错误文案（红色错误条）；null 表示不展示
const errorMessage = ref<string | null>(null)
/** 429 剩余等待秒数，倒计时结束后允许再次提交 */
const retryAfter = ref<number | null>(null)
// 是否正在重试恢复会话：驱动警示卡内按钮的 loading
const restoring = ref(false)

/** 门店列表（`GET /public/hotels?includeDisabled=true`，含停用门店），未加载或加载失败时为空 */
const hotels = ref<PublicHotel[]>([])
/** 选中的门店；为空串表示不发送 `hotelId`（多店默认不选，单店才自动带） */
const hotelId = ref('')
/** 门店的字段级错误：服务端要求选择门店时显示在下拉下方 */
const hotelFieldError = ref<string | null>(null)
/** 门店下拉实例，用于在服务端要求选店时把焦点送过去 */
const hotelSelectRef = ref<InstanceType<typeof ElSelect> | null>(null)

/** 只有一家门店时不需要选择，隐藏下拉（该门店启用时仍提交它的 `id`，见 `defaultHotelId`） */
const showHotelSelect = computed(() => hotels.value.length > 1)

/** 停用门店在下拉里加标注：既提醒状态，又不妨碍选中它来区分同名同密码账号 */
function hotelLabel(hotel: PublicHotel): string {
  // 启用门店直接显示名称，停用门店追加「（已停用）」后缀说明其不可用但可选
  return hotel.enabled ? hotel.name : `${hotel.name}（已停用）`
}

/**
 * 读取公开门店列表（含停用门店）。
 * 这是登录的辅助信息，失败时静默降级（不带 `hotelId`），不能阻塞登录。
 */
async function loadHotels(): Promise<void> {
  try {
    // 带 includeDisabled 拉全量门店：停用门店也要出现在下拉里，供同名账号区分归属
    const items = await fetchPublicHotels({ includeDisabled: true })
    // 写入列表，驱动 showHotelSelect 与下拉选项渲染
    hotels.value = items
    // 保留仍然有效的选择；只有唯一门店时归属明确，直接带上它，多家时保持「未选择」
    const stillValid = items.some((hotel) => hotel.id === hotelId.value)
    // 选择已失效（首次加载或门店被移除）时重置为默认值，避免提交过期的 hotelId
    if (!stillValid) {
      hotelId.value = defaultHotelId(items)
    }
  } catch {
    // 门店列表拿不到不影响登录：清空列表并留空 hotelId，由服务端按唯一账号处理
    hotels.value = []
    hotelId.value = ''
  }
}

/**
 * 唯一门店且启用时才自动带上 `id`。
 * 唯一门店已停用时必须留空：此时账号可能属于别的门店（例如唯一启用门店中的同名员工），
 * 硬塞一个停用门店会把别人的登录请求带偏。
 */
function defaultHotelId(items: PublicHotel[]): string {
  // 仅当列表恰好一家时取出该门店，否则为 undefined（多店场景不预选）
  const only = items.length === 1 ? items[0] : undefined
  // 唯一门店且启用才返回其 id，其余情况返回空串表示不发送 hotelId
  return only?.enabled ? only.id : ''
}

/** 把焦点送到门店下拉：用户看到「请选择门店」后可直接操作，不必自己找控件 */
async function focusHotelSelect(): Promise<void> {
  // 等待下一帧：门店下拉可能刚因 hotelFieldError 出现，需先渲染再聚焦
  await nextTick()
  // 可选链保护：实例尚未挂载时不报错
  hotelSelectRef.value?.focus()
}

/** 选择门店即视为已修正字段错误，避免旧提示继续挂在下拉下方 */
function onHotelChange(value: unknown): void {
  // 只有选中了有效门店 id 才清除错误；清空选择时保留原提示，提醒用户仍需处理
  if (typeof value === 'string' && value.length > 0) {
    hotelFieldError.value = null
  }
}

// 挂载时拉取门店列表：不 await，避免阻塞首屏表单渲染
onMounted(() => {
  void loadHotels()
})

// 429 倒计时定时器句柄：null 表示当前没有倒计时
let countdownTimer: ReturnType<typeof setInterval> | null = null

/**
 * 会话恢复失败原因。
 * 进入页面时优先采用守卫写入 URL 的 `reason`；重试后以内存会话状态为准，
 * 因此「500 → 提示服务不可用 → 重试得到 401」时告警会随状态一起消失，不会残留。
 */
// 从 URL 的 reason 参数解析出的原因；页面初次进入时由路由守卫写入
const urlReason = ref<LoginReason | null>(readReason(route.query.reason))
// 综合判定当前应展示的恢复失败原因：URL 原因优先，其次看会话是否仍处于错误态
const restoreReason = computed<LoginReason | null>(() => {
  // URL 明确带了原因（刚被守卫重定向过来）时直接采用
  if (urlReason.value) {
    return urlReason.value
  }
  // 会话不再处于错误态说明已恢复或已确认匿名，无需任何告警
  if (session.status !== 'error') {
    return null
  }
  // 会话仍在失败态时，按失败归类决定文案：网络层 vs 服务端
  return session.errorKind === 'network' ? 'unavailable' : 'server'
})
// 是否需要展示「会话恢复失败」警示卡
const restoreFailed = computed(() => restoreReason.value !== null)

/** 警示卡文案：连不上服务 vs 服务暂时不可用，两种都给重试入口 */
// 根据原因选择文案：网络不可达与服务端故障是两种不同的用户动作指引
const restoreNotice = computed(() =>
  restoreReason.value === 'unavailable' ? NETWORK_UNAVAILABLE_MESSAGE : SERVER_UNAVAILABLE_MESSAGE,
)

// 表单校验规则：账号必填且不能全是空格（whitespace），密码只校验必填（合法性以服务端为准）
const rules: FormRules = {
  username: [{ required: true, whitespace: true, message: '请输入账号', trigger: 'blur' }],
  password: [{ required: true, message: '请输入密码', trigger: 'blur' }],
}

// 登录成功后的落地路径：只有通过安全校验的 next 才采用，否则回落到默认首页，避免开放重定向
const nextPath = computed(() => safeRedirectPath(readQuery(route.query.next)))

/** 限流提示文案，等待期间随倒计时更新 */
// 剩余等待秒数 > 0 时展示倒计时秒数，否则给保守的「稍后重试」文案
const rateLimitHint = computed(() =>
  retryAfter.value && retryAfter.value > 0
    ? `登录尝试过于频繁，请等待 ${retryAfter.value} 秒后重试`
    : '登录尝试过于频繁，请稍后重试',
)

// 读取查询参数的字符串值：兼容 Vue Router 的「数组」形态，非字符串一律返回 undefined
function readQuery(value: unknown): string | undefined {
  // 普通情况：查询参数就是字符串
  if (typeof value === 'string') {
    return value
  }
  // 同名参数出现多次时 Router 会给数组，取第一个字符串值
  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0]
  }
  // 未提供或类型异常：交给调用方走默认分支
  return undefined
}

/** 归一化 URL 上的 `reason`，未知取值一律忽略 */
function readReason(value: unknown): LoginReason | null {
  // 先取出字符串值，再白名单校验，防止被任意字符串注入到提示文案
  const reason = readQuery(value)
  // 仅接受已知的两种原因，其余视为未提供
  return reason === 'unavailable' || reason === 'server' ? reason : null
}

/** 启动 429 倒计时，结束后解除提交禁用并清理提示 */
function startCountdown(seconds: number | undefined): void {
  // 先清掉可能存在的旧定时器，避免多个倒计时叠加导致秒数跳动
  stopCountdown()
  // 服务端未给出有效秒数时采用兜底值，保证用户仍能看到明确的等待时长
  if (!seconds || seconds <= 0) {
    // 代理只返回 HTTP 日期或未提供 Retry-After 时，按保守的 30 秒处理
    retryAfter.value = 30
  } else {
    retryAfter.value = seconds
  }
  // 立即把限流文案挂到主错误条，让用户知道为什么点不动按钮
  errorMessage.value = rateLimitHint.value

  // 每秒递减一次剩余秒数，归零后解除限流并清除错误条
  countdownTimer = setInterval(() => {
    // 用 ?? 兜底为 0，避免 null 参与运算得到 NaN
    const remaining = (retryAfter.value ?? 0) - 1
    // 倒计时结束：停表、清空剩余秒数（解除按钮禁用）并撤掉提示
    if (remaining <= 0) {
      stopCountdown()
      retryAfter.value = null
      errorMessage.value = null
      return
    }
    // 尚未结束：更新秒数并同步刷新提示文案
    retryAfter.value = remaining
    errorMessage.value = rateLimitHint.value
  }, 1000)
}

// 停止倒计时并释放定时器句柄，供开始倒计时前与组件卸载时调用
function stopCountdown(): void {
  // 只有存在定时器时才清除，避免无意义调用
  if (countdownTimer !== null) {
    clearInterval(countdownTimer)
    countdownTimer = null
  }
}

// 组件卸载时清理定时器：防止离开登录页后定时器仍在后台跑
onBeforeUnmount(stopCountdown)

// 从彩蛋页返回登录：关闭游戏并把焦点送回账号输入框
async function returnToLogin() {
  // 退出彩蛋模式，模板随即切回登录卡片
  playing.value = false
  // 等登录表单渲染完成后再聚焦，否则元素还不存在
  await nextTick()
  // 可选链保护：输入框实例可能尚未就绪
  accountInput.value?.focus()
}

// 当前员工认证接口仅支持账号密码，其他入口不得生成模拟会话。
// 第三方登录占位：统一提示未接入，避免用户以为点击无效
function explainProvider(provider: string) {
  // 用 info 级全局消息说明该方式暂未开放，并引导改用员工账号密码
  ElMessage.info(`${provider}登录暂未接入，请使用员工账号和密码登录。`)
}

// 提交登录：串起「拦截重复提交 → 表单校验 → 彩蛋判定 → 调用登录 → 分类处理错误」
async function submit(): Promise<void> {
  // 彩蛋播放中、已在提交、或 429 等待期内一律直接返回，避免重复请求
  if (playing.value || submitting.value || (retryAfter.value ?? 0) > 0) {
    return
  }
  // 表单实例可能尚未挂载（极早期点击），拿不到就直接放弃本次提交
  const form = formRef.value
  if (!form) {
    return
  }
  // 进入提交态：禁用输入与按钮，防止用户改动或二次点击
  submitting.value = true
  // 清空上一轮的提示与门店字段错误，保证本次失败原因唯一
  errorMessage.value = null
  hotelFieldError.value = null
  try {
    // validate 失败会 reject，这里 catch 成 false，用统一分支处理校验不通过
    const valid = await form.validate().catch(() => false)
    // 校验不通过时直接返回，错误文案由 Element Plus 渲染在字段下方
    if (!valid) return

    // 仅打开本地游戏，不发起认证、不写会话，也不处理后台回跳。
    if (opensLittleDays(username.value, password.value)) {
      // 清空凭据：彩蛋口令不应留在输入框里被看到或自动填充
      username.value = ''
      password.value = ''
      // 切换到彩蛋模式，模板把整页替换成 LittleDays
      playing.value = true
      return
    }

    // 门店列表尚未加载或加载失败时为空串：不发 `hotelId`，由服务端按唯一账号处理
    await login(username.value.trim(), password.value, hotelId.value.trim() || undefined)
    // 登录成功给出正向反馈，然后跳转到安全校验过的目标页（replace 不留下登录页历史）
    ElMessage.success('登录成功')
    await router.replace(nextPath.value)
  } catch (error) {
    // 把任意异常归一化成 ApiError，便于统一判断 429 / 门店字段错误 / 其他业务错误
    const apiError = toApiError(error)
    // 429 的文案由 startCountdown 接管倒计时，其余原因用可指导操作的统一文案
    const limited = isRateLimited(apiError)
    // 非限流时才解析门店字段错误，避免两类提示同时出现
    const hotelError = limited ? null : hotelSelectionError(apiError)
    if (limited) {
      // 限流：按服务端给出的剩余秒数（或兜底 30 秒）启动倒计时并禁用提交
      startCountdown(apiError.retryAfterSeconds)
    } else if (hotelError) {
      // 字段可修正的错误挂在门店下拉下方，账号密码保持原样，用户改完门店可直接重试
      hotelFieldError.value = hotelError
      // 门店列表为空说明之前没加载成功：顺手重拉一次，让用户真的有选项可选
      if (hotels.value.length === 0) {
        void loadHotels()
      }
      // 焦点跟着提示走，键盘与读屏用户能立刻选店
      void focusHotelSelect()
    } else {
      // 其他失败（凭据错误、服务端故障等）：转成面向用户的指导性文案
      errorMessage.value = describeLoginError(apiError)
    }
  } finally {
    // 无论成功失败都退出提交态，恢复输入与按钮可用
    submitting.value = false
  }
}

/**
 * 会话恢复失败后允许用户重试。
 * 失败时只让警示卡随会话状态更新，不再叠加全局 toast，避免同一原因重复提示。
 * 重试后状态不再是 `error`（已认证或明确匿名）时，URL 上的 `reason` 一并清除，
 * 否则告警会停留在过期状态。
 */
async function retryRestore(): Promise<void> {
  // 重试进行中忽略重复点击，避免并发请求把会话状态写乱
  if (restoring.value) {
    return
  }
  // 进入重试态：按钮显示 loading
  restoring.value = true
  try {
    // 重新拉取会话：内部会更新全局 session 状态（authenticated / anonymous / error）
    await restoreSession()
    // 会话状态已经刷新，URL 上带入的原因不再代表现状
    const hadUrlReason = urlReason.value !== null
    // 清掉 URL 原因，让后续展示完全以内存会话状态为准
    urlReason.value = null
    // 直接读取最新会话状态（useSession 返回单例，能拿到刚才刷新的结果）
    const status = useSession().status
    if (status === 'authenticated') {
      // 已恢复登录：直接回跳目标页，URL 不保留 reason
      await router.replace(nextPath.value)
      return
    }
    // 状态已明确（不再是 error）但 URL 还挂着 reason：清掉参数，避免告警停留在过期状态
    if (status !== 'error' && hadUrlReason) {
      await clearReasonFromUrl()
    }
  } finally {
    // 结束重试态，按钮恢复可点击
    restoring.value = false
  }
}

/** 去掉 URL 上的 `reason`，只保留登录后仍需要的 `next` */
async function clearReasonFromUrl(): Promise<void> {
  // 重建查询对象：只保留安全的 next，其他参数（含 reason）一律丢弃
  const query: Record<string, string> = {}
  // 读取原始 next 参数
  const next = readQuery(route.query.next)
  // 只有通过安全校验的站内路径才保留，避免把恶意地址继续传递下去
  if (next && isSafeRedirectPath(next)) {
    query.next = next
  }
  // 用 replace 改写当前地址：不新增历史记录，用户按返回键不会回到带 reason 的地址
  await router.replace({ path: route.path, query })
}
</script>

<template>
  <!-- 彩蛋模式：命中特定账号密码组合时，用整屏小游戏替换登录卡片，关闭后回到登录表单 -->
  <LittleDays v-if="playing" @close="returnToLogin" />
  <!-- 正常登录页外壳：左品牌右表单；说明文案随「是否需要选择门店」动态切换 -->
  <StaffAccess
    v-else
    title="员工登录"
    title-id="login-title"
    :hint="
      showHotelSelect
        ? '使用员工账号登录。仅在多家门店有同名账号时需要选择门店。'
        : '请使用酒店分配的员工账号和密码登录。'
    "
  >
    <!-- 会话恢复失败警示卡：警告色 + 图标 + 不可关闭，附「重试读取会话」按钮 -->
    <ElAlert
      v-if="restoreFailed"
      class="login-card__alert login-card__restore"
      type="warning"
      :closable="false"
      show-icon
      :title="restoreNotice"
    >
      <!-- 重试按钮：重新拉取会话，loading 由 restoring 驱动，防止重复点击 -->
      <ElButton
        class="login-card__retry"
        size="small"
        type="primary"
        plain
        :loading="restoring"
        @click="retryRestore"
      >
        重试读取会话
      </ElButton>
    </ElAlert>

    <!-- 提交失败主错误条：只展示一条主提示（凭据错误 / 限流倒计时 / 服务端故障共用位置） -->
    <ElAlert
      v-if="errorMessage"
      class="login-card__alert login-card__submit-error"
      type="error"
      :closable="false"
      show-icon
      :title="errorMessage"
    />

    <!-- 登录表单：标签置顶、隐藏必填星号，回车/提交按钮统一走 submit -->
    <ElForm
      ref="formRef"
      class="login-form"
      :model="{ username, password, hotelId }"
      :rules="rules"
      label-position="top"
      hide-required-asterisk
      @submit.prevent="submit"
    >
      <!-- 员工账号字段：autocomplete=username 便于密码管理器回填，提交中禁用 -->
      <ElFormItem label="员工账号" prop="username">
        <ElInput
          ref="accountInput"
          v-model="username"
          autocomplete="username"
          placeholder="请输入员工账号"
          :disabled="submitting"
        />
      </ElFormItem>

      <!-- 密码字段：复用带显隐切换的 PasswordInput，autocomplete 用 current-password -->
      <ElFormItem label="密码" prop="password">
        <PasswordInput
          v-model="password"
          autocomplete="current-password"
          placeholder="请输入密码"
          :disabled="submitting"
        />
      </ElFormItem>

      <!-- 多家门店才需要选择；出现门店字段错误时也渲染，保证提示可见 -->
      <ElFormItem
        v-if="showHotelSelect || hotelFieldError !== null"
        label="门店"
        prop="hotelId"
        :error="hotelFieldError ?? undefined"
      >
        <!-- 选择是可选而非必填：唯一账号无需选择也能登录，选了就随请求生效 -->
        <ElSelect
          ref="hotelSelectRef"
          v-model="hotelId"
          class="login-form__hotel"
          aria-label="门店"
          placeholder="请选择门店"
          :disabled="submitting"
          @change="onHotelChange"
        >
          <!-- 按门店列表渲染选项：label 含「（已停用）」标注，value 用门店 id 作为提交值 -->
          <ElOption
            v-for="hotel in hotels"
            :key="hotel.id"
            :label="hotelLabel(hotel)"
            :value="hotel.id"
          />
        </ElSelect>
      </ElFormItem>

      <!-- 提交按钮：native-type=submit 让回车也能提交；限流等待期内一并禁用 -->
      <ElButton
        class="login-form__submit"
        type="primary"
        native-type="submit"
        :loading="submitting"
        :disabled="submitting || retryAfter !== null"
      >
        登录
      </ElButton>
    </ElForm>

    <!-- 其他登录方式占位区：当前后端只支持账号密码，点击统一提示未接入 -->
    <section class="providers" aria-label="其他方式">
      <!-- 分区标题：两侧用伪元素画出分隔线 -->
      <p>其他方式</p>
      <!-- 手机号验证码登录占位按钮：仅提示未接入，不发起任何请求 -->
      <button type="button" class="phone" @click="explainProvider('手机号验证码')">
        <span><img src="../assets/phone.svg" alt="" /></span>手机号验证码登录
      </button>
      <!-- Google 登录占位按钮：同样只提示未接入 -->
      <button type="button" @click="explainProvider('Google')">
        <img src="../assets/google.svg" alt="" />Google 登录
      </button>
      <!-- Apple ID 登录占位按钮：同样只提示未接入 -->
      <button type="button" @click="explainProvider('Apple ID')">
        <img src="../assets/apple.svg" alt="" />Apple ID 登录
      </button>
    </section>
    <!-- 底部链接插槽：提供「忘记密码」与「使用邀请码注册」两个次要入口 -->
    <template #links>
      <a href="/forgot-password">忘记密码</a>
      <a href="/register">使用邀请码注册</a>
    </template>
  </StaffAccess>
</template>

<style scoped>
/* 提示条贴近卡片内容：去掉 Element Plus 默认外边距，避免撑开卡片间距 */
.login-card__alert {
  margin: 0;
}

/* 警示卡内重试按钮与上文留出间距，避免文字与按钮贴在一起 */
.login-card__retry {
  margin-top: var(--space-2);
}

/* 门店下拉撑满整行宽度，与输入框视觉对齐 */
.login-form__hotel {
  width: 100%;
}

/* 其他登录方式区：两列网格排布 Google / Apple 两个按钮 */
.providers {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-3);
}

/* 分区标题与手机号按钮跨满整行，形成「标题 → 独占按钮 → 两列按钮」的层次 */
.providers p,
.phone {
  grid-column: 1 / -1;
}

/* 分区标题：用 flex 居中文字，并在两侧留出画分隔线的空间 */
.providers p {
  display: flex;
  color: var(--el-text-color-regular);
  align-items: center;
  gap: var(--space-3);
  padding-inline: 10px;
}

/* 标题左右各一条 1px 细线，构成「—— 其他方式 ——」的分隔效果 */
.providers p::before,
.providers p::after {
  content: '';
  flex: 1;
  height: 1px;
  background: #e2e8f0;
}

/* 其他方式按钮：48px 高度 + 描边样式，与主按钮保持同一触控尺度但不抢视觉焦点 */
.providers button {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 8px;
  min-height: 48px;
  padding: 4px;
  font: inherit;
  font-weight: 500;
  border-radius: var(--radius-container);
  border: 1px solid var(--el-border-color);
  background: var(--color-surface);
  color: var(--color-text);
  cursor: pointer;
}

/* 手机号图标容器：固定 20×20 让图标与文字基线对齐 */
.phone span {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
}

/* 其他方式按钮悬停：主色描边 + 极浅主色底，给出明确的交互反馈 */
.providers button:hover {
  border-color: var(--color-brand);
  background: var(--el-color-primary-light-9);
}

/* 超窄屏（≤360px）：两列按钮改为单列，避免文字被挤压换行 */
@media (max-width: 360px) {
  /* 单列堆叠，每个按钮独占一行 */
  .providers {
    grid-template-columns: 1fr;
  }
}
</style>
