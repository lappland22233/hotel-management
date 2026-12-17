<script setup lang="ts">
/**
 * 员工管理 `/admin/staff`，仅 `staff:view` 可见。
 * 列表含账号、姓名、角色、启用；新建密码必填、编辑密码选填；停用前二次确认。
 *
 * `staff:manage` 额外可见「生成邀请码」：签发一次性邀请码供新员工自助注册，
 * 并在下方列出未使用且未过期的邀请码，便于复制转发与核对。
 *
 * 组件职责：维护当前门店的员工账号（列表、新建、编辑、停用）与邀请码（签发、列出、复制），
 * 并按「角色能否维护目标角色」逐行控制操作按钮，防止低级角色提升/停用更高级账号。
 */
// 引入组合式 API：computed 派生权限与空态、onMounted 首屏加载、ref 保存状态、watch 监听分页
import { computed, onMounted, ref, watch } from 'vue'
// 按需引入 Element Plus 组件：按钮、空态、全局提示、确认框、分页、表格、表格列、标签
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

// 权限相关工具：角色中文名映射、角色层级比较（能否维护某角色）、功能权限判定
import { ROLE_LABELS, canManageRole, hasPermission } from '@/features/auth/permissions'
// 读取当前登录用户，用于取出角色做权限与层级判断
import { currentUser } from '@/features/auth/session'
// 通用异步区块：统一承载加载中/错误重试/空态，员工表与邀请码表各用一份
import AsyncSection from '@/shared/AsyncSection.vue'
// 剪贴板工具：带降级策略地复制邀请码，返回是否复制成功
import { copyToClipboard } from '@/shared/clipboard'
// 统一失败描述：把异常转成可直接展示的中文提示
import { describeSubmitFailure } from '@/shared/form-errors'
// 日期时间格式化：邀请码过期时间按门店时区展示，避免时区误解
import { formatDateTime } from '@/shared/hotel-date'
// 管理端 API：员工分页列表、未使用邀请码列表、更新员工（本例用于停用）
import { fetchStaff, fetchStaffInvites, updateStaff } from '../api/admin-api'
// 数据类型：Invite 为邀请码记录，Staff 为员工账号记录
import type { Invite, Staff } from '../api/types'
// 订阅门店切换事件：切换酒店后刷新该门店的员工与邀请码
import { watchCurrentHotel } from '../hotel-store'
// 员工新建/编辑弹窗：staff 为 null 时新建，有值时编辑
import StaffFormDialog from '../components/StaffFormDialog.vue'
// 邀请码签发弹窗：选择角色并生成一次性邀请码
import StaffInviteDialog from '../components/StaffInviteDialog.vue'

// 当前页员工列表，绑定给员工表格
const items = ref<Staff[]>([])
// 员工总数，供分页器计算页数
const total = ref(0)
// 当前页码（从 1 开始）
const page = ref(1)
// 每页条数，默认 20
const pageSize = ref(20)
// 员工列表加载中标记
const loading = ref(false)
// 员工列表加载错误文案，非空时展示错误态与重试
const loadError = ref<string | null>(null)

// 员工表单弹窗显隐
const dialogVisible = ref(false)
// 正在编辑的员工；null 表示新建模式
const editing = ref<Staff | null>(null)
// 正在停用的员工 id：让该行「停用」按钮单独进入 loading
const disablingId = ref<string | null>(null)

// 邀请码签发弹窗显隐
const inviteDialogVisible = ref(false)
// 未使用且未过期的邀请码列表
const invites = ref<Invite[]>([])
// 邀请码列表加载中标记
const invitesLoading = ref(false)
// 邀请码列表加载错误文案
const invitesError = ref<string | null>(null)

// 当前登录用户角色（未登录为 undefined）；后续权限判断统一按无权限处理
const role = currentUser()?.role

/** 当前账号能否签发邀请码 */
// 是否具备员工管理权限：决定「生成邀请码」按钮与邀请码区块是否渲染
const canInvite = computed(() => (role ? hasPermission(role, 'staff:manage') : false))

