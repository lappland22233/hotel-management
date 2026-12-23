<script setup lang="ts">
/**
 * 房型管理 `/admin/room-types`。
 * 全部员工可查看与导出；经理与运维可见新建、编辑与导入。
 *
 * 组件职责：拉取当前门店的房型分页列表并表格化展示，提供分页、CSV 导出、
 * 新建/编辑（弹窗表单）与批量导入（弹窗）入口，并按角色权限控制管理类操作可见性。
 * 数据来源：`fetchRoomTypes`（列表）、`exportRoomTypesCsv`（导出）；
 * 外部联动：顶栏切换酒店时自动回到第一页重新加载。
 */
// 引入组合式 API：computed 派生权限与空态、onMounted 首次加载、ref 保存组件状态、watch 监听分页变化
import { computed, onMounted, ref, watch } from 'vue'
// 按需引入 Element Plus 组件：按钮、空态、全局提示、分页、表格、表格列、状态标签
import { ElButton, ElEmpty, ElMessage, ElTable, ElTableColumn } from 'element-plus'

// 引入基于角色的权限判定工具：决定「新建/编辑/导入」按钮是否渲染
import { hasPermission } from '@/features/auth/permissions'
// 引入当前登录用户读取函数：用于取出角色再做权限判断
import { currentUser } from '@/features/auth/session'
// 页面头：每页唯一 h1 + 说明 + 操作区
import PageHeader from '@/shared/PageHeader.vue'
// 数据表格卡片：统一异步状态、滚动容器与分页
import DataTableCard from '@/shared/DataTableCard.vue'
// 金额展示组件：把「分」为单位的金额按币种格式化，避免各页面自行换算与保留小数
import MoneyText from '@/shared/MoneyText.vue'
// 启用状态统一徽标
import StatusBadge from '@/shared/StatusBadge.vue'
import { enabledBadge } from '@/shared/status'
// CSV 下载工具：把后端返回的 CSV 文本包装成 Blob 并触发浏览器下载
import { downloadCsv } from '@/shared/csv'
// 统一失败描述：把各种异常（网络、校验、业务码）转成可直接展示给用户的中文消息
import { describeSubmitFailure } from '@/shared/form-errors'
// 酒店时区的「今天」：导出文件名使用门店当地日期，而不是浏览器所在时区日期
import { hotelToday } from '@/shared/hotel-date'
// 管理端 API：拉取房型分页列表、导出房型 CSV 文本
import { exportRoomTypesCsv, fetchRoomTypes } from '../api/admin-api'
// 房型数据类型：包含每晚参考价（分）、币种、床型、人数上限、启用状态等字段
import type { AdminRoomType } from '../api/types'
// 订阅「当前门店切换」事件：切换酒店后必须重新拉取本店房型
import { watchCurrentHotel } from '../hotel-store'
// 房型新建/编辑弹窗：同一弹窗通过 roomType 是否为空区分两种模式
import RoomTypeFormDialog from '../components/RoomTypeFormDialog.vue'
// 房型 CSV 批量导入弹窗：上传文件、预览校验结果并提交
import RoomTypeImportDialog from '../components/RoomTypeImportDialog.vue'

// 当前页房型数据：直接绑定给 ElTable 渲染
const items = ref<AdminRoomType[]>([])
// 房型总数（后端分页总数），供分页器计算页码数量
const total = ref(0)
// 当前页码，从 1 开始；变化时触发重新加载
const page = ref(1)
// 每页条数，默认 20；变化时重置到第一页再加载
const pageSize = ref(20)
// 列表加载中标记：驱动 AsyncSection 的骨架/加载态与按钮禁用
const loading = ref(false)
// 列表加载错误文案：非空时 AsyncSection 展示错误态并提供重试
const loadError = ref<string | null>(null)

// 房型表单弹窗显隐：新建与编辑共用
const dialogVisible = ref(false)
// 正在编辑的房型；为 null 表示「新建」，非 null 表示「编辑该行」
const editing = ref<AdminRoomType | null>(null)

// CSV 导出进行中标记：防止重复点击触发多次导出
const exporting = ref(false)
// 导入弹窗显隐
const importVisible = ref(false)

// 是否具备房型管理权限（新建/编辑/导入）；未登录或角色无权限时为 false，隐藏管理入口
const canManage = computed(() => {
  // 读取当前登录用户角色；未登录时为 undefined
  const role = currentUser()?.role
  // 有角色时按权限表判定 roomType:manage；无角色直接视为无权限
  return role ? hasPermission(role, 'roomType:manage') : false
})

