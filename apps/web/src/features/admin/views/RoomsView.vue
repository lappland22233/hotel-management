<script setup lang="ts">
/**
 * 房间管理 `/admin/rooms`。
 * 列表展示房号、房型、楼层、启用、维修与清洁状态；
 * 经理与运维可新建/编辑，拥有 `room:clean` 的角色可确认清洁（二次确认）。
 *
 * 组件职责：拉取当前门店的房间分页列表并渲染表格，房型列通过房型字典把 roomTypeId
 * 翻译成名称；提供新建/编辑弹窗与「确认清洁」操作（二次确认后调用后端把房态改回可用）。
 * 权限：`room:manage` 控制新建/编辑，`room:clean` 控制确认清洁按钮的可见性。
 */
// 引入组合式 API：computed 派生权限与空态、onMounted 首屏加载、ref 保存状态、watch 监听分页
import { computed, onMounted, ref, watch } from 'vue'
// 按需引入 Element Plus 组件：按钮、空态、全局提示、确认弹窗、分页、表格、表格列、标签
import {
  ElButton,
  ElEmpty,
  ElMessage,
  ElMessageBox,
  ElPagination,
  ElTable,
  ElTableColumn,
  ElTag,
} from 'element-plus'

// 基于角色的权限判定：区分「可管理房间」与「可确认清洁」两类操作
import { hasPermission } from '@/features/auth/permissions'
// 读取当前登录用户，用于取出角色做权限判断
import { currentUser } from '@/features/auth/session'
// 通用异步区块：统一处理加载中、错误重试与空态展示
import AsyncSection from '@/shared/AsyncSection.vue'
// 统一失败描述：把异常转换成可直接展示的中文提示
import { describeSubmitFailure } from '@/shared/form-errors'
// 管理端 API：房间分页列表、房型字典（用于把 roomTypeId 转名称）、确认清洁
import { fetchRooms, fetchRoomTypes, markRoomClean } from '../api/admin-api'
// 清洁状态中文文案映射：clean / needs_cleaning → 待清洁 / 已清洁
import { CLEANING_STATUS_LABELS } from '../api/types'
// 数据类型：AdminRoomType 用于房型下拉，Room 为房间行数据
import type { AdminRoomType, Room } from '../api/types'
// 订阅门店切换事件：切换酒店后需要重新拉取房型与房间
import { watchCurrentHotel } from '../hotel-store'
// 房间新建/编辑弹窗：room 为 null 时新建，有值时编辑
import RoomFormDialog from '../components/RoomFormDialog.vue'

// 当前页房间数据，直接绑定给表格
const items = ref<Room[]>([])
// 房间总数，供分页器计算页数
const total = ref(0)
// 当前页码（从 1 开始），变化时重新加载
const page = ref(1)
// 每页条数，默认 20；变化时回到第一页
const pageSize = ref(20)
// 列表加载中标记，驱动加载态与相关按钮禁用
const loading = ref(false)
// 列表加载错误文案，非空时展示错误态与重试入口
const loadError = ref<string | null>(null)

// 房型字典（一次拉取最多 100 条）：仅用于把房间的 roomTypeId 显示成房型名称
const roomTypes = ref<AdminRoomType[]>([])
// 房间表单弹窗显隐
const dialogVisible = ref(false)
// 正在编辑的房间；null 表示新建模式
const editing = ref<Room | null>(null)
// 正在执行「确认清洁」的房间 id：用于只让该行按钮进入 loading，避免整表禁用
const cleaningId = ref<string | null>(null)

// 当前登录用户角色；未登录时为 undefined（后续权限判定统一按无权限处理）
const role = currentUser()?.role
// 是否可管理房间（新建/编辑）：决定新建按钮与行内编辑按钮是否渲染
const canManage = computed(() => (role ? hasPermission(role, 'room:manage') : false))
// 是否可确认清洁：保洁/前台等拥有 room:clean 的角色可见「确认清洁」按钮
const canClean = computed(() => (role ? hasPermission(role, 'room:clean') : false))

