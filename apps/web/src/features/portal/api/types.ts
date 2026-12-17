/**
 * 门户公开查询接口契约（前端侧约定）。
 *
 * 服务端由管理后台组实现并维护，路径归属 `/api/v1/public`。
 * 门户只接收公开房型、价格和可售结果，不接收房号、住客资料或员工数据。
 * 金额使用整数分和明确币种，日期按酒店当地日期使用 YYYY-MM-DD。
 */

/*
 * 模块补充说明（portal/api/types.ts）：
 * 1. 定义门户侧最小契约：房型、查询筛选条件、酒店画像与联系方式；
 * 2. 用语义化别名 LocalDate / CurrencyCode 表达「日历日字符串」与「ISO 4217 币种」，
 *    让函数签名可读性更好，也便于将来统一收窄类型；
 * 3. Portal 不引入后台类型（Reservation 等），避免把内部数据结构泄露到公开页面。
 */
/** 酒店当地日期，格式 YYYY-MM-DD */
// 用别名而非 string，是为了在签名上体现「这是日历日」而避免误传 ISO 时间戳
export type LocalDate = string

/** 币种，ISO 4217 */
// 三字母大写币种代码；金额与之配对使用，避免「分」脱离币种产生歧义
export type CurrencyCode = string

// 门户房型：与公开接口返回结构一一对应，包含价格与可选的可售标记
export interface RoomType {
  // 房型主键
  id: string
  // 房型名称（列表卡片标题）
  name: string
  // 房型描述（详情页正文）
  description: string
  // 床型文案
  bedType: string
  // 可住人数上限，用于按人数筛选
  capacity: number
  // 设施清单
  amenities: string[]
  // 图片地址列表，用于卡片与轮播
  imageUrls: string[]
  // 每晚价格，整数分
  nightlyRateCents: number
  // 价格币种
  currency: CurrencyCode
  // 是否可覆盖所选房晚；未带日期查询时可能缺省（undefined 表示未判断）
  available?: boolean
}

// 房型筛选条件：日期须成对使用，人数用于容量过滤
export interface RoomTypeFilters {
  // 入住日（日历日），选填
  checkinDate?: LocalDate
  // 离店日（日历日），选填；必须晚于入住日
  checkoutDate?: LocalDate
  // 入住人数，选填
  guestCount?: number
}

// 查询参数 = 筛选条件 + 分页，继承保证两处定义不会漂移
export interface RoomTypeQuery extends RoomTypeFilters {
  // 页码，选填
  page?: number
  // 每页条数，选填
  pageSize?: number
}

/** 酒店联系方式 */
// 门户「联系我们」区块的数据结构，全部来自环境变量配置（见 hotel-profile.ts）
export interface HotelContact {
  // 联系电话
  phone: string
  // 联系邮箱
  email: string
  // 门店地址
  address: string
  /** 前台服务时间 */
  // 便于客人判断可联系时段
  serviceHours: string
}

/** 酒店基本信息 */
// 门户品牌信息：名称、宣传语、简介与联系方式
export interface HotelProfile {
  /** 门户绑定的门店 ID，与公开查询的 hotelId 一致 */
  // 用于把门户请求限定到正确的门店，保证展示与可售数据同店
  id: string
  // 酒店名称，页头与标题使用
  name: string
  // 宣传语（slogan）
  tagline: string
  // 酒店简介正文
  introduction: string
  // 联系方式聚合对象
  contact: HotelContact
}
