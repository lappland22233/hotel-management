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
// 组合式 API：computed 派生可售与摘要辅助状态，reactive 承载共享表单模型，ref 保存加载/提交状态
import { computed, onMounted, reactive, ref, watch } from 'vue'
// 路由实例：提交成功后跳回列表页，也给「返回列表 / 取消」按钮提供跳转能力
import { useRouter } from 'vue-router'
// 按需引入 Element Plus：提示、按钮、表单与轻提示
import { ElAlert, ElButton, ElForm, ElMessage } from 'element-plus'
// 仅类型导入：表单实例（用于调用 validate）
import type { FormInstance } from 'element-plus'

// 共享预订字段：与编辑弹窗共用同一份字段模板、校验与估价逻辑
import ReservationRoomTypeField from '../components/reservation-form/ReservationRoomTypeField.vue'
import ReservationDateFields from '../components/reservation-form/ReservationDateFields.vue'
import ReservationContactFields from '../components/reservation-form/ReservationContactFields.vue'
import {
  createEmptyReservationForm,
  formatReservationRoomTypeOption,
  useReservationForm,
} from '../components/reservation-form/useReservationForm'
import type { ReservationFormState } from '../components/reservation-form/useReservationForm'

// 异步区块容器：房型加载的骨架、失败重试与「没有房型」空态统一由它渲染
import AsyncSection from '@/shared/AsyncSection.vue'
// 页面头：每页唯一 h1 + 说明 + 操作区
import PageHeader from '@/shared/PageHeader.vue'
// 金额展示组件：按房型记账币种渲染每晚单价与估算总价
import MoneyText from '@/shared/MoneyText.vue'
// 可售状态徽标：房型库存用「可售状态」，不叫房态、不复用维修色
import StatusBadge from '@/shared/StatusBadge.vue'
import { availabilityBadge } from '@/shared/status'
// 异常归一化：把接口错误转成 { code, message, fieldErrors }，用于回填字段级错误
import { describeSubmitFailure } from '@/shared/form-errors'
// 日期工具：hotelToday 取门店时区的今天，用于摘要脚注说明
import { hotelToday } from '@/shared/hotel-date'
// 接口封装：创建预订、按区间查公开房态、查询后台房型列表
import { createReservation, fetchPublicRoomTypes, fetchRoomTypes } from '../api/admin-api'
// 幂等键闸门：同一份提交内容复用同一个键，防止网络重试造成重复预订
import { createIdempotencyGate } from '../api/idempotency'
// 类型：后台房型视图对象
import type { AdminRoomType } from '../api/types'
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

// 表单模型：与编辑弹窗共用同一字段形状与校验/估价逻辑
const form = reactive<ReservationFormState>(createEmptyReservationForm())

// 共享表单逻辑：房型选择、晚数、参考价、人数上限、校验规则与提交载荷
const {
  selectedRoomType,
  nights,
  estimatedCents: estimatedTotalCents,
  estimatedCurrency,
  maxGuests,
  buildPayload,
  createRules,
} = useReservationForm(form, roomTypes)
// 整页新建使用一个入住区间选择器，按 range 模式生成日期校验
const rules = createRules('range')

/** 同一内容重试复用同一个幂等键，内容变化后换新键 */
const gate = createIdempotencyGate()

// 入住日与离店日是共享表单字段的只读视图，供可售查询、摘要与联动监听使用
const checkinDate = computed(() => form.checkinDate)
const checkoutDate = computed(() => form.checkoutDate)
// 每晚参考价与币种别名：摘要模板继续使用固定命名，数据源仍是共享房型选择结果
const nightlyRateCents = computed(() => selectedRoomType.value?.nightlyRateCents ?? 0)
const currency = estimatedCurrency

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

// 可售状态文案：按「查询中 → 查询失败 → 未选日期 → 有房/无房」的优先级给出人话提示
const availabilityText = computed(() => {
  if (availabilityLoading.value) {
    return '正在查询该区间的可售状态…'
  }
  if (availabilityError.value) {
    return '可售状态查询失败，可在提交后由服务端裁决'
  }
  if (selectedAvailable.value === null) {
    return '选择日期后可判断是否还有房'
  }
  return selectedAvailable.value ? '所选区间还有房' : '所选区间已无房，仍可提交由后端裁决'
})

