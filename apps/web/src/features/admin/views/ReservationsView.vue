<script setup lang="ts">
/**
 * 预订管理 `/admin/reservations`。
 * 支持状态与入住日区间筛选；新建/编辑、取消（说明影响并二次确认）、详情抽屉。
 */
// 组件定位：admin 端「预订」列表页的唯一入口，承担查询、展示与变更三段职责。
// 查询：状态 + 入住日区间 + 分页，统一由 load() 发请求，空条件转 undefined；
// 展示：表格展示摘要，详情抽屉展示完整记录，金额与时区格式统一交给共享组件；
// 变更：新建跳独立表单页、编辑复用弹窗、取消带影响说明 + 二次确认 + 幂等键。
// 权限边界：无 `reservation:manage` 时只读，页头与行内的写操作入口都不渲染。
import { computed, onMounted, ref, watch } from 'vue'
// 路由实例：仅用于把「新建预订」导航到独立表单页
import { useRouter } from 'vue-router'
// Element Plus 组件显式按需引入，保持依赖可见、便于打包分析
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

// 权限判定工具：把角色映射为细粒度能力，避免页面里散落角色字符串
import { hasPermission } from '@/features/auth/permissions'
// 当前登录用户：取 role 计算 canManage，未登录时返回 null
import { currentUser } from '@/features/auth/session'
// 通用异步区块：统一承载 loading / error / empty 三态与重试回调
import AsyncSection from '@/shared/AsyncSection.vue'
// 金额展示组件：负责分转元、币种符号与缺失兜底
import MoneyText from '@/shared/MoneyText.vue'
// 异常翻译：把接口与网络错误转成可直接展示的中文文案
import { describeSubmitFailure } from '@/shared/form-errors'
// 按酒店时区格式化时间戳，避免浏览器本地时区造成时间偏移
import { formatDateTime } from '@/shared/hotel-date'
// 预订领域接口：列表、详情、取消，以及房型下拉数据
import {
  cancelReservation,
  fetchReservation,
  fetchReservations,
  fetchRoomTypes,
} from '../api/admin-api'
// 状态枚举到中文标签的映射：筛选下拉、表格状态列、详情共用同一份
import { RESERVATION_STATUS_LABELS } from '../api/types'
// 纯类型导入，编译后不产生运行时代码
import type {
  AdminRoomType,
  Reservation,
  ReservationStatus,
  ReservationSummary,
} from '../api/types'
// 预订表单弹窗：新建/编辑共用，编辑时传入 reservation 回填
import ReservationFormDialog from '../components/ReservationFormDialog.vue'
// 幂等键闸门：同一条记录复用同一键，防止重复点击产生二次副作用
import { createIdempotencyGate } from '../api/idempotency'
// 订阅顶栏门店切换：预订与房型都按门店隔离，切店后必须重新拉取
import { watchCurrentHotel } from '../hotel-store'

// 路由实例：仅承载「新建预订」的跳转
const router = useRouter()

// —— 列表数据与分页状态 ——
// 当前页的预订摘要列表（不含详情字段）
const items = ref<ReservationSummary[]>([])
// 满足筛选条件的总条数，供分页器计算页数
const total = ref(0)
// 当前页码，从 1 开始
const page = ref(1)
// 每页条数，默认 20 条
const pageSize = ref(20)
// 列表请求进行中标记：驱动表格骨架与「刷新」按钮 loading
const loading = ref(false)
// 列表加载失败文案；非空时 AsyncSection 展示错误态并提供重试
const loadError = ref<string | null>(null)

// —— 筛选条件 ——
// 订单状态筛选，空串代表「全部状态」
const status = ref<ReservationStatus | ''>('')
// 入住日起（YYYY-MM-DD），空串代表不限下限
const checkinDateFrom = ref('')
// 入住日止（YYYY-MM-DD），空串代表不限上限
const checkinDateTo = ref('')

