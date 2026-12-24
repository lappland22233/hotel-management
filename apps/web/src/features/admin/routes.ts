/**
 * 管理后台路由。
 * 全部子路由需要登录，并按 docs/roles-and-permissions.md 的矩阵声明权限码。
 * 前端限制只是体验优化，服务端逐请求校验权限。
 */

/*
 * 模块补充说明（admin/routes.ts）：
 * 1. 后台整体是一个父路由 /admin，挂载 AdminLayout（侧栏 + 顶栏 + 内容区），
 *    子路由渲染在 layout 的 router-view 内；
 * 2. 父路由与每个子路由都重复声明 requiresAuth / permissions：
 *    父层保证整棵子树默认受保护，子层保证直接输入 URL 时也能被守卫精确拦截；
 * 3. 页面组件全部用动态 import 懒加载，按需下载各自的 chunk，缩短后台首屏时间；
 * 4. meta.title 供守卫设置浏览器标题、供侧栏/面包屑展示。
 */
// 仅类型引入路由记录类型，避免把 vue-router 运行时打入该模块
import type { RouteRecordRaw } from 'vue-router'

// 后台布局组件（静态引入）：作为父路由组件必须首屏就绪，故不做懒加载
import AdminLayout from './components/AdminLayout.vue'

// 后台路由表：单元素数组，内部通过 children 组织各页面
export const adminRoutes: RouteRecordRaw[] = [
  // 后台根路由：/admin 及其所有子路由都挂在这个父路由下
  {
    // 父路由路径：所有子路由都以此为前缀
    path: '/admin',
    // 布局组件：提供侧栏菜单、顶栏（门店/币种切换）与内容区
    component: AdminLayout,
    // 父级元信息：进入后台任意页面都要求登录且具备房态查看权限
    meta: {
      title: '房态看板',
      surface: 'admin',
      requiresAuth: true,
      permissions: ['room:view'],
    },
    // 子路由数组：按侧栏菜单顺序排列
    children: [
      // 房态看板（后台默认首页）
      {
        // 空路径相对父路由，即访问 /admin 时渲染
        path: '',
        // 路由名，便于 name 方式跳转与测试定位
        name: 'admin-room-status',
        // 懒加载房态看板视图
        component: () => import('./views/RoomStatusView.vue'),
        // 需要登录 + 房态查看权限
        meta: { title: '房态看板', requiresAuth: true, permissions: ['room:view'] },
      },
      // 房型管理
      {
        // 相对路径，最终地址为 /admin/room-types
        path: 'room-types',
        // 路由名
        name: 'admin-room-types',
        // 懒加载房型视图
        component: () => import('./views/RoomTypesView.vue'),
        // 需要房型查看权限
        meta: { title: '房型', requiresAuth: true, permissions: ['roomType:view'] },
      },
      // 房间管理
      {
        // 相对路径，最终地址为 /admin/rooms
        path: 'rooms',
        // 路由名
        name: 'admin-rooms',
        // 懒加载房间视图
        component: () => import('./views/RoomsView.vue'),
        // 需要房间查看权限（与看板同码，但页面职责不同）
        meta: { title: '房间', requiresAuth: true, permissions: ['room:view'] },
      },
      // 预订管理
      {
        // 相对路径，最终地址为 /admin/reservations
        path: 'reservations',
        // 路由名
        name: 'admin-reservations',
        // 懒加载预订列表视图
        component: () => import('./views/ReservationsView.vue'),
        // 需要预订查看权限
        meta: { title: '预订', requiresAuth: true, permissions: ['reservation:view'] },
      },
      // 新建预订（独立页面）
      {
        // 独立新建页：列表页的「新建预订」跳到这里，编辑仍用列表页的弹窗
        // 相对路径，最终地址为 /admin/reservations/new
        path: 'reservations/new',
        // 路由名
        name: 'admin-reservation-new',
        // 懒加载新建预订视图
        component: () => import('./views/ReservationNewView.vue'),
        // 与列表页查看权限区分：新建需要管理权限，避免只读角色创建订单
        meta: { title: '新建预订', requiresAuth: true, permissions: ['reservation:manage'] },
      },
      // 入住与退房（前台高频操作）
      {
        // 相对路径，最终地址为 /admin/stays
        path: 'stays',
        // 路由名
        name: 'admin-stays',
        // 懒加载入住退房视图
        component: () => import('./views/StaysView.vue'),
        // 需要预订操作权限（办理入住/退房会改变预订与房态）
        meta: { title: '入住退房', requiresAuth: true, permissions: ['reservation:operate'] },
      },
      // 员工管理
      {
        // 相对路径，最终地址为 /admin/staff
        path: 'staff',
        // 路由名
        name: 'admin-staff',
        // 懒加载员工管理视图
        component: () => import('./views/StaffView.vue'),
        // 双重限制：既要指定角色（经理/运维），又要 staff:view 权限，两者必须同时满足
        meta: {
          // 页面标题
          title: '员工',
          // 需要登录
          requiresAuth: true,
          // 角色白名单：仅经理与运维管理员可进入，前台员工即使有权限码也被拦
          roles: ['manager', 'ops_admin'],
          // 需要员工查看权限
          permissions: ['staff:view'],
        },
      },
      // 门店与汇率（平台级配置）
      {
        // 相对路径，最终地址为 /admin/hotels
        path: 'hotels',
        // 路由名
        name: 'admin-hotels',
        // 懒加载门店与汇率视图
        component: () => import('./views/HotelsView.vue'),
        // 菜单在「员工」之后；仅运维管理员可进，普通员工直接访问会跳 /403
        // 仅 hotel:manage 权限（实际等价于 ops_admin）可访问
        meta: { title: '门店与汇率', requiresAuth: true, permissions: ['hotel:manage'] },
      },
      // 营收报表
      {
        // 相对路径，最终地址为 /admin/reports
        path: 'reports',
        // 路由名
        name: 'admin-reports',
        // 懒加载营收报表视图
        component: () => import('./views/ReportsView.vue'),
        // 菜单在「门店与汇率」之后、「审计日志」之前；仅 `report:view`（经理、运维）
        // 仅 report:view 可访问，前台角色会被拦截
        meta: { title: '营收报表', requiresAuth: true, permissions: ['report:view'] },
      },
      // 审计日志
      {
        // 相对路径，最终地址为 /admin/audit-logs
        path: 'audit-logs',
        // 路由名
        name: 'admin-audit-logs',
        // 懒加载审计日志视图
        component: () => import('./views/AuditLogsView.vue'),
        // 仅 audit:view 可访问（通常只有运维/经理具备）
        meta: { title: '审计日志', requiresAuth: true, permissions: ['audit:view'] },
      },
    ],
  },
]
