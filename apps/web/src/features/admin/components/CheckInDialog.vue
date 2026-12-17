<script setup lang="ts">
/**
 * 办理入住弹窗。
 * 从房间列表中选择「同房型 + 当日可用」的房间；可用列表来自房态看板接口，
 * 过滤 `status === 'available'`。入住成功返回更新后的预订。
 */
// 组合式 API：computed 过滤可分配房间，ref 保存表单与请求状态，watch 在弹窗打开时重新加载数据
import { computed, ref, watch } from 'vue'
// Element Plus 按需组件：提示框、按钮、弹窗、消息提示、下拉选择器及其选项
import { ElAlert, ElButton, ElDialog, ElMessage, ElOption, ElSelect } from 'element-plus'

// 统一的提交失败描述工具，把后端错误整理成可展示文案
import { describeSubmitFailure } from '@/shared/form-errors'
// 日期时间格式化，用于展示预订创建时间
import { formatDateTime } from '@/shared/hotel-date'
// 入住相关接口：办理入住、查询房态看板、查询房间列表
import { checkInReservation, fetchRoomStatus, fetchRooms } from '../api/admin-api'
// 幂等闸门：同一预订的入住请求复用一个幂等键，防止重复提交造成重复入住
import { createIdempotencyGate } from '../api/idempotency'
// 数据类型：待入住的预订与房间
import type { Reservation, Room } from '../api/types'

// 组件入参：visible 控制弹窗显隐，reservation 为待入住的预订（为空时不渲染表单）
const props = defineProps<{
  visible: boolean
  /** 待入住的预订 */
  reservation: Reservation | null
}>()

// 组件事件：close 通知父组件关闭弹窗，saved 通知入住成功需刷新列表
const emit = defineEmits<{
  (event: 'close'): void
  (event: 'saved'): void
}>()

// 已加载的候选房间集合（后续按房型与房态再过滤）
const rooms = ref<Room[]>([])
// 当前选中的房间 id，空字符串表示尚未选择
const roomId = ref('')
// 候选房间加载中标记，用于下拉 loading 与禁用
const loading = ref(false)
// 入住请求提交中标记，用于按钮 loading 并阻止关闭
const submitting = ref(false)
// 加载候选房间失败的提示文案
const loadError = ref<string | null>(null)
// 提交入住的错误提示文案
const errorMessage = ref<string | null>(null)

/** 同一预订的入住动作复用同一个幂等键 */
// 创建幂等闸门：以「预订 id + 房间 id」为签名，相同签名重试时返回同一个键
const checkInGate = createIdempotencyGate()

// 可分配房间：只保留启用、非维修且已清洁的房间（脏房或维修房不能直接办理入住）
const availableRooms = computed(() =>
  rooms.value.filter(
    (room) => room.enabled && !room.maintenance && room.cleaningStatus === 'clean',
  ),
)

/**
 * 加载可分配房间。
 * @returns Promise，加载流程结束即 resolve
 * 副作用：写入 loading/loadError/rooms；先查当日房态看板得到可用房间 id，再查房间列表取房间详情。
 */
async function loadRooms(): Promise<void> {
  // 没有预订上下文就无法确定入住日与房型，直接返回
  const reservation = props.reservation
  if (!reservation) {
    return
  }
  // 进入加载态并清空上一次的错误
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
    // 把状态为 available 的房间 id 收集为集合，便于后续按 id 快速过滤
    const availableIds = new Set(
      statusPage.items.filter((item) => item.status === 'available').map((item) => item.roomId),
    )
    // 拉取房间明细（门牌号、楼层、清洁状态等），只保留房态可用的那些
    const roomPage = await fetchRooms({ page: 1, pageSize: 100 })
    rooms.value = roomPage.items.filter((room) => availableIds.has(room.id))
  } catch (error) {
    // 失败时展示可读错误并清空候选，避免用户误选过期数据
    loadError.value = describeSubmitFailure(error).message
    rooms.value = []
  } finally {
    // 无论成功失败都退出加载态
    loading.value = false
  }
}

