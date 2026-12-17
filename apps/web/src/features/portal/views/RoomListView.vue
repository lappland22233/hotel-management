<script setup lang="ts">
// 引入 Vue 能力：computed 派生展示状态、onBeforeUnmount/onMounted 管理请求与监听、ref 保存列表与加载状态、watch 响应地址栏变化
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
// 引入路由钩子与实例：onBeforeRouteLeave 标记离开意图、useRoute 读取查询串、useRouter 同步地址栏
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
// 引入分页组件：房型数量超过一页时展示页码
import { ElPagination } from 'element-plus'

// 引入异步区组件：统一处理加载中 / 失败重试 / 内容三种状态
import AsyncSection from '@/shared/AsyncSection.vue'
// 引入房晚计算工具：用于计算并展示「共 N 晚」与总价
import { countNights } from '@/shared/hotel-date'
// 引入房型查询表单：按日期与人数筛选
import RoomSearchForm from '@/features/portal/components/RoomSearchForm.vue'
// 引入房型卡片：单条房型展示
import RoomTypeCard from '@/features/portal/components/RoomTypeCard.vue'
// 引入表单查询结果类型：query + guestCount 的结构
import type { RoomSearchValues } from '@/features/portal/components/RoomSearchForm.vue'
// 引入房型列表接口与错误归一化：fetchRoomTypes 支持 AbortSignal 取消，toApiError 提供统一错误结构
import { fetchRoomTypes, toApiError } from '@/features/portal/api/portal-api'
// 引入查询串工具：hasRoomSearchFilters 判断是否带了筛选条件，readRoomSearchQuery 解析成结构化参数
import { hasRoomSearchFilters, readRoomSearchQuery } from '@/features/portal/query'
// 引入房型数据类型
import type { RoomType } from '@/features/portal/api/types'

/**
 * 房型列表页：按入住日、离店日和人数筛选。
 * 切换筛选条件后展示查询进度，并区分无房、无匹配房型和请求失败。
 */

// 当前路由：读取并监听查询串（地址栏即筛选条件来源）
const route = useRoute()
// 路由实例：把用户操作后的筛选条件同步回地址栏，保证可分享/可刷新
const router = useRouter()

// 首次进入时的查询解析结果：直接由 URL 决定初始筛选与页码
const initialQuery = readRoomSearchQuery(route.query)

// 当前生效的筛选条件（作为查询表单的 initial-values，也是请求参数来源）
const searchValues = ref<RoomSearchValues>({
  checkinDate: initialQuery.checkinDate,
  checkoutDate: initialQuery.checkoutDate,
  guestCount: initialQuery.guestCount,
})

// 每页条数：与服务端分页保持一致的固定值
const PAGE_SIZE = 20
// 当前页码：初始值来自 URL，保证刷新后停留在同一页
const currentPage = ref(initialQuery.page)
// 匹配房型总数：用于分页与「无匹配房型」判断
const total = ref(0)
// 当前页房型列表
const roomTypes = ref<RoomType[]>([])
// 是否正在请求：驱动进度提示、表单禁用与异步区 loading
const loading = ref(false)
// 请求失败的错误文案；空串表示没有错误
const errorMessage = ref('')
// 服务端返回的字段级错误：回填给查询表单展示在对应字段下
const fieldErrors = ref<Record<string, string>>({})
// 是否已经完成过至少一次查询：用于区分「尚未查询」与「查了但没结果」
const hasSearched = ref(false)

// 房晚数：由入住日与离店日推导，传给卡片展示参考总价
const nights = computed(() =>
  countNights(searchValues.value.checkinDate, searchValues.value.checkoutDate),
)

// 详情页查询参数：把当前筛选整份透传，页码大于 1 时才带 page，便于从详情返回时还原列表位置
const detailQuery = computed(() => ({
  checkinDate: searchValues.value.checkinDate,
  checkoutDate: searchValues.value.checkoutDate,
  guestCount: String(searchValues.value.guestCount),
  ...(currentPage.value > 1 ? { page: String(currentPage.value) } : {}),
}))

