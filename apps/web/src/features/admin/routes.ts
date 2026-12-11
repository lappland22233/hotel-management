/**
 * 管理后台路由。
 * 全部子路由需要登录，并按 docs/roles-and-permissions.md 的矩阵声明权限码。
 * 前端限制只是体验优化，服务端逐请求校验权限。
 */
import type { RouteRecordRaw } from 'vue-router'

import AdminLayout from './components/AdminLayout.vue'

export const adminRoutes: RouteRecordRaw[] = [
  {
    path: '/admin',
    component: AdminLayout,
    meta: { title: '房态看板', requiresAuth: true, permissions: ['room:view'] },
    children: [
      {
        path: '',
        name: 'admin-room-status',
        component: () => import('./views/RoomStatusView.vue'),
        meta: { title: '房态看板', requiresAuth: true, permissions: ['room:view'] },
      },
      {
        path: 'room-types',
        name: 'admin-room-types',
        component: () => import('./views/RoomTypesView.vue'),
        meta: { title: '房型', requiresAuth: true, permissions: ['roomType:view'] },
      },
      {
        path: 'rooms',
        name: 'admin-rooms',
        component: () => import('./views/RoomsView.vue'),
        meta: { title: '房间', requiresAuth: true, permissions: ['room:view'] },
      },
      {
        path: 'reservations',
        name: 'admin-reservations',
        component: () => import('./views/ReservationsView.vue'),
        meta: { title: '预订', requiresAuth: true, permissions: ['reservation:view'] },
      },
      {
        // 独立新建页：列表页的「新建预订」跳到这里，编辑仍用列表页的弹窗
        path: 'reservations/new',
        name: 'admin-reservation-new',
        component: () => import('./views/ReservationNewView.vue'),
        meta: { title: '新建预订', requiresAuth: true, permissions: ['reservation:manage'] },
      },
      {
        path: 'stays',
        name: 'admin-stays',
        component: () => import('./views/StaysView.vue'),
        meta: { title: '入住退房', requiresAuth: true, permissions: ['reservation:operate'] },
      },
      {
        path: 'staff',
        name: 'admin-staff',
        component: () => import('./views/StaffView.vue'),
        meta: {
          title: '员工',
          requiresAuth: true,
          roles: ['manager', 'ops_admin'],
          permissions: ['staff:view'],
        },
      },
      {
        path: 'hotels',
        name: 'admin-hotels',
        component: () => import('./views/HotelsView.vue'),
        // 菜单在「员工」之后；仅运维管理员可进，普通员工直接访问会跳 /403
        meta: { title: '门店与汇率', requiresAuth: true, permissions: ['hotel:manage'] },
      },
      {
        path: 'reports',
        name: 'admin-reports',
        component: () => import('./views/ReportsView.vue'),
        // 菜单在「门店与汇率」之后、「审计日志」之前；仅 `report:view`（经理、运维）
        meta: { title: '营收报表', requiresAuth: true, permissions: ['report:view'] },
      },
      {
        path: 'audit-logs',
        name: 'admin-audit-logs',
        component: () => import('./views/AuditLogsView.vue'),
        meta: { title: '审计日志', requiresAuth: true, permissions: ['audit:view'] },
      },
    ],
  },
]
