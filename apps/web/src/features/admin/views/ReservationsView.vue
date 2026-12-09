<script setup lang="ts">
/**
 * 预订管理 `/admin/reservations`。
 * 支持状态与入住日区间筛选；新建/编辑、取消（说明影响并二次确认）、详情抽屉。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import {
  ElButton,
  ElDatePicker,
  ElDrawer,
  ElEmpty,
  ElMessage,
  ElMessageBox,
  ElOption,
  ElPagination,
  ElSelect,
  ElTable,
  ElTableColumn,
  ElTag,
} from 'element-plus'

import { hasPermission } from '@/features/auth/permissions'
import { currentUser } from '@/features/auth/session'
import AsyncSection from '@/shared/AsyncSection.vue'
import MoneyText from '@/shared/MoneyText.vue'
import { describeSubmitFailure } from '@/shared/form-errors'
import { formatDateTime } from '@/shared/hotel-date'
import {
  cancelReservation,
  fetchReservation,
  fetchReservations,
  fetchRoomTypes,
} from '../api/admin-api'
import { RESERVATION_STATUS_LABELS } from '../api/types'
import type {
  AdminRoomType,
  Reservation,
  ReservationStatus,
  ReservationSummary,
} from '../api/types'
import ReservationFormDialog from '../components/ReservationFormDialog.vue'
import { createIdempotencyGate } from '../api/idempotency'
import { watchCurrentHotel } from '../hotel-store'

const router = useRouter()

const items = ref<ReservationSummary[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const loading = ref(false)
const loadError = ref<string | null>(null)

const status = ref<ReservationStatus | ''>('')
const checkinDateFrom = ref('')
const checkinDateTo = ref('')

const roomTypes = ref<AdminRoomType[]>([])
const dialogVisible = ref(false)
const editing = ref<Reservation | null>(null)

const drawerVisible = ref(false)
const detail = ref<Reservation | null>(null)
const detailId = ref<string>('')
const detailLoading = ref(false)
const detailError = ref<string | null>(null)
const cancelingId = ref<string | null>(null)

/** 取消预订的幂等键闸门：同一条记录重复点击复用同一个键 */
const cancelGate = createIdempotencyGate()

const role = currentUser()?.role
const canManage = computed(() => (role ? hasPermission(role, 'reservation:manage') : false))

const statusOptions = Object.entries(RESERVATION_STATUS_LABELS) as [ReservationStatus, string][]

const roomTypeName = (id: string): string =>
  roomTypes.value.find((item) => item.id === id)?.name ?? id

/** 房型单价用于「金额参考」列，展示统一交给 `MoneyText`（含汇率折算与缺失提示） */
const roomTypeOf = (id: string): AdminRoomType | null =>
  roomTypes.value.find((item) => item.id === id) ?? null

async function loadRoomTypes(): Promise<void> {
  try {
    const result = await fetchRoomTypes({ page: 1, pageSize: 100 })
    roomTypes.value = result.items
  } catch {
    roomTypes.value = []
  }
}

async function load(): Promise<void> {
  loading.value = true
  loadError.value = null
  try {
    const result = await fetchReservations({
      status: status.value || undefined,
      checkinDateFrom: checkinDateFrom.value || undefined,
      checkinDateTo: checkinDateTo.value || undefined,
      page: page.value,
      pageSize: pageSize.value,
    })
    items.value = result.items
    total.value = result.total
  } catch (error) {
    loadError.value = describeSubmitFailure(error).message
    items.value = []
    total.value = 0
  } finally {
    loading.value = false
  }
}

function applyFilters(): void {
  page.value = 1
  void load()
}

/** 新建走独立表单页 `/admin/reservations/new`；编辑仍用本页弹窗 */
function openCreate(): void {
  void router.push('/admin/reservations/new')
}

async function openEdit(row: ReservationSummary): Promise<void> {
  try {
    editing.value = await fetchReservation(row.id)
    dialogVisible.value = true
  } catch (error) {
    ElMessage.error(describeSubmitFailure(error).message)
  }
}

async function handleSaved(): Promise<void> {
  dialogVisible.value = false
  editing.value = null
  await load()
}

async function cancel(row: ReservationSummary): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `取消预订后，该日期区间的房型库存会立即释放，客人将无法按原记录入住，操作不可撤销。确认取消「${row.contactName}」的预订？`,
      '取消预订',
      { confirmButtonText: '确认取消', cancelButtonText: '保留预订', type: 'warning' },
    )
  } catch {
    return
  }

  cancelingId.value = row.id
  try {
    await cancelReservation(row.id, cancelGate(`cancel:${row.id}`))
    ElMessage.success('预订已取消')
    await load()
    if (drawerVisible.value) {
      await openDetail(row.id)
    }
  } catch (error) {
    ElMessage.error(describeSubmitFailure(error).message)
  } finally {
    cancelingId.value = null
  }
}

