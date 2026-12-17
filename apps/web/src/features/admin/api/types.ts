/**
 * 管理后台数据类型。
 * 严格按 `apps/api/API.md`「管理后台」与「多酒店、报表与数据导入导出」两节的契约定义，
 * 字段名大小写敏感。
 */

/*
 * 模块补充说明（admin/api/types.ts）：
 * 1. 本文件只放类型与展示文案常量，不含运行逻辑，作为前台/后台/门户共用的「契约镜像」；
 * 2. 字段名与后端 JSON 严格一致（大小写敏感），避免在页面里做字段重命名；
 * 3. 金额统一为「整数分」（*Cents 后缀），币种为 ISO 4217 三字母大写，日期为日历日字符串；
 * 4. 状态值用字面量联合类型表达，配合 *_LABELS 常量把状态映射为中文文案，避免文案散落各处。
 */
// 引入员工角色类型：员工表格、审计日志等都需要复用同一套角色枚举
import type { StaffRole } from '@/features/auth/api/types'

/**
 * 门店与汇率的类型定义分别落在 `features/auth/api/types` 与 `shared/exchange-rates`：
 * 前者是会话归属（登录返回 `hotelId`），后者被 `MoneyText` 与顶栏币种选择器共用。
 * 这里只做再导出，保证后台各处从同一处取类型，不重复声明。
 */
// 再导出门店类型：后台门店管理页与门店上下文都需要 Hotel
export type { Hotel } from '@/features/auth/api/types'
// 再导出汇率类型：后台汇率维护页与金额组件共用同一结构
export type { ExchangeRate } from '@/shared/exchange-rates'

/** 通用分页响应 */
// 后台所有列表接口的公共分页外壳，泛型 T 为列表项类型
export interface Page<T> {
  // 当前页数据
  items: T[]
  // 满足条件的总条数，用于计算总页数
  total: number
  // 当前页码（从 1 开始）
  page: number
  // 每页条数
  pageSize: number
}

// 清洁状态：客房部视角的房态附属维度，仅两种取值
export type CleaningStatus = 'clean' | 'needs_cleaning'

// 房态五值：可用 / 已预订 / 入住中 / 待清洁 / 维修中，与看板五色一一对应
export type RoomStatus = 'available' | 'reserved' | 'occupied' | 'needs_cleaning' | 'maintenance'

// 预订状态四值：已预订 / 入住中 / 已退房 / 已取消（状态机由服务端校验）
export type ReservationStatus = 'reserved' | 'checked_in' | 'checked_out' | 'cancelled'

/** 后台房型：公开房型字段 + 启用状态 */
// 后台需要 enabled 控制是否对外售卖，公开接口则不返回该字段
export interface AdminRoomType {
  // 房型主键
  id: string
  // 房型名称（如「豪华大床房」）
  name: string
  // 房型描述，用于门户展示
  description: string
  // 床型描述（如「1.8m 大床」）
  bedType: string
  // 可住人数上限，用于按人数过滤
  capacity: number
  // 设施列表（如 Wi-Fi、浴缸）
  amenities: string[]
  // 图片地址列表，门户轮播使用
  imageUrls: string[]
  // 每晚参考价，整数分
  nightlyRateCents: number
  // 价格币种，ISO 4217
  currency: string
  // 是否启用：false 时对门户不可见、不可预订
  enabled: boolean
}

/** 房型写请求；描述、设施与图片可省略 */
// 与 AdminRoomType 的区别：不含 id（服务端生成），可选字段允许部分更新
export interface RoomTypeInput {
  // 房型名称，必填
  name: string
  // 床型，必填
  bedType: string
  // 可住人数，必填
  capacity: number
  // 每晚参考价，整数分，必填
  nightlyRateCents: number
  // 价格币种，必填
  currency: string
  // 启用状态，必填（新建时通常为 true）
  enabled: boolean
  // 描述，选填
  description?: string
  // 设施列表，选填
  amenities?: string[]
  // 图片地址列表，选填
  imageUrls?: string[]
}

/** 房间 */
// 具体的物理房间，与房型是多对一关系
export interface Room {
  // 房间主键
  id: string
  // 房间号（如 1201），需在门店内唯一
  roomNumber: string
  // 所属房型 ID
  roomTypeId: string
  // 楼层（用字符串以便支持「B1」「3A」等非纯数字表示）
  floor: string
  // 是否启用：停用房间不参与售卖与排房
  enabled: boolean
  // 是否维修中：维修房间不可售卖，看板显示为维修状态
  maintenance: boolean
  // 清洁状态：退房后置为待清洁，客房部处理完改回 clean
  cleaningStatus: CleaningStatus
}

