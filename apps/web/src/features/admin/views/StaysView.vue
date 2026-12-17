<script setup lang="ts">
/**
 * 入住退房 `/admin/stays`。
 * 「待入住」使用 `status=reserved`，「在住」使用 `status=checked_in`。
 * 入住走 `CheckInDialog` 分配房间；退房需说明影响并二次确认；成功后刷新。
 *
 * 组件职责：用 Tabs 在两个视角间切换——待入住（为预订分配房间并办理入住）与在住（办理退房）。
 * 退房调用使用幂等闸门，保证同一预订重复点击只生效一次，避免重复退房造成房态错乱。
 */
// 引入组合式 API：computed 派生权限/状态映射/空态、onMounted 首屏加载、ref 保存状态、watch 监听分页
import { computed, onMounted, ref, watch } from 'vue'
// 按需引入 Element Plus 组件：按钮、空态、全局提示、确认框、分页、表格、表格列、标签页与标签页容器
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

// 基于角色的权限判定：决定是否展示「办理入住/办理退房」按钮
import { hasPermission } from '@/features/auth/permissions'
// 读取当前登录用户，用于取出角色做权限判断
import { currentUser } from '@/features/auth/session'
// 通用异步区块：统一处理加载中、错误重试与空态
import AsyncSection from '@/shared/AsyncSection.vue'
// 金额展示组件：把「分」为单位的房价按币种格式化，避免各页面自行换算
import MoneyText from '@/shared/MoneyText.vue'
// 统一失败描述：把异常转换成可直接展示给用户的中文提示
import { describeSubmitFailure } from '@/shared/form-errors'
// 管理端 API：退房、按 id 取预订详情（入住弹窗需要完整信息）、预订分页列表、房型字典
import {
  checkOutReservation,
  fetchReservation,
  fetchReservations,
  fetchRoomTypes,
} from '../api/admin-api'
// 幂等键闸门工厂：为同一业务对象生成可复用的幂等键，防止重复提交
import { createIdempotencyGate } from '../api/idempotency'
// 数据类型：房型、预订详情、预订状态枚举、预订列表摘要
import type {
  AdminRoomType,
  Reservation,
  ReservationStatus,
  ReservationSummary,
} from '../api/types'
// 订阅门店切换事件：切换酒店后重新拉取本店房型与入住退房列表
import { watchCurrentHotel } from '../hotel-store'
// 入住登记弹窗：分配房间、确认入住信息后把预订状态改为在住
import CheckInDialog from '../components/CheckInDialog.vue'

// 两个页签的取值类型：arriving 表示待入住，in_house 表示在住
type StayTab = 'arriving' | 'in_house'

// 当前页签，默认停在「待入住」（前台最常用视角）
const tab = ref<StayTab>('arriving')
// 当前页预订列表（摘要结构，足够支撑表格展示）
const items = ref<ReservationSummary[]>([])
// 当前页签下的记录总数，供分页器计算页数
const total = ref(0)
// 当前页码（从 1 开始）
const page = ref(1)
// 每页条数，默认 20
const pageSize = ref(20)
// 列表加载中标记
const loading = ref(false)
// 列表加载错误文案，非空时展示错误态与重试
const loadError = ref<string | null>(null)

// 房型字典（最多 100 条）：用于把 roomTypeId 显示为房型名称、并给出每晚参考价
const roomTypes = ref<AdminRoomType[]>([])
// 入住弹窗显隐
const checkInVisible = ref(false)
// 入住弹窗的目标预订详情：点击「办理入住」时按 id 拉取完整信息后填入
const checkInTarget = ref<Reservation | null>(null)
// 正在办理退房的预订 id：让该行按钮单独进入 loading
const checkingOutId = ref<string | null>(null)

/** 退房的幂等键闸门：同一条记录重复点击复用同一个键 */
// 创建幂等闸门：以业务键（如 checkout:xxx）为参数，重复调用返回同一个幂等键
const checkOutGate = createIdempotencyGate()

// 当前登录用户角色（未登录为 undefined）
const role = currentUser()?.role
// 是否具备预订操作权限（reservation:operate）：决定入住/退房按钮是否渲染
const canOperate = computed(() => (role ? hasPermission(role, 'reservation:operate') : false))

