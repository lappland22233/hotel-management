<script setup lang="ts">
/**
 * 管理后台布局。
 * 结构：侧栏（按角色权限过滤菜单）+ 顶栏（门店与币种选择器、当前员工与角色、退出登录）+ 内容区。
 * 窄屏侧栏折叠为抽屉，宽表格在内容区横向滚动。
 */
// 组合式 API：computed 派生权限相关状态，onMounted 在布局挂载后加载门店与汇率，ref 保存抽屉和退出中的本地 UI 状态
import { computed, onMounted, ref } from 'vue'
// 路由能力：RouterLink 渲染菜单链接，RouterView 渲染当前管理子页面，useRoute/useRouter 读取路由与执行跳转
import { RouterLink, RouterView, useRoute, useRouter } from 'vue-router'
// Element Plus 按需组件：退出按钮、移动端菜单抽屉、消息提示、下拉选择器及其选项
import { ElButton, ElDrawer, ElMessage, ElOption, ElSelect } from 'element-plus'

// 角色中文名映射，用于顶栏展示当前员工角色
import { ROLE_LABELS } from '@/features/auth/permissions'
// 权限判定函数，侧栏菜单与顶栏功能都按角色权限过滤
import { hasPermission } from '@/features/auth/permissions'
// 会话工具：部分退出提示文案、当前员工、退出登录动作、响应式会话状态
import { LOGOUT_PARTIAL_MESSAGE, currentUser, logout, useSession } from '@/features/auth/session'
// 按权限过滤侧栏菜单的纯函数，保证不同角色只看到可访问页面
import { filterNavByPermissions } from '../nav'
// 门店上下文 store：读取当前门店与门店 id、加载门店列表、切换及重置门店，供顶栏门店选择器使用
import {
  currentHotel,
  currentHotelId,
  loadHotels,
  resetHotelStore,
  setCurrentHotel,
  useHotelStore,
} from '../hotel-store'
// 币种上下文 store：加载汇率、可选币种、设置展示币种与退出时重置，支撑金额折算展示
import {
  loadExchangeRates,
  resetCurrencyStore,
  selectableCurrencies,
  setDisplayCurrency,
  useCurrencyStore,
} from '../currency-store'

// 当前路由对象：用于高亮当前菜单项并读取页面标题
const route = useRoute()
// 路由器实例：退出登录成功后用它跳回登录页
const router = useRouter()
// 会话响应式状态：内容区只在已认证时渲染子路由
const session = useSession()
// 门店 store 实例：模板中直接读取门店列表
const hotelStore = useHotelStore()
// 币种 store 实例：模板中读取本币与当前展示币种
const currencyStore = useCurrencyStore()

// 移动端侧栏抽屉是否展开
const drawerOpen = ref(false)
// 退出登录请求进行中的标记，用于按钮 loading 并防止重复点击
const loggingOut = ref(false)

// 当前登录员工；未登录时为 null
const user = computed(() => currentUser())
// 顶栏角色文案：已登录取中文角色名，否则显示「未登录」
const roleLabel = computed(() => (user.value ? ROLE_LABELS[user.value.role] : '未登录'))

/** 当前角色可见的菜单 */
// 依角色权限过滤导航：无角色（未登录）时返回空数组，避免渲染无权菜单
const navItems = computed(() => {
  // 取出当前员工角色，可能为空
  const role = user.value?.role
  // 未登录则没有可展示的菜单项
  if (!role) {
    return []
  }
  // 把权限判定函数交给过滤器，逐个菜单项校验后返回白名单
  return filterNavByPermissions((permission) => hasPermission(role, permission))
})

// 顶栏标题：优先使用路由 meta 中声明的页面名称，缺省回退到「管理后台」
const currentTitle = computed(() => route.meta.title ?? '管理后台')

