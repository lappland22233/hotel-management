/**
 * 认证模块路由。
 * `/login`、`/register`、`/forgot-password`、`/reset-password` 与 `/403` 都是公开页面，
 * 不设 `requiresAuth`：注册与找回密码必须能在未登录时访问；守卫负责把未认证访问导回登录页。
 */

/*
 * 模块补充说明（auth/routes.ts）：
 * 1. 认证相关页面全部公开（不带 requiresAuth），否则未登录用户无法进入登录页，形成死锁；
 * 2. 页面组件统一懒加载，避免把登录/注册/找回密码/403 全部打进首屏包；
 * 3. meta.title 供全局守卫设置浏览器标题；/403 作为「已登录但权限不足」的落地页；
 * 4. 本文件只声明路由，登录态恢复与权限校验逻辑在 router/guard.ts 中统一实现。
 */
// 仅类型引入路由记录类型，避免引入运行时依赖
import type { RouteRecordRaw } from 'vue-router'

// 认证域路由表：登录、注册、找回密码、重置密码、无权限页
export const authRoutes: RouteRecordRaw[] = [
  // 员工登录页：门户与后台鉴权失败后都会跳到这里
  {
    // 绝对路径 /login，守卫会用 next 查询参数记录回跳目标
    path: '/login',
    // 路由名，便于编程式跳转与测试定位
    name: 'login',
    // 懒加载登录视图
    component: () => import('./views/LoginView.vue'),
    // 页面标题（浏览器标题拼装为「员工登录 · 酒店管理系统」）
    meta: { title: '员工登录', surface: 'public' },
  },
  // 员工注册页：需持有效邀请码才能完成注册
  {
    // 绝对路径 /register
    path: '/register',
    // 路由名
    name: 'register',
    // 懒加载注册视图
    component: () => import('./views/RegisterView.vue'),
    // 页面标题
    meta: { title: '注册员工账号', surface: 'public' },
  },
  // 找回密码（提交申请）
  {
    // 绝对路径 /forgot-password
    path: '/forgot-password',
    // 路由名
    name: 'forgot-password',
    // 懒加载找回密码视图
    component: () => import('./views/ForgotPasswordView.vue'),
    // 页面标题
    meta: { title: '找回密码', surface: 'public' },
  },
  // 重置密码（用令牌设置新密码）
  {
    // 绝对路径 /reset-password
    path: '/reset-password',
    // 路由名
    name: 'reset-password',
    // 懒加载重置密码视图
    component: () => import('./views/ResetPasswordView.vue'),
    // 页面标题
    meta: { title: '重置密码', surface: 'public' },
  },
  // 无权限页：守卫判定「已登录但角色/权限不足」时重定向到此
  {
    // 绝对路径 /403
    path: '/403',
    // 路由名（与后端 403 语义对应，便于识别）
    name: 'forbidden',
    // 懒加载无权限视图
    component: () => import('./views/ForbiddenView.vue'),
    // 页面标题：明确告知用户没有访问权限；403 属于后台访问结果
    meta: { title: '无访问权限', surface: 'admin' },
  },
]
