/**
 * 认证模块路由。
 * `/login`、`/register`、`/forgot-password`、`/reset-password` 与 `/403` 都是公开页面，
 * 不设 `requiresAuth`：注册与找回密码必须能在未登录时访问；守卫负责把未认证访问导回登录页。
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
    path: '/register',
    name: 'register',
    component: () => import('./views/RegisterView.vue'),
    meta: { title: '注册员工账号' },
  },
  {
    path: '/forgot-password',
    name: 'forgot-password',
    component: () => import('./views/ForgotPasswordView.vue'),
    meta: { title: '找回密码' },
  },
  {
    path: '/reset-password',
    name: 'reset-password',
    component: () => import('./views/ResetPasswordView.vue'),
    meta: { title: '重置密码' },
  },
  {
    path: '/403',
    name: 'forbidden',
    component: () => import('./views/ForbiddenView.vue'),
    meta: { title: '无访问权限' },
  },
]