// 弹窗每次打开时重置选择、清空错误，并按当前预订重新加载当日可用房间
watch(
  // 监听父组件传入的 visible 变化
  () => props.visible,
  // 仅在打开时初始化，关闭时不做处理
  (visible) => {
    if (!visible) {
      return
    }
    // 清空上次选择的房间与提交错误，避免残留脏状态
    roomId.value = ''
    errorMessage.value = null
    // 异步加载候选房间，不阻塞弹窗展示
    void loadRooms()
  },
)

// 关闭弹窗：提交过程中禁止关闭，避免请求结果无处回显
function close(): void {
  // 入住请求进行中时忽略关闭动作
  if (submitting.value) {
    return
  }
  // 通知父组件关闭弹窗
  emit('close')
}

/**
 * 提交办理入住。
 * @returns Promise，请求结束即 resolve
 * 副作用：调用入住接口、成功提示并通知父组件刷新，失败写入 errorMessage；以幂等键保证重试安全。
 */
async function submit(): Promise<void> {
  // 缺少预订、未选房间或正在提交时直接返回
  const reservation = props.reservation
  if (!reservation || !roomId.value || submitting.value) {
    return
  }
  // 进入提交态并清除旧错误
  submitting.value = true
  errorMessage.value = null
  try {
    // 以「预订 id:房间 id」为签名取幂等键，同一组合重复重试复用同一个键
    const key = checkInGate(`${reservation.id}:${roomId.value}`)
    // 调用入住接口，把预订落到具体房间
    await checkInReservation(reservation.id, roomId.value, key)
    // 成功后提示并通知父组件刷新列表
    ElMessage.success('已办理入住')
    emit('saved')
  } catch (error) {
    // 失败保留弹窗并展示原因，用户可换房重试或关闭
    errorMessage.value = describeSubmitFailure(error).message
  } finally {
    // 复位提交态，允许再次操作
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
    <!-- 有预订上下文时才展示入住表单 -->
    <div v-if="props.reservation" class="check-in">
      <!-- 预订摘要：联系人、日期、人数、电话与创建时间，供前台核对身份与行程 -->
      <dl class="check-in__summary">
        <!-- 联系人姓名 -->
        <div>
          <!-- 标签：联系人姓名 -->
          <dt>联系人</dt>
          <!-- 展示预订联系人，入住时用于核对客人身份 -->
          <dd>{{ props.reservation.contactName }}</dd>
        </div>
        <!-- 入住与离店日期区间 -->
        <div>
          <!-- 标签：入住与离店日期 -->
          <dt>入住 / 离店</dt>
          <!-- 展示入住到离店的日期区间，前台据此确认住店天数与房态占用范围 -->
          <dd>{{ props.reservation.checkinDate }} → {{ props.reservation.checkoutDate }}</dd>
        </div>
        <!-- 入住人数 -->
        <div>
          <!-- 标签：入住人数 -->
          <dt>入住人数</dt>
          <!-- 展示预订人数，用于分配合适容量并核对实际入住人员 -->
          <dd>{{ props.reservation.guestCount }} 人</dd>
        </div>
        <!-- 联系电话 -->
        <div>
          <!-- 标签：联系电话 -->
          <dt>联系电话</dt>
          <!-- 展示客人电话，入住异常或需要补充信息时便于联系 -->
          <dd>{{ props.reservation.contactPhone }}</dd>
        </div>
        <!-- 预订创建时间，格式化为可读日期时间 -->
        <div>
          <!-- 标签：预订创建时间 -->
          <dt>创建时间</dt>
          <!-- 展示预订创建时间，便于判断订单先后与时效 -->
          <dd>{{ formatDateTime(props.reservation.createdAt) }}</dd>
        </div>
      </dl>

      <!-- 房间加载失败提示：展示错误原因并提供重试入口 -->
      <ElAlert
        v-if="loadError"
        class="check-in__alert"
        type="error"
        :closable="false"
        show-icon
        :title="loadError"
      >
        <!-- 重试按钮：重新请求房态看板与房间列表 -->
        <ElButton size="small" type="primary" plain @click="loadRooms">重试</ElButton>
      </ElAlert>

      <!-- 无可用房间提示：加载完成且可分配列表为空时提醒前台换房型或先清洁 -->
      <ElAlert
        v-else-if="!loading && availableRooms.length === 0"
        class="check-in__alert"
        type="warning"
        :closable="false"
        show-icon
        title="该房型当日暂无可分配房间"
      />

      <!-- 房间选择标签，与下方下拉通过 for/id 关联，提升可访问性 -->
      <label class="check-in__label" for="check-in-room">分配房间</label>
      <!-- 房间下拉：支持搜索，加载中或无可用房间时禁用；选项展示门牌号与楼层 -->
      <ElSelect
        id="check-in-room"
        v-model="roomId"
        class="check-in__select"
        placeholder="请选择可用房间"
        filterable
        :loading="loading"
        :disabled="loading || availableRooms.length === 0"
      >
        <!-- 遍历可分配房间，绑定房间 id，文案为「门牌号（楼层）」便于前台快速定位 -->
        <ElOption
          v-for="room in availableRooms"
          :key="room.id"
          :label="`${room.roomNumber}（${room.floor} 层）`"
          :value="room.id"
        />
      </ElSelect>

      <!-- 操作说明：解释不可分配的房间类型及入住后房态变化 -->
      <p class="check-in__hint">
        待清洁、维修中或已被占用的房间不能办理入住；入住后房间状态变为入住中。
      </p>

      <!-- 提交失败提示：使用 role=alert 让读屏软件即时播报错误 -->
      <p v-if="errorMessage" class="check-in__error" role="alert">{{ errorMessage }}</p>
    </div>

    <!-- 弹窗底部操作区：取消与确认入住 -->
    <template #footer>
      <!-- 取消按钮：提交中禁用，避免请求未结束时关闭弹窗 -->
      <ElButton :disabled="submitting" @click="close">取消</ElButton>
      <!-- 确认入住按钮：未选房间、加载中或提交中均不可点击，提交时显示 loading -->
      <ElButton type="primary" :loading="submitting" :disabled="!roomId || loading" @click="submit">
        确认入住
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
/* 弹窗内容：纵向排列摘要、提示、选择器与错误文案，统一间距 */
.check-in {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

/* 预订摘要区：自适应多列网格，每列最小 160px，浅色底与圆角形成信息卡片 */
.check-in__summary {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: var(--space-3);
  margin: 0;
  padding: var(--space-3);
  background-color: var(--color-page-bg);
  border-radius: var(--radius-container);
}

/* 摘要项标题：弱化颜色与小号字，和内容形成层级 */
.check-in__summary dt {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

/* 摘要项内容：去掉 dd 默认外边距，使用主文本色 */
.check-in__summary dd {
  margin: 0;
  color: var(--color-text);
}

/* 房间选择标签：主文本色小号字，与表单控件保持一致的视觉规范 */
.check-in__label {
  color: var(--color-text);
  font-size: var(--font-size-body-sm);
}

/* 房间下拉占满整行宽度 */
.check-in__select {
  width: 100%;
}

/* 提示条去掉默认外边距，交由父容器 gap 统一控制间距 */
.check-in__alert {
  margin: 0;
}

/* 操作说明文案：弱化颜色的小号字，避免干扰主要表单 */
.check-in__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

/* 错误文案：使用维护状态色（警示红）突出提交失败 */
.check-in__error {
  color: var(--color-status-maintenance);
  font-size: var(--font-size-body-sm);
}
</style>
