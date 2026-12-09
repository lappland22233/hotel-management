<script setup lang="ts">
/**
 * 办理入住弹窗。
 * 从房间列表中选择「同房型 + 当日可用」的房间；可用列表来自房态看板接口，
 * 过滤 `status === 'available'`。入住成功返回更新后的预订。
 */
import { computed, ref, watch } from 'vue'
import { ElAlert, ElButton, ElDialog, ElMessage, ElOption, ElSelect } from 'element-plus'

import { describeSubmitFailure } from '@/shared/form-errors'
import { formatDateTime } from '@/shared/hotel-date'
import { checkInReservation, fetchRoomStatus, fetchRooms } from '../api/admin-api'
import { createIdempotencyGate } from '../api/idempotency'
import type { Reservation, Room } from '../api/types'

const props = defineProps<{
  visible: boolean
  /** 待入住的预订 */
  reservation: Reservation | null
}>()

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'saved'): void
}>()

const rooms = ref<Room[]>([])
const roomId = ref('')
const loading = ref(false)
const submitting = ref(false)
const loadError = ref<string | null>(null)
const errorMessage = ref<string | null>(null)

/** 同一预订的入住动作复用同一个幂等键 */
const checkInGate = createIdempotencyGate()

const availableRooms = computed(() =>
  rooms.value.filter(
    (room) => room.enabled && !room.maintenance && room.cleaningStatus === 'clean',
  ),
)

async function loadRooms(): Promise<void> {
  const reservation = props.reservation
  if (!reservation) {
    return
  }
  loading.value = true
  loadError.value = null
  try {
    // 房态看板按入住日给出租房状态，只保留可用且房型一致的房间
    const statusPage = await fetchRoomStatus({
      date: reservation.checkinDate,
      roomTypeId: reservation.roomTypeId,
      page: 1,
      pageSize: 100,
    })
    const availableIds = new Set(
      statusPage.items.filter((item) => item.status === 'available').map((item) => item.roomId),
    )
    const roomPage = await fetchRooms({ page: 1, pageSize: 100 })
    rooms.value = roomPage.items.filter((room) => availableIds.has(room.id))
  } catch (error) {
    loadError.value = describeSubmitFailure(error).message
    rooms.value = []
  } finally {
    loading.value = false
  }
}

watch(
  () => props.visible,
  (visible) => {
    if (!visible) {
      return
    }
    roomId.value = ''
    errorMessage.value = null
    void loadRooms()
  },
)

function close(): void {
  if (submitting.value) {
    return
  }
  emit('close')
}

async function submit(): Promise<void> {
  const reservation = props.reservation
  if (!reservation || !roomId.value || submitting.value) {
    return
  }
  submitting.value = true
  errorMessage.value = null
  try {
    const key = checkInGate(`${reservation.id}:${roomId.value}`)
    await checkInReservation(reservation.id, roomId.value, key)
    ElMessage.success('已办理入住')
    emit('saved')
  } catch (error) {
    errorMessage.value = describeSubmitFailure(error).message
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <ElDialog
    :model-value="props.visible"
    title="办理入住"
    width="480px"
    :close-on-click-modal="false"
    @update:model-value="(value: boolean) => !value && close()"
  >
    <div v-if="props.reservation" class="check-in">
      <dl class="check-in__summary">
        <div>
          <dt>联系人</dt>
          <dd>{{ props.reservation.contactName }}</dd>
        </div>
        <div>
          <dt>入住 / 离店</dt>
          <dd>{{ props.reservation.checkinDate }} → {{ props.reservation.checkoutDate }}</dd>
        </div>
        <div>
          <dt>入住人数</dt>
          <dd>{{ props.reservation.guestCount }} 人</dd>
        </div>
        <div>
          <dt>联系电话</dt>
          <dd>{{ props.reservation.contactPhone }}</dd>
        </div>
        <div>
          <dt>创建时间</dt>
          <dd>{{ formatDateTime(props.reservation.createdAt) }}</dd>
        </div>
      </dl>

      <ElAlert
        v-if="loadError"
        class="check-in__alert"
        type="error"
        :closable="false"
        show-icon
        :title="loadError"
      >
        <ElButton size="small" type="primary" plain @click="loadRooms">重试</ElButton>
      </ElAlert>

      <ElAlert
        v-else-if="!loading && availableRooms.length === 0"
        class="check-in__alert"
        type="warning"
        :closable="false"
        show-icon
        title="该房型当日暂无可分配房间"
      />

      <label class="check-in__label" for="check-in-room">分配房间</label>
      <ElSelect
        id="check-in-room"
        v-model="roomId"
        class="check-in__select"
        placeholder="请选择可用房间"
        filterable
        :loading="loading"
        :disabled="loading || availableRooms.length === 0"
      >
        <ElOption
          v-for="room in availableRooms"
          :key="room.id"
          :label="`${room.roomNumber}（${room.floor} 层）`"
          :value="room.id"
        />
      </ElSelect>

      <p class="check-in__hint">
        待清洁、维修中或已被占用的房间不能办理入住；入住后房间状态变为入住中。
      </p>

      <p v-if="errorMessage" class="check-in__error" role="alert">{{ errorMessage }}</p>
    </div>

    <template #footer>
      <ElButton :disabled="submitting" @click="close">取消</ElButton>
      <ElButton type="primary" :loading="submitting" :disabled="!roomId || loading" @click="submit">
        确认入住
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.check-in {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.check-in__summary {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: var(--space-3);
  margin: 0;
  padding: var(--space-3);
  background-color: var(--color-page-bg);
  border-radius: var(--radius-container);
}

.check-in__summary dt {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.check-in__summary dd {
  margin: 0;
  color: var(--color-text);
}

.check-in__label {
  color: var(--color-text);
  font-size: var(--font-size-body-sm);
}

.check-in__select {
  width: 100%;
}

.check-in__alert {
  margin: 0;
}

.check-in__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

.check-in__error {
  color: var(--color-status-maintenance);
  font-size: var(--font-size-body-sm);
}
</style>