// —— 弹窗、抽屉与房型字典 ——
// 房型字典：把 roomTypeId 翻译成房型名与每晚单价，取前 100 条足够覆盖
const roomTypes = ref<AdminRoomType[]>([])
// 编辑弹窗可见性（新建已改为独立页面，本弹窗只服务编辑）
const dialogVisible = ref(false)
// 正在编辑的预订完整记录；为 null 表示弹窗未处于编辑态
const editing = ref<Reservation | null>(null)

// 详情抽屉可见性
const drawerVisible = ref(false)
// 抽屉内的预订完整记录
const detail = ref<Reservation | null>(null)
// 当前抽屉对应的预订 id，供失败重试时复用
const detailId = ref<string>('')
// 详情请求进行中标记
const detailLoading = ref(false)
// 详情加载失败文案
const detailError = ref<string | null>(null)
// 正在取消的记录 id：控制行内按钮 loading，同时抑制并发取消
const cancelingId = ref<string | null>(null)

/** 取消预订的幂等键闸门：同一条记录重复点击复用同一个键 */
const cancelGate = createIdempotencyGate()

// 当前登录用户角色；未登录时为 undefined，等价于没有任何权限
const role = currentUser()?.role
// 是否具备预订管理能力：决定新建、编辑、取消按钮是否渲染
const canManage = computed(() => (role ? hasPermission(role, 'reservation:manage') : false))

// 把状态映射表转成 [值, 标签] 数组，供 ElSelect 的 v-for 直接渲染
const statusOptions = Object.entries(RESERVATION_STATUS_LABELS) as [ReservationStatus, string][]

// 房型 id -> 房型名；字典未加载或缺失时退回显示 id，避免表格留空
const roomTypeName = (id: string): string =>
  roomTypes.value.find((item) => item.id === id)?.name ?? id

/** 房型单价用于「金额参考」列，展示统一交给 `MoneyText`（含汇率折算与缺失提示） */
// 按 id 取完整房型对象（含每晚房价与币种）；找不到返回 null 让模板走占位分支
const roomTypeOf = (id: string): AdminRoomType | null =>
  roomTypes.value.find((item) => item.id === id) ?? null

// 拉取房型字典：失败时降级为空数组，保证主列表仍可展示（只是名称退回 id）
async function loadRoomTypes(): Promise<void> {
  try {
    // 固定取第一页 100 条，覆盖中小型酒店的全部房型
    const result = await fetchRoomTypes({ page: 1, pageSize: 100 })
    // 写入字典后，模板中的房型名与单价解析立即生效
    roomTypes.value = result.items
  } catch {
    // 静默失败：房型名缺失只是展示降级，不应覆盖列表自身更关键的错误提示
    roomTypes.value = []
  }
}

// 主查询：按当前筛选与分页拉取预订列表，是列表数据的唯一写入口
async function load(): Promise<void> {
  // 进入加载态：表格骨架 + 刷新按钮转圈
  loading.value = true
  // 清空上次错误，避免请求成功后仍残留错误态
  loadError.value = null
  try {
    // 空串统一转 undefined，避免把「未填写」当作有效筛选条件传给后端
    const result = await fetchReservations({
      status: status.value || undefined,
      checkinDateFrom: checkinDateFrom.value || undefined,
      checkinDateTo: checkinDateTo.value || undefined,
      page: page.value,
      pageSize: pageSize.value,
    })
    // 直接以服务端返回替换当前页，不做本地拼接，确保与后端一致
    items.value = result.items
    total.value = result.total
  } catch (error) {
    // 把异常翻译成可读文案，交由 AsyncSection 展示并提供重试入口
    loadError.value = describeSubmitFailure(error).message
    // 失败时清空数据，防止旧数据与错误提示同时出现造成误读
    items.value = []
    total.value = 0
  } finally {
    // 无论成功失败都退出加载态
    loading.value = false
  }
}

// 筛选条件变更后的统一入口：回到第一页再查询，避免停留在越界页
function applyFilters(): void {
  page.value = 1
  // 事件处理器不需要返回 Promise，用 void 显式丢弃
  void load()
}

