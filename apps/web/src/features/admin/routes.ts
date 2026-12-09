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
        path: 'audit-logs',
        name: 'admin-audit-logs',
        component: () => import('./views/AuditLogsView.vue'),
        meta: { title: '审计日志', requiresAuth: true, permissions: ['audit:view'] },
      },
    ],
  },
]
