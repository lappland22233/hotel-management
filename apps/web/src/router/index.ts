/**
 * 应用路由汇总。
 * 结构：门户路由（/、/rooms、/rooms/:roomTypeId）+ 认证路由（/login、/403）
 * + 管理后台路由（/admin/*）+ 兜底 404。
 */

/*
 * 模块补充说明（router/index.ts 装配流程）：
 * 1. 汇总各业务域的独立路由表（门户 portal、认证 auth、管理后台 admin），保持按 feature 切分；
 * 2. 追加兜底 404 路由，覆盖所有未匹配地址；
 * 3. 创建 history 模式的路由实例，并定义滚动行为（前进后退还原位置、锚点平滑滚动、新页面回到顶部）；
 * 4. 在实例创建后注册全局守卫，实现登录态与权限校验；
 * 5. 导入 './meta' 以触发路由 meta 的类型扩展声明（仅类型副作用，无运行时代码）。
 */
// 引入路由工厂与 HTML5 history 模式实现：history 模式得到干净 URL（无 #），需服务端配合回退到 index.html
import { createRouter, createWebHistory } from 'vue-router'
// 仅作为类型引入路由记录类型，避免打包时引入额外运行时代码
import type { RouteRecordRaw } from 'vue-router'

// 各业务域的路由表：后台管理路由（需鉴权、带角色/权限要求）
import { adminRoutes } from '@/features/admin/routes'
// 认证相关路由：登录页、403 无权限页
import { authRoutes } from '@/features/auth/routes'
// 门户（客人侧）路由：首页、房型列表等公开页面
import { portalRoutes } from '@/features/portal/routes'
// 全局路由守卫安装函数：注册前置守卫做会话恢复与权限判定
import { setupGuards } from './guard'
// 副作用导入：执行 './meta' 中的 declare module，为 RouteMeta 扩展 title/requiresAuth/roles/permissions 字段
import './meta'

// 全量路由表：顺序即匹配优先级，业务路由在前、通配兜底在后
const routes: RouteRecordRaw[] = [
  // 门户路由放在最前：根路径 '/' 等公开页面优先匹配，避免被其他规则抢占
  ...portalRoutes,
  // 认证路由：/login 与 /403，均为公开可访问页面
  ...authRoutes,
  // 后台管理路由：/admin 及其子路由，普遍要求已登录并具备对应权限
  ...adminRoutes,
  // 兜底路由：匹配任意路径（含多级），必须放在最后，保证前面的精确规则优先
  {
    // 通配参数写法，* 会捕获剩余路径段
    path: '/:pathMatch(.*)*',
    // 路由名，便于用 name 跳转或做类型化导航
    name: 'not-found',
    // 懒加载 404 视图：只在真正访问未匹配地址时才下载该 chunk
    component: () => import('./NotFoundView.vue'),
    // 404 面向所有访客，使用公共侧暖色主题
    meta: { title: '页面不存在', surface: 'public' },
  },
]

// 创建路由实例，供 app.use(router) 注册
const router = createRouter({
  // 使用 HTML5 History 模式，URL 中不出现 '#'，更符合真实站点形态
  history: createWebHistory(),
  // 注入上面汇总的路由表
  routes,
  // 滚动行为：控制页面切换后的滚动位置（返回对象表示滚动目标）
  scrollBehavior(to, _from, savedPosition) {
    // 浏览器前进/后退时优先还原上一次的滚动位置，保持阅读连续性
    if (savedPosition) {
      // 返回保存的位置（含 left/top）
      return savedPosition
    }
    // 带锚点（#section）的跳转：滚动到对应元素，并启用平滑动画
    if (to.hash) {
      // el 支持 CSS 选择器形式的 hash，behavior 指定平滑滚动
      return { el: to.hash, behavior: 'smooth' }
    }
    // 其余情况统一回到页面顶部，避免新页面停留在上一次的滚动偏移处
    return { top: 0 }
  },
})

// 注册全局前置守卫：登录态恢复、未登录跳登录页、权限不足跳 403
setupGuards(router)

// 懒加载 chunk 失败（发版后旧页面请求旧文件名）时自动重载一次目标路由；
// 用 sessionStorage 标记防止 chunk 持续不可用时无限刷新。
const CHUNK_RELOAD_KEY = 'hm-chunk-reload'
router.onError((error, to) => {
  const message = error instanceof Error ? error.message : String(error)
  const chunkFailed =
    /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(
      message,
    )
  if (!chunkFailed) return
  if (sessionStorage.getItem(CHUNK_RELOAD_KEY) === to.fullPath) return
  sessionStorage.setItem(CHUNK_RELOAD_KEY, to.fullPath)
  window.location.assign(to.fullPath)
})
router.afterEach(() => {
  sessionStorage.removeItem(CHUNK_RELOAD_KEY)
})

// 默认导出路由实例，main.ts 中通过 app.use(router) 挂载
export default router