// 日期区间文案：用于卡片说明「某日至某日」的参考总价
const dateRange = computed(
  () => `${searchValues.value.checkinDate} 至 ${searchValues.value.checkoutDate}`,
)

// 无匹配房型：已查询过且总数为 0（例如人数超过所有房型上限）
const noMatchingRoomType = computed(() => hasSearched.value && total.value === 0)
// 本页全部无房：有房型但每一项都明确 available=false，用于给出「所选日期无房」的提示
const noAvailableRoom = computed(
  () => roomTypes.value.length > 0 && roomTypes.value.every((item) => item.available === false),
)

// 查询进度文案：按「加载中 / 未查询 / 失败 / 无匹配 / 正常统计」的优先级给出当前状态描述
const progressText = computed(() => {
  // 请求进行中：优先提示正在查询
  if (loading.value) {
    return '正在查询可售房型…'
  }
  // 还没查询过：不显示进度条，避免首屏出现无意义文案
  if (!hasSearched.value) {
    return ''
  }
  // 查询失败：只显示简短结论，详细原因由错误区展示
  if (errorMessage.value) {
    return '查询失败'
  }
  // 没有任何匹配房型：结论与空状态区块一致
  if (noMatchingRoomType.value) {
    return '无匹配房型'
  }
  // 正常情况：统计本页可售数量，帮助用户快速判断还有多少房
  const available = roomTypes.value.filter((item) => item.available === true).length
  return `共 ${total.value} 个匹配房型，本页 ${available} 个可售`
})

// 当前请求的取消控制器：切换筛选或翻页时取消上一个请求，避免旧响应覆盖新结果
let controller: AbortController | null = null
/** 用户已发起离开列表页的导航；此时不能让越界回退的 replace 取消它 */
let leavingRoomList = false
/** 因导航进行中而暂缓的页码回退；导航失败后补做 */
let pendingPageFallback: (() => void) | null = null
/** 触发回退时的列表 URL；用户已改到其它查询时不再执行旧回退 */
let pendingFallbackPath: string | null = null

// 导航收尾：路由跳转成功或失败后都调用，用于决定是否补做被暂缓的页码回退
function settleNavigation(): void {
  // 导航结束，不再处于「离开中」状态
  leavingRoomList = false
  // 取出暂缓的回退动作与当时的 URL 快照
  const fallback = pendingPageFallback
  const fallbackPath = pendingFallbackPath
  // 立即清空，保证同一次回退不会被重复执行
  pendingPageFallback = null
  pendingFallbackPath = null

  // 导航失败或被取消后仍停留在同一列表查询时，继续处理越界回退；
  // 用户已经点了「房型」清空筛选时，URL 已变化，旧回退必须丢弃
  if (
    fallback !== null &&
    router.currentRoute.value.name === 'portal-room-list' &&
    fallbackPath === router.currentRoute.value.fullPath
  ) {
    // 仍停留在同一查询：补做回退，回到第 1 页
    fallback()
  }
}

// 离开路由前标记意图：让 runSearch 知道这次越界回退不应打断正在进行的导航
onBeforeRouteLeave(() => {
  leavingRoomList = true
})

// 注册全局导航钩子：成功（afterEach）与失败（onError）都用来收尾暂缓的回退
const removeAfterEach = router.afterEach(settleNavigation)
// 注册导航错误钩子：导航被取消/报错时同样收尾，避免回退永远卡住
const removeErrorHandler = router.onError(settleNavigation)

