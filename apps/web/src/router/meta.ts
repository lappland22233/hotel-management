/**
 * 路由 meta 类型扩展。
 * 所有业务路由统一携带 `title`，供侧栏菜单、文档标题与面包屑使用。
 */
import type { Permission, StaffRole } from '@/features/auth/api/types'
import 'vue-router'

declare module 'vue-router' {
  interface RouteMeta {
    /** 页面标题，用于侧栏与浏览器标题 */
    title?: string
    /** 是否需要已认证员工身份 */
    requiresAuth?: boolean
    /** 允许访问的角色；与 `permissions` 同时存在时需同时满足 */
    roles?: StaffRole[]
    /** 需要的权限码，任一满足即可 */
    permissions?: Permission[]
  }
}

export {}