/** 只有拥有 `hotel:manage` 的运维管理员才能切换门店，其余角色看到只读门店名 */
// 是否允许切换门店：只有具备 hotel:manage 权限的运维管理员才能操作门店选择器
const canSwitchHotel = computed(() => {
  // 读取当前员工角色
  const role = user.value?.role
  // 有角色才做权限判断，未登录一律视为无权限
  return role ? hasPermission(role, 'hotel:manage') : false
})

/** 门店名属于 `hotel:view` 的范围，没有该权限时不展示 */
// 是否允许查看门店名：具备 hotel:view 权限时以只读文本展示当前门店
const canViewHotel = computed(() => {
  // 读取当前员工角色
  const role = user.value?.role
  // 有角色才判定 hotel:view 权限
  return role ? hasPermission(role, 'hotel:view') : false
})

// 顶栏只读门店名：优先取已加载门店名称，其次取门店 id，都缺失时回退为「当前门店」
const hotelName = computed(() => currentHotel()?.name ?? currentHotelId() ?? '当前门店')

/** 汇率接口需要 `report:view`，因此只有经理与运维能看到币种选择器 */
// 是否展示币种选择器：汇率数据受 report:view 权限保护，只有经理与运维可见
const canDisplayCurrency = computed(() => {
  // 读取当前员工角色
  const role = user.value?.role
  // 有角色才判定 report:view 权限
  return role ? hasPermission(role, 'report:view') : false
})

// 币种下拉的可选项：由币种 store 依据门店本币与已配置汇率计算得出
const currencyOptions = computed(() => selectableCurrencies())
// 当前展示币种：用户显式选择优先，否则回退到门店本币
const selectedCurrency = computed(() => currencyStore.displayCurrency ?? currencyStore.baseCurrency)

/** 切换门店：只改门店上下文，会话与 CSRF 令牌保持不变；各页面监听 `currentHotelId` 自行刷新 */
/**
 * 处理门店切换。
 * @param value 目标门店 id
 * @returns 无返回值
 * 副作用：更新全局门店上下文，切换成功后弹出提示；各业务页面通过监听 currentHotelId 自行重新拉取数据。
 */
function handleHotelChange(value: string): void {
  // 切换失败（如门店不存在）时直接返回，不改动当前上下文
  if (!setCurrentHotel(value)) {
    return
  }
  // 读取切换后的门店对象，用于拼出提示文案
  const hotel = currentHotel()
  // 提示切换成功；门店对象缺失时用「所选门店」兜底
  ElMessage.success(`已切换到${hotel ? `「${hotel.name}」` : '所选门店'}`)
}

/** 选择基准币种表示「按本币原样展示」，不做换算 */
/**
 * 处理展示币种切换。
 * @param value 目标币种代码
 * @returns 无返回值
 * 副作用：选择本币时把 displayCurrency 置为 null 表示不折算，其余币种写入 store 触发金额重新折算。
 */
function handleCurrencyChange(value: string): void {
  // 选中的是本币则清空展示币种（按原币展示），否则记录目标币种
  setDisplayCurrency(value === currencyStore.baseCurrency ? null : value)
}

// 布局挂载后加载顶栏所需的基础数据
onMounted(() => {
  // 拉取门店列表，供运维管理员在顶栏切换门店
  void loadHotels()
  // 仅当当前角色有报表权限时才请求汇率，避免无权限角色触发 403
  if (canDisplayCurrency.value) {
    void loadExchangeRates()
  }
})

/** `/admin` 需要精确匹配，其余按前缀匹配高亮 */
/**
 * 判断某个菜单路径是否为当前激活项。
 * @param path 菜单项路径
 * @returns 是否应高亮
 * 说明：`/admin` 是后台首页，只做精确匹配；其他路径按自身或子路径前缀匹配，保证详情页仍高亮所属菜单。
 */
function isActive(path: string): boolean {
  // 后台首页必须精确匹配，避免所有 /admin/* 页面都高亮首页
  if (path === '/admin') {
    return route.path === '/admin'
  }
  // 其余菜单：当前路径等于自身或以「自身/」开头即视为激活
  return route.path === path || route.path.startsWith(`${path}/`)
}