/** 新建走独立表单页 `/admin/reservations/new`；编辑仍用本页弹窗 */
// 打开新建页：新建字段多且需选房型，独立页面比弹窗更适合
function openCreate(): void {
  void router.push('/admin/reservations/new')
}

// 打开编辑弹窗：列表只有摘要字段，先按 id 拉完整详情再回填表单
async function openEdit(row: ReservationSummary): Promise<void> {
  try {
    // 拉取完整记录（含联系人、房型、人数等表单必填字段）
    editing.value = await fetchReservation(row.id)
    // 数据就绪后再打开弹窗，避免表单先渲染空值再闪烁
    dialogVisible.value = true
  } catch (error) {
    // 拉取失败只提示错误，不打开空弹窗
    ElMessage.error(describeSubmitFailure(error).message)
  }
}

// 弹窗保存成功回调：关闭弹窗、释放编辑对象并刷新列表
async function handleSaved(): Promise<void> {
  dialogVisible.value = false
  editing.value = null
  // 重新查询以反映最新状态与金额，等刷新完成再结束回调
  await load()
}

// 取消预订：先说明业务影响并二次确认，再带幂等键提交
async function cancel(row: ReservationSummary): Promise<void> {
  try {
    // 明确告知「库存释放 / 客人无法入住 / 不可撤销」，并把「保留预订」设为取消按钮
    await ElMessageBox.confirm(
      `取消预订后，该日期区间的房型库存会立即释放，客人将无法按原记录入住，操作不可撤销。确认取消「${row.contactName}」的预订？`,
      '取消预订',
      { confirmButtonText: '确认取消', cancelButtonText: '保留预订', type: 'warning' },
    )
  } catch {
    // 用户点「保留预订」或关闭确认框：直接返回，不发起任何请求
    return
  }

  // 标记该行正在取消：按钮进入 loading，同时阻止重复提交
  cancelingId.value = row.id
  try {
    // 幂等键按记录维度生成并复用，网络重试或重复点击不会产生第二次取消
    await cancelReservation(row.id, cancelGate(`cancel:${row.id}`))
    ElMessage.success('预订已取消')
    // 刷新列表：状态列与行内操作按钮随之更新
    await load()
    // 若详情抽屉正打开同一条记录，同步刷新抽屉内容
    if (drawerVisible.value) {
      await openDetail(row.id)
    }
  } catch (error) {
    // 取消失败（状态已变更、权限不足、并发冲突）时展示后端文案
    ElMessage.error(describeSubmitFailure(error).message)
  } finally {
    // 释放行级 loading，允许后续操作
    cancelingId.value = null
  }
}

// 打开详情抽屉：先打开再加载，让用户立即看到骨架而不是空白等待
async function openDetail(id: string): Promise<void> {
  drawerVisible.value = true
  detailLoading.value = true
  detailError.value = null
  // 记录 id，供重试入口复用（抽屉自身不带 id 参数）
  detailId.value = id
  try {
    detail.value = await fetchReservation(id)
  } catch (error) {
    detailError.value = describeSubmitFailure(error).message
    // 失败时清空详情，交给 AsyncSection 展示错误态与重试
    detail.value = null
  } finally {
    detailLoading.value = false
  }
}

/** 详情抽屉的重试入口 */
// 重试详情加载：仅在已记录 id 时执行，避免无意义的空请求
function retryDetail(): void {
  if (detailId.value) {
    void openDetail(detailId.value)
  }
}

// 翻页即查询：页码已由分页器 v-model:current-page 更新
watch(page, () => void load())
// 修改每页条数时回到第一页再查询，避免页码越界
watch(pageSize, () => {
  page.value = 1
  void load()
})

/** 顶栏切换门店后重新拉取本店房型与预订 */
// 门店切换：预订与房型均按门店隔离，重置分页并并行重取，避免串店数据
watchCurrentHotel(() => {
  page.value = 1
  void Promise.all([loadRoomTypes(), load()])
})

// 首次进入页面：并行加载房型字典与列表，缩短首屏等待时间
onMounted(async () => {
  await Promise.all([loadRoomTypes(), load()])
})