// 加载当前页房型列表：负责置加载态、清错误、写入数据与总数，失败时清空并记录可读错误
async function load(): Promise<void> {
  // 开始请求：置加载中，供 UI 显示 loading
  loading.value = true
  // 清空上一次的错误，避免重复展示旧消息
  loadError.value = null
  // 使用 try/catch/finally 保证加载态一定会被复位
  try {
    // 按当前页码与每页条数请求房型分页数据（酒店维度由请求上下文自动带上）
    const result = await fetchRoomTypes({ page: page.value, pageSize: pageSize.value })
    // 写入本页数据
    items.value = result.items
    // 写入总数，供分页器展示
    total.value = result.total
  } catch (error) {
    // 把异常转换成用户可读的中文提示，展示在 AsyncSection 的错误态里
    loadError.value = describeSubmitFailure(error).message
    // 失败时清空列表，避免旧数据与新错误态同时出现造成误解
    items.value = []
    // 总数同步清零，防止分页器停留在无效页码
    total.value = 0
  } finally {
    // 无论成功失败都结束加载态
    loading.value = false
  }
}

/**
 * 导出 CSV：走 admin-api 拿文本，再由 `downloadCsv` 触发 `Blob` 下载。
 * 文件名固定为 `房型-{今天}.csv`（酒店时区）。
 */
async function handleExport(): Promise<void> {
  // 已在导出中则直接返回，做幂等保护，避免用户连点产生多份文件
  if (exporting.value) {
    return
  }
  // 标记导出中：按钮进入 loading 并禁用
  exporting.value = true
  // try/finally 保证导出态一定复位
  try {
    // 请求后端生成房型 CSV 文本（当前门店全量房型）
    const csv = await exportRoomTypesCsv()
    // 以「房型-门店当天日期.csv」为文件名触发浏览器下载
    downloadCsv(`房型-${hotelToday()}.csv`, csv)
    // 统一的导出成功口径
    ElMessage.success('导出已开始，请查看下载文件')
  } catch (error) {
    // 失败时优先展示后端给出的具体原因，缺失时回退到通用文案
    ElMessage.error(describeSubmitFailure(error).message || '导出失败，请稍后重试')
  } finally {
    // 结束导出态，恢复按钮可点击
    exporting.value = false
  }
}

/** 导入成功后关闭弹窗并刷新列表（成功提示由弹窗负责，避免同一条消息出现两次） */
async function handleImported(): Promise<void> {
  // 关闭导入弹窗
  importVisible.value = false
  // 重新拉取列表，展示刚导入的房型
  await load()
}

// 打开「新建房型」：清空编辑对象后打开弹窗，弹窗据此渲染空白表单
function openCreate(): void {
  // editing 置空表示新建模式
  editing.value = null
  // 显示表单弹窗
  dialogVisible.value = true
}

// 打开「编辑房型」：把当前行作为编辑对象传入弹窗，表单预填该房型数据
function openEdit(row: AdminRoomType): void {
  // 记录待编辑行，弹窗内部按 id 拉取详情或直接用该行数据回填
  editing.value = row
  // 显示表单弹窗
  dialogVisible.value = true
}

// 弹窗保存成功后的回调：关闭弹窗、清空编辑态并刷新列表（成功提示只由弹窗发出一次）
async function handleSaved(): Promise<void> {
  // 关闭表单弹窗
  dialogVisible.value = false
  // 清空编辑对象，避免下次打开新建时残留旧数据
  editing.value = null
  // 重新加载列表，让表格显示最新数据
  await load()
}

// 监听页码变化：翻页时按新页码加载（void 表示显式忽略返回的 Promise）
watch(page, () => void load())
// 监听每页条数变化：页大小改变会导致页码失效，因此先回到第一页再加载
watch(pageSize, () => {
  // 重置到第一页，避免出现「第 5 页但总数不足」的空页
  page.value = 1
  // 按新的页大小重新加载
  void load()
})

/** 顶栏切换门店后回到第一页并重载本店房型 */
watchCurrentHotel(() => {
  // 切换门店后原页码无意义，重置为第一页
  page.value = 1
  // 重新拉取新门店的房型数据
  void load()
})

// 组件挂载后立即加载首屏数据
onMounted(() => void load())

// 空态判定：非加载中、无错误且数据为空时，交给 AsyncSection 渲染空态插画与文案
const isEmpty = computed(() => !loading.value && !loadError.value && items.value.length === 0)
</script>