// 发起查询：取消上一个请求、重置状态、请求当前页数据并处理越界页与失败
async function runSearch(values: RoomSearchValues, page = 1): Promise<void> {
  // 取消上一次未完成的请求，防止旧响应覆盖新结果
  controller?.abort()
  // 为本次请求创建新的取消令牌，并用它作为「当前请求」的身份标识
  const current = new AbortController()
  controller = current
  // 新一轮查询开始时清空上一轮暂缓的回退，避免误触发
  pendingPageFallback = null
  pendingFallbackPath = null

  // 记录当前页码（也用于分页组件高亮）
  currentPage.value = page
  // 进入加载态
  loading.value = true
  // 清空上一轮错误与字段错误
  errorMessage.value = ''
  fieldErrors.value = {}

  try {
    // 请求房型列表：带上筛选条件、页码与页大小，signal 用于取消
    const result = await fetchRoomTypes(
      {
        ...values,
        page,
        pageSize: PAGE_SIZE,
      },
      current.signal,
    )
    // 请求返回时若已不是最新请求（用户又改了筛选），直接丢弃结果
    if (controller !== current) {
      return
    }
    // 越界页处理：本页为空但总数不为 0 且不是第一页，说明当前页码已超出范围
    if (result.items.length === 0 && result.total > 0 && page > 1) {
      // 用户已经点了其它页面时，先让那次导航完成，避免 replace 把它取消；
      // 若导航失败仍留在列表页，由 settleNavigation 补做回退
      if (leavingRoomList) {
        // 暂缓回退：等导航结束后再回到第 1 页并重新查询
        pendingPageFallback = () => {
          syncQuery(values, 1)
          void runSearch(values)
        }
        // 记录当时的 URL，用于判断导航结束后是否仍在同一查询
        pendingFallbackPath = route.fullPath
        return
      }
      // 没有其它导航在进行：立即把地址栏同步到第 1 页并重新查询
      syncQuery(values, 1)
      return runSearch(values)
    }
    // 正常结果：写入列表、以服务端返回的页码为准、更新总数并标记已查询
    roomTypes.value = result.items
    currentPage.value = result.page
    total.value = result.total
    hasSearched.value = true
  } catch (error) {
    // 非最新请求的失败（通常是被主动取消）不提示用户
    if (controller !== current) {
      return
    }
    // 归一化错误：总体文案用于错误区，字段错误回填给查询表单
    const apiError = toApiError(error)
    errorMessage.value = apiError.message
    fieldErrors.value = apiError.fieldErrors
    // 失败时清空列表与总数，避免把旧数据当成新结果展示
    roomTypes.value = []
    total.value = 0
    // 仍标记已查询：错误区与空状态据此正确切换
    hasSearched.value = true
  } finally {
    // 只有仍是最新请求时才结束加载态，防止旧请求提前关掉新请求的 loading
    if (controller === current) {
      loading.value = false
    }
  }
}

// 把筛选条件与页码写回地址栏：用 replace 避免每次查询都产生历史记录
function syncQuery(values: RoomSearchValues, page: number): void {
  void router.replace({
    name: 'portal-room-list',
    query: {
      checkinDate: values.checkinDate,
      checkoutDate: values.checkoutDate,
      guestCount: String(values.guestCount),
      ...(page > 1 ? { page: String(page) } : {}),
    },
  })
}

// 表单提交查询：立即用新条件请求第 1 页，并同步地址栏
function handleSearch(values: RoomSearchValues): void {
  // 记录最新筛选条件，供房晚数、日期区间与详情跳转复用
  searchValues.value = values
  // 新查询一律从第 1 页开始
  void runSearch(values, 1)
  // 地址栏同步为新的筛选条件（去掉旧页码）
  syncQuery(values, 1)
}

// 失败重试：沿用当前筛选条件与当前页码重新请求
function handleRetry(): void {
  void runSearch(searchValues.value, currentPage.value)
}

// 翻页：按目标页码请求数据并同步地址栏，保证刷新/分享后定位到同一页
function handlePageChange(page: number): void {
  void runSearch(searchValues.value, page)
  syncQuery(searchValues.value, page)
}

