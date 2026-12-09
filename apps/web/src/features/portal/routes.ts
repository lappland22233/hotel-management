import type { RouteRecordRaw } from 'vue-router'

/** 门户独立布局与路由，由 src/router 统一注册。 */
export const portalRoutes: RouteRecordRaw[] = [
  {
    path: '/',
    component: () => import('./components/PortalLayout.vue'),
    children: [
      {
        path: '',
        name: 'portal-home',
        component: () => import('./views/HomeView.vue'),
        meta: { title: '首页' },
      },
      {
        path: 'rooms',
        name: 'portal-room-list',
        component: () => import('./views/RoomListView.vue'),
        meta: { title: '房型' },
      },
      {
        path: 'rooms/:roomTypeId',
        name: 'portal-room-detail',
        component: () => import('./views/RoomDetailView.vue'),
        meta: { title: '房型详情' },
      },
      {
        path: ':pathMatch(.*)*',
        name: 'not-found',
        component: () => import('./views/NotFoundView.vue'),
      },
    ],
  },
]