// 把 roomTypeId 翻译成房型名称；字典未命中时退化为显示 id，保证不至于空白
const roomTypeName = (id: string): string =>
  roomTypes.value.find((item) => item.id === id)?.name ?? id

// 加载房型字典：仅取第一页 100 条即可覆盖绝大多数门店的房型数量
async function loadRoomTypes(): Promise<void> {
  // try/catch 包裹：房型字典属于辅助数据，失败不应阻塞房间列表
  try {
    // 请求房型分页数据（第 1 页、100 条）
    const result = await fetchRoomTypes({ page: 1, pageSize: 100 })
    // 写入房型字典，供房型列翻译使用
    roomTypes.value = result.items
  } catch {
    // 房型名称仅用于展示，失败时回退显示房型 ID
    roomTypes.value = []
  }
}

// 加载当前页房间列表：置加载态、清错误、写入数据与总数，失败时清空并记录可读错误
async function load(): Promise<void> {
  // 进入加载态
  loading.value = true
  // 清除上一轮错误文案
  loadError.value = null
  // try/catch/finally 保证加载态一定复位
  try {
    // 按当前分页参数请求房间列表（门店维度由请求上下文自动带上）
    const result = await fetchRooms({ page: page.value, pageSize: pageSize.value })
    // 写入本页房间数据
    items.value = result.items
    // 写入总数，供分页器渲染
    total.value = result.total
  } catch (error) {
    // 异常转中文提示，交由 AsyncSection 的错误态展示
    loadError.value = describeSubmitFailure(error).message
    // 清空列表，避免旧数据与新错误并存造成误读
    items.value = []
    // 总数清零，防止分页器停在不存在的页码
    total.value = 0
  } finally {
    // 结束加载态
    loading.value = false
  }
}

// 打开「新建房间」：清空编辑对象后显示弹窗，弹窗据此渲染空白表单
function openCreate(): void {
  // editing 置空表示新建
  editing.value = null
  // 显示表单弹窗
  dialogVisible.value = true
}

// 打开「编辑房间」：把当前行传入弹窗，表单预填该房间数据
function openEdit(row: Room): void {
  // 记录待编辑房间
  editing.value = row
  // 显示表单弹窗
  dialogVisible.value = true
}

// 弹窗保存成功回调：关闭弹窗、清空编辑态并刷新列表拿到最新数据
async function handleSaved(): Promise<void> {
  // 关闭表单弹窗
  dialogVisible.value = false
  // 清空编辑对象，避免下次新建残留旧数据
  editing.value = null
  // 重新加载列表
  await load()
}

// 确认清洁：先弹出二次确认（房态变更不可逆提示），确认后调用后端把房态改为可用
async function confirmClean(row: Room): Promise<void> {
  // 二次确认：清洁确认会让房间重新可入住，属于状态变更，必须让用户明确确认
  try {
    // 弹出确认框，文案中带上房号与后果说明
    await ElMessageBox.confirm(
      `确认房间 ${row.roomNumber} 已完成清扫？确认后房态变为可用，可重新办理入住。`,
      '确认清洁',
      { confirmButtonText: '确认清洁', cancelButtonText: '取消', type: 'warning' },
    )
  } catch {
    // 用户点取消或关闭弹窗：直接返回，不发起任何请求
    return
  }

  // 记录正在清洁的房间 id，令该行按钮进入 loading
  cleaningId.value = row.id
  // try/catch/finally 保证 loading 状态一定复位
  try {
    // 调用后端接口确认清洁（内部会把清洁状态置为 clean、房态置为可用）
    await markRoomClean(row.id)
    // 成功提示带上房号，便于用户对应到具体房间
    ElMessage.success(`房间 ${row.roomNumber} 已确认清洁`)
    // 重新加载列表，刷新清洁状态与房态展示
    await load()
  } catch (error) {
    // 失败时展示后端原因或通用中文提示
    ElMessage.error(describeSubmitFailure(error).message)
  } finally {
    // 结束清洁中状态
    cleaningId.value = null
  }
}