// 监听地址栏查询串变化：支持浏览器前进后退、外链带参进入、点导航清空筛选等场景
watch(
  () => route.query,
  (query) => {
    // 已离开列表页时不再触发查询，避免在别的页面偷偷发请求
    if (route.name !== 'portal-room-list') {
      return
    }
    // 解析新的查询串为结构化参数
    const next = readRoomSearchQuery(query)
    // 判断三个筛选字段是否与当前生效值一致
    const filtersUnchanged =
      next.checkinDate === searchValues.value.checkinDate &&
      next.checkoutDate === searchValues.value.checkoutDate &&
      next.guestCount === searchValues.value.guestCount
    // 判断页码是否变化
    const pageChanged = next.page !== currentPage.value

    // 只有页码变化时保留表单草稿；URL 清空筛选或筛选变化时才重置表单。
    // 用户可能提交了被表单校验拦下的无效值，此时父级 searchValues 仍是旧值。
    if (!filtersUnchanged || !hasRoomSearchFilters(query)) {
      // 用 URL 的值覆盖筛选条件，让表单与地址栏保持一致
      searchValues.value = {
        checkinDate: next.checkinDate,
        checkoutDate: next.checkoutDate,
        guestCount: next.guestCount,
      }
    }

    // 筛选或页码有变化才重新请求，避免无意义的重复查询
    if (!filtersUnchanged || pageChanged) {
      void runSearch(searchValues.value, next.page)
    }
  },
)

// 首次挂载：按地址栏解析出的条件与页码执行第一次查询
onMounted(() => {
  void runSearch(searchValues.value, currentPage.value)
})

// 卸载清理：注销全局路由钩子、丢弃暂缓回退并取消进行中的请求，防止内存泄漏与脏更新
onBeforeUnmount(() => {
  // 注销 afterEach 钩子
  removeAfterEach()
  // 注销 onError 钩子
  removeErrorHandler()
  // 丢弃暂缓的页码回退，组件已销毁不再需要
  pendingPageFallback = null
  pendingFallbackPath = null
  // 取消仍在进行的请求
  controller?.abort()
  controller = null
})
</script>

<template>
  <div class="room-list-view">
    <!-- 页头：小标签、页面标题与用途说明 -->
    <header class="room-list-view__header">
      <!-- 页面小标签：标明这是「客房」栏目 -->
      <p class="room-list-view__eyebrow">客房</p>
      <!-- 页面主标题：列表页的核心语义标题 -->
      <h1>房型</h1>
      <!-- 用途说明：告知可以按哪些条件查询 -->
      <p class="room-list-view__desc">按入住日、离店日和人数查询可售房型。</p>
    </header>

    <!-- 查询表单：以当前筛选为初始值，加载时禁用提交，并把服务端字段错误回传展示 -->
    <RoomSearchForm
      :initial-values="searchValues"
      :submitting="loading"
      :field-errors="fieldErrors"
      @search="handleSearch"
    />

    <!-- 进度提示：role=status + aria-live 让读屏在结果变化时主动播报当前状态 -->
    <p v-if="progressText" class="room-list-view__progress" role="status" aria-live="polite">
      <!-- 进度圆点：纯装饰的状态指示点 -->
      <span class="room-list-view__progress-dot" aria-hidden="true"></span>
      {{ progressText }}
    </p>

    <!-- 异步区：统一接管加载中与失败重试，正常时渲染默认插槽内容 -->
    <AsyncSection :loading="loading" :error="errorMessage || null" :on-retry="handleRetry">
      <!-- 无匹配房型空状态：人数或日期导致没有任何房型可匹配 -->
      <div v-if="noMatchingRoomType" class="room-list-view__empty">
        <!-- 装饰符号：纯视觉点缀，aria-hidden 避免读屏念出符号 -->
        <span class="room-list-view__empty-ornament" aria-hidden="true">✦</span>
        <!-- 空状态标题：直接给结论 -->
        <p class="room-list-view__empty-title">无匹配房型</p>
        <!-- 空状态说明：解释原因（人数要求不满足）并给出动作指引 -->
        <p class="room-list-view__empty-desc">
          当前筛选条件下没有满足人数要求的房型，请调整入住人数或日期后重试。
        </p>
        <!-- 补充建议：给出更具体的两条可选操作 -->
        <p class="room-list-view__empty-hint">可尝试减少入住人数，或选择其他入住日期。</p>
      </div>

      <!-- 有匹配房型时：可能全部无房，但房型信息仍有参考价值，因此继续展示列表 -->
      <template v-else>
        <!-- 全部无房提示：role=status 让读屏播报「已售罄」这一重要结论 -->
        <div v-if="noAvailableRoom" class="room-list-view__soldout" role="status">
          <!-- 提示标题：分页时说明只是本页无房，否则说明所选日期整体无房 -->
          <p class="room-list-view__soldout-title">
            {{ total > PAGE_SIZE ? '本页房型所选日期无房' : '所选日期无房' }}
          </p>
          <!-- 提示说明：给出具体日期区间，并引导改期或直接联系酒店 -->
          <p class="room-list-view__soldout-desc">
            以下房型在 {{ searchValues.checkinDate }} 至
            {{ searchValues.checkoutDate }} 期间已售罄，请调整日期或联系酒店。
          </p>
        </div>

        <!-- 房型列表：语义上用 ul/li 表达一组同类结果 -->
        <ul class="room-list-view__list">
          <!-- 逐条渲染房型卡片：key 用房型 id 保证复用正确 -->
          <li v-for="roomType in roomTypes" :key="roomType.id">
            <!-- 房型卡片：传入房型数据、详情跳转参数、房晚数与日期区间文案 -->
            <RoomTypeCard
              :room-type="roomType"
              :detail-query="detailQuery"
              :nights="nights"
              :date-range="dateRange"
            />
          </li>
        </ul>
        <!-- 分页容器：仅当总数超过一页时展示，避免单页时出现无意义页码 -->
        <div v-if="total > PAGE_SIZE" class="room-list-view__pagination">
          <!-- 分页组件：受控当前页，翻页时通过 update:current-page 触发查询 -->
          <ElPagination
            :current-page="currentPage"
            :page-size="PAGE_SIZE"
            :total="total"
            layout="prev, pager, next"
            @update:current-page="handlePageChange"
          />
        </div>
      </template>
    </AsyncSection>
  </div>
