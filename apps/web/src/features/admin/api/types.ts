/**
 * 管理后台数据类型。
 * 严格按 `apps/api/API.md`「管理后台」与「多酒店、报表与数据导入导出」两节的契约定义，
 * 字段名大小写敏感。
 */
import type { StaffRole } from '@/features/auth/api/types'

/**
 * 门店与汇率的类型定义分别落在 `features/auth/api/types` 与 `shared/exchange-rates`：
 * 前者是会话归属（登录返回 `hotelId`），后者被 `MoneyText` 与顶栏币种选择器共用。
 * 这里只做再导出，保证后台各处从同一处取类型，不重复声明。
 */
export type { Hotel } from '@/features/auth/api/types'
export type { ExchangeRate } from '@/shared/exchange-rates'

/** 通用分页响应 */
export interface Page<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

export type CleaningStatus = 'clean' | 'needs_cleaning'

export type RoomStatus = 'available' | 'reserved' | 'occupied' | 'needs_cleaning' | 'maintenance'

export type ReservationStatus = 'reserved' | 'checked_in' | 'checked_out' | 'cancelled'

/** 后台房型：公开房型字段 + 启用状态 */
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

/** 房型写请求；描述、设施与图片可省略 */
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

/** 房间 */
export interface Room {
  id: string
  roomNumber: string
  roomTypeId: string
  floor: string
  enabled: boolean
  maintenance: boolean
  cleaningStatus: CleaningStatus
}

/** 房间写请求 */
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

/** 预订详情，含电话与办理时间 */
export interface Reservation extends ReservationSummary {
  contactPhone: string
  checkedInAt: string | null
  checkedInBy: string | null
  checkedOutAt: string | null
  checkedOutBy: string | null
}

/** 预订写请求 */
export interface ReservationInput {
  roomTypeId: string
  checkinDate: string
  checkoutDate: string
  guestCount: number
  contactName: string
  contactPhone: string
}

/** 员工账号，响应始终不含密码 */
export interface Staff {
  id: string
  username: string
  displayName: string
  role: StaffRole
  enabled: boolean
}

/** 员工写请求：新建密码必填，修改选填 */
export interface StaffInput {
  username: string
  displayName: string
  role: StaffRole
  enabled: boolean
  password?: string
}

/** 审计日志条目，`detail` 已脱敏 */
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
  detail: unknown
  createdAt: string
}

/** 门店写请求；`id` 由服务端生成 */
export interface HotelInput {
  name: string
  address: string
  /** IANA 时区，例如 `Asia/Shanghai` */
  timeZone: string
  /** 门店本币，ISO 4217 */
  currency: string
  enabled: boolean
}

/**
 * 营收报表（`GET /admin/reports/revenue`）。
 * `totalCents` 与两个分组之和一致；金额始终是门店本币的整数分。
 */
export interface RevenueReport {
  hotelId: string
  /** 门店本币 */
  currency: string
  from: string
  to: string
  /** 报表区间内的总房晚数 */
  nights: number
  /** 区间内有效的预订条数 */
  reservations: number
  totalCents: number
  byDate: Array<{ date: string; nights: number; amountCents: number }>
  byRoomType: Array<{
    roomTypeId: string
    roomTypeName: string
    nights: number
    amountCents: number
  }>
  /** 指定 displayCurrency 且存在汇率时返回 */
  converted?: { currency: string; ratePerCny: number; totalCents: number }
}

/** 房型 CSV 导入结果（`POST /admin/room-types/import`） */
export interface ImportResult {
  created: number
  updated: number
  skipped: number
  errors: Array<{ line: number; message: string }>
}

/** 房型 CSV 导入请求；`dryRun` 只校验不写入 */
export interface RoomTypeImportInput {
  format: 'csv'
  content: string
  dryRun?: boolean
}

/** 一次性邀请码（`POST /admin/staff/invites` 返回，24 小时有效） */
export interface Invite {
  code: string
  role: StaffRole
  hotelId: string
  expiresAt: string
  createdAt: string
}

/** 邀请码签发请求；`hotelId` 省略时按当前门店 */
export interface StaffInviteInput {
  role: StaffRole
  hotelId?: string
}

/** 房态看板查询参数 */
export interface RoomStatusQuery {
  /** 必填，酒店时区日历日 `YYYY-MM-DD` */
  date: string
  roomTypeId?: string
  floor?: string
  status?: RoomStatus
  page?: number
  pageSize?: number
}

/** 预订列表查询参数 */
export interface ReservationQuery {
  status?: ReservationStatus
  checkinDateFrom?: string
  checkinDateTo?: string
  page?: number
  pageSize?: number
}

/**
 * 审计日志查询参数。
 * 日期区间比较 `createdAt` 的日期部分（酒店时区），两端均含边界。
 */
export interface AuditLogQuery {
  dateFrom?: string
  dateTo?: string
  actorId?: string
  resourceType?: string
  page?: number
  pageSize?: number
}

/** 通用分页查询参数 */
export interface PageQuery {
  page?: number
  pageSize?: number
}

/** 营收报表查询参数：`from`、`to` 必填且含边界，区间最长 366 天 */
export interface RevenueReportQuery {
  from: string
  to: string
  /** 目标展示币种；存在汇率时服务端额外返回 `converted` */
  displayCurrency?: string
}

/** 审计日志导出参数：与列表同口径，但不分页 */
export type AuditLogExportQuery = Omit<AuditLogQuery, 'page' | 'pageSize'>

/** 房态、清洁状态的中文文案 */
export const ROOM_STATUS_LABELS: Record<RoomStatus, string> = {
  available: '可用',
  reserved: '已预订',
  occupied: '入住中',
  needs_cleaning: '待清洁',
  maintenance: '维修中',
}

/** 预订状态的中文文案 */
export const RESERVATION_STATUS_LABELS: Record<ReservationStatus, string> = {
  reserved: '已预订',
  checked_in: '入住中',
  checked_out: '已退房',
  cancelled: '已取消',
}

/** 清洁状态的中文文案 */
export const CLEANING_STATUS_LABELS: Record<CleaningStatus, string> = {
  clean: '已清洁',
  needs_cleaning: '待清洁',
}

/**
 * 公开房型（`GET /public/room-types`）。
 * 与后台房型相比不含 `enabled`；带日期查询时 `available` 必有值，
 * 表示该房型能否覆盖所选全部房晚（售罄时为 `false`，仍保留在结果里）。
 */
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

/** 公开房型查询参数：日期须成对且有序；`guestCount` 用于按容量过滤 */
export interface PublicRoomTypeQuery {
  checkinDate?: string
  checkoutDate?: string
  guestCount?: number
  page?: number
  pageSize?: number
}
