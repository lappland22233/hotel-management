<script setup lang="ts">
/**
 * 房态看板 `/admin`。
 * 日期默认酒店时区的今天；支持房型、楼层、状态筛选与刷新。
 * 列：房号、房型、楼层、房态；拥有 `room:clean` 的角色可确认清洁。
 * 表格上方是「房态分布」卡片（环形图 + 五态图例），按**当前页**数据统计，
 * 点击图例即把状态筛选设为该状态并重新查询。
 */
// 组件定位：admin 首页的房态看板，前台按日期查看「哪些房可卖 / 在住 / 待清洁 / 维修」。
// 数据流：筛选条件(date/房型/楼层/房态) + 分页 -> load() -> 表格；分布图由当前页数据本地聚合。
// 写操作：仅 `room:clean` 权限可对「待清洁」房间确认清洁，确认后刷新本页房态。
import { computed, onMounted, ref, watch } from 'vue'
// Element Plus 组件显式按需引入，保持依赖可见
import {
  ElButton,
  ElDatePicker,
  ElEmpty,
  ElMessage,
  ElOption,
  ElSelect,
  ElTable,
  ElTableColumn,
} from 'element-plus'

// 页面头、筛选栏与数据表格卡片：共享后台骨架
import PageHeader from '@/shared/PageHeader.vue'
import FilterBar from '@/shared/FilterBar.vue'
import FilterField from '@/shared/FilterField.vue'
import DataTableCard from '@/shared/DataTableCard.vue'
// 权限判定：角色决定可用的房态筛选，与服务端限制保持同一口径
import { hasPermission, roomStatusFilterCapabilities } from '@/features/auth/permissions'
// 当前登录用户：取 role 判断能否确认清洁
import { currentUser } from '@/features/auth/session'
// 异常翻译：把接口与网络错误转成可展示的中文文案
import { describeSubmitFailure } from '@/shared/form-errors'
// 酒店时区的「今天」：避免浏览器时区跨日导致默认日期偏差
import { hotelToday } from '@/shared/hotel-date'
// 房态看板接口：房态分页、房型字典、房间列表（取楼层）、确认清洁
import { fetchRoomStatus, fetchRoomTypes, fetchRooms, markRoomClean } from '../api/admin-api'
// 房态枚举 -> 中文标签映射，筛选下拉与分布图图例共用
import { ROOM_STATUS_LABELS } from '../api/types'
// 纯类型导入，编译后不产生运行时代码
import type { AdminRoomType, RoomStatus, RoomStatusItem } from '../api/types'
// 订阅顶栏门店切换：房态按门店隔离，切店后必须重取
import { watchCurrentHotel } from '../hotel-store'
// 房态分布环形图：接收五态计数与当前高亮状态，点击图例回传 select
import RoomStatusDonut from '../components/RoomStatusDonut.vue'
// 房态徽标与登记表：表格、分布图 legend 共用同一文案/tone 来源
import StatusBadge from '@/shared/StatusBadge.vue'
import { roomStatusBadge } from '@/shared/status'

// 组件初始化时的「今天」：只取一次，作为默认查询日期
const today = hotelToday()

// —— 筛选条件 ——
// 查询日期，默认酒店时区今天；房态是「某一天的状态」，因此日期是主筛选
const date = ref(today)
// 房型筛选，空串代表全部房型
const roomTypeId = ref<string>('')
// 楼层筛选，空串代表全部楼层
const floor = ref<string>('')
// 房态筛选，空串代表全部房态
const status = ref<RoomStatus | ''>('')
// 当前页码，从 1 开始
const page = ref(1)
// 每页条数，默认 20 条
const pageSize = ref(20)

// —— 列表数据与加载状态 ——
// 当前页的房态列表（房号、房型、楼层、状态）
const items = ref<RoomStatusItem[]>([])
// 满足筛选条件的房间总数，供分页器计算页数
const total = ref(0)
// 看板请求进行中标记：驱动表格骨架与刷新按钮 loading
const loading = ref(false)
// 看板加载失败文案；非空时 AsyncSection 展示错误态与重试
const loadError = ref<string | null>(null)
// 房型字典：把 roomTypeId 翻译成房型名
const roomTypes = ref<AdminRoomType[]>([])
// 房型字典加载失败文案；非空时页面顶部提示「暂以 id 显示」
const roomTypeError = ref<string | null>(null)
/** 楼层选项取自房间列表，避免筛选后下拉只剩当前楼层 */
const floorOptions = ref<string[]>([])
// 正在确认清洁的房间 id：控制行内按钮 loading，同时抑制并发操作
const cleaningId = ref<string | null>(null)

