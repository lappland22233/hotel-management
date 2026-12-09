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
  | 'hotel:view'
  | 'hotel:manage'
  | 'report:view'

/**
 * 汇率是「展示层」概念，`MoneyText` 与顶栏币种选择器都依赖 `@/shared/exchange-rates`
 * 里的同一份状态，因此类型定义在那里，这里只做再导出，避免两处字段漂移。
 */
export type { ExchangeRate } from '@/shared/exchange-rates'

/**
 * 门店（`apps/api/API.md`「多酒店、报表与数据导入导出」）。
 * 每家门店有独立本币，数据按 `hotelId` 隔离；普通员工只能看到所属门店。
 */
export interface Hotel {
  id: string
  name: string
  address: string
  timeZone: string
  /** 门店本币，ISO 4217 */
  currency: string
  enabled: boolean
}

/** 会话中的员工身份，不含密码与哈希 */
export interface SessionUser {
  id: string
  username: string
  displayName: string
  role: StaffRole
  /** 所属门店；`ops_admin` 可跨店切换，其余角色固定为本店 */
  hotelId: string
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

/**
 * 注册请求体（`POST /auth/register`，公开）。
 * 角色与门店取自邀请码；密码只要求非空，系统不强制复杂度。
 */
export interface RegisterInput {
  inviteCode: string
  username: string
  password: string
  displayName: string
}

/** 找回密码申请（`POST /auth/password-reset/request`，公开） */
export interface PasswordResetRequestInput {
  username: string
}

/**
 * 找回密码申请的响应。
 * 生产环境为 202 无正文；开发环境额外返回 `devToken` 便于本地调试。
 */
export interface PasswordResetRequestResult {
  /** 仅在开发环境返回，前端直接展示并预填到重置页 */
  devToken?: string
}

/** 重置密码（`POST /auth/password-reset/confirm`，公开） */
export interface PasswordResetConfirmInput {
  username: string
  token: string
  password: string
}
