/**
 * 门户公开查询接口契约（前端侧约定）。
 *
 * 服务端由管理后台组实现并维护，路径归属 `/api/v1/public`。
 * 门户只接收公开房型、价格和可售结果，不接收房号、住客资料或员工数据。
 * 金额使用整数分和明确币种，日期按酒店当地日期使用 YYYY-MM-DD。
 */

/** 酒店当地日期，格式 YYYY-MM-DD */
export type LocalDate = string

/** 币种，ISO 4217 */
export type CurrencyCode = string

export interface RoomType {
  id: string
  name: string
  description: string
  bedType: string
  capacity: number
  amenities: string[]
  imageUrls: string[]
  nightlyRateCents: number
  currency: CurrencyCode
  available?: boolean
}

export interface RoomTypeFilters {
  checkinDate?: LocalDate
  checkoutDate?: LocalDate
  guestCount?: number
}

export interface RoomTypeQuery extends RoomTypeFilters {
  page?: number
  pageSize?: number
}

/** 酒店联系方式 */
export interface HotelContact {
  phone: string
  email: string
  address: string
  /** 前台服务时间 */
  serviceHours: string
}

/** 酒店基本信息 */
export interface HotelProfile {
  /** 门户绑定的门店 ID，与公开查询的 hotelId 一致 */
  id: string
  name: string
  tagline: string
  introduction: string
  contact: HotelContact
}
