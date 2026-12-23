/**
 * 路由 meta 类型扩展。
 * 所有业务路由统一携带 `title`，供侧栏菜单、文档标题与面包屑使用。
 */

/*
 * 模块补充说明（meta.ts）：
 * 1. 上面保留了原有的模块说明，此处补充实现层面的职责描述；
 * 2. 通过 declare module 'vue-router' 为路由 meta 增加业务字段的类型约束；
 * 3. 统一约定所有业务路由的鉴权描述方式：title / requiresAuth / roles / permissions；
 * 4. 使路由表定义与守卫读取 meta 时都获得类型检查与自动补全。
 *
 * 说明：本文件不含运行时代码，仅提供类型声明，需要被 import 一次以生效（router/index.ts 已引入）。
 */
// 引入权限码与角色枚举类型，用于约束 meta 字段取值，避免手写字符串拼错
import type { Permission, StaffRole } from '@/features/auth/api/types'
// 引入 vue-router 以进行模块类型扩充（declare module 的目标模块）
import 'vue-router'

// 模块扩充：向 vue-router 的 RouteMeta 接口追加自定义字段
declare module 'vue-router' {
  // 扩充 RouteMeta 接口本身（vue-router 内置的 meta 类型就是它）
  interface RouteMeta {
    /** 使用的场景主题：admin 为蓝色运营主题，public 为门户/认证暖色主题 */
    surface?: 'admin' | 'public'
    /** 页面标题，用于侧栏与浏览器标题 */
    // 可选：根布局类路由可能不设标题，守卫里已做兜底
    title?: string
    /** 是否需要已认证员工身份 */
    // 缺省视为公开页面，与守卫中「非 requiresAuth 直接放行」保持一致
    requiresAuth?: boolean
    /** 允许访问的角色；与 `permissions` 同时存在时需同时满足 */
    // 角色白名单：为空/未设置表示不限制角色，仅要求已登录
    roles?: StaffRole[]
    /** 需要的权限码，任一满足即可 */
    // 所需权限码集合：守卫按 every 逐个校验，缺任一即跳 403
    permissions?: Permission[]
  }
}

// 导出空对象使其成为模块：没有 import/export 的文件是全局脚本，declare module 的效果会不同
export {}
