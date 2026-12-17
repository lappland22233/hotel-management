<script setup lang="ts">
/**
 * 新建预订独立页 `/admin/reservations/new`（`reservation:manage`）。
 *
 * 三段式分组卡片：选择房型 → 日期与人数 → 联系人；
 * 右侧（窄屏置底）实时摘要：房晚数、每晚参考价、估算总价与所选区间是否还有房。
 *
 * 可售判断走公开接口 `GET /public/room-types?checkinDate&checkoutDate` 的 `available`：
 * 售罄只做提示，仍允许提交，最终由服务端裁决（重复预订由服务端返回 409/业务码）。
 * 提交带幂等键；失败回填 `fieldErrors` 且保留已填内容。
 */
// 组合式 API：computed 派生摘要数据，reactive 承载表单，ref 保存加载/提交等状态，watch 响应联动
import { computed, onMounted, reactive, ref, watch } from 'vue'
// 路由实例：提交成功后跳回列表页，也给「返回列表 / 取消」按钮提供跳转能力
import { useRouter } from 'vue-router'
// 按需引入 Element Plus：提示条、按钮、日期区间、表单与表单项、输入框、数字输入、轻提示、下拉与选项、标签
import {
  ElAlert,
  ElButton,
  ElDatePicker,
  ElForm,
  ElFormItem,
  ElInput,
  ElInputNumber,
  ElMessage,
  ElOption,
  ElSelect,
  ElTag,
} from 'element-plus'
// 仅类型导入：表单实例（用于调用 validate）与表单校验规则类型
import type { FormInstance, FormRules } from 'element-plus'

// 异步区块容器：房型加载的骨架、失败重试与「没有房型」空态统一由它渲染
import AsyncSection from '@/shared/AsyncSection.vue'
// 金额展示组件：按房型记账币种渲染每晚单价与估算总价
import MoneyText from '@/shared/MoneyText.vue'
// 异常归一化：把接口错误转成 { code, message, fieldErrors }，用于回填字段级错误
import { describeSubmitFailure } from '@/shared/form-errors'
// 日期工具：countNights 计算房晚数，hotelToday 取门店时区的今天
import { countNights, hotelToday } from '@/shared/hotel-date'
// 金额格式化：把「分」按币种渲染成带符号的字符串，用于下拉选项文案
import { formatCurrency } from '@/shared/money'
// 接口封装：创建预订、按区间查公开房态、查询后台房型列表
import { createReservation, fetchPublicRoomTypes, fetchRoomTypes } from '../api/admin-api'
// 幂等键闸门：同一份提交内容复用同一个键，防止网络重试造成重复预订
import { createIdempotencyGate } from '../api/idempotency'
// 类型：后台房型视图对象、创建预订的请求体结构
import type { AdminRoomType, ReservationInput } from '../api/types'
// 订阅门店切换事件：顶栏换店后需要重载房型并重新判断房态
import { watchCurrentHotel } from '../hotel-store'

// 路由实例，供提交成功跳转与取消返回使用
const router = useRouter()

// 可预订的房型列表，同时作为下拉选项与摘要数据源
const roomTypes = ref<AdminRoomType[]>([])
// 房型列表是否在加载：驱动 AsyncSection 的骨架与按钮禁用
const loading = ref(false)
// 房型加载失败的提示文案；为 null 表示无错误
const loadError = ref<string | null>(null)

// ElForm 实例引用：提交前调用 validate() 做统一校验
const formRef = ref<FormInstance>()
// 是否正在提交：防止重复点击并禁用表单控件
const submitting = ref(false)
// 表单级错误横幅文案（例如 409 冲突、网络异常）
const errorMessage = ref<string | null>(null)
// 字段级错误：键为字段名，值为服务端返回的错误文案，透传给 ElFormItem 的 error
const fieldErrors = ref<Record<string, string>>({})

/** 日期区间：`[入住日, 离店日]`，由 `ElDatePicker` 的 range 模式产出 */
const dateRange = ref<string[] | null>(null)

