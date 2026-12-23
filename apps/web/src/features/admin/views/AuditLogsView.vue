<script setup lang="ts">
/**
 * 审计日志 `/admin/audit-logs`，仅 `audit:view` 可见。
 * 日期区间与资源类型筛选 + 分页；`detail` 已脱敏（不含密码），用弹窗展示 JSON。
 * 「导出 CSV」复用同一筛选项，文件名标注区间，无日期时用「全部」。
 */
// 组合式 API：computed 派生筛选/空态，ref 保存列表与筛选条件，watch 监听翻页与门店切换
import { computed, onMounted, ref, watch } from 'vue'
// Element Plus 组件按需显式引入：表格、日期选择、下拉、弹窗与标签
import {
  ElButton,
  ElDatePicker,
  ElDialog,
  ElEmpty,
  ElMessage,
  ElOption,
  ElSelect,
  ElTable,
  ElTableColumn,
  ElTag,
} from 'element-plus'

// 角色中文名映射：把后端返回的 role 枚举翻译成「运维管理员」等可读文案
import { ROLE_LABELS } from '@/features/auth/permissions'
// 角色枚举类型：仅用于模板里的类型断言，避免索引 ROLE_LABELS 时报类型错误
import type { StaffRole } from '@/features/auth/api/types'
// 页面头、筛选栏与数据表格卡片：共享后台页面模式
import PageHeader from '@/shared/PageHeader.vue'
import FilterBar from '@/shared/FilterBar.vue'
import FilterField from '@/shared/FilterField.vue'
import DataTableCard from '@/shared/DataTableCard.vue'
// CSV 下载工具：负责 Blob 生成与触发浏览器下载，页面只关心文件名与内容
import { downloadCsv } from '@/shared/csv'
// 错误描述工具：把网络/后端错误统一转成可直接展示的中文文案
import { describeSubmitFailure } from '@/shared/form-errors'
// 时间格式化：按门店时区把 ISO 时间显示为本地日期时间
import { formatDateTime } from '@/shared/hotel-date'
// 审计日志接口：列表查询与 CSV 导出（导出返回原始 CSV 文本）
import { exportAuditLogsCsv, fetchAuditLogs } from '../api/admin-api'
// 审计记录类型：字段与后端 audit_logs 表一致
import type { AuditLog } from '../api/types'
// 门店切换订阅：顶栏换店后需要按新门店重新拉取审计记录
import { watchCurrentHotel } from '../hotel-store'

// 当前页的审计记录列表
const items = ref<AuditLog[]>([])
// 服务端返回的总条数，供分页器计算页数
const total = ref(0)
// 当前页码，翻页或改筛选时重置为 1
const page = ref(1)
// 每页条数，默认 20，可在分页器中切换
const pageSize = ref(20)
// 列表加载中标志：驱动表格骨架/按钮 loading 与空态判定
const loading = ref(false)
// 列表加载错误文案：非空时 AsyncSection 展示错误态并提供重试
const loadError = ref<string | null>(null)

// 筛选起始日期（YYYY-MM-DD），空串表示不限
const dateFrom = ref('')
// 筛选截止日期（YYYY-MM-DD），空串表示不限
const dateTo = ref('')
// 资源类型筛选值（如 hotel、room_type），空串表示全部
const resourceType = ref('')

// 详情弹窗显隐
const detailVisible = ref(false)
// 详情弹窗当前查看的记录，null 时不渲染 dl 元信息
const detailRecord = ref<AuditLog | null>(null)

/** 资源类型筛选项来自当前结果集，避免写死后端枚举 */
const resourceTypes = computed(() => {
  // 用 Set 去重，同一资源类型只出现一次
  const values = new Set(items.value.map((item) => item.resourceType))
  // 按字典序排序，下拉选项顺序稳定、便于查找
  return [...values].sort()
})

// HTTP 方法 → Element Plus 标签颜色：POST 新增、PATCH 修改、DELETE 删除，其余归为中性
const methodColor = (method: string): 'success' | 'warning' | 'danger' | 'info' => {
  switch (method.toUpperCase()) {
    case 'POST':
      return 'success'
    case 'PATCH':
      return 'warning'
    case 'DELETE':
      return 'danger'
    default:
      return 'info'
  }
}

