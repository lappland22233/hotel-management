/**
 * 应用路由汇总。
 * 结构：门户路由（/、/rooms、/rooms/:roomTypeId）+ 认证路由（/login、/403）
 * + 管理后台路由（/admin/*）+ 兜底 404。
 */
import { createRouter, createWebHistory } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'

import { adminRoutes } from '@/features/admin/routes'
import { authRoutes } from '@/features/auth/routes'
import { portalRoutes } from '@/features/portal/routes'
import { setupGuards } from './guard'
import './meta'

const routes: RouteRecordRaw[] = [
  ...portalRoutes,
  ...authRoutes,
  ...adminRoutes,
  {
    path: '/:pathMatch(.*)*',
    name: 'not-found',
    component: () => import('./NotFoundView.vue'),
    meta: { title: '页面不存在' },
  },
]

const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior(to, _from, savedPosition) {
    if (savedPosition) {
      return savedPosition
    }
    if (to.hash) {
      return { el: to.hash, behavior: 'smooth' }
    }
    return { top: 0 }
  },
})

setupGuards(router)

export default router