// 表单模型：随输入实时更新，提交时由 buildPayload 裁剪成请求体
const form = reactive<{
  // 所选房型 id，与房型列表的 id 对应，提交时作为 roomTypeId
  roomTypeId: string
  // 入住人数，必须为正整数且不超过房型容量
  guestCount: number
  // 联系人姓名，提交前会去除首尾空白
  contactName: string
  // 联系电话，提交前会去除首尾空白
  contactPhone: string
}>({
  // 初始未选房型，房型列表加载完成后自动选中第一项
  roomTypeId: '',
  // 默认 1 位住客，最小合法值，避免用户漏填
  guestCount: 1,
  // 联系人初始为空，由必填规则强制填写
  contactName: '',
  // 联系电话初始为空，由必填与格式规则共同校验
  contactPhone: '',
})

/** 同一内容重试复用同一个幂等键，内容变化后换新键 */
const gate = createIdempotencyGate()

// 入住日：取区间第一项，未选日期时为空串，供房态查询与摘要展示
const checkinDate = computed(() => dateRange.value?.[0] ?? '')
// 离店日：取区间第二项，未选日期时为空串
const checkoutDate = computed(() => dateRange.value?.[1] ?? '')
// 房晚数：由日期工具计算，区间缺失或逆序时为 0 或负数，用于总价与房态前置判断
const nights = computed(() => countNights(checkinDate.value, checkoutDate.value))

// 当前选中的房型对象：从列表中按 id 查找，未选或已不存在时为 null
const selectedRoomType = computed(
  () => roomTypes.value.find((item) => item.id === form.roomTypeId) ?? null,
)

/** 每晚参考价与记账币种 */
const nightlyRateCents = computed(() => selectedRoomType.value?.nightlyRateCents ?? 0)
const currency = computed(() => selectedRoomType.value?.currency ?? 'CNY')

/** 估算总价（分）：每晚价格 × 房晚数，仅作参考，最终以酒店确认为准 */
const estimatedTotalCents = computed(() =>
  nights.value > 0 ? nightlyRateCents.value * nights.value : null,
)

/** 房型 id → 所选区间是否可售（`null` 表示接口未给出该房型） */
const availability = ref<Record<string, boolean>>({})
// 房态是否在查询：用于摘要区显示「正在查询…」文案
const availabilityLoading = ref(false)
// 房态查询失败的提示；失败只降级提示，不阻断提交
const availabilityError = ref<string | null>(null)

// 当前所选房型在区间内的可售状态：未知（未选/接口未返回）为 null，否则 true / false
const selectedAvailable = computed<boolean | null>(() => {
  const id = form.roomTypeId
  if (!id || !(id in availability.value)) {
    return null
  }
  return availability.value[id] ?? null
})

// 房态文案：按「查询中 → 查询失败 → 未选日期 → 有房/无房」的优先级给出人话提示
const availabilityText = computed(() => {
  if (availabilityLoading.value) {
    return '正在查询该区间的房态…'
  }
  if (availabilityError.value) {
    return '房态查询失败，可在提交后由服务端裁决'
  }
  if (selectedAvailable.value === null) {
    return '选择日期后可判断是否还有房'
  }
  return selectedAvailable.value ? '所选区间还有房' : '所选区间已无房，仍可提交由后端裁决'
})

// 房态色调：映射到样式中的 data-tone，可售/售罄/未知分别用不同颜色
const availabilityTone = computed<'available' | 'maintenance' | 'muted'>(() => {
  if (selectedAvailable.value === null) {
    return 'muted'
  }
  return selectedAvailable.value ? 'available' : 'maintenance'
})