// 是否具备确认清洁能力：无 `room:clean` 时整列操作区都不渲染
const canClean = computed(() => {
  // 每次求值都取当前用户，账号切换（重新登录）后能立即反映
  const role = currentUser()?.role
  return role ? hasPermission(role, 'room:clean') : false
})

// 筛选能力：保洁仅楼层、客房服务员楼层+状态、前台及以上全部
const filterCapabilities = computed(() => {
  const role = currentUser()?.role
  return role ? roomStatusFilterCapabilities(role) : { roomType: false, status: false }
})

// 房型 id -> 房型名；字典缺失时退回 id，保证表格不留空白
const roomTypeName = (id: string): string =>
  roomTypes.value.find((item) => item.id === id)?.name ?? id

// 把房态映射表转成 [值, 标签] 数组，供筛选下拉的 v-for 渲染
const statusOptions = Object.entries(ROOM_STATUS_LABELS) as [RoomStatus, string][]

// 拉取房型字典：失败时记录原因，让页面顶部提示并降级为显示 id
async function loadRoomTypes(): Promise<void> {
  // 先清空旧错误，避免一次成功请求后仍残留上次的失败提示
  roomTypeError.value = null
  try {
    // 固定取第一页 100 条，覆盖中小型酒店的全部房型
    const result = await fetchRoomTypes({ page: 1, pageSize: 100 })
    // 写入字典，模板中的房型名解析立即生效
    roomTypes.value = result.items
  } catch (error) {
    // 与主列表错误分开存放：房型名失败不应让整个看板变成错误态
    roomTypeError.value = describeSubmitFailure(error).message
  }
}

/** 楼层与房型筛选选项与看板结果解耦，保证下拉始终完整 */
// 加载筛选下拉的候选值：楼层来自房间列表，而不是当前页房态数据
async function loadFilterOptions(): Promise<void> {
  try {
    // 取前 100 间房即可覆盖楼层集合，且不受看板筛选条件影响
    const result = await fetchRooms({ page: 1, pageSize: 100 })
    // 去重后按字典序排序，保证下拉顺序稳定（如 3、10 层不会乱序）
    floorOptions.value = [...new Set(result.items.map((room) => room.floor))].sort()
  } catch {
    // 静默降级：楼层下拉为空时仍可按日期、房型、房态查看房态
    floorOptions.value = []
  }
}

// 主查询：按日期与筛选条件拉取房态分页数据，是列表数据的唯一写入口
async function load(): Promise<void> {
  // 进入加载态：表格骨架 + 刷新按钮转圈
  loading.value = true
  // 清空上次错误，避免成功后仍残留错误态
  loadError.value = null
  try {
    // 空串统一转 undefined，避免把「全部」当作有效筛选传给后端
    const result = await fetchRoomStatus({
      date: date.value,
      // 只发送当前角色允许的筛选参数，避免触发服务端 403
      roomTypeId: filterCapabilities.value.roomType ? roomTypeId.value || undefined : undefined,
      floor: floor.value || undefined,
      status: filterCapabilities.value.status ? status.value || undefined : undefined,
      page: page.value,
      pageSize: pageSize.value,
    })
    // 以服务端返回替换当前页数据
    items.value = result.items
    total.value = result.total
    // 越界页（例如筛选后总页数减少）回到最后一页
    if (items.value.length === 0 && result.total > 0 && page.value > 1) {
      // 按总条数重算最后一页；改 page 会触发 watch 重新查询，无需在此再调 load
      page.value = Math.max(1, Math.ceil(result.total / pageSize.value))
    }
  } catch (error) {
    // 把异常翻译成可读文案，交由 AsyncSection 展示并提供重试
    loadError.value = describeSubmitFailure(error).message
    // 失败时清空数据，避免旧数据与错误提示并存造成误读
    items.value = []
    total.value = 0
  } finally {
    // 无论成功失败都退出加载态
    loading.value = false
  }
}

/** 筛选条件变化时重新查询并回到第一页 */
// 所有筛选控件的统一 change 处理器：先归位到第一页再查询
function applyFilters(): void {
  page.value = 1
  // 事件处理器不需要返回 Promise，用 void 显式丢弃
  void load()
}

/**
 * 当前页各房态的房间数。
 * 契约没有全量汇总字段，因此按当前页统计，并在卡片标题注明「本页」，不冒充全店总数。
 */
// 返回值固定包含五种房态键，未出现的状态计 0，保证环形图与图例始终完整
const statusCounts = computed<Record<RoomStatus, number>>(() => {
  // 以完整五态初始化为 0，避免缺键导致图例缺项
  const counts: Record<RoomStatus, number> = {
    available: 0,
    reserved: 0,
    occupied: 0,
    needs_cleaning: 0,
    maintenance: 0,
  }
  // 遍历当前页数据累加，O(n) 一次完成统计
  for (const item of items.value) {
    counts[item.status] += 1
  }
  return counts
})