async function openDetail(id: string): Promise<void> {
  drawerVisible.value = true
  detailLoading.value = true
  detailError.value = null
  detailId.value = id
  try {
    detail.value = await fetchReservation(id)
  } catch (error) {
    detailError.value = describeSubmitFailure(error).message
    detail.value = null
  } finally {
    detailLoading.value = false
  }
}

/** 详情抽屉的重试入口 */
function retryDetail(): void {
  if (detailId.value) {
    void openDetail(detailId.value)
  }
}

watch(page, () => void load())
watch(pageSize, () => {
  page.value = 1
  void load()
})

/** 顶栏切换门店后重新拉取本店房型与预订 */
watchCurrentHotel(() => {
  page.value = 1
  void Promise.all([loadRoomTypes(), load()])
})

onMounted(async () => {
  await Promise.all([loadRoomTypes(), load()])
})

const isEmpty = computed(() => !loading.value && !loadError.value && items.value.length === 0)
</script>

<template>
  <section class="reservations">
    <header class="reservations__header">
      <div>
        <h2 class="reservations__title">预订</h2>
        <p class="reservations__hint">按状态与入住日筛选，新建、编辑或取消预订。</p>
      </div>
      <ElButton v-if="canManage" type="primary" @click="openCreate">新建预订</ElButton>
    </header>

    <div class="surface-card reservations__filters">
      <label class="filter">
        <span class="filter__label">状态</span>
        <ElSelect v-model="status" placeholder="全部状态" clearable @change="applyFilters">
          <ElOption
            v-for="[value, label] in statusOptions"
            :key="value"
            :label="label"
            :value="value"
          />
        </ElSelect>
      </label>

      <label class="filter">
        <span class="filter__label">入住日从</span>
        <ElDatePicker
          v-model="checkinDateFrom"
          type="date"
          value-format="YYYY-MM-DD"
          format="YYYY-MM-DD"
          placeholder="起始日"
          @change="applyFilters"
        />
      </label>

      <label class="filter">
        <span class="filter__label">入住日至</span>
        <ElDatePicker
          v-model="checkinDateTo"
          type="date"
          value-format="YYYY-MM-DD"
          format="YYYY-MM-DD"
          placeholder="截止日"
          @change="applyFilters"
        />
      </label>

      <ElButton type="primary" :loading="loading" @click="load">刷新</ElButton>
    </div>

    <div class="surface-card reservations__body">
      <AsyncSection
        :loading="loading"
        :error="loadError"
        :empty="isEmpty"
        empty-text="该筛选条件下没有预订"
        :on-retry="load"
      >
        <div class="reservations__table-wrap">
          <ElTable :data="items" row-key="id" stripe table-layout="auto">
            <ElTableColumn prop="contactName" label="联系人" min-width="110" />
            <ElTableColumn label="房型" min-width="140">
              <template #default="{ row }">{{ roomTypeName(row.roomTypeId) }}</template>
            </ElTableColumn>
            <ElTableColumn prop="checkinDate" label="入住日" min-width="110" />
            <ElTableColumn prop="checkoutDate" label="离店日" min-width="110" />
            <ElTableColumn prop="guestCount" label="人数" min-width="80" />
            <ElTableColumn label="状态" min-width="100">
              <template #default="{ row }">
                <ElTag
                  :type="
                    row.status === 'reserved'
                      ? 'primary'
                      : row.status === 'checked_in'
                        ? 'warning'
                        : row.status === 'checked_out'
                          ? 'success'
                          : 'info'
                  "
                  disable-transitions
                >
                  {{ RESERVATION_STATUS_LABELS[row.status as ReservationStatus] }}
                </ElTag>
              </template>
            </ElTableColumn>
            <ElTableColumn label="金额参考" min-width="180">
              <template #default="{ row }">
                <template v-if="roomTypeOf(row.roomTypeId)">
                  <MoneyText
                    :amount-cents="roomTypeOf(row.roomTypeId)?.nightlyRateCents ?? 0"
                    :currency="roomTypeOf(row.roomTypeId)?.currency ?? 'CNY'"
                  />／晚
                </template>
                <span v-else>—</span>
              </template>
            </ElTableColumn>
            <ElTableColumn label="操作" min-width="200">
              <template #default="{ row }">
                <div class="reservations__actions">
                  <ElButton
                    size="small"
                    text
                    type="primary"
                    :aria-label="`查看预订详情 ${row.contactName}`"
                    @click="openDetail(row.id)"
                  >
                    详情
                  </ElButton>
                  <ElButton
                    v-if="canManage && row.status === 'reserved'"
                    size="small"
                    text
                    type="primary"
                    :aria-label="`编辑预订 ${row.contactName}`"
                    @click="openEdit(row as ReservationSummary)"
                  >
                    编辑
                  </ElButton>
                  <ElButton
                    v-if="canManage && row.status === 'reserved'"
                    size="small"
                    text
                    type="danger"
                    :loading="cancelingId === row.id"
                    :aria-label="`取消预订 ${row.contactName}`"
                    @click="cancel(row as ReservationSummary)"
                  >
                    取消
                  </ElButton>
                </div>
              </template>
            </ElTableColumn>
            <template #empty>
              <ElEmpty description="没有预订" />
            </template>
          </ElTable>
        </div>

        <div class="reservations__pagination">
          <ElPagination
            v-model:current-page="page"
            v-model:page-size="pageSize"
            :total="total"
            :page-sizes="[10, 20, 50, 100]"
            layout="total, sizes, prev, pager, next"
            background
          />
        </div>
      </AsyncSection>
    </div>

    <ReservationFormDialog
      :visible="dialogVisible"
      :reservation="editing"
      :room-types="roomTypes"
      @close="dialogVisible = false"
      @saved="handleSaved"
    />

    <ElDrawer v-model="drawerVisible" title="预订详情" size="420px">
      <AsyncSection
        :loading="detailLoading"
        :error="detailError"
        :empty="!detail"
        empty-text="没有详情"
        :on-retry="retryDetail"
      >
        <dl v-if="detail" class="reservations__detail">
          <div>
            <dt>状态</dt>
            <dd>{{ RESERVATION_STATUS_LABELS[detail.status] }}</dd>
          </div>
          <div>
            <dt>联系人</dt>
            <dd>{{ detail.contactName }}</dd>
          </div>
          <div>
            <dt>联系电话</dt>
            <dd>{{ detail.contactPhone }}</dd>
          </div>
          <div>
            <dt>房型</dt>
            <dd>{{ roomTypeName(detail.roomTypeId) }}</dd>
          </div>
          <div>
            <dt>入住 / 离店</dt>
            <dd>{{ detail.checkinDate }} → {{ detail.checkoutDate }}</dd>
          </div>
          <div>
            <dt>入住人数</dt>
            <dd>{{ detail.guestCount }} 人</dd>
          </div>
          <div>
            <dt>每晚房价</dt>
            <dd>
              <template v-if="roomTypeOf(detail.roomTypeId)">
                <MoneyText
                  :amount-cents="roomTypeOf(detail.roomTypeId)?.nightlyRateCents ?? 0"
                  :currency="roomTypeOf(detail.roomTypeId)?.currency ?? 'CNY'"
                />
              </template>
              <span v-else>—</span>
            </dd>
          </div>
          <div>
            <dt>房间</dt>
            <dd>{{ detail.roomId ?? '尚未分配' }}</dd>
          </div>
          <div>
            <dt>创建时间</dt>
            <dd>{{ formatDateTime(detail.createdAt) }}</dd>
          </div>
          <div>
            <dt>更新时间</dt>
            <dd>{{ formatDateTime(detail.updatedAt) }}</dd>
          </div>
          <div>
            <dt>入住办理</dt>
            <dd>{{ formatDateTime(detail.checkedInAt) }}（{{ detail.checkedInBy ?? '—' }}）</dd>
          </div>
          <div>
            <dt>退房办理</dt>
            <dd>{{ formatDateTime(detail.checkedOutAt) }}（{{ detail.checkedOutBy ?? '—' }}）</dd>
          </div>
        </dl>
        <div
          v-if="detail && canManage && detail.status === 'reserved'"
          class="reservations__detail-actions"
        >
          <ElButton type="danger" plain @click="cancel(detail)">取消该预订</ElButton>
        </div>
      </AsyncSection>
    </ElDrawer>
  </section>
</template>

<style scoped>
.reservations {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.reservations__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.reservations__title {
  font-size: var(--font-size-title);
}

.reservations__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.reservations__filters {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--space-3);
  padding: var(--space-4);
}

.filter {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 150px;
  flex: 1 1 150px;
}

.filter__label {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.reservations__body {
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.reservations__table-wrap {
  width: 100%;
  overflow-x: auto;
}

.reservations__actions {
  display: flex;
  gap: var(--space-1);
  flex-wrap: wrap;
}

.reservations__pagination {
  display: flex;
  justify-content: flex-end;
}

.reservations__detail {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin: 0;
}

.reservations__detail dt {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.reservations__detail dd {
  margin: 0;
  color: var(--color-text);
  word-break: break-all;
}

.reservations__detail-actions {
  display: flex;
  margin-top: var(--space-4);
}
</style>
