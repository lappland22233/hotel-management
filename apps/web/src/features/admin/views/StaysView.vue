<script setup lang="ts">
/**
 * 入住退房 `/admin/stays`。
 * 「待入住」使用 `status=reserved`，「在住」使用 `status=checked_in`。
 * 入住走 `CheckInDialog` 分配房间；退房需说明影响并二次确认；成功后刷新。
 */
import { computed, onMounted, ref, watch } from 'vue'
import {
  ElButton,
  ElEmpty,
  ElMessage,
  ElMessageBox,
  ElPagination,
  ElTable,
  ElTableColumn,
  ElTabPane,
  ElTabs,
  ElTag,
} from 'element-plus'

import { hasPermission } from '@/features/auth/permissions'
import { currentUser } from '@/features/auth/session'
import AsyncSection from '@/shared/AsyncSection.vue'
import MoneyText from '@/shared/MoneyText.vue'
import { describeSubmitFailure } from '@/shared/form-errors'
import {
  checkOutReservation,
  fetchReservation,
  fetchReservations,
  fetchRoomTypes,
} from '../api/admin-api'
import { createIdempotencyGate } from '../api/idempotency'
import type {
  AdminRoomType,
  Reservation,
  ReservationStatus,
  ReservationSummary,
} from '../api/types'
import { watchCurrentHotel } from '../hotel-store'
import CheckInDialog from '../components/CheckInDialog.vue'

type StayTab = 'arriving' | 'in_house'

const tab = ref<StayTab>('arriving')
const items = ref<ReservationSummary[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const loading = ref(false)
const loadError = ref<string | null>(null)

const roomTypes = ref<AdminRoomType[]>([])
const checkInVisible = ref(false)
const checkInTarget = ref<Reservation | null>(null)
const checkingOutId = ref<string | null>(null)

/** 退房的幂等键闸门：同一条记录重复点击复用同一个键 */
const checkOutGate = createIdempotencyGate()

const role = currentUser()?.role
const canOperate = computed(() => (role ? hasPermission(role, 'reservation:operate') : false))

const statusForTab = computed<ReservationStatus>(() =>
  tab.value === 'arriving' ? 'reserved' : 'checked_in',
)

const roomTypeName = (id: string): string =>
  roomTypes.value.find((item) => item.id === id)?.name ?? id

/** 房型单价用于「金额参考」列，展示统一交给 `MoneyText` */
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
      status: statusForTab.value,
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

async function openCheckIn(row: ReservationSummary): Promise<void> {
  try {
    checkInTarget.value = await fetchReservation(row.id)
    checkInVisible.value = true
  } catch (error) {
    ElMessage.error(describeSubmitFailure(error).message)
  }
}

async function handleCheckedIn(): Promise<void> {
  checkInVisible.value = false
  checkInTarget.value = null
  await load()
}

async function checkOut(row: ReservationSummary): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `办理退房后房间会立即变为待清洁，且不能继续登记在住，操作不可撤销。确认「${row.contactName}」退房？`,
      '办理退房',
      { confirmButtonText: '确认退房', cancelButtonText: '取消', type: 'warning' },
    )
  } catch {
    return
  }

  checkingOutId.value = row.id
  try {
    await checkOutReservation(row.id, checkOutGate(`checkout:${row.id}`))
    ElMessage.success('已办理退房，房间转为待清洁')
    await load()
  } catch (error) {
    ElMessage.error(describeSubmitFailure(error).message)
  } finally {
    checkingOutId.value = null
  }
}

function switchTab(): void {
  page.value = 1
  void load()
}

watch(page, () => void load())
watch(pageSize, () => {
  page.value = 1
  void load()
})

/** 顶栏切换门店后重新拉取本店房型与在住/待入住列表 */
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
  <section class="stays">
    <header class="stays__header">
      <h2 class="stays__title">入住退房</h2>
      <p class="stays__hint">为待入住预订分配房间并办理入住，为在住客人办理退房。</p>
    </header>

    <div class="surface-card stays__body">
      <ElTabs v-model="tab" @tab-change="switchTab">
        <ElTabPane label="待入住" name="arriving" />
        <ElTabPane label="在住" name="in_house" />
      </ElTabs>

      <AsyncSection
        :loading="loading"
        :error="loadError"
        :empty="isEmpty"
        :empty-text="tab === 'arriving' ? '没有待入住的预订' : '没有在住客人'"
        :on-retry="load"
      >
        <div class="stays__table-wrap">
          <ElTable :data="items" row-key="id" stripe table-layout="auto">
            <ElTableColumn prop="contactName" label="联系人" min-width="110" />
            <ElTableColumn label="房型" min-width="140">
              <template #default="{ row }">{{ roomTypeName(row.roomTypeId) }}</template>
            </ElTableColumn>
            <ElTableColumn prop="checkinDate" label="入住日" min-width="110" />
            <ElTableColumn prop="checkoutDate" label="离店日" min-width="110" />
            <ElTableColumn prop="guestCount" label="人数" min-width="80" />
            <ElTableColumn label="房间" min-width="100">
              <template #default="{ row }">{{ row.roomId ?? '未分配' }}</template>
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
            <ElTableColumn label="状态" min-width="100">
              <template #default="{ row }">
                <ElTag
                  :type="row.status === 'reserved' ? 'primary' : 'warning'"
                  disable-transitions
                >
                  {{ row.status === 'reserved' ? '未入住' : '在住' }}
                </ElTag>
              </template>
            </ElTableColumn>
            <ElTableColumn label="操作" min-width="140">
              <template #default="{ row }">
                <ElButton
                  v-if="canOperate && tab === 'arriving'"
                  size="small"
                  type="primary"
                  plain
                  :aria-label="`为 ${row.contactName} 办理入住`"
                  @click="openCheckIn(row as ReservationSummary)"
                >
                  办理入住
                </ElButton>
                <ElButton
                  v-if="canOperate && tab === 'in_house'"
                  size="small"
                  type="danger"
                  plain
                  :loading="checkingOutId === row.id"
                  :aria-label="`为 ${row.contactName} 办理退房`"
                  @click="checkOut(row as ReservationSummary)"
                >
                  办理退房
                </ElButton>
                <span v-if="!canOperate" class="stays__muted">无办理权限</span>
              </template>
            </ElTableColumn>
            <template #empty>
              <ElEmpty description="没有记录" />
            </template>
          </ElTable>
        </div>

        <div class="stays__pagination">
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

    <CheckInDialog
      :visible="checkInVisible"
      :reservation="checkInTarget"
      @close="checkInVisible = false"
      @saved="handleCheckedIn"
    />
  </section>
</template>

<style scoped>
.stays {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.stays__header {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.stays__title {
  font-size: var(--font-size-title);
}

.stays__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.stays__body {
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.stays__table-wrap {
  width: 100%;
  overflow-x: auto;
}

.stays__pagination {
  display: flex;
  justify-content: flex-end;
}

.stays__muted {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}
</style>
