/**
 * 应用路由汇总。
 * 结构：认证路由（/login、/403）+ 管理后台路由（/admin/*）+ 兜底 404。
 * 门户路由由门户组合入，本期 `/` 临时重定向到后台。
 */
import { createRouter, createWebHistory } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'

import { adminRoutes } from '@/features/admin/routes'
import { authRoutes } from '@/features/auth/routes'
import { setupGuards } from './guard'
import './meta'

const routes: RouteRecordRaw[] = [
  // TODO: 门户（/、/rooms、/rooms/:roomTypeId）合入后移除这条临时重定向
  {
    path: '/',
    redirect: '/admin',
  },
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
