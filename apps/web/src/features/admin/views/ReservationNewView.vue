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
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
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
import type { FormInstance, FormRules } from 'element-plus'

import AsyncSection from '@/shared/AsyncSection.vue'
import MoneyText from '@/shared/MoneyText.vue'
import { describeSubmitFailure } from '@/shared/form-errors'
import { countNights, hotelToday } from '@/shared/hotel-date'
import { formatCurrency } from '@/shared/money'
import { createReservation, fetchPublicRoomTypes, fetchRoomTypes } from '../api/admin-api'
import { createIdempotencyGate } from '../api/idempotency'
import type { AdminRoomType, ReservationInput } from '../api/types'
import { watchCurrentHotel } from '../hotel-store'

const router = useRouter()

const roomTypes = ref<AdminRoomType[]>([])
const loading = ref(false)
const loadError = ref<string | null>(null)

const formRef = ref<FormInstance>()
const submitting = ref(false)
const errorMessage = ref<string | null>(null)
const fieldErrors = ref<Record<string, string>>({})

/** 日期区间：`[入住日, 离店日]`，由 `ElDatePicker` 的 range 模式产出 */
const dateRange = ref<string[] | null>(null)

const form = reactive<{
  roomTypeId: string
  guestCount: number
  contactName: string
  contactPhone: string
}>({
  roomTypeId: '',
  guestCount: 1,
  contactName: '',
  contactPhone: '',
})

/** 同一内容重试复用同一个幂等键，内容变化后换新键 */
const gate = createIdempotencyGate()

const checkinDate = computed(() => dateRange.value?.[0] ?? '')
const checkoutDate = computed(() => dateRange.value?.[1] ?? '')
const nights = computed(() => countNights(checkinDate.value, checkoutDate.value))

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
const availabilityLoading = ref(false)
const availabilityError = ref<string | null>(null)

const selectedAvailable = computed<boolean | null>(() => {
  const id = form.roomTypeId
  if (!id || !(id in availability.value)) {
    return null
  }
  return availability.value[id] ?? null
})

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

const availabilityTone = computed<'available' | 'maintenance' | 'muted'>(() => {
  if (selectedAvailable.value === null) {
    return 'muted'
  }
  return selectedAvailable.value ? 'available' : 'maintenance'
})

/** 下拉选项文案只能用字符串：价格按记录本币原样展示，折算后的价格见右侧摘要 */
function roomTypeOptionLabel(item: AdminRoomType): string {
  const base = `${item.name}（最多 ${item.capacity} 人，${formatCurrency(
    item.nightlyRateCents,
    item.currency,
  )}／晚）`
  const available = availability.value[item.id]
  if (available === false) {
    return `${base}·所选日期已售罄`
  }
  return base
}

async function loadRoomTypes(): Promise<void> {
  loading.value = true
  loadError.value = null
  try {
    const result = await fetchRoomTypes({ page: 1, pageSize: 100 })
    roomTypes.value = result.items
    if (!form.roomTypeId && result.items.length > 0) {
      form.roomTypeId = result.items[0]?.id ?? ''
    }
  } catch (error) {
    loadError.value = describeSubmitFailure(error).message
    roomTypes.value = []
  } finally {
    loading.value = false
  }
}

/**
 * 查询所选区间的可售情况。
 * 日期不完整或区间非法时不发请求，避免公开接口返回 400；
 * 查询失败只降级为提示，不阻断提交。
 */
async function loadAvailability(): Promise<void> {
  if (nights.value <= 0) {
    availability.value = {}
    availabilityError.value = null
    return
  }
  availabilityLoading.value = true
  availabilityError.value = null
  try {
    const result = await fetchPublicRoomTypes({
      checkinDate: checkinDate.value,
      checkoutDate: checkoutDate.value,
      page: 1,
      pageSize: 100,
    })
    const next: Record<string, boolean> = {}
    for (const item of result.items) {
      next[item.id] = item.available !== false
    }
    availability.value = next
  } catch (error) {
    availability.value = {}
    availabilityError.value = describeSubmitFailure(error).message
  } finally {
    availabilityLoading.value = false
  }
}

watch([checkinDate, checkoutDate], () => void loadAvailability())

