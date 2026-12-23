/*
 * portal/routes.ts —— 门户（客人侧）路由
 *
 * 模块职责：
 * 1. 声明门户的独立布局与三个页面：首页、房型列表、房型详情；
 * 2. 全部页面公开，不设 requiresAuth（客人无需登录即可浏览与查询房型）；
 * 3. 布局组件懒加载，页面切换时只替换 PortalLayout 内部的路由出口；
 * 4. 404 兜底由 src/router 统一处理，本文件不重复声明。
 */
// 仅类型引入路由记录类型，避免引入运行时依赖
import type { RouteRecordRaw } from 'vue-router'

/**
 * 门户独立布局与路由，由 src/router 统一注册。
 * 门户页面全部公开，不需要登录。
 * 404 兜底由 src/router 统一处理。
 */
// 门户路由表：单元素数组，父路由负责布局，children 携带具体页面
export const portalRoutes: RouteRecordRaw[] = [
  // 门户根路由：/ 及其子路径都渲染在 PortalLayout（页头/导航/页脚）之内
  {
    // 根路径，门户的入口
    path: '/',
    // 布局组件懒加载：门户首屏需要它，但拆包仍可减少主包体积
    component: () => import('./components/PortalLayout.vue'),
    // 公共侧暖色主题：子路由未声明 surface 时自动继承
    meta: { surface: 'public' },
    // 子路由：相对父路径，构成 /、/rooms、/rooms/:roomTypeId
    children: [
      // 门户首页
      {
        // 空路径即访问 / 时渲染
        path: '',
        // 路由名，供编程式跳转使用
        name: 'portal-home',
        // 懒加载首页视图（品牌介绍 + 搜索入口）
        component: () => import('./views/HomeView.vue'),
        // 页面标题（浏览器标题拼装为「首页 · 酒店管理系统」）
        meta: { title: '首页' },
      },
      // 房型列表页（支持日期/人数筛选与分页，条件写在 URL 中）
      {
        // 相对路径，最终地址为 /rooms
        path: 'rooms',
        // 路由名
        name: 'portal-room-list',
        // 懒加载房型列表视图
        component: () => import('./views/RoomListView.vue'),
        // 页面标题
        meta: { title: '房型' },
      },
      // 房型详情页（带 roomTypeId 路径参数，用于展示单房型详情与可售性）
      {
        // 动态参数 :roomTypeId，页面通过 route.params 读取
        path: 'rooms/:roomTypeId',
        // 路由名
        name: 'portal-room-detail',
        // 懒加载房型详情视图
        component: () => import('./views/RoomDetailView.vue'),
        // 页面标题
        meta: { title: '房型详情' },
      },
    ],
  },
]