/**
 * 退出登录。
 * 只有服务端确认会话已失效才提示成功；网络失败时本地状态照样清空，
 * 但必须警告「服务器会话可能仍然有效」，共用前台电脑不能谎报已退出。
 */
/**
 * 执行退出登录。
 * @returns Promise，等待退出流程（含跳转）结束
 * 副作用：调用后端注销会话、清空门店与币种上下文、按服务端结果给出成功或警告提示，最后跳转登录页。
 */
async function handleLogout(): Promise<void> {
  // 已在退出中则忽略重复点击，避免并发注销
  if (loggingOut.value) {
    return
  }
  // 标记进入退出流程，按钮显示 loading
  loggingOut.value = true
  try {
    // 调用退出接口，remoteRevoked 表示服务端是否确认会话已失效
    const { remoteRevoked } = await logout()
    // 门店与币种是随会话存在的上下文，退出后一并清空，避免换账号后沿用上一人的选择
    resetHotelStore()
    resetCurrencyStore()
    // 服务端确认失效才提示真正退出成功
    if (remoteRevoked) {
      ElMessage.success('已退出登录')
    } else {
      // 网络异常导致无法确认注销时给出警告，不能谎报已安全退出
      ElMessage.warning(LOGOUT_PARTIAL_MESSAGE)
    }
    // 跳转登录页并替换历史记录，防止后退回到后台
    await router.replace({ path: '/login' })
  } finally {
    // 无论成功失败都复位 loading 状态
    loggingOut.value = false
  }
}

// 关闭移动端菜单抽屉
function closeDrawer(): void {
  // 收起抽屉
  drawerOpen.value = false
}
</script>