// 监听页码变化：翻页即按新页码加载
watch(page, () => void load())
// 监听每页条数变化：先回第一页再加载，避免停留在无效页码
watch(pageSize, () => {
  // 重置页码
  page.value = 1
  // 按新页大小重新加载
  void load()
})

/** 顶栏切换门店后重新拉取本店房型与房间 */
watchCurrentHotel(() => {
  // 切店后原页码无意义，回到第一页
  page.value = 1
  // 房型字典与房间列表都依赖门店，因此并行重新拉取
  void Promise.all([loadRoomTypes(), load()])
})

// 首屏加载：房型字典与房间列表并行请求，缩短首屏等待时间
onMounted(async () => {
  // Promise.all 并行执行两个请求，二者完成后再结束挂载钩子
  await Promise.all([loadRoomTypes(), load()])
})

// 空态判定：非加载中、无错误且无数据时展示 AsyncSection 空态
const isEmpty = computed(() => !loading.value && !loadError.value && items.value.length === 0)
</script>

<template>
  <section class="rooms">
    <!-- 页面头部：左侧标题说明，右侧新建按钮（按权限渲染） -->
    <header class="rooms__header">
      <!-- 标题与副标题容器 -->
      <div>
        <!-- 页面标题：与左侧导航「房间」菜单对应 -->
        <h2 class="rooms__title">房间</h2>
        <!-- 页面说明：一句话交代本页可维护的字段与操作范围 -->
        <p class="rooms__hint">维护房号、房型、楼层、启用与维修状态，并确认清洁。</p>
      </div>
      <!-- 新建房间按钮：仅 room:manage 权限可见，避免无权限用户点击后被后端拒绝 -->
      <ElButton v-if="canManage" type="primary" @click="openCreate">新建房间</ElButton>
    </header>

    <!-- 表格卡片：统一卡片容器，内部为异步区块 -->
    <div class="surface-card rooms__body">
      <!-- 异步区块：统一处理加载中/错误重试/空态，正常时渲染表格与分页 -->
      <AsyncSection
        :loading="loading"
        :error="loadError"
        :empty="isEmpty"
        empty-text="还没有房间，先新建房间"
        :on-retry="load"
      >
        <!-- 表格横向滚动容器：列较多时窄屏可左右滑动 -->
        <div class="rooms__table-wrap">
          <!-- 房间表格：row-key 用 id，stripe 斑马纹，auto 布局让列宽随内容自适应 -->
          <ElTable :data="items" row-key="id" stripe table-layout="auto">
            <!-- 房号列：如 8801，门店内唯一 -->
            <ElTableColumn prop="roomNumber" label="房号" min-width="100" />
            <!-- 房型列：后端只给 roomTypeId，需要前端字典翻译成名称 -->
            <ElTableColumn label="房型" min-width="140">
              <!-- 自定义单元格：调用 roomTypeName 做 id → 名称映射 -->
              <template #default="{ row }">{{ roomTypeName(row.roomTypeId) }}</template>
            </ElTableColumn>
            <!-- 楼层列：用于按层分批打扫与排房 -->
            <ElTableColumn prop="floor" label="楼层" min-width="80" />
            <!-- 启用列：停用房间不参与排房与预订 -->
            <ElTableColumn label="启用" min-width="90">
              <!-- 自定义单元格：按 enabled 展示启用/停用标签 -->
              <template #default="{ row }">
                <!-- 启用状态标签：启用为绿色可售、停用为灰色不可排房 -->
                <ElTag :type="row.enabled ? 'success' : 'info'" disable-transitions>
                  {{ row.enabled ? '已启用' : '已停用' }}
                </ElTag>
              </template>
            </ElTableColumn>
            <!-- 维修列：维修中房间不可售，用红色标签强调风险 -->
            <ElTableColumn label="维修" min-width="90">
              <!-- 自定义单元格：按 maintenance 展示维修中/正常 -->
              <template #default="{ row }">
                <!-- 维修标签：维修中红色高亮，正常为绿色 -->
                <ElTag :type="row.maintenance ? 'danger' : 'success'" disable-transitions>
                  {{ row.maintenance ? '维修中' : '正常' }}
                </ElTag>
              </template>
            </ElTableColumn>
            <!-- 清洁状态列：待清洁为橙色警示，已清洁为绿色 -->
            <ElTableColumn label="清洁状态" min-width="110">
              <!-- 自定义单元格：文案取自 CLEANING_STATUS_LABELS，避免各页面手写中文 -->
              <template #default="{ row }">
                <!-- 清洁状态标签：已清洁为绿色、待清洁为橙色，提示需要安排保洁 -->
                <ElTag
                  :type="row.cleaningStatus === 'clean' ? 'success' : 'warning'"
                  disable-transitions
                >
                  {{ CLEANING_STATUS_LABELS[row.cleaningStatus as 'clean' | 'needs_cleaning'] }}
                </ElTag>
              </template>
            </ElTableColumn>
            <!-- 操作列：管理或清洁权限任一存在即展示，列内按钮再分别按权限控制 -->
            <ElTableColumn v-if="canManage || canClean" label="操作" min-width="160">
              <!-- 自定义单元格：一行内可能同时有「编辑」与「确认清洁」 -->
              <template #default="{ row }">
                <!-- 操作按钮容器：横向排列并允许换行，窄屏下不互相挤压 -->
                <div class="rooms__actions">
                  <!-- 编辑按钮：仅 room:manage 可见；aria-label 带上房号便于读屏定位行 -->
                  <ElButton
                    v-if="canManage"
                    size="small"
                    text
                    type="primary"
                    :aria-label="`编辑房间 ${row.roomNumber}`"
                    @click="openEdit(row as Room)"
                  >
                    编辑
                  </ElButton>
                  <!-- 确认清洁按钮：仅在拥有 room:clean 且该房间确实待清洁时出现 -->
                  <ElButton
                    v-if="canClean && row.cleaningStatus === 'needs_cleaning'"
                    size="small"
                    type="primary"
                    plain
                    :loading="cleaningId === row.id"
                    :aria-label="`确认房间 ${row.roomNumber} 已清洁`"
                    @click="confirmClean(row as Room)"
                  >
                    确认清洁
                  </ElButton>
                </div>
              </template>
            </ElTableColumn>
            <!-- 表格自身空态：数据为空时展示空状态组件 -->
            <template #empty>
              <!-- 表格空态：没有房间时展示占位说明，引导用户新建房间 -->
              <ElEmpty description="没有房间" />
            </template>
          </ElTable>
        </div>

        <!-- 分页容器：右对齐展示分页器 -->
        <div class="rooms__pagination">
          <!-- 分页器：双向绑定页码与页大小，total 来自后端，background 使用块状按钮 -->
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

    <!-- 房间表单弹窗：room 为 null 时新建、有值时编辑；同时传入房型字典供下拉选择 -->
    <RoomFormDialog
      :visible="dialogVisible"
      :room="editing"
      :room-types="roomTypes"
      @close="dialogVisible = false"
      @saved="handleSaved"
    />
  </section>
</template>

<style scoped>
/* 页面根容器：纵向布局，区块间统一间距 */
.rooms {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* 页面头部：标题区与新建按钮左右分布，窄屏自动换行 */
.rooms__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

/* 页面主标题字号：使用主题标题字号，保持各管理页一致 */
.rooms__title {
  font-size: var(--font-size-title);
}

/* 副标题样式：弱化颜色与字号，作为辅助说明 */
.rooms__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

/* 表格卡片内容区：统一内边距，纵向排列表格与分页 */
.rooms__body {
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

/* 表格容器：占满宽度，列较多时允许横向滚动 */
.rooms__table-wrap {
  width: 100%;
  overflow-x: auto;
}

/* 行内操作按钮组：横向排列，允许换行以适配窄屏 */
.rooms__actions {
  display: flex;
  gap: var(--space-1);
  flex-wrap: wrap;
}

/* 分页容器：右对齐，符合管理端列表习惯 */
.rooms__pagination {
  display: flex;
  justify-content: flex-end;
}
</style>
