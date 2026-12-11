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

/**
 * 登录请求体。
 * 账号在门店内唯一、跨店可同名，因此 `hotelId` 可选：省略且同名账号存在于多家门店时，
 * 服务端返回 400 `VALIDATION_ERROR`（`fieldErrors.hotelId`「该账号在多家门店存在，请选择门店」）。
 */
export interface LoginInput {
  username: string
  password: string
  hotelId?: string
}

/**
 * 公开门店列表项（`GET /public/hotels`），登录页用于选择门店。
 * `enabled` 为 `false` 表示门店已停用：仅 `?includeDisabled=true` 时才会出现在列表里，
 * 登录页仍允许选择它，用来区分「停用门店的运维」与「启用门店的同名账号」。
 */
export interface PublicHotel {
  id: string
  name: string
  enabled: boolean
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
 * 找回密码申请的响应（`POST /auth/password-reset/request`，公开，固定 202）。
 * - `dev-token`：仅当服务端开启 `PASSWORD_RESET_DEV_TOKEN` 且非生产环境，直接返回可用令牌；
 * - `unavailable`：没有自动交付渠道，必须由门店经理或运维管理员协助重置，前端不得提示「已发送」。
 */
export interface PasswordResetRequestResult {
  delivery: 'dev-token' | 'unavailable'
  /** 仅在 `delivery === 'dev-token'` 时返回，前端直接展示并预填到重置页 */
  devToken?: string
}

/** 重置密码（`POST /auth/password-reset/confirm`，公开） */
export interface PasswordResetConfirmInput {
  username: string
  token: string
  password: string
}