// 空态判定：非加载中、无错误且确实没有数据，才提示「该筛选条件下没有预订」
const isEmpty = computed(() => !loading.value && !loadError.value && items.value.length === 0)
</script>

<template>
  <section class="reservations">
    <!-- 页头：标题、业务说明与新建入口 -->
    <header class="reservations__header">
      <!-- 左侧纯文案区 -->
      <div>
        <!-- 页面标题 -->
        <h2 class="reservations__title">预订</h2>
        <!-- 一句话说明本页能做什么，降低使用门槛 -->
        <p class="reservations__hint">按状态与入住日筛选，新建、编辑或取消预订。</p>
      </div>
      <!-- 新建预订按钮：仅具备 reservation:manage 权限时渲染 -->
      <ElButton v-if="canManage" type="primary" @click="openCreate">新建预订</ElButton>
    </header>

    <!-- 筛选栏：状态 + 入住日区间 + 手动刷新 -->
    <div class="surface-card reservations__filters">
      <!-- 状态筛选组：label 包裹保证点击文字也能聚焦控件 -->
      <label class="filter">
        <!-- 字段名 -->
        <span class="filter__label">状态</span>
        <!-- 绑定 status；change 时交给 applyFilters 重置页码并查询，clearable 可恢复「全部」 -->
        <ElSelect v-model="status" placeholder="全部状态" clearable @change="applyFilters">
          <!-- 状态选项由 RESERVATION_STATUS_LABELS 派生，与后端枚举保持同源 -->
          <ElOption
            v-for="[value, label] in statusOptions"
            :key="value"
            :label="label"
            :value="value"
          />
        </ElSelect>
      </label>

      <!-- 入住日起筛选组 -->
      <label class="filter">
        <!-- 字段名 -->
        <span class="filter__label">入住日从</span>
        <!-- value-format 固定 YYYY-MM-DD，直接作为接口参数，避免时区与格式转换 -->
        <ElDatePicker
          v-model="checkinDateFrom"
          type="date"
          value-format="YYYY-MM-DD"
          format="YYYY-MM-DD"
          placeholder="起始日"
          @change="applyFilters"
        />
      </label>

      <!-- 入住日止筛选组 -->
      <label class="filter">
        <!-- 字段名 -->
        <span class="filter__label">入住日至</span>
        <!-- 与起始日成对使用，构成入住日闭区间筛选 -->
        <ElDatePicker
          v-model="checkinDateTo"
          type="date"
          value-format="YYYY-MM-DD"
          format="YYYY-MM-DD"
          placeholder="截止日"
          @change="applyFilters"
        />
      </label>

      <!-- 手动刷新：筛选条件未变时也可重新拉取（如他人刚改过订单） -->
      <ElButton type="primary" :loading="loading" @click="load">刷新</ElButton>
    </div>

    <!-- 列表主体卡片 -->
    <div class="surface-card reservations__body">
      <!-- 异步区块：统一处理加载中、加载失败、空数据三态，并暴露重试 -->
      <AsyncSection
        :loading="loading"
        :error="loadError"
        :empty="isEmpty"
        empty-text="该筛选条件下没有预订"
        :on-retry="load"
      >
        <!-- 表格外层：窄屏横向滚动，避免列被压缩换行 -->
        <div class="reservations__table-wrap">
          <!-- 预订单表格：以 id 作为行键，斑马纹提升可读性，列宽按内容自适应 -->
          <ElTable :data="items" row-key="id" stripe table-layout="auto">
            <!-- 联系人：预订人姓名，前台核对与通知的主要依据 -->
            <ElTableColumn prop="contactName" label="联系人" min-width="110" />
            <!-- 房型列：接口只返回 roomTypeId，这里用字典翻译成房型名 -->
            <ElTableColumn label="房型" min-width="140">
              <!-- 自定义单元格：显示房型名称，字典缺失时退回 id -->
              <template #default="{ row }">{{ roomTypeName(row.roomTypeId) }}</template>
            </ElTableColumn>
            <!-- 入住日：决定库存占用的起始夜晚 -->
            <ElTableColumn prop="checkinDate" label="入住日" min-width="110" />
            <!-- 离店日：与入住日共同决定占用几晚 -->
            <ElTableColumn prop="checkoutDate" label="离店日" min-width="110" />
            <!-- 入住人数：用于核对房型可住上限 -->
            <ElTableColumn prop="guestCount" label="人数" min-width="80" />
            <!-- 状态列：不同订单状态用不同颜色标签，便于快速扫视 -->
            <ElTableColumn label="状态" min-width="100">
              <!-- 自定义单元格：按状态映射标签颜色（已预订/在住/已离店/已取消） -->
              <template #default="{ row }">
                <!-- 标签颜色映射：reserved=主色、checked_in=警告色、checked_out=成功色、其余=灰色 -->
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
                  <!-- 状态中文标签，避免直接暴露英文枚举 -->
                  {{ RESERVATION_STATUS_LABELS[row.status as ReservationStatus] }}
                </ElTag>
              </template>
            </ElTableColumn>
            <!-- 金额参考列：展示房型当前每晚单价，仅供报价参考，不等于订单最终金额 -->
            <ElTableColumn label="金额参考" min-width="180">
              <!-- 自定义单元格：房型存在时渲染金额，否则显示占位符 -->
              <template #default="{ row }">
                <!-- 房型字典命中时才展示金额 -->
                <template v-if="roomTypeOf(row.roomTypeId)">
                  <!-- 金额组件负责分转元与币种符号，后面补「／晚」说明计价单位 -->
                  <MoneyText
                    :amount-cents="roomTypeOf(row.roomTypeId)?.nightlyRateCents ?? 0"
                    :currency="roomTypeOf(row.roomTypeId)?.currency ?? 'CNY'"
                  />／晚
                </template>
                <!-- 房型缺失时用破折号占位，避免显示 0 元误导报价 -->
                <span v-else>—</span>
              </template>
            </ElTableColumn>
            <!-- 操作列：详情常驻，编辑与取消仅在「已预订」且有权时出现 -->
            <ElTableColumn label="操作" min-width="200">
              <!-- 自定义单元格：行内操作按钮组 -->
              <template #default="{ row }">
                <!-- 按钮横向排列，窄屏自动换行 -->
                <div class="reservations__actions">
                  <!-- 查看详情：所有角色可用，打开右侧抽屉 -->
                  <ElButton
                    size="small"
                    text
                    type="primary"
                    :aria-label="`查看预订详情 ${row.contactName}`"
                    @click="openDetail(row.id)"
                  >
                    详情
                  </ElButton>
                  <!-- 编辑：仅「已预订」状态可改，已入住/已取消不允许再改订单 -->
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
                  <!-- 取消：同样限「已预订」，加载态跟随 cancelingId 精确到行 -->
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
            <!-- 表格内空态：AsyncSection 已判空，这里兜底 el-table 自带的空占位 -->
            <template #empty>
              <!-- 空态占位：表体无数据时提示「没有预订」，避免留下一片空白区域 -->
              <ElEmpty description="没有预订" />
            </template>
          </ElTable>
        </div>

        <!-- 分页区：右对齐，支持切页与改每页条数 -->
        <div class="reservations__pagination">
          <!-- 分页器：页码与每页条数双向绑定，变化由 watch 触发重新查询 -->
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

    <!-- 编辑弹窗：受控 visible + 待编辑记录 + 房型选项；close 关闭，saved 保存后刷新 -->
    <ReservationFormDialog
      :visible="dialogVisible"
      :reservation="editing"
      :room-types="roomTypes"
      @close="dialogVisible = false"
      @saved="handleSaved"
    />

    <!-- 详情抽屉：右侧滑出，宽度固定 420px 以容纳字段列表 -->
    <ElDrawer v-model="drawerVisible" title="预订详情" size="420px">
      <!-- 抽屉内异步区块：独立的加载/错误/空态，重试走 retryDetail -->
      <AsyncSection
        :loading="detailLoading"
        :error="detailError"
        :empty="!detail"
        empty-text="没有详情"
        :on-retry="retryDetail"
      >
        <!-- 详情字段列表：语义化 dl，逐项展示状态、联系人、日期与办理留痕 -->
        <dl v-if="detail" class="reservations__detail">
          <!-- 当前订单状态：决定下方是否还能取消 -->
          <div>
            <!-- 字段名：状态，标明下一行值是订单生命周期中的哪个阶段 -->
            <dt>状态</dt>
            <!-- 状态值：用中文标签展示，避免把英文枚举直接暴露给前台 -->
            <dd>{{ RESERVATION_STATUS_LABELS[detail.status] }}</dd>
          </div>
          <!-- 预订联系人：取消确认文案同样使用该字段 -->
          <div>
            <!-- 字段名：联系人，与下方姓名一一对应 -->
            <dt>联系人</dt>
            <!-- 联系人姓名：前台核对身份、电话通知时读取，取消预订的确认文案也用它 -->
            <dd>{{ detail.contactName }}</dd>
          </div>
          <!-- 联系电话：供前台到店前确认或异常联络 -->
          <div>
            <!-- 字段名：联系电话 -->
            <dt>联系电话</dt>
            <!-- 电话原样输出、不做脱敏或格式化，保证按客人填写的号码直接拨出 -->
            <dd>{{ detail.contactPhone }}</dd>
          </div>
          <!-- 房型：id 翻译成名称，字典缺失时退回 id -->
          <div>
            <!-- 字段名：房型 -->
            <dt>房型</dt>
            <!-- 房型名称：经字典把 id 转成可读名称，字典缺失时仍显示 id 便于排查 -->
            <dd>{{ roomTypeName(detail.roomTypeId) }}</dd>
          </div>
          <!-- 入住到离店的日期区间，决定占用库存的夜晚数 -->
          <div>
            <!-- 字段名：入住 / 离店，提示下一行是区间而非单个日期 -->
            <dt>入住 / 离店</dt>
            <!-- 日期区间：用箭头连接两端，直观表达占用库存的起止时段 -->
            <dd>{{ detail.checkinDate }} → {{ detail.checkoutDate }}</dd>
          </div>
          <!-- 入住人数：核对房型可住上限 -->
          <div>
            <!-- 字段名：入住人数 -->
            <dt>入住人数</dt>
            <!-- 人数值：补「人」单位，避免纯数字被误读为房间数 -->
            <dd>{{ detail.guestCount }} 人</dd>
          </div>
          <!-- 每晚房价：取房型当前单价作参考，币种随房型返回 -->
          <div>
            <!-- 字段名：每晚房价 -->
            <dt>每晚房价</dt>
            <!-- 房价容器：内部按房型是否存在，切换金额组件与占位符两种分支 -->
            <dd>
              <!-- 房型字典命中时才渲染金额组件 -->
              <template v-if="roomTypeOf(detail.roomTypeId)">
                <!-- 金额组件：传入分值与币种，由它统一做分转元、符号与缺失兜底 -->
                <MoneyText
                  :amount-cents="roomTypeOf(detail.roomTypeId)?.nightlyRateCents ?? 0"
                  :currency="roomTypeOf(detail.roomTypeId)?.currency ?? 'CNY'"
                />
              </template>
              <!-- 房型缺失时用破折号占位，避免 0 元造成报价误解 -->
              <span v-else>—</span>
            </dd>
          </div>
          <!-- 已分配房间：仅预订未排房时为空，用「尚未分配」说明而非空白 -->
          <div>
            <!-- 字段名：房间 -->
            <dt>房间</dt>
            <!-- 房间号：为空表示「仅预订未排房」，显式文案比留空更易理解 -->
            <dd>{{ detail.roomId ?? '尚未分配' }}</dd>
          </div>
          <!-- 创建时间：按酒店时区格式化，避免浏览器时区差异 -->
          <div>
            <!-- 字段名：创建时间 -->
            <dt>创建时间</dt>
            <!-- 创建时间值：按酒店时区格式化，用于审计下单时刻 -->
            <dd>{{ formatDateTime(detail.createdAt) }}</dd>
          </div>
          <!-- 更新时间：反映最后一次变更（编辑、状态流转） -->
          <div>
            <!-- 字段名：更新时间 -->
            <dt>更新时间</dt>
            <!-- 更新时间值：配合状态列可判断最近一次流转发生在何时 -->
            <dd>{{ formatDateTime(detail.updatedAt) }}</dd>
          </div>
          <!-- 入住办理：办理时间与经办人，未办理时显示占位 -->
          <div>
            <!-- 字段名：入住办理 -->
            <dt>入住办理</dt>
            <!-- 入住留痕：办理时间 + 经办人，未办理时两者都以占位符呈现 -->
            <dd>{{ formatDateTime(detail.checkedInAt) }}（{{ detail.checkedInBy ?? '—' }}）</dd>
          </div>
          <!-- 退房办理：办理时间与经办人，未办理时显示占位 -->
          <div>
            <!-- 字段名：退房办理 -->
            <dt>退房办理</dt>
            <!-- 退房留痕：办理时间 + 经办人，供结算核对与责任追溯 -->
            <dd>{{ formatDateTime(detail.checkedOutAt) }}（{{ detail.checkedOutBy ?? '—' }}）</dd>
          </div>
        </dl>
        <!-- 抽屉内取消入口：与行内「取消」同一处理逻辑，仅「已预订」且有权时出现 -->
        <div
          v-if="detail && canManage && detail.status === 'reserved'"
          class="reservations__detail-actions"
        >
          <!-- 取消该预订：点击后会先弹出影响说明与二次确认 -->
          <ElButton type="danger" plain @click="cancel(detail)">取消该预订</ElButton>
        </div>
      </AsyncSection>
    </ElDrawer>
  </section>
