import type { RouteRecordRaw } from 'vue-router'

/**
 * 门户组路由：/ 、/rooms 、/rooms/:roomTypeId
 * 由 src/router 统一注册。
 */
export const portalRoutes: RouteRecordRaw[] = [
  {
    path: '/',
    name: 'portal-home',
    component: () => import('./views/HomeView.vue'),
    meta: { title: '首页' },
  },
  {
    path: '/rooms',
    name: 'portal-room-list',
    component: () => import('./views/RoomListView.vue'),
    meta: { title: '房型' },
  },
  {
    path: '/rooms/:roomTypeId',
    name: 'portal-room-detail',
    component: () => import('./views/RoomDetailView.vue'),
    meta: { title: '房型详情' },
  },
]
