/**
 * 数据库行到 HTTP 契约对象的映射。
 * 数据库使用 snake_case 与 0/1 布尔，对外统一 camelCase 与真实布尔值。
 */
import type { StaffRole } from './roles.ts'

export type CleaningStatus = 'clean' | 'needs_cleaning'
export type RoomStatus = 'available' | 'reserved' | 'occupied' | 'needs_cleaning' | 'maintenance'
export type ReservationStatus = 'reserved' | 'checked_in' | 'checked_out' | 'cancelled'

export interface RoomTypeRow {
  id: string
  name: string
  description: string
  bed_type: string
  capacity: number
  amenities: string
  image_urls: string
  nightly_rate_cents: number
  currency: string
  enabled: number
  hotel_id: string
}

export interface RoomRow {
  id: string
  room_number: string
  room_type_id: string
  floor: string
  enabled: number
  maintenance: number
  cleaning_status: CleaningStatus
  hotel_id: string
}

export interface ReservationRow {
  id: string
  room_type_id: string
  room_id: string | null
  checkin_date: string
  checkout_date: string
  guest_count: number
  contact_name: string
  contact_phone: string
  status: ReservationStatus
  checked_in_at: string | null
  checked_in_by: string | null
  /** 实际入住日期（门店时区 YYYY-MM-DD）；占用窗口的起点以它为准，见 `occupancyWindow`。 */
  checked_in_date: string | null
  checked_out_at: string | null
  checked_out_by: string | null
  created_at: string
  updated_at: string
  hotel_id: string
}

export interface StaffRow {
  id: string
  username: string
  display_name: string
  role: StaffRole
  enabled: number
  hotel_id: string
}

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

export interface AdminRoomType extends PublicRoomType {
  enabled: boolean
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

export interface Reservation extends ReservationSummary {
  contactPhone: string
  checkedInAt: string | null
  /**
   * 实际入住日期（门店时区 `YYYY-MM-DD`）。提前入住时它早于 `checkinDate`，
   * 房态看板与库存占用都从这里起算，不随查询日期移动。
   */
  checkedInDate: string | null
  checkedInBy: string | null
  checkedOutAt: string | null
  checkedOutBy: string | null
}

export interface Staff {
  id: string
  username: string
  displayName: string
  role: StaffRole
  enabled: boolean
  /** 员工所属门店；普通员工的全部数据访问都限定为该门店。 */
  hotelId: string
}

export interface RoomStatusItem {
  roomId: string
  roomNumber: string
  roomTypeId: string
  floor: string
  status: RoomStatus
}

export interface AuditLogRow {
  id: string
  actor_id: string
  actor_username: string
  actor_role: StaffRole
  action: string
  resource_type: string
  resource_id: string | null
  method: string
  path: string
  status_code: number
  detail: string | null
  created_at: string
  hotel_id: string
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
  hotelId: string
}

/** 门店参数，与 API.md 的 `Hotel` 一致。 */
export interface HotelRow {
  id: string
  name: string
  address: string
  time_zone: string
  currency: string
  enabled: number
  created_at: string
  updated_at: string
}

export interface Hotel {
  id: string
  name: string
  address: string
  timeZone: string
  currency: string
  enabled: boolean
}

/** 汇率：`ratePerCny` 为 1 CNY 可兑换的目标币数量。 */
export interface ExchangeRate {
  currency: string
  ratePerCny: number
  updatedAt: string
}

export interface ExchangeRateRow {
  currency: string
  rate_micro: number
  updated_at: string
}

/** 一次性员工邀请码。 */
export interface InviteRow {
  code: string
  role: StaffRole
  hotel_id: string
  created_by: string | null
  expires_at: string
  used_at: string | null
  created_at: string
}

export interface Invite {
  code: string
  role: StaffRole
  hotelId: string
  expiresAt: string
  createdAt: string
}

/** 把 JSON 文本列还原为字符串数组；脏数据按空数组处理。 */
export function toStringArray(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value)
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed.filter((entry): entry is string => typeof entry === 'string')
  } catch {
    return []
  }
}

export function toPublicRoomType(row: RoomTypeRow, available?: boolean): PublicRoomType {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    bedType: row.bed_type,
    capacity: row.capacity,
    amenities: toStringArray(row.amenities),
    imageUrls: toStringArray(row.image_urls),
    nightlyRateCents: row.nightly_rate_cents,
    currency: row.currency,
    ...(available === undefined ? {} : { available }),
  }
}

export function toAdminRoomType(row: RoomTypeRow): AdminRoomType {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    bedType: row.bed_type,
    capacity: row.capacity,
    amenities: toStringArray(row.amenities),
    imageUrls: toStringArray(row.image_urls),
    nightlyRateCents: row.nightly_rate_cents,
    currency: row.currency,
    enabled: row.enabled === 1,
  }
}

export function toRoom(row: RoomRow): Room {
  return {
    id: row.id,
    roomNumber: row.room_number,
    roomTypeId: row.room_type_id,
    floor: row.floor,
    enabled: row.enabled === 1,
    maintenance: row.maintenance === 1,
    cleaningStatus: row.cleaning_status,
  }
}

export function toReservationSummary(row: ReservationRow): ReservationSummary {
  return {
    id: row.id,
    roomTypeId: row.room_type_id,
    checkinDate: row.checkin_date,
    checkoutDate: row.checkout_date,
    guestCount: row.guest_count,
    contactName: row.contact_name,
    status: row.status,
    roomId: row.room_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function toReservation(row: ReservationRow): Reservation {
  return {
    ...toReservationSummary(row),
    contactPhone: row.contact_phone,
    checkedInAt: row.checked_in_at,
    checkedInDate: row.checked_in_date,
    checkedInBy: row.checked_in_by,
    checkedOutAt: row.checked_out_at,
    checkedOutBy: row.checked_out_by,
  }
}

export function toStaff(row: StaffRow): Staff {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    enabled: row.enabled === 1,
    hotelId: row.hotel_id,
  }
}

export function toAuditLog(row: AuditLogRow): AuditLog {
  return {
    id: row.id,
    actorId: row.actor_id,
    actorUsername: row.actor_username,
    actorRole: row.actor_role,
    action: row.action,
    resourceType: row.resource_type,
    resourceId: row.resource_id,
    method: row.method,
    path: row.path,
    statusCode: row.status_code,
    detail: parseAuditDetail(row.detail),
    createdAt: row.created_at,
    hotelId: row.hotel_id,
  }
}

export function toHotel(row: HotelRow): Hotel {
  return {
    id: row.id,
    name: row.name,
    address: row.address,
    timeZone: row.time_zone,
    currency: row.currency,
    enabled: row.enabled === 1,
  }
}

/** 百万分之一精度还原为小数，最多 6 位小数。 */
export function toExchangeRate(row: ExchangeRateRow): ExchangeRate {
  return {
    currency: row.currency,
    ratePerCny: row.rate_micro / 1_000_000,
    updatedAt: row.updated_at,
  }
}

export function toInvite(row: InviteRow): Invite {
  return {
    code: row.code,
    role: row.role,
    hotelId: row.hotel_id,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  }
}

/** 审计明细以 JSON 文本存储，读取时还原为对象；脏数据按 null 处理。 */
export function parseAuditDetail(value: string | null): Record<string, unknown> | null {
  if (value === null || value.trim() === '') {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(value)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null
    }
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}