/** 下拉选项文案只能用字符串：价格按记录本币原样展示，折算后的价格见右侧摘要 */
function roomTypeOptionLabel(item: AdminRoomType): string {
  // 基础文案：房型名 + 最大入住人数 + 每晚参考价（按房型自身币种格式化）
  const base = `${item.name}（最多 ${item.capacity} 人，${formatCurrency(
    item.nightlyRateCents,
    item.currency,
  )}／晚）`
  // 读取该房型在所选区间的可售状态，未查询时为 undefined
  const available = availability.value[item.id]
  // 明确售罄时追加提示，让用户在下拉里就能避开满房房型
  if (available === false) {
    return `${base}·所选日期已售罄`
  }
  return base
}

// 加载可预订房型（一次取 100 条足够覆盖单店房型），并在首次加载后默认选中第一项
async function loadRoomTypes(): Promise<void> {
  loading.value = true
  loadError.value = null
  try {
    // 后台房型接口分页查询，取第一页全部房型供下拉使用
    const result = await fetchRoomTypes({ page: 1, pageSize: 100 })
    roomTypes.value = result.items
    // 首次进入或原选择已失效时，默认选中第一项，减少一次点击
    if (!form.roomTypeId && result.items.length > 0) {
      form.roomTypeId = result.items[0]?.id ?? ''
    }
  } catch (error) {
    // 失败时保留可读文案并清空列表，由 AsyncSection 渲染错误态与重试按钮
    loadError.value = describeSubmitFailure(error).message
    roomTypes.value = []
  } finally {
    // 无论成功失败都结束加载态
    loading.value = false
  }
}

/**
 * 查询所选区间的可售情况。
 * 日期不完整或区间非法时不发请求，避免公开接口返回 400；
 * 查询失败只降级为提示，不阻断提交。
 */
async function loadAvailability(): Promise<void> {
  // 房晚数不为正说明区间缺失或逆序：清空房态并直接返回，不发无效请求
  if (nights.value <= 0) {
    availability.value = {}
    availabilityError.value = null
    return
  }
  availabilityLoading.value = true
  availabilityError.value = null
  try {
    // 公开房态接口：按入住/离店区间返回各房型是否可售
    const result = await fetchPublicRoomTypes({
      checkinDate: checkinDate.value,
      checkoutDate: checkoutDate.value,
      page: 1,
      pageSize: 100,
    })
    // 先构建新映射再整体赋值，避免逐个写入触发多次响应式更新
    const next: Record<string, boolean> = {}
    for (const item of result.items) {
      next[item.id] = item.available !== false
    }
    availability.value = next
  } catch (error) {
    // 房态查询失败不阻断下单：清空状态并记录提示，交由服务端最终裁决
    availability.value = {}
    availabilityError.value = describeSubmitFailure(error).message
  } finally {
    availabilityLoading.value = false
  }
}

// 日期变化即重新查询房态，保证「是否还有房」与所选区间始终一致
watch([checkinDate, checkoutDate], () => void loadAvailability())

/** 人数上限跟随房型容量 */
watch(selectedRoomType, (roomType) => {
  // 换到容量更小的房型时把人数压回上限，避免提交一个必然被拒的请求
  if (roomType && form.guestCount > roomType.capacity) {
    form.guestCount = roomType.capacity
  }
})

// 表单校验规则：房型必选、人数为 1..容量 的整数、联系人必填、电话必填且格式合法
const rules: FormRules = {
  // 房型：必选，选择变化时立即校验
  roomTypeId: [{ required: true, message: '请选择房型', trigger: 'change' }],
  guestCount: [
    {
      // 自定义校验：先判整数与下界，再结合所选房型的容量判上界，错误信息区分两种原因
      validator: (_rule, value: number, callback) => {
        if (!Number.isInteger(value) || value < 1) {
          callback(new Error('入住人数需为不小于 1 的整数'))
          return
        }
        const roomType = selectedRoomType.value
        if (roomType && value > roomType.capacity) {
          callback(new Error(`该房型最多入住 ${roomType.capacity} 人`))
          return
        }
        callback()
      },
      trigger: 'change',
    },
  ],
  // 联系人姓名：必填，失焦时校验
  contactName: [{ required: true, message: '请输入联系人', trigger: 'blur' }],
  contactPhone: [
    { required: true, message: '请输入联系电话', trigger: 'blur' },
    { pattern: /^[\d+\-\s()]{5,20}$/, message: '请输入有效的联系电话', trigger: 'blur' },
  ],
}