// 页签 → 后端查询状态：待入住查 reserved，在住查 checked_in
const statusForTab = computed<ReservationStatus>(() =>
  tab.value === 'arriving' ? 'reserved' : 'checked_in',
)

// 把 roomTypeId 翻译成房型名称；字典未命中时退化为 id，避免显示空白
const roomTypeName = (id: string): string =>
  roomTypes.value.find((item) => item.id === id)?.name ?? id

/** 房型单价用于「金额参考」列，展示统一交给 `MoneyText` */
// 按 id 取完整房型对象；取不到返回 null，模板据此展示占位符
const roomTypeOf = (id: string): AdminRoomType | null =>
  roomTypes.value.find((item) => item.id === id) ?? null

// 加载房型字典：仅取第一页 100 条，覆盖门店常用房型
async function loadRoomTypes(): Promise<void> {
  // try/catch 包裹：房型字典是辅助数据，失败不应阻塞主列表
  try {
    // 请求房型分页数据（第 1 页、100 条）
    const result = await fetchRoomTypes({ page: 1, pageSize: 100 })
    // 写入字典，供房型名称与参考价展示
    roomTypes.value = result.items
  } catch {
    // 失败时置空字典，房型名称回退显示 id、参考价列显示占位符
    roomTypes.value = []
  }
}

// 加载当前页签下的预订列表：置加载态、清错误、写入数据与总数，失败时清空并记录可读错误
async function load(): Promise<void> {
  // 进入加载态
  loading.value = true
  // 清除上一轮错误
  loadError.value = null
  // try/catch/finally 保证加载态复位
  try {
    // 按当前页签对应状态 + 分页参数请求预订列表
    const result = await fetchReservations({
      status: statusForTab.value,
      page: page.value,
      pageSize: pageSize.value,
    })
    // 写入本页数据
    items.value = result.items
    // 写入总数供分页器使用
    total.value = result.total
  } catch (error) {
    // 异常转中文提示，交由 AsyncSection 错误态展示
    loadError.value = describeSubmitFailure(error).message
    // 清空列表，避免旧数据与新错误并存
    items.value = []
    // 总数清零，避免分页器停留在无效页码
    total.value = 0
  } finally {
    // 结束加载态
    loading.value = false
  }
}

// 打开入住登记弹窗：先按 id 拉取预订详情（摘要缺少住客、房型等完整字段），成功后再显示弹窗
async function openCheckIn(row: ReservationSummary): Promise<void> {
  // try/catch 包裹：详情拉取失败时给出提示，不打开一个空弹窗
  try {
    // 用摘要中的 id 换取完整预订对象，作为弹窗入参
    checkInTarget.value = await fetchReservation(row.id)
    // 详情就绪后再打开弹窗，避免弹窗内出现空白骨架
    checkInVisible.value = true
  } catch (error) {
    // 拉取失败：提示具体原因，让前台可以重试或联系运维
    ElMessage.error(describeSubmitFailure(error).message)
  }
}

// 入住成功回调：关闭弹窗、清空目标预订并刷新列表（该预订已从待入住转入在住）
async function handleCheckedIn(): Promise<void> {
  // 关闭入住弹窗
  checkInVisible.value = false
  // 清空目标预订，避免下次打开残留上一位客人信息
  checkInTarget.value = null
  // 重新加载当前页签列表
  await load()
}

// 办理退房：二次确认（说明房态会转待清洁且不可撤销），确认后带幂等键调用退房接口
async function checkOut(row: ReservationSummary): Promise<void> {
  // 二次确认：退房不可撤销且会改变房态，必须让用户明确知悉后果
  try {
    // 确认框文案带上联系人姓名与房态影响说明
    await ElMessageBox.confirm(
      `办理退房后房间会立即变为待清洁，且不能继续登记在住，操作不可撤销。确认「${row.contactName}」退房？`,
      '办理退房',
      { confirmButtonText: '确认退房', cancelButtonText: '取消', type: 'warning' },
    )
  } catch {
    // 用户取消或关闭弹窗：直接返回，不发请求
    return
  }

  // 记录正在退房的预订 id，令该行按钮进入 loading
  checkingOutId.value = row.id
  // try/catch/finally 保证 loading 状态复位
  try {
    // 以「checkout:预订id」为业务键取幂等键，重复点击只会产生一个有效请求
    await checkOutReservation(row.id, checkOutGate(`checkout:${row.id}`))
    // 成功提示说明房态已转为待清洁，便于前台衔接保洁
    ElMessage.success('已办理退房，房间转为待清洁')
    // 重新加载列表，该预订应从「在住」列表消失
    await load()
  } catch (error) {
    // 失败时展示后端原因或通用提示
    ElMessage.error(describeSubmitFailure(error).message)
  } finally {
    // 结束退房中状态
    checkingOutId.value = null
  }
}