/** 房间写请求 */
// 与 Room 的区别：不含 id 与 cleaningStatus（清洁状态由业务动作驱动，非手工编辑）
export interface RoomInput {
  // 房间号，必填
  roomNumber: string
  // 所属房型 ID，必填
  roomTypeId: string
  // 楼层，必填
  floor: string
  // 是否启用，必填
  enabled: boolean
  // 是否维修中，选填（缺省视为非维修）
  maintenance?: boolean
}

/** 房态看板条目，不含客人、价格等敏感字段 */
// 看板只展示运营必要信息，避免客人隐私在前台大屏上泄露
export interface RoomStatusItem {
  // 房间主键，用于点击后跳转详情
  roomId: string
  // 房间号，看板卡片主标题
  roomNumber: string
  // 所属房型 ID，可用于按房型筛选
  roomTypeId: string
  // 楼层，看板按楼层分组展示
  floor: string
  // 当日房态，决定卡片颜色与图例
  status: RoomStatus
}

/** 预订列表项，不含电话 */
// 列表接口刻意不返回联系电话，减少敏感信息批量暴露面
export interface ReservationSummary {
  // 预订主键
  id: string
  // 预订的房型 ID（预订阶段可能尚未分配具体房间）
  roomTypeId: string
  // 入住日（日历日 YYYY-MM-DD，酒店时区）
  checkinDate: string
  // 离店日（左闭右开，不计入房晚）
  checkoutDate: string
  // 入住人数
  guestCount: number
  // 联系人姓名
  contactName: string
  // 预订状态
  status: ReservationStatus
  // 已分配的房间 ID；预订阶段可能为 null
  roomId: string | null
  // 创建时间（ISO 时间戳）
  createdAt: string
  // 最后更新时间（ISO 时间戳）
  updatedAt: string
}

/** 预订详情，含电话与办理时间 */
// 在列表项基础上扩展敏感字段与操作留痕，仅详情接口返回
export interface Reservation extends ReservationSummary {
  // 联系电话（详情页才返回，用于前台联络客人）
  contactPhone: string
  // 实际办理入住时间；未入住为 null
  checkedInAt: string | null
  // 办理入住的员工 ID；未办理为 null
  checkedInBy: string | null
  // 实际退房时间；未退房为 null
  checkedOutAt: string | null
  // 办理退房的员工 ID；未办理为 null
  checkedOutBy: string | null
}

/** 预订写请求 */
// 新建预订所需的最小字段集；不含状态（由服务端置为 reserved）
export interface ReservationInput {
  // 房型 ID，必填
  roomTypeId: string
  // 入住日，必填
  checkinDate: string
  // 离店日，必填
  checkoutDate: string
  // 入住人数，必填
  guestCount: number
  // 联系人姓名，必填
  contactName: string
  // 联系电话，必填
  contactPhone: string
}

/** 员工账号，响应始终不含密码 */
// 服务端永远不会返回密码或哈希，前端也就无需担心泄露
export interface Staff {
  // 员工主键
  id: string
  // 登录用户名
  username: string
  // 展示名（页面显示用）
  displayName: string
  // 角色，决定权限集合
  role: StaffRole
  // 是否启用：停用后无法登录，但历史记录保留
  enabled: boolean
}

/** 员工写请求：新建密码必填，修改选填 */
// 同一个类型服务两种场景：新建时传 password，修改时不传表示不改密码
export interface StaffInput {
  // 登录用户名，必填
  username: string
  // 展示名，必填
  displayName: string
  // 角色，必填
  role: StaffRole
  // 是否启用，必填
  enabled: boolean
  // 密码，新建必填、修改选填（不传即保持原密码）
  password?: string
}

/** 审计日志条目，`detail` 已脱敏 */
// 用于合规追溯：谁在什么时候对什么资源做了什么操作
export interface AuditLog {
  // 日志主键
  id: string
  // 操作人员工 ID
  actorId: string
  // 操作人用户名（冗余存储，避免员工被删后无法追溯）
  actorUsername: string
  // 操作人角色（记录当时的角色，便于事后判定权限是否合理）
  actorRole: StaffRole
  // 动作标识（如 reservation.cancel）
  action: string
  // 资源类型（如 reservation / room）
  resourceType: string
  // 资源 ID；列表类操作为 null
  resourceId: string | null
  // HTTP 方法，便于排查具体调用
  method: string
  // 请求路径（含资源定位，不含敏感查询参数）
  path: string
  // 响应状态码，快速区分成功与失败请求
  statusCode: number
  // 已脱敏的详情快照（结构因动作而异）
  detail: unknown
  // 日志产生时间（ISO 时间戳）
  createdAt: string
}

