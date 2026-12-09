import { createRouter, createWebHistory } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'

import { portalRoutes } from '@/features/portal/routes'

/**
 * 路由统一注册入口。
 * 各模块在自身目录定义路由，由此处汇总接入。
 */
const routes: RouteRecordRaw[] = [
  ...portalRoutes,
  {
    path: '/:pathMatch(.*)*',
    name: 'not-found',
    component: () => import('@/features/portal/views/NotFoundView.vue'),
  },
]

const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior(_to, _from, savedPosition) {
    return savedPosition ?? { top: 0 }
  },
})

export default router