// 页签切换处理：不同页签的数据集完全不同，必须回到第一页并重新加载
function switchTab(): void {
  // 重置页码，避免在新页签下停留在不存在的页码
  page.value = 1
  // 按新页签对应的状态重新加载
  void load()
}

// 监听页码变化：翻页即按新页码加载
watch(page, () => void load())
// 监听每页条数变化：先回第一页再加载，避免空页
watch(pageSize, () => {
  // 重置页码
  page.value = 1
  // 按新页大小重新加载
  void load()
})

/** 顶栏切换门店后重新拉取本店房型与在住/待入住列表 */
watchCurrentHotel(() => {
  // 切店后原页码无意义，回到第一页
  page.value = 1
  // 房型字典与入住列表都依赖门店，并行刷新
  void Promise.all([loadRoomTypes(), load()])
})

// 首屏加载：房型字典与待入住列表并行请求，缩短首屏等待
onMounted(async () => {
  // Promise.all 并行执行，二者完成后再结束挂载钩子
  await Promise.all([loadRoomTypes(), load()])
})

// 空态判定：非加载中、无错误且无数据时展示 AsyncSection 空态
const isEmpty = computed(() => !loading.value && !loadError.value && items.value.length === 0)
</script>

<template>
  <section class="stays">
    <!-- 页面头部：标题 + 说明，说明本页两个页签各自能做什么 -->
    <header class="stays__header">
      <!-- 页面标题：与左侧导航「入住退房」菜单对应 -->
      <h2 class="stays__title">入住退房</h2>
      <!-- 页面说明：一句话交代待入住与在住两个视角的操作 -->
      <p class="stays__hint">为待入住预订分配房间并办理入住，为在住客人办理退房。</p>
    </header>

    <!-- 主卡片：包含页签与下方列表 -->
    <div class="surface-card stays__body">
      <!-- 页签容器：v-model 绑定当前页签，tab-change 时重置分页并重新加载 -->
      <ElTabs v-model="tab" @tab-change="switchTab">
        <!-- 待入住页签：name 必须与 StayTab 取值一致，作为后端状态的映射依据 -->
        <ElTabPane label="待入住" name="arriving" />
        <!-- 在住页签：展示已办理入住的客人，可执行退房 -->
        <ElTabPane label="在住" name="in_house" />
      </ElTabs>

      <!-- 异步区块：统一处理加载中/错误重试/空态，空态文案随页签变化 -->
      <AsyncSection
        :loading="loading"
        :error="loadError"
        :empty="isEmpty"
        :empty-text="tab === 'arriving' ? '没有待入住的预订' : '没有在住客人'"
        :on-retry="load"
      >
        <!-- 表格横向滚动容器：窄屏可左右滑动 -->
        <div class="stays__table-wrap">
          <!-- 预订表格：row-key 用 id，stripe 斑马纹，auto 布局自适应列宽 -->
          <ElTable :data="items" row-key="id" stripe table-layout="auto">
            <!-- 联系人列：用于前台与客人核对身份 -->
            <ElTableColumn prop="contactName" label="联系人" min-width="110" />
            <!-- 房型列：后端只给 roomTypeId，需用房型字典翻译成名称 -->
            <ElTableColumn label="房型" min-width="140">
              <!-- 自定义单元格：调用 roomTypeName 做 id → 名称映射 -->
              <template #default="{ row }">{{ roomTypeName(row.roomTypeId) }}</template>
            </ElTableColumn>
            <!-- 入住日列：预订抵店日期 -->
            <ElTableColumn prop="checkinDate" label="入住日" min-width="110" />
            <!-- 离店日列：预订离店日期，决定住宿晚数 -->
            <ElTableColumn prop="checkoutDate" label="离店日" min-width="110" />
            <!-- 人数列：该预订的入住人数 -->
            <ElTableColumn prop="guestCount" label="人数" min-width="80" />
            <!-- 房间列：已分配房间 id，未分配时显示占位文案 -->
            <ElTableColumn label="房间" min-width="100">
              <!-- 自定义单元格：roomId 为空时明确写「未分配」而不是留空 -->
              <template #default="{ row }">{{ row.roomId ?? '未分配' }}</template>
            </ElTableColumn>
            <!-- 金额参考列：展示该房型每晚参考价，供前台口头报价参考 -->
            <ElTableColumn label="金额参考" min-width="180">
              <!-- 自定义单元格：先判断房型是否在字典中，再渲染金额 -->
              <template #default="{ row }">
                <!-- 房型存在时：展示金额并在后缀标注「／晚」 -->
                <template v-if="roomTypeOf(row.roomTypeId)">
                  <!-- 金额展示：取房型每晚参考价（分）与币种；缺失时给 0 与 CNY 兜底 -->
                  <MoneyText
                    :amount-cents="roomTypeOf(row.roomTypeId)?.nightlyRateCents ?? 0"
                    :currency="roomTypeOf(row.roomTypeId)?.currency ?? 'CNY'"
                  />／晚
                </template>
                <!-- 房型字典缺失时：用破折号占位，避免误显示 0 元 -->
                <span v-else>—</span>
              </template>
            </ElTableColumn>
            <!-- 状态列：用标签区分「未入住」与「在住」 -->
            <ElTableColumn label="状态" min-width="100">
              <!-- 自定义单元格：reserved 为主色（未入住），其余按橙色警示（在住待退房） -->
              <template #default="{ row }">
                <!-- 状态标签：未入住用主色（待办理入住）、在住用橙色（待办理退房） -->
                <ElTag
                  :type="row.status === 'reserved' ? 'primary' : 'warning'"
                  disable-transitions
                >
                  {{ row.status === 'reserved' ? '未入住' : '在住' }}
                </ElTag>
              </template>
            </ElTableColumn>
            <!-- 操作列：按权限与当前页签渲染入住或退房按钮 -->
            <ElTableColumn label="操作" min-width="140">
              <!-- 自定义单元格：同一列在不同页签下渲染不同按钮 -->
              <template #default="{ row }">
                <!-- 办理入住按钮：仅在有操作权限且处于「待入住」页签时出现 -->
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
                <!-- 办理退房按钮：仅在有操作权限且处于「在住」页签时出现，danger 提示不可逆 -->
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
                <!-- 无操作权限时给出说明文本，而不是让操作列空着让人困惑 -->
                <span v-if="!canOperate" class="stays__muted">无办理权限</span>
              </template>
            </ElTableColumn>
            <!-- 表格自身空态 -->
            <template #empty>
              <!-- 表格空态：当前页签下没有记录时展示占位说明 -->
              <ElEmpty description="没有记录" />
            </template>
          </ElTable>
        </div>

        <!-- 分页容器：右对齐 -->
        <div class="stays__pagination">
          <!-- 分页器：双向绑定页码与页大小，total 来自当前页签的列表总数 -->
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

    <!-- 入住登记弹窗：reservation 为按 id 拉取的完整预订详情，saved 后父页面刷新列表 -->
    <CheckInDialog
      :visible="checkInVisible"
      :reservation="checkInTarget"
      @close="checkInVisible = false"
      @saved="handleCheckedIn"
    />
  </section>
</template>

<style scoped>
/* 页面根容器：纵向布局，区块间统一间距 */
.stays {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* 页面头部：因本页头部只有标题与说明，采用纵向紧凑排布 */
.stays__header {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

/* 页面主标题字号：与其它管理页保持一致 */
.stays__title {
  font-size: var(--font-size-title);
}

/* 副标题说明：弱化颜色与字号，避免与正文抢注意力 */
.stays__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

/* 主卡片内容区：统一内边距，纵向排列页签、表格与分页 */
.stays__body {
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

/* 表格容器：占满宽度，列较多时横向滚动 */
.stays__table-wrap {
  width: 100%;
  overflow-x: auto;
}

/* 分页容器：右对齐 */
.stays__pagination {
  display: flex;
  justify-content: flex-end;
}

/* 无权限提示：弱化样式，表明是说明性文本而非可点击操作 */
.stays__muted {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}
</style>