/** 人数上限跟随房型容量 */
watch(selectedRoomType, (roomType) => {
  if (roomType && form.guestCount > roomType.capacity) {
    form.guestCount = roomType.capacity
  }
})

const rules: FormRules = {
  roomTypeId: [{ required: true, message: '请选择房型', trigger: 'change' }],
  guestCount: [
    {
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
  contactName: [{ required: true, message: '请输入联系人', trigger: 'blur' }],
  contactPhone: [
    { required: true, message: '请输入联系电话', trigger: 'blur' },
    { pattern: /^[\d+\-\s()]{5,20}$/, message: '请输入有效的联系电话', trigger: 'blur' },
  ],
}

/** 日期区间单独校验：区间缺失、逆序都直接拦下 */
function validateDates(): boolean {
  if (!checkinDate.value || !checkoutDate.value || nights.value <= 0) {
    fieldErrors.value = {
      ...fieldErrors.value,
      checkoutDate: '请选择有效的入住与离店日期（离店日必须晚于入住日）',
    }
    return false
  }
  return true
}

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

async function submit(): Promise<void> {
  if (submitting.value) {
    return
  }
  fieldErrors.value = {}
  errorMessage.value = null
  const valid = await formRef.value?.validate().catch(() => false)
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
    const failure = describeSubmitFailure(error)
    fieldErrors.value = failure.fieldErrors
    errorMessage.value = failure.message
  } finally {
    submitting.value = false
  }
}

/** 顶栏切换门店后重载房型并重新判断可售 */
watchCurrentHotel(() => {
  void (async () => {
    await loadRoomTypes()
    await loadAvailability()
  })()
})

onMounted(() => void loadRoomTypes())

const today = hotelToday()
const isEmpty = computed(() => !loading.value && !loadError.value && roomTypes.value.length === 0)
</script>

<template>
  <section class="reservation-new">
    <header class="reservation-new__header">
      <div>
        <h2 class="reservation-new__title">新建预订</h2>
        <p class="reservation-new__hint">
          依次选择房型、入住区间与联系人；右侧摘要会实时估算房晚与总价。
        </p>
      </div>
      <ElButton :disabled="submitting" @click="router.push('/admin/reservations')">
        返回列表
      </ElButton>
    </header>

    <div class="reservation-new__layout">
      <ElForm
        ref="formRef"
        class="reservation-new__form"
        :model="form"
        :rules="rules"
        label-position="top"
        @submit.prevent="submit"
      >
        <AsyncSection
          :loading="loading"
          :error="loadError"
          :empty="isEmpty"
          empty-text="还没有可用房型，请先在「房型」页新建"
          :on-retry="loadRoomTypes"
        >
          <section
            class="surface-card reservation-form__card"
            aria-labelledby="reservation-room-type"
          >
            <h3 id="reservation-room-type" class="reservation-form__title">1. 选择房型</h3>

            <ElFormItem label="房型" prop="roomTypeId" :error="fieldErrors.roomTypeId">
              <ElSelect v-model="form.roomTypeId" placeholder="请选择房型" filterable>
                <ElOption
                  v-for="item in roomTypes"
                  :key="item.id"
                  :label="roomTypeOptionLabel(item)"
                  :value="item.id"
                />
              </ElSelect>
            </ElFormItem>

            <dl v-if="selectedRoomType" class="reservation-form__meta">
              <div>
                <dt>每晚参考价</dt>
                <dd>
                  <MoneyText
                    :amount-cents="selectedRoomType.nightlyRateCents"
                    :currency="selectedRoomType.currency"
                  />
                </dd>
              </div>
              <div>
                <dt>可住人数</dt>
                <dd>{{ selectedRoomType.capacity }} 人</dd>
              </div>
              <div>
                <dt>床型</dt>
                <dd>{{ selectedRoomType.bedType }}</dd>
              </div>
              <div>
                <dt>可售</dt>
                <dd>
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

          <section class="surface-card reservation-form__card" aria-labelledby="reservation-dates">
            <h3 id="reservation-dates" class="reservation-form__title">2. 日期与人数</h3>

            <div class="reservation-form__grid">
              <ElFormItem label="入住区间" prop="checkinDate" :error="fieldErrors.checkinDate">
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

              <ElFormItem label="入住人数" prop="guestCount" :error="fieldErrors.guestCount">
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

        <section class="surface-card reservation-form__card" aria-labelledby="reservation-contact">
          <h3 id="reservation-contact" class="reservation-form__title">3. 联系人</h3>

          <div class="reservation-form__grid">
            <ElFormItem label="联系人" prop="contactName" :error="fieldErrors.contactName">
              <ElInput
                v-model="form.contactName"
                placeholder="请输入客人姓名"
                maxlength="40"
                :disabled="submitting"
              />
            </ElFormItem>

            <ElFormItem label="联系电话" prop="contactPhone" :error="fieldErrors.contactPhone">
              <ElInput
                v-model="form.contactPhone"
                placeholder="请输入客人电话"
                maxlength="20"
                :disabled="submitting"
              />
            </ElFormItem>
          </div>
        </section>

        <ElAlert
          v-if="errorMessage"
          class="reservation-form__alert"
          type="error"
          :closable="false"
          show-icon
          :title="errorMessage"
        />

        <div class="reservation-new__actions">
          <ElButton :disabled="submitting" @click="router.push('/admin/reservations')"
            >取消</ElButton
          >
          <ElButton type="primary" :loading="submitting" @click="submit">创建预订</ElButton>
        </div>
      </ElForm>

      <aside class="surface-card reservation-summary" aria-labelledby="reservation-summary">
        <h3 id="reservation-summary" class="reservation-form__title">实时摘要</h3>

        <dl class="reservation-summary__list">
          <div>
            <dt>房型</dt>
            <dd>{{ selectedRoomType?.name ?? '尚未选择' }}</dd>
          </div>
          <div>
            <dt>入住区间</dt>
            <dd>{{ checkinDate || '—' }} → {{ checkoutDate || '—' }}</dd>
          </div>
          <div>
            <dt>房晚数</dt>
            <dd class="reservation-summary__value">{{ nights }} 晚</dd>
          </div>
          <div>
            <dt>每晚参考价</dt>
            <dd>
              <MoneyText
                v-if="selectedRoomType"
                :amount-cents="nightlyRateCents"
                :currency="currency"
              />
              <span v-else>—</span>
            </dd>
          </div>
          <div>
            <dt>估算总价</dt>
            <dd class="reservation-summary__value">
              <MoneyText
                v-if="estimatedTotalCents !== null"
                :amount-cents="estimatedTotalCents"
                :currency="currency"
              />
              <span v-else>—</span>
            </dd>
          </div>
          <div>
            <dt>房态</dt>
            <dd>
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

        <p class="reservation-summary__hint">
          估算总价按每晚参考价乘以房晚数计算，实际报价与库存以酒店确认为准。 今天为 {{ today }}。
        </p>
      </aside>
    </div>
  </section>
</template>

<style scoped>
.reservation-new {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.reservation-new__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.reservation-new__title {
  font-size: var(--font-size-title);
}

.reservation-new__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.reservation-new__layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  gap: var(--space-4);
  align-items: start;
}

.reservation-new__form {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
}

.reservation-form__card {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
}

.reservation-form__title {
  font-size: var(--font-size-body);
}

.reservation-form__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 0 var(--space-4);
}

.reservation-form__meta {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: var(--space-3);
  margin: 0;
}

.reservation-form__meta dt {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.reservation-form__meta dd {
  margin: 0;
}

.reservation-form__alert {
  margin: 0;
}

.reservation-new__actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
}

.reservation-summary {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  position: sticky;
  top: var(--space-4);
}

.reservation-summary__list {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin: 0;
}

.reservation-summary__list dt {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.reservation-summary__list dd {
  margin: 0;
  word-break: break-word;
}

.reservation-summary__value {
  font-variant-numeric: tabular-nums;
}

.reservation-summary__availability[data-tone='available'] {
  color: var(--color-status-available);
}

.reservation-summary__availability[data-tone='maintenance'] {
  color: var(--color-status-maintenance);
}

.reservation-summary__availability[data-tone='muted'] {
  color: var(--color-text-muted);
}

.reservation-summary__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

/* 窄屏：摘要置底 */
@media (max-width: 960px) {
  .reservation-new__layout {
    grid-template-columns: 1fr;
  }

  .reservation-summary {
    position: static;
  }
}
</style>