/** 下拉选项文案：在共享基础文案上追加本页的可售提示 */
function roomTypeOptionLabel(item: AdminRoomType): string {
  const base = formatReservationRoomTypeOption(item)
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

// 提交创建预订：共享表单校验通过后调用接口，失败回填字段错误并保留已填内容
async function submit(): Promise<void> {
  // 防重入：提交中直接返回，避免双击生成两笔订单
  if (submitting.value) {
    return
  }
  fieldErrors.value = {}
  errorMessage.value = null
  // ElForm 使用共享 rules 校验，含日期区间合法性；catch 把校验失败转为 false
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) {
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
    <PageHeader title="新建预订" hint="依次选择房型、入住区间与联系人；摘要会实时估算房晚与总价。">
      <template #actions>
        <ElButton :disabled="submitting" @click="router.push('/admin/reservations')">
          返回列表
        </ElButton>
      </template>
    </PageHeader>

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

            <!-- 房型选择：共享字段；本页传入带可售提示的选项文案 -->
            <ReservationRoomTypeField
              v-model="form.roomTypeId"
              :room-types="roomTypes"
              :error="fieldErrors.roomTypeId"
              :option-label="roomTypeOptionLabel"
              :disabled="submitting"
            />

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
                <!-- 指标名：可售状态（房型库存），与房间运营房态区分 -->
                <dt>可售状态</dt>
                <!-- 指标值：统一状态徽标，颜色/tone 由登记表决定 -->
                <dd>
                  <StatusBadge v-bind="availabilityBadge(selectedAvailable)" />
                </dd>
              </div>
            </dl>
          </section>

          <!-- 第 2 段卡片：日期与人数 -->
          <section class="surface-card reservation-form__card" aria-labelledby="reservation-dates">
            <!-- 分段标题：第 2 步填写入住区间与入住人数 -->
            <h3 id="reservation-dates" class="reservation-form__title">2. 日期与人数</h3>

            <!-- 日期与人数：共享字段；整页使用入住区间选择器 -->
            <ReservationDateFields
              mode="range"
              v-model:checkinDate="form.checkinDate"
              v-model:checkoutDate="form.checkoutDate"
              v-model:guestCount="form.guestCount"
              :max-guests="maxGuests"
              :checkin-error="fieldErrors.checkinDate"
              :checkout-error="fieldErrors.checkoutDate"
              :guest-error="fieldErrors.guestCount"
              :disabled="submitting"
            />
          </section>
        </AsyncSection>

        <!-- 第 3 段卡片：联系人信息（不依赖房型接口，始终可填写） -->
        <section class="surface-card reservation-form__card" aria-labelledby="reservation-contact">
          <!-- 分段标题：第 3 步填写联系人信息 -->
          <h3 id="reservation-contact" class="reservation-form__title">3. 联系人</h3>

          <!-- 联系人：共享字段，占位符、长度与错误展示与编辑弹窗一致 -->
          <ReservationContactFields
            v-model:contactName="form.contactName"
            v-model:contactPhone="form.contactPhone"
            :name-error="fieldErrors.contactName"
            :phone-error="fieldErrors.contactPhone"
            :disabled="submitting"
          />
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
          <!-- 可售状态信息项：所选区间的房型库存结论 -->
          <div>
            <dt>可售状态</dt>
            <dd class="reservation-summary__availability-cell">
              <StatusBadge v-bind="availabilityBadge(selectedAvailable)" />
              <span class="reservation-summary__availability-note">{{ availabilityText }}</span>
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

/* 页头已由共享 PageHeader 提供 */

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

/* 字段网格与日期校验提示由共享字段组件内部统一提供 */ /* 房型详情列表：每项最小 120px 自适应，清除 dl 默认外边距 */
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

/* 可售状态单元格：统一徽标在上、详细提示在下 */
.reservation-summary__availability-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-1);
}

.reservation-summary__availability-note {
  color: var(--color-text-muted);
  font-size: var(--font-size-caption);
  line-height: 1.5;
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
