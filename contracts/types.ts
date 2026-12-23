/**
 * 前后端共用的 HTTP 契约类型。
 * 只描述字段形状，不含运行逻辑；类型由两端共同引用，避免手工镜像漂移。
 */
import type { CleaningStatus, ReservationStatus, RoomStatus, StaffRole } from './domain.ts'

/** 通用分页响应 */
export interface Page<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

/** 门店 */
export interface Hotel {
  id: string
  name: string
  address: string
  timeZone: string
  currency: string
  enabled: boolean
}

/** 登录前公开门店 */
export interface PublicHotel {
  id: string
  name: string
  enabled: boolean
}

/** 汇率：1 CNY 可兑换的目标币数量 */
export interface ExchangeRate {
  currency: string
  ratePerCny: number
  updatedAt: string
}

/* ---------- 后台：房型、房间、房态 ---------- */

export interface AdminRoomType {
  id: string
  name: string
  description: string
  bedType: string
  capacity: number
  amenities: string[]
  imageUrls: string[]
  nightlyRateCents: number
  currency: string
  enabled: boolean
}

export interface RoomTypeInput {
  name: string
  bedType: string
  capacity: number
  nightlyRateCents: number
  currency: string
  enabled: boolean
  description?: string
  amenities?: string[]
  imageUrls?: string[]
}

export interface Room {
  id: string
  roomNumber: string
  roomTypeId: string
  floor: string
  enabled: boolean
  maintenance: boolean
  cleaningStatus: CleaningStatus
}

export interface RoomInput {
  roomNumber: string
  roomTypeId: string
  floor: string
  enabled: boolean
  maintenance?: boolean
}

/** 房态看板条目，不含客人、价格等敏感字段 */
export interface RoomStatusItem {
  roomId: string
  roomNumber: string
  roomTypeId: string
  floor: string
  status: RoomStatus
}

/* ---------- 后台：预订 ---------- */

/** 预订列表项，不含电话 */
export interface ReservationSummary {
  id: string
  roomTypeId: string
  checkinDate: string
  checkoutDate: string
  guestCount: number
  contactName: string
  status: ReservationStatus
  roomId: string | null
  createdAt: string
  updatedAt: string
}

/** 预订详情，含电话与办理留痕 */
export interface Reservation extends ReservationSummary {
  contactPhone: string
  checkedInAt: string | null
  /** 实际入住日期（门店时区 YYYY-MM-DD）；未入住为 null */
  checkedInDate: string | null
  checkedInBy: string | null
  checkedOutAt: string | null
  checkedOutBy: string | null
}

export interface ReservationInput {
  roomTypeId: string
  checkinDate: string
  checkoutDate: string
  guestCount: number
  contactName: string
  contactPhone: string
}

/* ---------- 后台：员工、审计 ---------- */

export interface Staff {
  id: string
  username: string
  displayName: string
  role: StaffRole
  enabled: boolean
  /** 所属门店 */
  hotelId: string
}

export interface StaffInput {
  username: string
  displayName: string
  role: StaffRole
  enabled: boolean
  password?: string
}

export interface AuditLog {
  id: string
  actorId: string
  actorUsername: string
  actorRole: StaffRole
  action: string
  resourceType: string
  resourceId: string | null
  method: string
  path: string
  statusCode: number
  detail: Record<string, unknown> | null
  createdAt: string
  /** 发生门店 */
  hotelId: string
}

/* ---------- 后台：门店、报表、导入导出 ---------- */

export interface HotelInput {
  name: string
  address: string
  timeZone: string
  currency: string
  enabled: boolean
}

export interface RevenueReport {
  hotelId: string
  currency: string
  from: string
  to: string
  nights: number
  reservations: number
  totalCents: number
  byDate: Array<{ date: string; nights: number; amountCents: number }>
  byRoomType: Array<{
    roomTypeId: string
    roomTypeName: string
    nights: number
    amountCents: number
  }>
  converted?: { currency: string; ratePerCny: number; totalCents: number }
}

export interface ImportResult {
  created: number
  updated: number
  skipped: number
  errors: Array<{ line: number; message: string }>
}

export interface RoomTypeImportInput {
  format: 'csv'
  content: string
  dryRun?: boolean
}

export interface Invite {
  code: string
  role: StaffRole
  hotelId: string
  expiresAt: string
  createdAt: string
}

export interface StaffInviteInput {
  role: StaffRole
  hotelId?: string
}

/* ---------- 查询参数 ---------- */

export interface RoomStatusQuery {
  date: string
  roomTypeId?: string
  floor?: string
  status?: RoomStatus
  page?: number
  pageSize?: number
}

export interface ReservationQuery {
  status?: ReservationStatus
  checkinDateFrom?: string
  checkinDateTo?: string
  page?: number
  pageSize?: number
}

export interface AuditLogQuery {
  dateFrom?: string
  dateTo?: string
  actorId?: string
  resourceType?: string
  page?: number
  pageSize?: number
}

export interface PageQuery {
  page?: number
  pageSize?: number
}

export interface RevenueReportQuery {
  from: string
  to: string
  displayCurrency?: string
}

export type AuditLogExportQuery = Omit<AuditLogQuery, 'page' | 'pageSize'>

/* ---------- 门户 ---------- */

/** 公开房型：不含 enabled；带日期查询时 available 必有值 */
export interface PublicRoomType {
  id: string
  name: string
  description: string
  bedType: string
  capacity: number
  amenities: string[]
  imageUrls: string[]
  nightlyRateCents: number
  currency: string
  available?: boolean
}

export interface PublicRoomTypeQuery {
  checkinDate?: string
  checkoutDate?: string
  guestCount?: number
  page?: number
  pageSize?: number
}

/* ---------- 认证 ---------- */

/** 会话中的员工身份，不含密码与哈希 */
export interface SessionUser {
  id: string
  username: string
  displayName: string
  role: StaffRole
  hotelId: string
}

export interface Session {
  user: SessionUser
  csrfToken: string
}

export interface LoginInput {
  username: string
  password: string
  hotelId?: string
}

export interface RegisterInput {
  inviteCode: string
  username: string
  password: string
  displayName: string
}

export interface PasswordResetRequestInput {
  username: string
}

export interface PasswordResetRequestResult {
  delivery: 'dev-token' | 'unavailable'
  devToken?: string
}

export interface PasswordResetConfirmInput {
  username: string
  token: string
  password: string
}