/** 日期区间单独校验：区间缺失、逆序都直接拦下 */
function validateDates(): boolean {
  // 区间不完整或房晚数非正（离店不晚于入住）时，写入字段级错误并阻止提交
  if (!checkinDate.value || !checkoutDate.value || nights.value <= 0) {
    fieldErrors.value = {
      ...fieldErrors.value,
      checkoutDate: '请选择有效的入住与离店日期（离店日必须晚于入住日）',
    }
    return false
  }
  return true
}

// 组装提交体：人数取整，姓名与电话去首尾空白，日期取自区间，避免把脏数据发给后端
function buildPayload(): ReservationInput {
  return {
    roomTypeId: form.roomTypeId,
    checkinDate: checkinDate.value,
    checkoutDate: checkoutDate.value,
    guestCount: Math.trunc(form.guestCount),
    contactName: form.contactName.trim(),
    contactPhone: form.contactPhone.trim(),
  }
}

// 提交创建预订：表单校验 + 日期校验通过后调用接口，失败回填字段错误并保留已填内容
async function submit(): Promise<void> {
  // 防重入：提交中直接返回，避免双击生成两笔订单
  if (submitting.value) {
    return
  }
  fieldErrors.value = {}
  errorMessage.value = null
  // ElForm 校验：catch 把「校验失败」统一转成 false，避免未处理的 Promise 拒绝
  const valid = await formRef.value?.validate().catch(() => false)
  // 表单校验或日期校验任一失败即停止，错误已由各自分支展示
  if (!valid || !validateDates()) {
    return
  }

  submitting.value = true
  try {
    const payload = buildPayload()
    // 同一份内容重试复用同一幂等键，避免重复占用库存
    await createReservation(payload, gate(JSON.stringify(payload)))
    // 本单已落地，作废该键：下一次业务提交必须换新键（否则会被当成重放）
    gate.reset()
    ElMessage.success('预订已创建')
    await router.replace('/admin/reservations')
  } catch (error) {
    // 失败时回填字段级错误与横幅文案，表单内容保持不动，用户可直接修正后重试
    const failure = describeSubmitFailure(error)
    fieldErrors.value = failure.fieldErrors
    errorMessage.value = failure.message
  } finally {
    // 无论成败都恢复可提交状态
    submitting.value = false
  }
}

/** 顶栏切换门店后重载房型并重新判断可售 */
watchCurrentHotel(() => {
  void (async () => {
    // 先拿到新门店的房型列表，再按其房型 id 查询区间房态（顺序不可颠倒）
    await loadRoomTypes()
    await loadAvailability()
  })()
})

// 首屏加载房型列表；房态要等日期与房型就绪后再由 watch 触发
onMounted(() => void loadRoomTypes())

// 门店时区的今天，用于摘要脚注说明「今天」是哪天，避免用户误判日期
const today = hotelToday()
// 空态判定：加载结束、无错误且房型列表为空时提示先建房型
const isEmpty = computed(() => !loading.value && !loadError.value && roomTypes.value.length === 0)
</script>

