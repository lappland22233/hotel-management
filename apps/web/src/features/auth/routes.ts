/**
 * 认证模块路由。
 * `/login` 与 `/403` 不需要登录；守卫负责把未认证访问导回登录页。
 */
import type { RouteRecordRaw } from 'vue-router'

export const authRoutes: RouteRecordRaw[] = [
  {
    path: '/login',
    name: 'login',
    component: () => import('./views/LoginView.vue'),
    meta: { title: '员工登录' },
  },
  {
    path: '/403',
    name: 'forbidden',
    component: () => import('./views/ForbiddenView.vue'),
    meta: { title: '无访问权限' },
  },
]
