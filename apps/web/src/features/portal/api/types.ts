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
export type CurrencyCode = 'CNY'

/** 计价周期 */
export type PriceUnit = 'night'

/** 房型图片 */
export interface RoomTypeImage {
  url: string
  /** 图片替代文本，供读屏与图片加载失败时使用 */
  alt: string
}

/** 参考价格：整数分 + 明确币种 + 计价周期 + 适用日期 */
export interface RoomTypePrice {
  /** 金额，整数分 */
  amountCents: number
  currency: CurrencyCode
  /** 计价周期，night 表示每晚 */
  unit: PriceUnit
  /** 适用日期起（含） */
  validFrom: LocalDate
  /** 适用日期止（含） */
  validTo: LocalDate
}

/** 可售结果：门户只关心是否可售，不暴露房号 */
export type AvailabilityStatus = 'available' | 'sold_out'

/** 房型列表项 */
export interface RoomTypeSummary {
  id: string
  name: string
  /** 房型简介 */
  summary: string
  /** 床型 */
  bedType: string
  /** 入住人数上限 */
  maxGuests: number
  /** 设施列表 */
  amenities: string[]
  /** 封面图 */
  coverImage: RoomTypeImage
  /** 参考价格 */
  price: RoomTypePrice
  /** 所选日期范围内的可售结果 */
  availability: AvailabilityStatus
  /** 剩余可售房量，仅作展示提示，不含房号 */
  availableCount: number
}

/** 房型详情 */
export interface RoomTypeDetail extends RoomTypeSummary {
  /** 详细描述 */
  description: string
  /** 全部图片 */
  images: RoomTypeImage[]
  /** 房型面积，单位平方米 */
  areaSqm: number
}

/** 房型列表查询参数 */
export interface RoomTypeQuery {
  /** 入住日（含） */
  checkInDate: LocalDate
  /** 离店日（不含），必须晚于入住日 */
  checkOutDate: LocalDate
  /** 入住人数 */
  guests: number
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
  name: string
  tagline: string
  introduction: string
  contact: HotelContact
}