</template>

<style scoped>
/* 页面根容器：纵向排列页头、表单、进度与结果区 */
.room-list-view {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* 页头：小标签、标题、说明紧凑纵向排列 */
.room-list-view__header {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-2) 0 var(--space-2);
}

/* 页头小标签：金色小字 + 大字距，作为栏目标签 */
.room-list-view__eyebrow {
  font-size: 12px;
  color: var(--portal-gold);
  letter-spacing: 0.18em;
}

/* 页面主标题：衬线大字号，建立页面层级起点 */
.room-list-view__header h1 {
  font-family: var(--portal-serif);
  font-size: 28px;
  font-weight: 700;
  color: var(--portal-ink);
  letter-spacing: 0.04em;
}

/* 页头说明：小字弱化，只做补充说明 */
.room-list-view__desc {
  font-size: var(--font-size-body-sm);
  color: var(--portal-muted);
}

/* 进度提示条：胶囊形浅米底，左对齐且宽度随内容自适应 */
.room-list-view__progress {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  align-self: flex-start;
  padding: 6px 14px;
  font-size: 13px;
  color: var(--portal-ink-soft);
  background-color: #f3ead9;
  border: 1px solid var(--portal-line);
  border-radius: 999px;
}

/* 进度指示圆点：金色小圆点，作为状态条前的视觉标记 */
.room-list-view__progress-dot {
  width: 6px;
  height: 6px;
  background-color: var(--portal-gold);
  border-radius: 50%;
}

/* 房型网格：移动端单列，桌面端由媒体查询改为两列 */
.room-list-view__list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--space-4);
  padding: 0;
  margin: 0;
  list-style: none;
}

/* 列表项：用 flex 让卡片撑满，保证同一行卡片等高 */
.room-list-view__list > li {
  display: flex;
}

/* 列表项内的子元素占满宽度，避免卡片按内容收缩 */
.room-list-view__list > li > * {
  width: 100%;
}