/** 门店写请求；`id` 由服务端生成 */
// 门店是平台级实体，仅运维管理员可维护
export interface HotelInput {
  // 门店名称，必填
  name: string
  // 门店地址，必填
  address: string
  /** IANA 时区，例如 `Asia/Shanghai` */
  // 决定该门店「今天」的计算与所有日期展示口径
  timeZone: string
  /** 门店本币，ISO 4217 */
  // 入库金额的币种，汇率只用于展示换算
  currency: string
  // 是否启用：停用门店后其员工无法登录、门户不可访问
  enabled: boolean
}

/**
 * 营收报表（`GET /admin/reports/revenue`）。
 * `totalCents` 与两个分组之和一致；金额始终是门店本币的整数分。
 */
// 报表结构：总览 + 按日期 + 按房型三个维度，服务端保证合计口径一致
export interface RevenueReport {
  // 统计所属门店 ID
  hotelId: string
  /** 门店本币 */
  // 报表金额的币种（即 hotel.currency）
  currency: string
  // 统计起始日（含边界，日历日）
  from: string
  // 统计结束日（含边界，日历日）
  to: string
  /** 报表区间内的总房晚数 */
  // 房晚总数，用于计算出租率等派生指标
  nights: number
  /** 区间内有效的预订条数 */
  // 计入统计的预订数量（已取消通常不计）
  reservations: number
  // 区间总营收（整数分），与下面两个分组之和一致
  totalCents: number
  // 按日期分组：日期、房晚数、金额，供折线/柱状图使用
  byDate: Array<{ date: string; nights: number; amountCents: number }>
  // 按房型分组：房型标识、名称、房晚数、金额，供环形图/柱状图使用
  byRoomType: Array<{
    // 房型主键
    roomTypeId: string
    // 房型名称（直接可用作图表标签）
    roomTypeName: string
    // 该房型的房晚数
    nights: number
    // 该房型的营收金额（整数分）
    amountCents: number
  }>
  /** 指定 displayCurrency 且存在汇率时返回 */
  // 服务端按请求的展示币种折算后的总营收；缺汇率时不返回该字段
  converted?: { currency: string; ratePerCny: number; totalCents: number }
}

/** 房型 CSV 导入结果（`POST /admin/room-types/import`） */
// 批量导入采用「部分成功」语义：逐行处理并回传每行的失败原因
export interface ImportResult {
  // 新建成功的行数
  created: number
  // 更新成功的行数（按唯一键匹配到已有记录）
  updated: number
  // 跳过的行数（如内容完全未变化）
  skipped: number
  // 失败行明细：行号 + 可读原因
  errors: Array<{ line: number; message: string }>
}

/** 房型 CSV 导入请求；`dryRun` 只校验不写入 */
// dryRun 供「预检」使用：先校验再让用户确认，避免半途失败产生脏数据
export interface RoomTypeImportInput {
  // 固定为 csv，为将来支持其他格式预留
  format: 'csv'
  // CSV 原文内容
  content: string
  // 仅校验不写入；默认 false 表示真实导入
  dryRun?: boolean
}

/** 一次性邀请码（`POST /admin/staff/invites` 返回，24 小时有效） */
// 邀请码用于新员工自助注册，具备有效期与角色约束
export interface Invite {
  // 邀请码明文，仅创建时返回一次，需提示用户及时复制
  code: string
  // 通过该邀请码注册后的角色
  role: StaffRole
  // 归属门店 ID
  hotelId: string
  // 过期时间（ISO 时间戳，创建后 24 小时）
  expiresAt: string
  // 创建时间（ISO 时间戳）
  createdAt: string
}

/** 邀请码签发请求；`hotelId` 省略时按当前门店 */
// 省略 hotelId 时服务端用当前门店上下文，减少前端传参负担
export interface StaffInviteInput {
  // 新员工角色，必填
  role: StaffRole
  // 归属门店，选填
  hotelId?: string
}

/** 房态看板查询参数 */
// 看板按「某一天的房态」查询，日期必填以保证口径明确
export interface RoomStatusQuery {
  /** 必填，酒店时区日历日 `YYYY-MM-DD` */
  // 指定要查看哪一天的房态
  date: string
  // 按房型筛选，选填
  roomTypeId?: string
  // 按楼层筛选，选填
  floor?: string
  // 按房态筛选，选填
  status?: RoomStatus
  // 页码，选填（看板通常不分页，但契约允许）
  page?: number
  // 每页条数，选填
  pageSize?: number
}