/** 点击图例：设为该状态筛选；再次点击同一状态则取消 */
// 图例点击的切换逻辑：实现「点一下筛选、再点一下取消」的开关式交互
function toggleStatus(next: RoomStatus): void {
  if (!filterCapabilities.value.status) return
  status.value = status.value === next ? '' : next
  // 复用统一入口，重置页码并重新查询
  applyFilters()
}

// 确认清洁：把「待清洁」房间置为可用，成功后刷新本页房态
async function confirmClean(row: RoomStatusItem): Promise<void> {
  // 已有房间正在提交时直接返回，避免并发请求相互覆盖
  if (cleaningId.value) {
    return
  }
  // 标记当前房间，按钮进入 loading 并锁定其它行
  cleaningId.value = row.roomId
  try {
    // 按房间维度提交清洁确认，接口本身幂等，无需额外幂等键
    await markRoomClean(row.roomId)
    // 提示带上房号，便于多行操作时确认具体是哪一间
    ElMessage.success(`房间 ${row.roomNumber} 已确认清洁`)
    // 刷新本页：房态与分布图计数同步更新
    await load()
  } catch (error) {
    // 失败（权限不足、状态已变更）时展示后端文案
    ElMessage.error(describeSubmitFailure(error).message)
  } finally {
    // 释放 loading，允许继续操作
    cleaningId.value = null
  }
}

// 翻页即查询：页码已由分页器 v-model:current-page 更新
watch(page, () => void load())
// 修改每页条数时回到第一页再查询，避免页码越界
watch(pageSize, () => {
  page.value = 1
  void load()
})

/** 顶栏切换门店后重新拉取本店房型、筛选选项与看板数据 */
// 门店切换：房型、楼层、房态都按门店隔离，需清空筛选并整体重取
watchCurrentHotel(() => {
  page.value = 1
  // 清空房型筛选：旧门店的房型 id 在新门店不存在
  roomTypeId.value = ''
  // 清空楼层筛选：不同门店的楼层集合可能不同
  floor.value = ''
  // 三请求并行，减少切换门店后的等待
  void Promise.all([loadRoomTypes(), loadFilterOptions(), load()])
})

// 首次进入页面：并行加载字典、筛选选项与看板数据，缩短首屏等待
onMounted(async () => {
  await Promise.all([loadRoomTypes(), loadFilterOptions(), load()])
})

// 空态判定：非加载中、无错误且确实没有数据，才提示「该日期与筛选条件下没有房间」
const isEmpty = computed(() => !loading.value && !loadError.value && items.value.length === 0)
</script>