/* 全部无房提示块：浅红底 + 左侧酒红粗边条，警示但不刺眼 */
.room-list-view__soldout {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-4);
  margin-bottom: var(--space-4);
  background-color: #fbf0ed;
  border: 1px solid #e6c6be;
  border-left: 4px solid var(--portal-wine);
  border-radius: var(--portal-radius-sm);
}

/* 无房提示标题：衬线字体 + 酒红色，形成明确警示层级 */
.room-list-view__soldout-title {
  font-family: var(--portal-serif);
  font-size: 16px;
  font-weight: 700;
  color: var(--portal-wine);
}

/* 无房提示说明：较小字号，说明日期区间与后续建议 */
.room-list-view__soldout-desc {
  font-size: 13px;
  color: var(--portal-ink-soft);
}

/* 空状态容器：虚线边框卡片 + 居中排版，与「有内容」形成明显对比 */
.room-list-view__empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-8) var(--space-4);
  text-align: center;
  background-color: var(--portal-surface);
  border: 1px dashed var(--portal-line-strong);
  border-radius: var(--portal-radius);
}

/* 空状态装饰符号：金色小图形，起点缀作用 */
.room-list-view__empty-ornament {
  font-size: 20px;
  line-height: 1;
  color: var(--portal-gold);
}

/* 空状态标题：衬线字体，作为空状态的主结论 */
.room-list-view__empty-title {
  font-family: var(--portal-serif);
  font-size: 18px;
  font-weight: 700;
  color: var(--portal-ink);
}

/* 空状态说明：限制约 36 字符宽的行长，保证阅读舒适 */
.room-list-view__empty-desc {
  max-width: 36em;
  font-size: var(--font-size-body-sm);
  color: var(--portal-muted);
}

/* 空状态补充建议：更小字号，给出可尝试的具体动作 */
.room-list-view__empty-hint {
  font-size: 13px;
  color: var(--portal-muted);
}

/* 分页容器：水平居中并留出与列表的间距 */
.room-list-view__pagination {
  display: flex;
  justify-content: center;
  padding-top: var(--space-4);
}

/* 覆盖异步区的状态块：改为门户卡片样式（白底 + 暖色描边 + 圆角） */
.room-list-view :deep(.async-section__state) {
  padding: var(--space-8) var(--space-4);
  background-color: var(--portal-surface);
  border: 1px solid var(--portal-line);
  border-radius: var(--portal-radius);
}

/* 覆盖异步区加载动画：环色改为门户配色，顶部高亮用墨绿主色 */
.room-list-view :deep(.async-section__spinner) {
  border-color: var(--portal-line);
  border-top-color: var(--portal-green);
}

/* 分页组件主题：透明底 + 深棕按钮色，融入门户配色 */
.room-list-view :deep(.el-pagination) {
  --el-pagination-bg-color: transparent;
  --el-pagination-button-color: var(--portal-ink-soft);
  gap: var(--space-1);
}

/* 页码与翻页按钮：34px 胶囊形描边按钮，替换默认方块样式 */
.room-list-view :deep(.el-pagination button),
.room-list-view :deep(.el-pager li) {
  min-width: 34px;
  height: 34px;
  line-height: 34px;
  font-weight: 500;
  background-color: var(--portal-surface);
  border: 1px solid var(--portal-line);
  border-radius: 999px;
}

/* 当前页页码：墨绿实底 + 米白字，形成清晰的选中态 */
.room-list-view :deep(.el-pager li.is-active) {
  color: #fffaf0;
  background-color: var(--portal-green);
  border-color: var(--portal-green);
}

/* 桌面端（≥768px）：加大间距、标题放大、房型列表改为两列 */
@media (min-width: 768px) {
  /* 页面各区块间距加大，桌面端更舒展 */
  .room-list-view {
    gap: var(--space-6);
  }

  /* 页面主标题放大到 32px，强化栏目感 */
  .room-list-view__header h1 {
    font-size: 32px;
  }

  /* 房型改为两列网格并加大列间距，便于对比挑选 */
  .room-list-view__list {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-6);
  }
}
</style>