/** 预订列表查询参数 */
// 支持按状态与入住日期区间筛选，配合分页
export interface ReservationQuery {
  // 预订状态筛选，选填
  status?: ReservationStatus
  // 入住日起（含），选填
  checkinDateFrom?: string
  // 入住日止（含），选填
  checkinDateTo?: string
  // 页码，选填
  page?: number
  // 每页条数，选填
  pageSize?: number
}

/**
 * 审计日志查询参数。
 * 日期区间比较 `createdAt` 的日期部分（酒店时区），两端均含边界。
 */
// 审计查询支持按时间、操作人、资源类型过滤，便于定位特定操作
export interface AuditLogQuery {
  // 起始日期（含边界），选填
  dateFrom?: string
  // 结束日期（含边界），选填
  dateTo?: string
  // 操作人员工 ID，选填
  actorId?: string
  // 资源类型，选填
  resourceType?: string
  // 页码，选填
  page?: number
  // 每页条数，选填
  pageSize?: number
}

/** 通用分页查询参数 */
// 供只需要分页的列表接口复用，避免重复声明 page/pageSize
export interface PageQuery {
  // 页码，选填
  page?: number
  // 每页条数，选填
  pageSize?: number
}

/** 营收报表查询参数：`from`、`to` 必填且含边界，区间最长 366 天 */
// 限制最长区间是为了避免一次查询跨度过大导致慢查询
export interface RevenueReportQuery {
  // 起始日（含边界），必填
  from: string
  // 结束日（含边界），必填
  to: string
  /** 目标展示币种；存在汇率时服务端额外返回 `converted` */
  // 指定后服务端会按汇率折算并在响应中附带 converted 字段
  displayCurrency?: string
}

/** 审计日志导出参数：与列表同口径，但不分页 */
// 用 Omit 从查询参数中去掉分页字段，保证「导出口径 = 列表口径」
export type AuditLogExportQuery = Omit<AuditLogQuery, 'page' | 'pageSize'>

/** 房态、清洁状态的中文文案 */
// Record<RoomStatus, string> 强制覆盖全部房态，新增状态时编译期即可发现漏配文案
export const ROOM_STATUS_LABELS: Record<RoomStatus, string> = {
  // 可用：可直接售卖
  available: '可用',
  // 已预订：已被订单占用
  reserved: '已预订',
  // 入住中：客人正在住
  occupied: '入住中',
  // 待清洁：需要客房部处理
  needs_cleaning: '待清洁',
  // 维修中：暂不可售卖
  maintenance: '维修中',
}

/** 预订状态的中文文案 */
// 与 ReservationStatus 一一对应，供表格与标签组件统一取文案
export const RESERVATION_STATUS_LABELS: Record<ReservationStatus, string> = {
  // 已预订：尚未入住
  reserved: '已预订',
  // 入住中：已办理入住
  checked_in: '入住中',
  // 已退房：已完成离店流程
  checked_out: '已退房',
  // 已取消：订单作废
  cancelled: '已取消',
}

/** 清洁状态的中文文案 */
// 客房部视角的两种状态文案，用于房间列表与清洁操作
export const CLEANING_STATUS_LABELS: Record<CleaningStatus, string> = {
  // 已清洁：可再次售卖
  clean: '已清洁',
  // 待清洁：需客房部介入
  needs_cleaning: '待清洁',
}

/**
 * 公开房型（`GET /public/room-types`）。
 * 与后台房型相比不含 `enabled`；带日期查询时 `available` 必有值，
 * 表示该房型能否覆盖所选全部房晚（售罄时为 `false`，仍保留在结果里）。
 */
// 门户列表用类型：不暴露后台的启用开关，但会用 available 表示可售性
export interface PublicRoomType {
  // 房型主键
  id: string
  // 房型名称
  name: string
  // 房型描述
  description: string
  // 床型描述
  bedType: string
  // 可住人数上限
  capacity: number
  // 设施列表
  amenities: string[]
  // 图片地址列表
  imageUrls: string[]
  // 每晚参考价，整数分
  nightlyRateCents: number
  // 价格币种，ISO 4217
  currency: string
  // 是否可覆盖所选房晚；未带日期查询时可能缺省
  available?: boolean
}

/** 公开房型查询参数：日期须成对且有序；`guestCount` 用于按容量过滤 */
// 门户搜索参数：日期成对出现，否则无法判断可售性
export interface PublicRoomTypeQuery {
  // 入住日，选填（但与离店日成对使用）
  checkinDate?: string
  // 离店日，选填（须晚于入住日）
  checkoutDate?: string
  // 入住人数，选填，用于过滤容量不足的房型
  guestCount?: number
  // 页码，选填
  page?: number
  // 每页条数，选填
  pageSize?: number
}