<template>
  <section class="reservation-new">
    <!-- 页头：标题/说明与返回按钮左右分布，窄屏自动换行 -->
    <header class="reservation-new__header">
      <!-- 标题与说明的组合容器：与右侧返回按钮分列页头两端 -->
      <div>
        <!-- 页面主标题：声明当前操作为新建预订 -->
        <h2 class="reservation-new__title">新建预订</h2>
        <!-- 填写引导：说明三段式流程与右侧摘要的实时联动 -->
        <p class="reservation-new__hint">
          依次选择房型、入住区间与联系人；右侧摘要会实时估算房晚与总价。
        </p>
      </div>
      <!-- 返回列表：提交中禁用，避免离开页面丢失进行中的请求结果 -->
      <ElButton :disabled="submitting" @click="router.push('/admin/reservations')">
        返回列表
      </ElButton>
    </header>

    <!-- 两栏布局：左侧表单，右侧粘性摘要；窄屏时摘要置底 -->
    <div class="reservation-new__layout">
      <!-- 表单容器：绑定 model 与 rules，回车提交走 @submit.prevent 避免页面刷新 -->
      <ElForm
        ref="formRef"
        class="reservation-new__form"
        :model="form"
        :rules="rules"
        label-position="top"
        @submit.prevent="submit"
      >
        <!-- 房型区块包在异步容器内：房型依赖接口，需处理加载/失败/空列表三种情况 -->
        <AsyncSection
          :loading="loading"
          :error="loadError"
          :empty="isEmpty"
          empty-text="还没有可用房型，请先在「房型」页新建"
          :on-retry="loadRoomTypes"
        >
          <!-- 第 1 段卡片：选择房型；aria-labelledby 关联标题以便读屏软件播报分段 -->
          <section
            class="surface-card reservation-form__card"
            aria-labelledby="reservation-room-type"
          >
            <!-- 分段标题：第 1 步选择房型，id 供卡片 aria-labelledby 引用 -->
            <h3 id="reservation-room-type" class="reservation-form__title">1. 选择房型</h3>

            <!-- 房型下拉项：prop 与 rules 对应，error 用于展示服务端字段级错误 -->
            <ElFormItem label="房型" prop="roomTypeId" :error="fieldErrors.roomTypeId">
              <!-- 房型选择：支持搜索过滤，选项文案包含容量与价格，售罄会在文案中标注 -->
              <ElSelect v-model="form.roomTypeId" placeholder="请选择房型" filterable>
                <!-- 房型选项：label 含名称、容量与单价（售罄时追加提示），value 用房型 id 供提交使用 -->
                <ElOption
                  v-for="item in roomTypes"
                  :key="item.id"
                  :label="roomTypeOptionLabel(item)"
                  :value="item.id"
                />
              </ElSelect>
            </ElFormItem>

            <!-- 房型详情：选中后才渲染，帮助用户核对价格、容量与床型，再决定日期 -->
            <dl v-if="selectedRoomType" class="reservation-form__meta">
              <!-- 每晚参考价信息项：对应 dl 中的一个「名称 + 数值」组合 -->
              <div>
                <!-- 指标名：该房型的每晚挂牌参考价 -->
                <dt>每晚参考价</dt>
                <!-- 指标值容器：按房型记账币种渲染单价，仅作下单参考 -->
                <dd>
                  <!-- 单价按房型记账币种展示，不做跨币种换算，作为下单参考 -->
                  <MoneyText
                    :amount-cents="selectedRoomType.nightlyRateCents"
                    :currency="selectedRoomType.currency"
                  />
                </dd>
              </div>
              <!-- 可住人数信息项：约束入住人数输入的上限依据 -->
              <div>
                <!-- 指标名：房型允许入住的成人数上限 -->
                <dt>可住人数</dt>
                <!-- 指标值：容量数字，提示用户核对人数是否超过上限 -->
                <dd>{{ selectedRoomType.capacity }} 人</dd>
              </div>
              <!-- 床型信息项：供客人判断是否符合入住需求 -->
              <div>
                <!-- 指标名：房型配置的床型描述 -->
                <dt>床型</dt>
                <!-- 指标值：床型文本（如大床/双床），来自房型主数据 -->
                <dd>{{ selectedRoomType.bedType }}</dd>
              </div>
              <!-- 可售状态信息项：所选区间内该房型是否还有库存 -->
              <div>
                <!-- 指标名：可售 -->
                <dt>可售</dt>
                <!-- 指标值容器：房态标签，颜色随可售 / 售罄 / 待确认切换 -->
                <dd>
                  <!-- 房态标签：未知显示 info「待确认」，可售 success，售罄 danger -->
                  <ElTag
                    :type="
                      selectedAvailable === null ? 'info' : selectedAvailable ? 'success' : 'danger'
                    "
                    disable-transitions
                  >
                    {{
                      selectedAvailable === null ? '待确认' : selectedAvailable ? '可售' : '已售罄'
                    }}
                  </ElTag>
                </dd>
              </div>
            </dl>
          </section>

          <!-- 第 2 段卡片：日期与人数 -->
          <section class="surface-card reservation-form__card" aria-labelledby="reservation-dates">
            <!-- 分段标题：第 2 步填写入住区间与入住人数 -->
            <h3 id="reservation-dates" class="reservation-form__title">2. 日期与人数</h3>

            <!-- 两列自适应网格：区间选择与人数输入并排，窄屏自动折行 -->
            <div class="reservation-form__grid">
              <!-- 入住区间：prop 用 checkinDate 占位（实际校验在 validateDates 中做日期联动） -->
              <ElFormItem label="入住区间" prop="checkinDate" :error="fieldErrors.checkinDate">
                <!-- 区间选择器：v-model 绑定数组，value-format 保证与接口参数格式一致；提交中禁用 -->
                <ElDatePicker
                  v-model="dateRange"
                  type="daterange"
                  value-format="YYYY-MM-DD"
                  format="YYYY-MM-DD"
                  start-placeholder="入住日"
                  end-placeholder="离店日"
                  range-separator="→"
                  :disabled="submitting"
                />
              </ElFormItem>

              <!-- 入住人数：max 跟随房型容量，step-strictly 保证只能取整数 -->
              <ElFormItem label="入住人数" prop="guestCount" :error="fieldErrors.guestCount">
                <!-- 数字输入：最小值 1、上限取房型容量（未选房型按 20 兜底），step-strictly 保证只能取整数 -->
                <ElInputNumber
                  v-model="form.guestCount"
                  :min="1"
                  :max="selectedRoomType?.capacity ?? 20"
                  :step="1"
                  step-strictly
                  :disabled="submitting"
                />
              </ElFormItem>
            </div>

            <!-- 日期错误横幅：仅有 checkoutDate 字段错误时出现，说明区间非法原因 -->
            <ElAlert
              v-if="fieldErrors.checkoutDate"
              class="reservation-form__alert"
              type="warning"
              :closable="false"
              show-icon
              :title="fieldErrors.checkoutDate"
            />
          </section>
        </AsyncSection>

        <!-- 第 3 段卡片：联系人信息（不依赖房型接口，始终可填写） -->
        <section class="surface-card reservation-form__card" aria-labelledby="reservation-contact">
          <!-- 分段标题：第 3 步填写联系人信息 -->
          <h3 id="reservation-contact" class="reservation-form__title">3. 联系人</h3>

          <!-- 两列网格：联系人与电话并排，窄屏自动折行 -->
          <div class="reservation-form__grid">
            <!-- 联系人姓名：必填，最长 40 字，提交中禁用防止改动提交中的数据 -->
            <ElFormItem label="联系人" prop="contactName" :error="fieldErrors.contactName">
              <!-- 姓名输入：v-model 同步 form.contactName，maxlength 40 与服务端长度约束一致 -->
              <ElInput
                v-model="form.contactName"
                placeholder="请输入客人姓名"
                maxlength="40"
                :disabled="submitting"
              />
            </ElFormItem>

            <!-- 联系电话：必填并校验数字/加号/横线/空格/括号，最长 20 字 -->
            <ElFormItem label="联系电话" prop="contactPhone" :error="fieldErrors.contactPhone">
              <!-- 电话输入：v-model 同步 form.contactPhone，配合 rules 中的正则做格式校验 -->
              <ElInput
                v-model="form.contactPhone"
                placeholder="请输入客人电话"
                maxlength="20"
                :disabled="submitting"
              />
            </ElFormItem>
          </div>
        </section>

        <!-- 提交失败横幅：展示 409 冲突、网络异常等表单级错误，不关闭以便用户看清原因 -->
        <ElAlert
          v-if="errorMessage"
          class="reservation-form__alert"
          type="error"
          :closable="false"
          show-icon
          :title="errorMessage"
        />

        <!-- 操作区：右对齐的取消与创建按钮 -->
        <div class="reservation-new__actions">
          <!-- 取消：提交中禁用，直接返回预订列表，不保存草稿 -->
          <ElButton :disabled="submitting" @click="router.push('/admin/reservations')"
            >取消</ElButton
          >
          <!-- 创建预订：提交中显示 loading，点击触发 submit（表单内提交也走同一函数） -->
          <ElButton type="primary" :loading="submitting" @click="submit">创建预订</ElButton>
        </div>
      </ElForm>

      <!-- 侧栏实时摘要：粘性定位，随时对照房型、区间、房晚与估算总价 -->
      <aside class="surface-card reservation-summary" aria-labelledby="reservation-summary">
        <!-- 摘要标题：id 供 aside 的 aria-labelledby 引用 -->
        <h3 id="reservation-summary" class="reservation-form__title">实时摘要</h3>

        <!-- 摘要列表：逐项列出房型、区间、房晚、单价、估算总价与房态 -->
        <dl class="reservation-summary__list">
          <!-- 房型信息项：回显当前选中的房型 -->
          <div>
            <!-- 指标名：房型 -->
            <dt>房型</dt>
            <!-- 指标值：房型名称，未选择时给出「尚未选择」提示 -->
            <dd>{{ selectedRoomType?.name ?? '尚未选择' }}</dd>
          </div>
          <!-- 入住区间信息项：回显入住日到离店日 -->
          <div>
            <!-- 指标名：入住区间 -->
            <dt>入住区间</dt>
            <!-- 未选日期时用破折号占位，保持摘要结构稳定 -->
            <dd>{{ checkinDate || '—' }} → {{ checkoutDate || '—' }}</dd>
          </div>
          <!-- 房晚数信息项：估算总价的计算依据 -->
          <div>
            <!-- 指标名：房晚数 -->
            <dt>房晚数</dt>
            <!-- 指标值：房晚数，随日期选择实时变化 -->
            <dd class="reservation-summary__value">{{ nights }} 晚</dd>
          </div>
          <!-- 每晚参考价信息项（摘要视角，与上方房型详情同源） -->
          <div>
            <!-- 指标名：每晚参考价 -->
            <dt>每晚参考价</dt>
            <!-- 指标值容器：有选中房型时显示单价，否则显示占位 -->
            <dd>
              <!-- 有选中房型时展示其单价，否则显示占位破折号 -->
              <MoneyText
                v-if="selectedRoomType"
                :amount-cents="nightlyRateCents"
                :currency="currency"
              />
              <!-- 未选房型时的占位破折号，保持列表结构与对齐 -->
              <span v-else>—</span>
            </dd>
          </div>
          <!-- 估算总价信息项：单价乘以房晚数的预估金额 -->
          <div>
            <!-- 指标名：估算总价 -->
            <dt>估算总价</dt>
            <!-- 指标值容器：数值使用等宽数字，避免实时变化时宽度抖动 -->
            <dd class="reservation-summary__value">
              <!-- 仅在房晚数有效（>0）时给出估算总价，否则留空占位 -->
              <MoneyText
                v-if="estimatedTotalCents !== null"
                :amount-cents="estimatedTotalCents"
                :currency="currency"
              />
              <!-- 日期区间无效或未选房型时的占位破折号 -->
              <span v-else>—</span>
            </dd>
          </div>
          <!-- 房态信息项：所选区间的可售结论 -->
          <div>
            <!-- 指标名：房态 -->
            <dt>房态</dt>
            <!-- 指标值容器：房态文案，颜色由 data-tone 控制 -->
            <dd>
              <!-- 房态文字：data-tone 控制颜色，data-available 便于按状态做样式或自动化断言 -->
              <span
                class="reservation-summary__availability"
                :data-tone="availabilityTone"
                :data-available="selectedAvailable === null ? 'unknown' : String(selectedAvailable)"
              >
                {{ availabilityText }}
              </span>
            </dd>
          </div>
        </dl>

        <!-- 脚注：说明估算口径与最终以酒店确认为准，并回显门店当地今天 -->
        <p class="reservation-summary__hint">
          估算总价按每晚参考价乘以房晚数计算，实际报价与库存以酒店确认为准。 今天为 {{ today }}。
        </p>
      </aside>
    </div>
  </section>