<template>
  <section class="room-types">
    <!-- 页面头：唯一 h1、说明与操作区 -->
    <PageHeader title="房型" hint="维护房型名称、床型、入住人数与每晚参考价。">
      <template #actions>
        <!-- 导出只需 roomType:view：进入本页即有该权限 -->
        <ElButton :loading="exporting" :disabled="exporting" @click="handleExport">
          导出 CSV
        </ElButton>
        <!-- 仅具备 roomType:manage 的角色才渲染导入与新建入口 -->
        <template v-if="canManage">
          <ElButton :disabled="exporting" @click="importVisible = true">导入 CSV</ElButton>
          <ElButton type="primary" @click="openCreate">新建房型</ElButton>
        </template>
      </template>
    </PageHeader>

    <!-- 数据表格卡片：统一异步状态、横向滚动容器与分页 -->
    <DataTableCard
      v-model:page="page"
      v-model:page-size="pageSize"
      :loading="loading"
      :error="loadError"
      :empty="isEmpty"
      empty-text="还没有房型，先新建一个房型"
      :total="total"
      :on-retry="load"
    >
      <!-- 房型数据表格：row-key 用 id 保证行复用正确，stripe 斑马纹提升可读性 -->
      <ElTable :data="items" row-key="id" stripe table-layout="auto">
        <!-- 名称列：房型名称，如「大床房」 -->
        <ElTableColumn prop="name" label="名称" min-width="140" />
        <!-- 床型列：如「1.8m 大床」 -->
        <ElTableColumn prop="bedType" label="床型" min-width="120" />
        <!-- 人数上限列：该房型最多可入住人数 -->
        <ElTableColumn prop="capacity" label="人数上限" min-width="100" />
        <!-- 参考价列：需要把「分」转成带币种的展示金额，因此使用自定义插槽 -->
        <ElTableColumn label="每晚参考价" min-width="180">
          <!-- 自定义单元格：row 为当前行房型数据 -->
          <template #default="{ row }">
            <!-- 金额展示：传入以分为单位的金额与币种，由组件统一格式化 -->
            <MoneyText
              :amount-cents="row.nightlyRateCents as number"
              :currency="row.currency as string"
            />
          </template>
        </ElTableColumn>
        <!-- 币种列：房型定价所用币种代码 -->
        <ElTableColumn prop="currency" label="币种" min-width="80" />
        <!-- 状态列：用标签区分启用/停用，停用房型不应出现在预订可选列表中 -->
        <ElTableColumn label="状态" min-width="100">
          <!-- 自定义单元格：根据 enabled 决定标签颜色与文案 -->
          <template #default="{ row }">
            <StatusBadge v-bind="enabledBadge(row.enabled)" />
          </template>
        </ElTableColumn>
        <!-- 操作列：仅管理权限可见，避免普通员工看到无效按钮 -->
        <ElTableColumn v-if="canManage" label="操作" min-width="100">
          <!-- 自定义单元格：渲染行内「编辑」按钮 -->
          <template #default="{ row }">
            <!-- 编辑按钮：text 样式弱化视觉权重；aria-label 带上房型名便于读屏区分行 -->
            <ElButton
              size="small"
              text
              type="primary"
              :aria-label="`编辑房型 ${row.name}`"
              @click="openEdit(row as AdminRoomType)"
            >
              编辑
            </ElButton>
          </template>
        </ElTableColumn>
        <!-- 表格自身空态：数据为空时显示 Element Plus 空状态，与 AsyncSection 空态互补 -->
        <template #empty>
          <!-- 表格空态：没有房型时展示占位说明，引导用户新建 -->
          <ElEmpty description="没有房型" />
        </template>
      </ElTable>
    </DataTableCard>

    <!-- 房型新建/编辑弹窗：visible 控制显隐，room-type 为 null 时是新建、有值时是编辑 -->
    <RoomTypeFormDialog
      :visible="dialogVisible"
      :room-type="editing"
      @close="dialogVisible = false"
      @saved="handleSaved"
    />

    <!-- 房型批量导入弹窗：导入成功后父页面负责关闭并刷新列表 -->
    <RoomTypeImportDialog
      :visible="importVisible"
      @close="importVisible = false"
      @imported="handleImported"
    />
  </section>
</template>

<style scoped>
/* 页面根容器：纵向布局，区块之间用统一间距分隔 */
.room-types {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* 页头、表格卡片与分页由共享组件提供 */
</style>