/** 当前账号能否维护目标员工 */
// 判断当前账号能否维护「这一行」的员工：除功能权限外还要比较角色层级，
// 避免经理去停用运维账号之类的越权操作；无角色时一律不可维护
function canEdit(row: Staff): boolean {
  // canManageRole 会校验「操作者角色是否高于或等于目标角色」的具体规则
  return role ? canManageRole(role, row.role) : false
}

// 加载当前页员工列表：置加载态、清错误、写入数据与总数，失败时清空并记录可读错误
async function load(): Promise<void> {
  // 进入加载态
  loading.value = true
  // 清除上一轮错误
  loadError.value = null
  // try/catch/finally 保证加载态复位
  try {
    // 按当前分页参数请求员工列表（门店维度由请求上下文自动带上）
    const result = await fetchStaff({ page: page.value, pageSize: pageSize.value })
    // 写入本页员工数据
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

/** 未使用且未过期的邀请码；失败不影响员工列表的使用 */
// 加载邀请码列表：无 staff:manage 权限时直接跳过，避免无谓的 403 请求
async function loadInvites(): Promise<void> {
  // 无权限直接返回：该区块本来就不会渲染
  if (!canInvite.value) {
    return
  }
  // 进入邀请码加载态
  invitesLoading.value = true
  // 清除上一轮错误
  invitesError.value = null
  // try/catch/finally 保证加载态复位
  try {
    // 拉取未使用且未过期的邀请码（后端已按当前门店与有效期过滤）
    invites.value = await fetchStaffInvites()
  } catch (error) {
    // 记录错误文案，交由邀请码区块的 AsyncSection 展示并支持重试
    invitesError.value = describeSubmitFailure(error).message
    // 清空列表，避免展示过期数据
    invites.value = []
  } finally {
    // 结束邀请码加载态
    invitesLoading.value = false
  }
}

/** 邀请注册成功后刷新即可看到新员工 */
// 同时刷新员工列表与邀请码列表：新员工注册会消耗邀请码并新增员工账号
async function refreshAll(): Promise<void> {
  // 两个请求互不依赖，并行执行以缩短等待
  await Promise.all([load(), loadInvites()])
}

// 复制邀请码：成功与失败给出不同级别的提示，失败时引导用户手动复制
async function copyInviteCode(code: string): Promise<void> {
  // 调用剪贴板工具，返回是否真正写入剪贴板（部分浏览器/非 https 环境会失败）
  const copied = await copyToClipboard(code)
  // 复制成功：轻提示确认
  if (copied) {
    ElMessage.success('邀请码已复制')
  } else {
    // 复制失败：给出可执行的替代方案，而不是只报错
    ElMessage.warning('当前浏览器不允许自动复制，请手动选择邀请码复制')
  }
}

// 打开「新建员工」：清空编辑对象后显示弹窗，表单为空白（新建时密码必填）
function openCreate(): void {
  // editing 置空表示新建
  editing.value = null
  // 显示表单弹窗
  dialogVisible.value = true
}

// 打开「编辑员工」：把当前行传入弹窗，表单预填账号信息（密码选填）
function openEdit(row: Staff): void {
  // 记录待编辑员工
  editing.value = row
  // 显示表单弹窗
  dialogVisible.value = true
}

// 弹窗保存成功回调：关闭弹窗、清空编辑态并刷新员工列表
async function handleSaved(): Promise<void> {
  // 关闭表单弹窗
  dialogVisible.value = false
  // 清空编辑对象，避免下次新建残留旧数据
  editing.value = null
  // 重新加载员工列表
  await load()
}

// 邀请码签发成功回调：仅刷新邀请码列表（员工列表未受影响，无需整体刷新）
async function handleInviteCreated(): Promise<void> {
  // 拉取最新邀请码，让刚生成的码立刻出现在下方表格
  await loadInvites()
}

/** 停用账号会使该员工的全部会话立即失效 */
// 停用员工账号：二次确认（强调会话立即失效）后调用后端把 enabled 置为 false
async function disable(row: Staff): Promise<void> {
  // 二次确认：停用属于不可逆影响登录的操作，必须让用户明确知悉后果
  try {
    // 弹窗文案说明「会话立即失效」与「历史记录保留」，降低误操作焦虑
    await ElMessageBox.confirm(
      `停用后账号 ${row.username} 的所有会话会立即失效，该员工无法再登录。历史记录会保留。确认停用？`,
      '停用员工账号',
      { confirmButtonText: '确认停用', cancelButtonText: '取消', type: 'warning' },
    )
  } catch {
    // 用户取消或关闭弹窗：直接返回，不发请求
    return
  }

  // 记录正在停用的员工 id，令该行按钮进入 loading
  disablingId.value = row.id
  // try/catch/finally 保证 loading 状态复位
  try {
    // 调用更新接口只改 enabled 字段，避免误传其他字段覆盖员工信息
    await updateStaff(row.id, { enabled: false })
    // 成功提示
    ElMessage.success('账号已停用')
    // 重新加载列表，让该行启用状态标签变为「已停用」
    await load()
  } catch (error) {
    // 失败时展示后端原因或通用提示
    ElMessage.error(describeSubmitFailure(error).message)
  } finally {
    // 结束停用中状态
    disablingId.value = null
  }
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

/** 顶栏切换门店后重新拉取该店员工与邀请码 */
watchCurrentHotel(() => {
  // 切店后原页码无意义，回到第一页
  page.value = 1
  // 员工与邀请码都属于门店维度数据，并行刷新
  void refreshAll()
})

// 首屏加载：员工列表与邀请码列表并行请求（无权限时 loadInvites 会自动跳过）
onMounted(() => void Promise.all([load(), loadInvites()]))

// 员工表空态判定：非加载中、无错误且无数据
const isEmpty = computed(() => !loading.value && !loadError.value && items.value.length === 0)
// 邀请码表空态判定：非加载中、无错误且无数据（用于展示「没有未使用的邀请码」）
const invitesEmpty = computed(
  () => !invitesLoading.value && !invitesError.value && invites.value.length === 0,
)
</script>

<template>
  <section class="staff">
    <!-- 页面头部：左侧标题说明，右侧工具栏按钮 -->
    <header class="staff__header">
      <!-- 标题与副标题容器 -->
      <div>
        <!-- 页面标题：与左侧导航「员工」菜单对应 -->
        <h2 class="staff__title">员工</h2>
        <!-- 页面说明：提示停用会立刻使会话失效，属于高风险操作 -->
        <p class="staff__hint">维护员工账号与角色；停用会立即失效该员工的会话。</p>
      </div>
      <!-- 工具栏：邀请码入口按 staff:manage 权限显示，新建员工对所有可见本页的角色开放 -->
      <div class="staff__toolbar">
        <!-- 生成邀请码：仅具备 staff:manage 时可见，打开签发弹窗 -->
        <ElButton v-if="canInvite" @click="inviteDialogVisible = true">生成邀请码</ElButton>
        <!-- 新建员工：主操作按钮，打开空白员工表单 -->
        <ElButton type="primary" @click="openCreate">新建员工</ElButton>
      </div>
    </header>

    <!-- 员工表卡片：统一卡片容器，内部为异步区块 -->
    <div class="surface-card staff__body">
      <!-- 异步区块：统一处理加载中/错误重试/空态，正常时渲染员工表与分页 -->
      <AsyncSection
        :loading="loading"
        :error="loadError"
        :empty="isEmpty"
        empty-text="还没有员工账号"
        :on-retry="load"
      >
        <!-- 表格横向滚动容器：窄屏可左右滑动 -->
        <div class="staff__table-wrap">
          <!-- 员工表格：row-key 用 id，stripe 斑马纹，auto 布局自适应列宽 -->
          <ElTable :data="items" row-key="id" stripe table-layout="auto">
            <!-- 账号列：登录用户名，门店内唯一 -->
            <ElTableColumn prop="username" label="账号" min-width="130" />
            <!-- 姓名列：展示用姓名，用于排班表与操作记录可读性 -->
            <ElTableColumn prop="displayName" label="姓名" min-width="110" />
            <!-- 角色列：后端返回角色枚举，需要经 ROLE_LABELS 翻译成中文名 -->
            <ElTableColumn label="角色" min-width="120">
              <!-- 自定义单元格：row.role 索引角色中文名映射 -->
              <template #default="{ row }">{{ ROLE_LABELS[row.role as Staff['role']] }}</template>
            </ElTableColumn>
            <!-- 启用列：停用账号无法登录，但历史数据保留 -->
            <ElTableColumn label="启用" min-width="90">
              <!-- 自定义单元格：按 enabled 展示启用/停用标签 -->
              <template #default="{ row }">
                <!-- 启用状态标签：启用为绿色（可登录）、停用为灰色（会话已失效） -->
                <ElTag :type="row.enabled ? 'success' : 'info'" disable-transitions>
                  {{ row.enabled ? '已启用' : '已停用' }}
                </ElTag>
              </template>
            </ElTableColumn>
            <!-- 操作列：始终展示，但行内按钮按「能否维护该角色」逐行判断 -->
            <ElTableColumn label="操作" min-width="180">
              <!-- 自定义单元格：渲染编辑/停用按钮，或提示无权维护 -->
              <template #default="{ row }">
                <!-- 行内操作容器：横向排列，窄屏可换行 -->
                <div class="staff__actions">
                  <!-- 编辑按钮：仅当当前账号角色可维护目标角色时出现 -->
                  <ElButton
                    v-if="canEdit(row as Staff)"
                    size="small"
                    text
                    type="primary"
                    :aria-label="`编辑员工 ${row.displayName}`"
                    @click="openEdit(row as Staff)"
                  >
                    编辑
                  </ElButton>
                  <!-- 停用按钮：需同时满足可维护且当前为启用状态（已停用无需再停用） -->
                  <ElButton
                    v-if="canEdit(row as Staff) && row.enabled"
                    size="small"
                    text
                    type="danger"
                    :loading="disablingId === row.id"
                    :aria-label="`停用员工 ${row.displayName}`"
                    @click="disable(row as Staff)"
                  >
                    停用
                  </ElButton>
                  <!-- 无权维护提示：取代按钮展示，明确告知用户为什么没有操作入口 -->
                  <span v-if="!canEdit(row as Staff)" class="staff__muted">无权维护</span>
                </div>
              </template>
            </ElTableColumn>
            <!-- 表格自身空态 -->
            <template #empty>
              <!-- 表格空态：没有员工账号时展示占位说明 -->
              <ElEmpty description="没有员工" />
            </template>
          </ElTable>
        </div>

        <!-- 分页容器：右对齐 -->
        <div class="staff__pagination">
          <!-- 分页器：双向绑定页码与页大小，total 来自后端 -->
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

    <!-- 员工表单弹窗：staff 为 null 时新建（密码必填）、有值时编辑（密码选填） -->
    <StaffFormDialog
      :visible="dialogVisible"
      :staff="editing"
      @close="dialogVisible = false"
      @saved="handleSaved"
    />

    <!-- 邀请码签发弹窗：需要已知当前角色（actor-role）才能限制可签发哪些角色的邀请码 -->
    <StaffInviteDialog
      v-if="canInvite && role"
      :visible="inviteDialogVisible"
      :actor-role="role"
      @close="inviteDialogVisible = false"
      @created="handleInviteCreated"
    />

    <!-- 邀请码区块：仅 staff:manage 可见；aria-labelledby 关联标题，提升读屏可理解性 -->
    <section v-if="canInvite" class="surface-card staff__invites" aria-labelledby="staff-invites">
      <!-- 区块头部：左侧标题与说明，右侧刷新按钮 -->
      <header class="staff__invites-header">
        <!-- 标题与说明容器 -->
        <div>
          <!-- 区块标题：id 供上层 aria-labelledby 引用 -->
          <h3 id="staff-invites" class="staff__invites-title">未使用的邀请码</h3>
          <!-- 说明文案：解释邀请码的使用流程与刷新作用 -->
          <p class="staff__hint">
            员工凭邀请码注册后即出现在上表；新员工注册成功后点「刷新」也能看到。
          </p>
        </div>
        <!-- 刷新按钮：手动重新拉取员工与邀请码，应对新员工刚注册的场景 -->
        <ElButton size="small" :loading="invitesLoading" @click="refreshAll">刷新</ElButton>
      </header>

      <!-- 邀请码异步区块：独立处理加载中/错误重试/空态 -->
      <AsyncSection
        :loading="invitesLoading"
        :error="invitesError"
        :empty="invitesEmpty"
        empty-text="没有未使用的邀请码"
        empty-illustration
        :on-retry="loadInvites"
      >
        <!-- 表格横向滚动容器 -->
        <div class="staff__table-wrap">
          <!-- 邀请码表格：row-key 用邀请码本身（天然唯一），size=small 让表格更紧凑 -->
          <ElTable :data="invites" row-key="code" size="small" table-layout="auto">
            <!-- 邀请码列：等宽字体展示，便于人工核对与复制 -->
            <ElTableColumn label="邀请码" min-width="180">
              <!-- 自定义单元格：用 code 标签语义化展示邀请码 -->
              <template #default="{ row }">
                <!-- 邀请码原文：等宽字体展示，方便人工核对与手动复制 -->
                <code class="staff__code">{{ row.code }}</code>
              </template>
            </ElTableColumn>
            <!-- 角色列：该邀请码注册后得到的角色，经 ROLE_LABELS 翻译 -->
            <ElTableColumn label="角色" min-width="120">
              <!-- 自定义单元格：row.role 索引角色中文名映射 -->
              <template #default="{ row }">{{ ROLE_LABELS[row.role as Invite['role']] }}</template>
            </ElTableColumn>
            <!-- 过期时间列：超过该时间邀请码自动失效，按门店时区格式化展示 -->
            <ElTableColumn label="过期时间" min-width="170">
              <!-- 自定义单元格：formatDateTime 统一输出「YYYY-MM-DD HH:mm」风格 -->
              <template #default="{ row }">{{ formatDateTime(row.expiresAt as string) }}</template>
            </ElTableColumn>
            <!-- 操作列：提供一键复制，方便通过即时通讯工具转发给新员工 -->
            <ElTableColumn label="操作" min-width="100">
              <!-- 自定义单元格：复制按钮 -->
              <template #default="{ row }">
                <!-- 复制按钮：aria-label 带上具体邀请码，避免读屏时所有按钮同名 -->
                <ElButton
                  size="small"
                  text
                  type="primary"
                  :aria-label="`复制邀请码 ${row.code}`"
                  @click="copyInviteCode(row.code as string)"
                >
                  复制
                </ElButton>
              </template>
            </ElTableColumn>
          </ElTable>
        </div>
      </AsyncSection>
    </section>
  </section>
</template>

<style scoped>
/* 页面根容器：纵向布局，区块间统一间距 */
.staff {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* 页面头部：标题区与工具栏左右分布，窄屏自动换行 */
.staff__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

/* 页面主标题字号：与其它管理页保持一致 */
.staff__title {
  font-size: var(--font-size-title);
}

/* 工具栏按钮组：横向排列并允许换行 */
.staff__toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

/* 邀请码区块卡片：统一内边距，纵向排列头部与表格 */
.staff__invites {
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

/* 邀请码区块头部：标题区与刷新按钮左右分布，窄屏换行 */
.staff__invites-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

/* 邀请码区块标题字号：比页面主标题小一级，形成层级 */
.staff__invites-title {
  font-size: var(--font-size-body);
}

/* 邀请码文本：等宽字体便于对照，break-all 保证长码在窄屏也能完整换行显示 */
.staff__code {
  font-family: ui-monospace, monospace;
  word-break: break-all;
}

/* 辅助说明文字：弱化颜色与字号 */
.staff__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

/* 员工表卡片内容区：统一内边距，纵向排列表格与分页 */
.staff__body {
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

/* 表格容器：占满宽度，列较多时横向滚动 */
.staff__table-wrap {
  width: 100%;
  overflow-x: auto;
}

/* 行内操作按钮组：横向排列、垂直居中，允许换行 */
.staff__actions {
  display: flex;
  gap: var(--space-1);
  flex-wrap: wrap;
  align-items: center;
}

/* 分页容器：右对齐 */
.staff__pagination {
  display: flex;
  justify-content: flex-end;
}

/* 无权维护提示：弱化样式，表明这是说明性文本而非可点击按钮 */
.staff__muted {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}
</style>