<template>
  <div class="admin-layout">
    <!-- 窄屏：侧栏折叠为抽屉 -->
    <!-- 移动端菜单抽屉：v-model 绑定展开状态，从左向右滑出；点击菜单项后自动收起 -->
    <ElDrawer
      v-model="drawerOpen"
      class="admin-layout__drawer"
      direction="ltr"
      size="240px"
      title="后台菜单"
    >
      <!-- 抽屉内的导航列表，与桌面侧栏共用同一份按权限过滤后的菜单数据 -->
      <nav class="admin-nav" aria-label="后台菜单">
        <!-- 逐个渲染当前角色可见的菜单项：按 path 去重，激活项加高亮类，点击后关闭抽屉 -->
        <RouterLink
          v-for="item in navItems"
          :key="item.path"
          class="admin-nav__link"
          :class="{ 'admin-nav__link--active': isActive(item.path) }"
          :to="item.path"
          @click="closeDrawer"
        >
          {{ item.label }}
        </RouterLink>
      </nav>
    </ElDrawer>

    <!-- 桌面端固定侧栏：品牌名 + 导航，窄屏下由上方抽屉替代 -->
    <aside class="admin-layout__sidebar" aria-label="后台导航">
      <!-- 侧栏顶部品牌区 -->
      <div class="admin-layout__brand">
        <!-- 系统名称，与全站品牌层级统一 -->
        <span class="admin-layout__brand-name">酒店管理系统</span>
      </div>
      <!-- 桌面端导航列表：数据、高亮规则与抽屉内导航完全一致 -->
      <nav class="admin-nav" aria-label="后台菜单">
        <!-- 逐个渲染有权限的菜单项，激活项按当前路由高亮 -->
        <RouterLink
          v-for="item in navItems"
          :key="item.path"
          class="admin-nav__link"
          :class="{ 'admin-nav__link--active': isActive(item.path) }"
          :to="item.path"
        >
          {{ item.label }}
        </RouterLink>
      </nav>
    </aside>

    <!-- 右侧主区域：顶栏 + 路由内容 -->
    <div class="admin-layout__main">
      <!-- 顶栏：左侧菜单按钮与页面标题，右侧门店、币种、当前员工与退出按钮 -->
      <header class="admin-layout__topbar">
        <!-- 顶栏左侧：移动端菜单开关与当前页面标题 -->
        <div class="admin-layout__topbar-left">
          <!-- 移动端菜单按钮：仅窄屏显示，点击展开侧栏抽屉 -->
          <ElButton
            class="admin-layout__menu-toggle"
            text
            aria-label="打开后台菜单"
            @click="drawerOpen = true"
          >
            菜单
          </ElButton>
          <!-- 顶栏上下文标识：页面唯一 h1 由各页 PageHeader 提供，此处不再重复标题层级 -->
          <span class="admin-layout__title" aria-hidden="true">{{ currentTitle }}</span>
        </div>
        <!-- 顶栏右侧：门店上下文、展示币种、当前员工信息与退出登录 -->
        <div class="admin-layout__topbar-right">
          <!-- 门店上下文：运维可切换，普通员工只读本店 -->
          <!-- 门店选择器：仅当有切换权限且门店列表已加载时显示，选择后调用 handleHotelChange 切换全部页面的数据域 -->
          <ElSelect
            v-if="canSwitchHotel && hotelStore.hotels.length > 0"
            class="admin-layout__hotel"
            :model-value="currentHotelId() ?? ''"
            placeholder="选择门店"
            aria-label="切换门店"
            @change="handleHotelChange"
          >
            <!-- 每个门店一个选项：已停用门店在名称后加标注，仍可被选中查看历史数据 -->
            <ElOption
              v-for="hotel in hotelStore.hotels"
              :key="hotel.id"
              :label="hotel.enabled ? hotel.name : `${hotel.name}（已停用）`"
              :value="hotel.id"
            />
          </ElSelect>
          <!-- 无切换权限但有查看权限时，只读展示当前门店名 -->
          <span v-else-if="canViewHotel" class="admin-layout__hotel-name">{{ hotelName }}</span>

          <!-- 币种：选择后所有 MoneyText 按设置汇率折算并标注「估算」 -->
          <!-- 展示币种选择器：受 report:view 权限控制，切换后仅影响前端金额展示，不改写任何已记录金额 -->
          <ElSelect
            v-if="canDisplayCurrency"
            class="admin-layout__currency"
            :model-value="selectedCurrency"
            aria-label="展示币种"
            @change="handleCurrencyChange"
          >
            <!-- 币种选项：本币额外标注「（本币）」以便与折算币种区分 -->
            <ElOption
              v-for="currency in currencyOptions"
              :key="currency"
              :label="currency === currencyStore.baseCurrency ? `${currency}（本币）` : currency"
              :value="currency"
            />
          </ElSelect>

          <!-- 当前员工与角色：已登录才显示，便于确认当前操作身份 -->
          <span v-if="user" class="admin-layout__user">
            {{ user.displayName }}· {{ roleLabel }}
          </span>
          <!-- 退出登录按钮：loading 期间不可重复触发，点击走完整注销流程 -->
          <ElButton
            class="admin-layout__logout"
            text
            :loading="loggingOut"
            aria-label="退出登录"
            @click="handleLogout"
          >
            退出登录
          </ElButton>
        </div>
      </header>

      <!-- 内容区：仅会话已认证时渲染子路由，避免未登录闪现后台页面 -->
      <main class="admin-layout__content">
        <!-- 子路由出口：仅在会话已认证时渲染具体管理页面，未登录不展示任何后台内容 -->
        <RouterView v-if="session.status === 'authenticated'" />
      </main>
    </div>
  </div>
</template>

<style scoped>
/* 布局根容器：至少撑满一屏高度，横向 flex 排列侧栏与主区域，底色使用页面背景色 */
.admin-layout {
  display: flex;
  min-height: 100vh;
  background-color: var(--color-page-bg);
}

