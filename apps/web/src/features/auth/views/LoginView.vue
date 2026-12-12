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
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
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
import type { FormInstance, FormRules } from 'element-plus'

import { toApiError } from '@/shared/api-client'
import StaffAccess from '../components/StaffAccess.vue'
import PasswordInput from '../components/PasswordInput.vue'
import LittleDays from '../components/LittleDays.vue'
import { opensLittleDays } from '../little-days/entry'
import type { LoginReason } from '@/router/guard'
import { fetchPublicHotels } from '../api/public-hotels'
import type { PublicHotel } from '../api/types'
import {
  NETWORK_UNAVAILABLE_MESSAGE,
  SERVER_UNAVAILABLE_MESSAGE,
  describeLoginError,
  hotelSelectionError,
  isRateLimited,
} from '../login-error'
import { login, restoreSession, useSession } from '../session'
import { isSafeRedirectPath, safeRedirectPath } from '@/router/guard'

const router = useRouter()
const route = useRoute()
const session = useSession()

const formRef = ref<FormInstance>()
const username = ref('')
const password = ref('')
const submitting = ref(false)
const playing = ref(false)
const accountInput = ref<InstanceType<typeof ElInput>>()
const errorMessage = ref<string | null>(null)
/** 429 剩余等待秒数，倒计时结束后允许再次提交 */
const retryAfter = ref<number | null>(null)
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
  return hotel.enabled ? hotel.name : `${hotel.name}（已停用）`
}

/**
 * 读取公开门店列表（含停用门店）。
 * 这是登录的辅助信息，失败时静默降级（不带 `hotelId`），不能阻塞登录。
 */
async function loadHotels(): Promise<void> {
  try {
    const items = await fetchPublicHotels({ includeDisabled: true })
    hotels.value = items
    // 保留仍然有效的选择；只有唯一门店时归属明确，直接带上它，多家时保持「未选择」
    const stillValid = items.some((hotel) => hotel.id === hotelId.value)
    if (!stillValid) {
      hotelId.value = defaultHotelId(items)
    }
  } catch {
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
  const only = items.length === 1 ? items[0] : undefined
  return only?.enabled ? only.id : ''
}

/** 把焦点送到门店下拉：用户看到「请选择门店」后可直接操作，不必自己找控件 */
async function focusHotelSelect(): Promise<void> {
  await nextTick()
  hotelSelectRef.value?.focus()
}

/** 选择门店即视为已修正字段错误，避免旧提示继续挂在下拉下方 */
function onHotelChange(value: unknown): void {
  if (typeof value === 'string' && value.length > 0) {
    hotelFieldError.value = null
  }
}

onMounted(() => {
  void loadHotels()
})

let countdownTimer: ReturnType<typeof setInterval> | null = null

/**
 * 会话恢复失败原因。
 * 进入页面时优先采用守卫写入 URL 的 `reason`；重试后以内存会话状态为准，
 * 因此「500 → 提示服务不可用 → 重试得到 401」时告警会随状态一起消失，不会残留。
 */
const urlReason = ref<LoginReason | null>(readReason(route.query.reason))
const restoreReason = computed<LoginReason | null>(() => {
  if (urlReason.value) {
    return urlReason.value
  }
  if (session.status !== 'error') {
    return null
  }
  // 会话仍在失败态时，按失败归类决定文案：网络层 vs 服务端
  return session.errorKind === 'network' ? 'unavailable' : 'server'
})
const restoreFailed = computed(() => restoreReason.value !== null)

/** 警示卡文案：连不上服务 vs 服务暂时不可用，两种都给重试入口 */
const restoreNotice = computed(() =>
  restoreReason.value === 'unavailable' ? NETWORK_UNAVAILABLE_MESSAGE : SERVER_UNAVAILABLE_MESSAGE,
)

const rules: FormRules = {
  username: [{ required: true, whitespace: true, message: '请输入账号', trigger: 'blur' }],
  password: [{ required: true, message: '请输入密码', trigger: 'blur' }],
}

const nextPath = computed(() => safeRedirectPath(readQuery(route.query.next)))

/** 限流提示文案，等待期间随倒计时更新 */
const rateLimitHint = computed(() =>
  retryAfter.value && retryAfter.value > 0
    ? `登录尝试过于频繁，请等待 ${retryAfter.value} 秒后重试`
    : '登录尝试过于频繁，请稍后重试',
)

function readQuery(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value
  }
  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0]
  }
  return undefined
}

/** 归一化 URL 上的 `reason`，未知取值一律忽略 */
function readReason(value: unknown): LoginReason | null {
  const reason = readQuery(value)
  return reason === 'unavailable' || reason === 'server' ? reason : null
}

/** 启动 429 倒计时，结束后解除提交禁用并清理提示 */
function startCountdown(seconds: number | undefined): void {
  stopCountdown()
  if (!seconds || seconds <= 0) {
    // 代理只返回 HTTP 日期或未提供 Retry-After 时，按保守的 30 秒处理
    retryAfter.value = 30
  } else {
    retryAfter.value = seconds
  }
  errorMessage.value = rateLimitHint.value

  countdownTimer = setInterval(() => {
    const remaining = (retryAfter.value ?? 0) - 1
    if (remaining <= 0) {
      stopCountdown()
      retryAfter.value = null
      errorMessage.value = null
      return
    }
    retryAfter.value = remaining
    errorMessage.value = rateLimitHint.value
  }, 1000)
}

function stopCountdown(): void {
  if (countdownTimer !== null) {
    clearInterval(countdownTimer)
    countdownTimer = null
  }
}