// 拉取当前筛选 + 当前页的审计日志；失败时清空列表并记录错误文案供重试展示
async function load(): Promise<void> {
  loading.value = true
  // 每次请求前清掉旧错误，避免重试成功后仍残留红条
  loadError.value = null
  try {
    // 空串转 undefined：不把「未筛选」当成空字符串传给后端
    const result = await fetchAuditLogs({
      dateFrom: dateFrom.value || undefined,
      dateTo: dateTo.value || undefined,
      resourceType: resourceType.value || undefined,
      page: page.value,
      pageSize: pageSize.value,
    })
    items.value = result.items
    total.value = result.total
  } catch (error) {
    // 统一转成可读文案；同时清空数据，避免旧数据与新筛选条件张冠李戴
    loadError.value = describeSubmitFailure(error).message
    items.value = []
    total.value = 0
  } finally {
    // 无论成功失败都结束 loading，防止按钮一直转圈
    loading.value = false
  }
}

// 筛选条件变化：回到第 1 页再查询，否则可能停留在超出总页数的空页
function applyFilters(): void {
  page.value = 1
  void load()
}

/** 导出当前筛选：与列表同口径，文件名在无日期时用「全部」 */
const exporting = ref(false)

// 导出当前筛选结果：与列表共用日期与资源类型，导出期间禁用按钮防止重复点击
async function handleExport(): Promise<void> {
  // 已有导出在途时直接返回，避免重复下载与并发请求
  if (exporting.value) {
    return
  }
  exporting.value = true
  try {
    // 后端生成 CSV 文本（同样受权限与门店范围限制），前端只负责下载
    const csv = await exportAuditLogsCsv({
      dateFrom: dateFrom.value || undefined,
      dateTo: dateTo.value || undefined,
      resourceType: resourceType.value || undefined,
    })
    // 文件名中的区间：未选日期时显示「全部」，便于事后辨认导出范围
    const from = dateFrom.value || '全部'
    const to = dateTo.value || '全部'
    downloadCsv(`审计日志-${from}-${to}.csv`, csv)
    ElMessage.success('导出已开始，请查看下载文件')
  } catch (error) {
    // 导出失败给出可读原因，兜底文案避免出现空白提示
    ElMessage.error(describeSubmitFailure(error).message || '导出失败，请稍后重试')
  } finally {
    // 结束导出态，恢复按钮可点击
    exporting.value = false
  }
}

// 打开详情弹窗：记录当前行并显示弹窗（数据已随列表返回，无需额外请求）
function openDetail(row: AuditLog): void {
  detailRecord.value = row
  detailVisible.value = true
}

/** 详情 JSON 美化展示；后端已脱敏，前端只做展示 */
const detailJson = computed(() => {
  const detail = detailRecord.value?.detail
  // 无附加详情（如纯 GET 类记录）时给一句说明，而不是渲染 "null"
  if (detail === undefined || detail === null) {
    return '无附加详情'
  }
  try {
    // 缩进 2 空格美化，便于人工核对变更前后的字段
    return JSON.stringify(detail, null, 2)
  } catch {
    // 极端情况（循环引用等）退化为字符串展示，保证弹窗不崩
    return String(detail)
  }
})

// 页码变化：直接按新页请求（筛选条件不变）
watch(page, () => void load())
// 每页条数变化：先回到第 1 页再请求，避免页码越界
watch(pageSize, () => {
  page.value = 1
  void load()
})

/** 顶栏切换门店后重新拉取该店的审计记录 */
watchCurrentHotel(() => {
  // 换店后列表内容完全不同，页码必须归位到第 1 页
  page.value = 1
  void load()
})

// 首次挂载即加载，保证进入页面就有数据
onMounted(() => void load())

// 空态判定：非加载中、无错误且列表为空，才显示「该筛选条件下没有审计记录」
const isEmpty = computed(() => !loading.value && !loadError.value && items.value.length === 0)
</script>