</template>

<style scoped>
/* 页面根容器：纵向流式布局，区块间距统一使用设计令牌 */
.reservation-new {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* 页头：标题区与返回按钮两端对齐，空间不足时换行 */
.reservation-new__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

/* 页面主标题：复用标题字号令牌 */
.reservation-new__title {
  font-size: var(--font-size-title);
}

/* 页头说明：弱化颜色与字号，作为操作引导 */
.reservation-new__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

/* 主体两栏：左表单自适应，右摘要固定 320px，顶部对齐 */
.reservation-new__layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  gap: var(--space-4);
  align-items: start;
}

/* 表单列：纵向排布各段卡片，min-width:0 防止长内容撑破网格列 */
.reservation-new__form {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
}

/* 分段卡片：纵向排列标题与字段，统一内边距 */
.reservation-form__card {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
}

/* 分段标题：与正文字号一致，靠间距而非字号区隔层级 */
.reservation-form__title {
  font-size: var(--font-size-body);
}

/* 字段网格：每列最小 180px 自适应，行内不留额外竖直间距由表单项自带 */
.reservation-form__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 0 var(--space-4);
}

/* 房型详情列表：每项最小 120px 自适应，清除 dl 默认外边距 */
.reservation-form__meta {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: var(--space-3);
  margin: 0;
}