<template>
  <section class="room-status">
    <PageHeader
      title="房态看板"
      hint="按日期查看各房间的可用、已预订、入住中、待清洁与维修中状态。"
    />

    <!-- 筛选栏：日期 + 角色允许的房型/楼层/房态筛选 + 刷新 -->
    <FilterBar label="房态筛选">
      <FilterField label="日期">
        <ElDatePicker
          v-model="date"
          type="date"
          value-format="YYYY-MM-DD"
          format="YYYY-MM-DD"
          placeholder="选择日期"
          @change="applyFilters"
        />
      </FilterField>

      <FilterField v-if="filterCapabilities.roomType" label="房型">
        <ElSelect
          v-model="roomTypeId"
          placeholder="全部房型"
          clearable
          filterable
          @change="applyFilters"
        >
          <ElOption v-for="item in roomTypes" :key="item.id" :label="item.name" :value="item.id" />
        </ElSelect>
      </FilterField>

      <FilterField label="楼层">
        <ElSelect v-model="floor" placeholder="全部楼层" clearable @change="applyFilters">
          <ElOption v-for="item in floorOptions" :key="item" :label="item" :value="item" />
        </ElSelect>
      </FilterField>

      <FilterField v-if="filterCapabilities.status" label="房态">
        <ElSelect v-model="status" placeholder="全部状态" clearable @change="applyFilters">
          <ElOption
            v-for="[value, label] in statusOptions"
            :key="value"
            :label="label"
            :value="value"
          />
        </ElSelect>
      </FilterField>

      <template #actions>
        <ElButton :loading="loading" @click="load">刷新</ElButton>
      </template>
    </FilterBar>

    <!-- 房型字典失败提示：降级说明 + 具体错误，role=status 让读屏软件播报 -->
    <p v-if="roomTypeError" class="room-status__notice" role="status">
      房型名称加载失败，暂以房型 ID 显示：{{ roomTypeError }}
    </p>

    <!-- 房态分布：按当前页数据统计，标题显式标注「本页」 -->
    <section v-if="items.length > 0" class="surface-card room-status__distribution">
      <!-- 卡片头：标题 + 统计口径与交互提示 -->
      <header class="room-status__distribution-header">
        <!-- 卡片标题 -->
        <h3 class="room-status__distribution-title">房态分布</h3>
        <!-- 说明统计口径（本页）与图例可点击，避免误读为全店总数 -->
        <p class="room-status__distribution-hint">
          本页 {{ items.length.toLocaleString('zh-CN') }} 间 · 点击图例可筛选房态
        </p>
      </header>
      <!-- 环形图：counts 为五态计数，active 高亮当前筛选状态，select 回传点击的图例 -->
      <RoomStatusDonut
        :counts="statusCounts"
        :active="status"
        :interactive="filterCapabilities.status"
        @select="toggleStatus"
      />
    </section>

    <!-- 数据表格卡片：统一异步状态、滚动容器与分页 -->
    <DataTableCard
      v-model:page="page"
      v-model:page-size="pageSize"
      :loading="loading"
      :error="loadError"
      :empty="isEmpty"
      empty-text="该日期与筛选条件下没有房间"
      :total="total"
      :on-retry="load"
    >
      <!-- 房态表格：以 roomId 作为行键，斑马纹提升可读性 -->
      <ElTable :data="items" row-key="roomId" stripe table-layout="auto">
        <!-- 房号：前台辨识房间的第一标识 -->
        <ElTableColumn prop="roomNumber" label="房号" min-width="100" />
        <!-- 房型列：接口只返回 roomTypeId，这里翻译成名称 -->
        <ElTableColumn label="房型" min-width="140">
          <!-- 自定义单元格：显示房型名，字典缺失时退回 id -->
          <template #default="{ row }">{{ roomTypeName(row.roomTypeId) }}</template>
        </ElTableColumn>
        <!-- 楼层：配合楼层筛选快速定位 -->
        <ElTableColumn prop="floor" label="楼层" min-width="80" />
        <!-- 房态列：用统一标签组件渲染颜色语义（可用/预订/在住/待清洁/维修） -->
        <ElTableColumn label="房态" min-width="120">
          <!-- 自定义单元格：StatusBadge 负责颜色与中文标签 -->
          <template #default="{ row }">
            <!-- 房态标签组件：按 RoomStatus 渲染颜色与中文文案，与看板图例保持同一套语义 -->
            <StatusBadge v-bind="roomStatusBadge(row.status as RoomStatus)" />
          </template>
        </ElTableColumn>
        <!-- 操作列：仅具备 room:clean 权限时整列渲染 -->
        <ElTableColumn v-if="canClean" label="操作" min-width="120">
          <!-- 自定义单元格：待清洁可确认，其余状态显示只读提示 -->
          <template #default="{ row }">
            <!-- 确认清洁：仅「待清洁」房间可见，loading 精确到当前房 -->
            <ElButton
              v-if="row.status === 'needs_cleaning'"
              size="small"
              type="primary"
              plain
              :loading="cleaningId === row.roomId"
              :aria-label="`确认房间 ${row.roomNumber} 已清洁`"
              @click="confirmClean(row as RoomStatusItem)"
            >
              确认清洁
            </ElButton>
            <!-- 非待清洁状态：用只读标签占位，保持列宽与视觉对齐 -->
            <StatusBadge v-else label="无需清洁" tone="neutral" />
          </template>
        </ElTableColumn>
        <!-- 表格内空态：AsyncSection 已判空，这里兜底 el-table 自带空占位 -->
        <template #empty>
          <!-- 空态占位：无匹配房间时提示「没有匹配的房间」，避免表格出现空白区域 -->
          <ElEmpty description="没有匹配的房间" />
        </template>
      </ElTable>
    </DataTableCard>
  </section>
</template>

<style scoped>
/* 页面根容器：纵向排布各区段，统一用间距变量控制留白 */
.room-status {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* 提示文案：借用「清洁中」状态色，既醒目又不与错误红冲突 */
.room-status__notice {
  color: var(--color-warning);
  font-size: var(--font-size-body-sm);
}

/* 分布卡片：纵向排布卡片头与环形图 */
.room-status__distribution {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
}

/* 卡片头：标题与口径提示两端对齐，按基线对齐更整齐 */
.room-status__distribution-header {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-2);
}

/* 卡片标题：使用正文字号加粗，弱于页面主标题、强于说明文字 */
.room-status__distribution-title {
  font-size: var(--font-size-body);
  font-weight: 600;
}

/* 口径提示：弱化样式，避免与环形图抢视觉焦点 */
.room-status__distribution-hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}
</style>
