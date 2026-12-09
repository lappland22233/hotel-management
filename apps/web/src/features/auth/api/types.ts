/**
 * 员工认证相关的类型。
 * 字段与 `apps/api/API.md`「员工认证」一节保持一致，大小写敏感。
 */

/** 五种员工角色 */
export type StaffRole = 'housekeeping' | 'room_attendant' | 'front_desk' | 'manager' | 'ops_admin'

/** 权限码，与 `apps/api/src/modules/shared/roles.ts` 完全一致 */
export type Permission =
  | 'room:view'
  | 'room:manage'
  | 'room:clean'
  | 'roomType:view'
  | 'roomType:manage'
  | 'reservation:view'
  | 'reservation:manage'
  | 'reservation:operate'
  | 'staff:view'
  | 'staff:manage'
  | 'audit:view'

/** 会话中的员工身份，不含密码与哈希 */
export interface SessionUser {
  id: string
  username: string
  displayName: string
  role: StaffRole
}

/** `POST /auth/login` 与 `GET /auth/session` 的响应 */
export interface Session {
  user: SessionUser
  /** CSRF 令牌，只保存在内存，不写入任何持久化存储 */
  csrfToken: string
}

/** 登录请求体 */
export interface LoginInput {
  username: string
  password: string
}