<template>
  <section class="audit">
    <PageHeader
      title="审计日志"
      hint="记录管理后台写操作的操作人、目标与结果，用于交叉审计；详情已脱敏，不含密码。"
    />

    <FilterBar label="审计日志筛选">
      <FilterField label="开始日期">
        <ElDatePicker
          v-model="dateFrom"
          type="date"
          value-format="YYYY-MM-DD"
          format="YYYY-MM-DD"
          placeholder="起始日"
          @change="applyFilters"
        />
      </FilterField>

      <FilterField label="结束日期">
        <ElDatePicker
          v-model="dateTo"
          type="date"
          value-format="YYYY-MM-DD"
          format="YYYY-MM-DD"
          placeholder="截止日"
          @change="applyFilters"
        />
      </FilterField>

      <FilterField label="资源类型">
        <ElSelect
          v-model="resourceType"
          placeholder="全部资源"
          clearable
          filterable
          @change="applyFilters"
        >
          <ElOption v-for="item in resourceTypes" :key="item" :label="item" :value="item" />
        </ElSelect>
      </FilterField>

      <template #actions>
        <ElButton :loading="loading" @click="load">刷新</ElButton>
        <ElButton
          :loading="exporting"
          :disabled="exporting"
          aria-label="导出当前筛选条件的审计日志 CSV"
          @click="handleExport"
        >
          导出 CSV
        </ElButton>
      </template>
    </FilterBar>

    <!-- 数据表格卡片：统一异步状态、滚动容器与分页 -->
    <DataTableCard
      v-model:page="page"
      v-model:page-size="pageSize"
      :loading="loading"
      :error="loadError"
      :empty="isEmpty"
      empty-text="该筛选条件下没有审计记录"
      :total="total"
      :on-retry="load"
    >
      <!-- 审计记录表：row-key 用 id 保证状态稳定，stripe 斑马纹便于横向读数 -->
      <ElTable :data="items" row-key="id" stripe table-layout="auto">
        <!-- 时间列：按门店时区格式化，便于与门店本地操作对照 -->
        <ElTableColumn label="时间" min-width="150">
          <!-- 时间单元格内容：按门店时区格式化后的操作时间 -->
          <template #default="{ row }">{{ formatDateTime(row.createdAt) }}</template>
        </ElTableColumn>
        <!-- 操作人列：账号 + 角色中文名，便于快速判断是否越权操作 -->
        <ElTableColumn label="操作人" min-width="160">
          <!-- 操作人单元格：账号 + 角色中文名，便于判断是否越权 -->
          <template #default="{ row }">
            {{ row.actorUsername }}（{{ ROLE_LABELS[row.actorRole as StaffRole] }}）
          </template>
        </ElTableColumn>
        <!-- 动作列：后端定义的业务动作标识（如 hotel.update），直接展示原值 -->
        <ElTableColumn prop="action" label="动作" min-width="120" />
        <!-- 路径列：请求 URL，长路径允许断词换行，避免撑宽表格 -->
        <ElTableColumn label="路径" min-width="200">
          <!-- 路径单元格：原样展示请求 URL -->
          <template #default="{ row }">
            <!-- 路径文本：允许任意断行，避免超长 URL 撑破列宽 -->
            <span class="audit__path">{{ row.path }}</span>
          </template>
        </ElTableColumn>
        <!-- 方法列：HTTP 方法用颜色标签区分读写语义（绿=新增、黄=修改、红=删除） -->
        <ElTableColumn label="方法" min-width="90">
          <!-- 方法单元格：把 HTTP 方法渲染成颜色标签 -->
          <template #default="{ row }">
            <!-- 方法标签：绿色=新增、黄色=修改、红色=删除，其余方法落在中性色 -->
            <ElTag :type="methodColor(row.method as string)" disable-transitions>
              {{ row.method }}
            </ElTag>
          </template>
        </ElTableColumn>
        <!-- 状态码列：<400 视为成功（绿），其余按失败（红）标出，便于快速定位异常操作 -->
        <ElTableColumn label="状态码" min-width="90">
          <!-- 状态码单元格：按 400 分界区分成功与失败 -->
          <template #default="{ row }">
            <!-- 状态码标签：2xx/3xx 绿色表示成功，4xx/5xx 红色提示失败 -->
            <ElTag :type="row.statusCode < 400 ? 'success' : 'danger'" disable-transitions>
              {{ row.statusCode }}
            </ElTag>
          </template>
        </ElTableColumn>
        <!-- 详情列：点击查看脱敏后的 detail JSON，用于核对变更内容 -->
        <ElTableColumn label="详情" min-width="90">
          <!-- 详情单元格：提供查看脱敏 detail 的入口 -->
          <template #default="{ row }">
            <!-- 查看按钮：打开弹窗展示该条记录的脱敏详情 -->
            <ElButton
              size="small"
              text
              type="primary"
              :aria-label="`查看审计详情 ${row.action}`"
              @click="openDetail(row as AuditLog)"
            >
              查看
            </ElButton>
          </template>
        </ElTableColumn>
        <!-- 表格内置空态：数据为空且未被 AsyncSection 接管时的兜底展示 -->
        <template #empty>
          <!-- 空态占位：列表为空且未被异步容器接管时的兜底提示 -->
          <ElEmpty description="没有审计记录" />
        </template>
      </ElTable>
    </DataTableCard>

    <!-- 详情弹窗：展示单条记录的元信息 + 脱敏后的 detail JSON -->
    <ElDialog v-model="detailVisible" title="审计详情" width="560px">
      <!-- 元信息列表：仅在选中记录时渲染，用 dl 保持「字段名-字段值」语义 -->
      <dl v-if="detailRecord" class="audit__detail">
        <!-- 操作人分组：账号与角色成对展示 -->
        <div>
          <!-- 字段名：操作人 -->
          <dt>操作人</dt>
          <!-- 字段值：操作账号 + 角色中文名，便于责任到人 -->
          <dd>{{ detailRecord.actorUsername }}（{{ ROLE_LABELS[detailRecord.actorRole] }}）</dd>
        </div>
        <!-- 动作分组：记录本次写操作的业务动作 -->
        <div>
          <!-- 字段名：动作 -->
          <dt>动作</dt>
          <!-- 字段值：后端 action 原值，可与代码中的动作常量对照 -->
          <dd>{{ detailRecord.action }}</dd>
        </div>
        <!-- 资源分组：记录被操作对象的类型与主键 -->
        <div>
          <!-- 字段名：资源 -->
          <dt>资源</dt>
          <!-- 字段值：资源类型 / 资源 id，批量操作无 id 时显示破折号 -->
          <dd>{{ detailRecord.resourceType }} / {{ detailRecord.resourceId ?? '—' }}</dd>
        </div>
        <!-- 请求分组：记录触发审计的 HTTP 调用 -->
        <div>
          <!-- 字段名：请求 -->
          <dt>请求</dt>
          <!-- 字段值：方法 + 路径，可在服务端访问日志中检索同一次调用 -->
          <dd>{{ detailRecord.method }} {{ detailRecord.path }}</dd>
        </div>
        <!-- 状态码分组：记录本次调用的结果 -->
        <div>
          <!-- 字段名：状态码 -->
          <dt>状态码</dt>
          <!-- 字段值：原始响应码，失败操作的重点排查线索 -->
          <dd>{{ detailRecord.statusCode }}</dd>
        </div>
        <!-- 时间分组：记录操作发生的时间 -->
        <div>
          <!-- 字段名：时间 -->
          <dt>时间</dt>
          <!-- 字段值：按门店时区格式化的时间，便于与门店本地记录对齐 -->
          <dd>{{ formatDateTime(detailRecord.createdAt) }}</dd>
        </div>
      </dl>
      <!-- 详情 JSON：等宽换行展示，已由后端脱敏（不含密码等敏感字段） -->
      <pre class="audit__json">{{ detailJson }}</pre>
    </ElDialog>
  </section>
</template>

<style scoped>
/* 页面根容器：纵向布局，卡片之间用统一间距分隔 */
.audit {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* 请求路径：任意位置可断行，超长 URL 不会撑破列宽 */
.audit__path {
  word-break: break-all;
}

/* 详情元信息列表：纵向排列，去掉默认外边距，底部与 JSON 留出间距 */
.audit__detail {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin: 0 0 var(--space-4);
}

/* 字段名：弱化色 + 小字号，与字段值形成主次关系 */
.audit__detail dt {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

/* 字段值：主文字色、清除 dd 默认缩进，长内容允许断行 */
.audit__detail dd {
  margin: 0;
  color: var(--color-text);
  word-break: break-all;
}

/* JSON 预览块：浅色底 + 圆角 + 等宽换行，长内容可横向滚动 */
.audit__json {
  margin: 0;
  padding: var(--space-3);
  background-color: var(--color-page-bg);
  border-radius: var(--radius-container);
  font-size: var(--font-size-body-sm);
  overflow-x: auto;
  white-space: pre-wrap;
  word-break: break-all;
}
</style>