</template>

<style scoped>
/* 页面根容器：纵向排布各区段，统一用间距变量控制留白 */
.reservations {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* 页头：左文案右按钮，两端对齐；窄屏换行避免按钮挤压标题 */
.reservations__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

/* 页面标题：跟随全局标题字号，保持 admin 各页一致 */
.reservations__title {
  font-size: var(--font-size-title);
}

/* 标题下方说明文字：弱化颜色与字号，形成次级信息层次 */
.reservations__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

/* 筛选卡片：横向排列，底部对齐保证各控件基线与按钮齐平 */
.reservations__filters {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--space-3);
  padding: var(--space-4);
}

/* 单个筛选项：标签在上控件在下，最小宽度防止控件被压得过窄 */
.filter {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 150px;
  flex: 1 1 150px;
}

/* 筛选字段名：弱化样式，与控件视觉区分 */
.filter__label {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

/* 列表卡片：纵向排布表格与分页 */
.reservations__body {
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

/* 表格外层：列多时允许横向滚动，避免内容被压缩到不可读 */
.reservations__table-wrap {
  width: 100%;
  overflow-x: auto;
}

/* 行内操作按钮组：横向排列并允许换行，适配窄列宽 */
.reservations__actions {
  display: flex;
  gap: var(--space-1);
  flex-wrap: wrap;
}

/* 分页容器：右对齐，符合列表页常规布局 */
.reservations__pagination {
  display: flex;
  justify-content: flex-end;
}

/* 详情字段列表：纵向排列各项，清除 dl 默认外边距 */
.reservations__detail {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin: 0;
}

/* 详情字段名：弱化颜色与小字号，形成「标签-值」层次 */
.reservations__detail dt {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

/* 详情字段值：清除 dd 默认缩进，长文本（如房型 id）允许断行 */
.reservations__detail dd {
  margin: 0;
  color: var(--color-text);
  word-break: break-all;
}

/* 抽屉底部操作区：与上方字段保持间距，按钮左对齐 */
.reservations__detail-actions {
  display: flex;
  margin-top: var(--space-4);
}
</style>