onBeforeUnmount(stopCountdown)

async function returnToLogin() {
  playing.value = false
  await nextTick()
  accountInput.value?.focus()
}

// 当前员工认证接口仅支持账号密码，其他入口不得生成模拟会话。
function explainProvider(provider: string) {
  ElMessage.info(`${provider}登录暂未接入，请使用员工账号和密码登录。`)
}

async function submit(): Promise<void> {
  if (playing.value || submitting.value || (retryAfter.value ?? 0) > 0) {
    return
  }
  const form = formRef.value
  if (!form) {
    return
  }
  submitting.value = true
  errorMessage.value = null
  hotelFieldError.value = null
  try {
    const valid = await form.validate().catch(() => false)
    if (!valid) return

    // 仅打开本地游戏，不发起认证、不写会话，也不处理后台回跳。
    if (opensLittleDays(username.value, password.value)) {
      username.value = ''
      password.value = ''
      playing.value = true
      return
    }

    // 门店列表尚未加载或加载失败时为空串：不发 `hotelId`，由服务端按唯一账号处理
    await login(username.value.trim(), password.value, hotelId.value.trim() || undefined)
    ElMessage.success('登录成功')
    await router.replace(nextPath.value)
  } catch (error) {
    const apiError = toApiError(error)
    // 429 的文案由 startCountdown 接管倒计时，其余原因用可指导操作的统一文案
    const limited = isRateLimited(apiError)
    const hotelError = limited ? null : hotelSelectionError(apiError)
    if (limited) {
      startCountdown(apiError.retryAfterSeconds)
    } else if (hotelError) {
      // 字段可修正的错误挂在门店下拉下方，账号密码保持原样，用户改完门店可直接重试
      hotelFieldError.value = hotelError
      if (hotels.value.length === 0) {
        void loadHotels()
      }
      // 焦点跟着提示走，键盘与读屏用户能立刻选店
      void focusHotelSelect()
    } else {
      errorMessage.value = describeLoginError(apiError)
    }
  } finally {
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
  if (restoring.value) {
    return
  }
  restoring.value = true
  try {
    await restoreSession()
    // 会话状态已经刷新，URL 上带入的原因不再代表现状
    const hadUrlReason = urlReason.value !== null
    urlReason.value = null
    const status = useSession().status
    if (status === 'authenticated') {
      // 已恢复登录：直接回跳目标页，URL 不保留 reason
      await router.replace(nextPath.value)
      return
    }
    if (status !== 'error' && hadUrlReason) {
      await clearReasonFromUrl()
    }
  } finally {
    restoring.value = false
  }
}

/** 去掉 URL 上的 `reason`，只保留登录后仍需要的 `next` */
async function clearReasonFromUrl(): Promise<void> {
  const query: Record<string, string> = {}
  const next = readQuery(route.query.next)
  if (next && isSafeRedirectPath(next)) {
    query.next = next
  }
  await router.replace({ path: route.path, query })
}
</script>

<template>
  <LittleDays v-if="playing" @close="returnToLogin" />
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
    <ElAlert
      v-if="restoreFailed"
      class="login-card__alert login-card__restore"
      type="warning"
      :closable="false"
      show-icon
      :title="restoreNotice"
    >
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

    <ElAlert
      v-if="errorMessage"
      class="login-card__alert login-card__submit-error"
      type="error"
      :closable="false"
      show-icon
      :title="errorMessage"
    />

    <ElForm
      ref="formRef"
      class="login-form"
      :model="{ username, password, hotelId }"
      :rules="rules"
      label-position="top"
      hide-required-asterisk
      @submit.prevent="submit"
    >
      <ElFormItem label="员工账号" prop="username">
        <ElInput
          ref="accountInput"
          v-model="username"
          autocomplete="username"
          placeholder="请输入员工账号"
          :disabled="submitting"
        />
      </ElFormItem>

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
          <ElOption
            v-for="hotel in hotels"
            :key="hotel.id"
            :label="hotelLabel(hotel)"
            :value="hotel.id"
          />
        </ElSelect>
      </ElFormItem>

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

    <section class="providers" aria-label="其他方式">
      <p>其他方式</p>
      <button type="button" class="phone" @click="explainProvider('手机号验证码')">
        <span><img src="../assets/phone.svg" alt="" /></span>手机号验证码登录
      </button>
      <button type="button" @click="explainProvider('Google')">
        <img src="../assets/google.svg" alt="" />Google 登录
      </button>
      <button type="button" @click="explainProvider('Apple ID')">
        <img src="../assets/apple.svg" alt="" />Apple ID 登录
      </button>
    </section>
    <template #links>
      <a href="/forgot-password">忘记密码</a>
      <a href="/register">使用邀请码注册</a>
    </template>
  </StaffAccess>
</template>

<style scoped>
.login-card__alert {
  margin: 0;
}

.login-card__retry {
  margin-top: var(--space-2);
}

.login-form__hotel {
  width: 100%;
}

.providers {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-3);
}

.providers p,
.phone {
  grid-column: 1 / -1;
}

.providers p {
  display: flex;
  color: var(--el-text-color-regular);
  align-items: center;
  gap: var(--space-3);
  padding-inline: 10px;
}

.providers p::before,
.providers p::after {
  content: '';
  flex: 1;
  height: 1px;
  background: #e2e8f0;
}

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

.phone span {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
}

.providers button:hover {
  border-color: var(--color-brand);
  background: var(--el-color-primary-light-9);
}

@media (max-width: 360px) {
  .providers {
    grid-template-columns: 1fr;
  }
}
</style>