/* 详情项的标签：弱化显示，与数值形成主次 */
.reservation-form__meta dt {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

/* 详情项的数值：清除 dd 默认缩进，与标签左对齐 */
.reservation-form__meta dd {
  margin: 0;
}

/* 提示条：清除 ElAlert 默认外边距，融入卡片纵向节奏 */
.reservation-form__alert {
  margin: 0;
}

/* 操作区：按钮右对齐，间距略小于卡片间距以聚拢为动作组 */
.reservation-new__actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
}

/* 摘要侧栏：粘性定位，滚动填写表单时保持可见 */
.reservation-summary {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  position: sticky;
  top: var(--space-4);
}

/* 摘要列表：纵向排列各指标，清除 dl 默认外边距 */
.reservation-summary__list {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin: 0;
}

/* 摘要标签：弱化显示，避免与数值抢视觉焦点 */
.reservation-summary__list dt {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

/* 摘要数值：清除 dd 缩进，长文本（如房型名）允许断行避免溢出 */
.reservation-summary__list dd {
  margin: 0;
  word-break: break-word;
}

/* 摘要中的关键数值：等宽数字，避免实时变化时宽度抖动 */
.reservation-summary__value {
  font-variant-numeric: tabular-nums;
}

/* 可售状态文字：使用「可售」主题色 */
.reservation-summary__availability[data-tone='available'] {
  color: var(--color-status-available);
}

/* 售罄状态文字：使用「维护/不可用」主题色提示风险 */
.reservation-summary__availability[data-tone='maintenance'] {
  color: var(--color-status-maintenance);
}

/* 未知状态文字：弱化颜色，表示尚无结论 */
.reservation-summary__availability[data-tone='muted'] {
  color: var(--color-text-muted);
}

/* 摘要脚注：弱化显示，说明估算口径 */
.reservation-summary__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

/* 窄屏：摘要置底 */
@media (max-width: 960px) {
  /* 单列布局：表单与摘要上下堆叠，避免 320px 侧栏挤压表单 */
  .reservation-new__layout {
    grid-template-columns: 1fr;
  }

  /* 取消粘性定位：置底后不需要跟随滚动，避免遮挡内容 */
  .reservation-summary {
    position: static;
  }
}
</style>