/* 侧栏容器：默认隐藏，900px 以上显示；固定 220px 宽，纵向排列品牌与菜单 */
.admin-layout__sidebar {
  display: none;
  flex: 0 0 220px;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-6) var(--space-3);
  background-color: var(--color-surface);
  border-right: 1px solid var(--color-border);
}

/* 品牌区：左右留出与菜单项一致的内边距 */
.admin-layout__brand {
  padding: 0 var(--space-2);
}

/* 品牌文字：常规字号、半粗体，使用主文本色突出系统名 */
.admin-layout__brand-name {
  font-size: var(--font-size-body);
  font-weight: 600;
  color: var(--color-text);
}

/* 导航列表：纵向排列各菜单项，项间留出最小间距 */
.admin-nav {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

/* 菜单项基础样式：块级铺满宽度，圆角背景，小号正文与主文本色 */
.admin-nav__link {
  display: block;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-container);
  color: var(--color-text);
  font-size: var(--font-size-body-sm);
}

/* 菜单项悬停：加浅色主题背景并去掉链接默认下划线，给出可点击反馈 */
.admin-nav__link:hover {
  background-color: var(--el-color-primary-light-9);
  text-decoration: none;
}

/* 当前激活菜单项：浅色主题背景 + 品牌色文字 + 加粗，突出所在页面 */
.admin-nav__link--active {
  background-color: var(--el-color-primary-light-9);
  color: var(--color-brand);
  font-weight: 600;
}

/* 主区域：占据侧栏外的剩余宽度，纵向排列顶栏与内容，min-width 为 0 保证内部宽表格可滚动 */
.admin-layout__main {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  flex-direction: column;
}

/* 顶栏：左右两端对齐、垂直居中，空间不足时自动换行，底部用分隔线与内容区分隔 */
.admin-layout__topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
  padding: var(--space-3) var(--space-4);
  background-color: var(--color-surface);
  border-bottom: 1px solid var(--color-border);
}

/* 顶栏左半部分：菜单按钮与标题同行排列，min-width 为 0 使长标题可省略 */
.admin-layout__topbar-left {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

/* 顶栏右半部分：门店、币种、员工、退出按钮可换行，窄屏不挤压页面 */
.admin-layout__topbar-right {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--space-2);
  min-width: 0;
}

/* 页面标题：小号正文加粗，超长时单行省略，避免撑破顶栏 */
.admin-layout__title {
  font-size: var(--font-size-body);
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 当前员工文案：弱化文本色与小号正文，避免与操作按钮争夺视觉焦点 */
.admin-layout__user {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
}

/* 门店选择器：弹性宽度，窄屏收缩后由右侧组换行承接 */
.admin-layout__hotel {
  width: min(160px, 42vw);
}

/* 币种选择器：三字母币种代码显示紧凑，窄屏同步收缩 */
.admin-layout__currency {
  width: min(132px, 36vw);
}

/* 只读门店名：主文本色、小号正文、不换行，避免顶栏高度变化 */
.admin-layout__hotel-name {
  color: var(--color-text);
  font-size: var(--font-size-body-sm);
  white-space: nowrap;
}

/* 路由内容区：占据剩余高度并留出内边距；min-width 为 0 配合横向滚动容纳宽表格 */
.admin-layout__content {
  flex: 1 1 auto;
  padding: var(--space-4);
  min-width: 0;
  /* 宽表格在内容区横向滚动，不撑破布局 */
  overflow-x: auto;
}

/* 桌面端（≥960px）：显示固定侧栏并隐藏移动端菜单按钮 */
@media (min-width: 960px) {
  .admin-layout__sidebar {
    display: flex;
  }

  .admin-layout__menu-toggle {
    display: none;
  }
}

/* 窄屏（≤959px）：顶栏空间紧张，隐藏当前员工文案以优先保留操作按钮 */
@media (max-width: 959px) {
  .admin-layout__user {
    display: none;
  }
}
</style>
