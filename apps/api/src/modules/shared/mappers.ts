/*
 * 模块职责（shared/mappers.ts）
 * ---------------------------------------------------------------------------
 * 「数据库行 ↔ HTTP 契约对象」的边界层：
 *   1) 定义所有 *Row 接口，精确描述 SQL 查出来的 snake_case 列（含 0/1 布尔列）；
 *   2) 定义所有对外 DTO 接口（camelCase、真实布尔、JSON 列已展开为数组/对象）；
 *   3) 提供 toXxx() 纯函数完成逐字段翻译，把「库表细节」挡在业务与路由之外。
 * 这样做的好处：SQL 改列名时只需改本文件；前端拿到的字段名与类型永远稳定；
 * 0/1 → boolean 的转换集中在一处，避免各调用方各写 `=== 1` 而漏掉某处。
 * 本文件不含任何 IO，全部是纯函数，可安全地在事务内外调用。
 */

/**
 * 数据库行到 HTTP 契约对象的映射。
 * 数据库使用 snake_case 与 0/1 布尔，对外统一 camelCase 与真实布尔值。
 */
// 只导入角色类型（类型导入，运行时无开销），DTO 里角色字段直接复用 StaffRole
import type { StaffRole } from './roles.ts'

// 清洁状态：客房是否待打扫；与「房间状态」区分开，它是独立的运营维度
export type CleaningStatus = 'clean' | 'needs_cleaning'
// 房间状态（房态看板展示值）：由 enabled / maintenance / cleaning_status 及当日预订推导
export type RoomStatus = 'available' | 'reserved' | 'occupied' | 'needs_cleaning' | 'maintenance'
// 预订状态机：已预订 → 已入住 → 已退房；任一步都可取消（已入住也可提前退房）
export type ReservationStatus = 'reserved' | 'checked_in' | 'checked_out' | 'cancelled'

// 房型数据库行：与 room_types 表列一一对应，snake_case，数值列均为 0/1 或整数分
export interface RoomTypeRow {
  // 房型主键（UUID）
  id: string
  // 房型名称（同一门店内用于展示，门户列表也用它排序）
  name: string
  // 房型描述（门户详情展示）
  description: string
  // 床型（如「大床」「双床」），前台录入的自由文本
  bed_type: string
  // 最大可住人数：门户按 guestCount 过滤时的判据（capacity >= guestCount）
  capacity: number
  // 设施清单：库里存 JSON 文本（如 '["wifi","tv"]'），出口需还原为数组
  amenities: string
  // 图片 URL 清单：同样以 JSON 文本存储
  image_urls: string
  // 每晚价格（分）：整数存储，避免浮点误差
  nightly_rate_cents: number
  // 计价币种（ISO 4217 三字母大写）
  currency: string
  // 是否上架：1 上架 / 0 下架；下架房型门户不可见，后台仍可见
  enabled: number
  // 所属门店：多酒店隔离的关键列，所有查询都必须带上它
  hotel_id: string
}

// 房间数据库行：与 rooms 表列对应；房间是「可数的实物」，库存靠它统计
export interface RoomRow {
  // 房间主键
  id: string
  // 房号（门店内展示，如 "801"）
  room_number: string
  // 所属房型外键：房型维度的可售库存 = 该房型下「启用且未维修」的房间数
  room_type_id: string
  // 楼层（字符串，允许 "B1" 之类的非数字楼层）
  floor: string
  // 是否启用：1 启用 / 0 停用（停用房间不计入可售库存）
  enabled: number
  // 是否维修中：1 维修 / 0 正常（维修中的房间无法入住，同样不计入库存）
  maintenance: number
  // 清洁状态：clean / needs_cleaning，由保洁操作维护
  cleaning_status: CleaningStatus
  // 所属门店：与房型门店一致（换房型时不允许跨店）
  hotel_id: string
}

// 预订数据库行：与 reservations 表列对应，是库存与入住校验的输入
export interface ReservationRow {
  // 预订主键
  id: string
  // 预订的房型（下单时锁定房型，入住时才分配具体房间）
  room_type_id: string
  // 分配到的房间；未分配时为 null（预订阶段可以只锁房型）
  room_id: string | null
  // 计划入住日（门店当地 YYYY-MM-DD）
  checkin_date: string
  // 计划离店日（右端不含；与入住日构成 [checkin, checkout) 的房晚区间）
  checkout_date: string
  // 入住人数：受房型 capacity 约束
  guest_count: number
  // 联系人姓名（门户预订时由客人填写）
  contact_name: string
  // 联系电话：只在后台/详情返回，列表摘要里不含，减少泄露面
  contact_phone: string
  // 预订状态：只有 reserved / checked_in 占用库存
  status: ReservationStatus
  // 实际办理入住的时间戳（ISO 8601）；未入住为 null
  checked_in_at: string | null
  // 办理入住的操作员工 ID；未入住为 null，用于审计追溯
  checked_in_by: string | null
  /** 实际入住日期（门店时区 YYYY-MM-DD）；占用窗口的起点以它为准，见 `occupancyWindow`。 */
  // 实际入住日：办理入住当天写入，提前入住时早于 checkin_date，
  // 库存占用起点固定为它（不随查询日期移动），否则住过的房晚会被重新算成可售
  checked_in_date: string | null
  // 实际退房时间戳；未退房为 null
  checked_out_at: string | null
  // 办理退房的员工 ID；未退房为 null
  checked_out_by: string | null
  // 创建时间（审计与稳定排序用）
  created_at: string
  // 最后更新时间（乐观并发与审计用）
  updated_at: string
  // 所属门店：预订不能跨店，所有库存查询都必须带此条件
  hotel_id: string
}

// 员工数据库行：注意 password_hash 已被刻意排除，避免哈希意外流向 DTO
export interface StaffRow {
  // 员工主键
  id: string
  // 登录账号：仅在门店内唯一，因此同名账号可能出现在多家门店
  username: string
  // 显示姓名（审计日志与页面展示用）
  display_name: string
  // 岗位：权限映射见 shared/roles.ts
  role: StaffRole
  // 是否启用：1 启用 / 0 停用；停用账号不参与登录成功集合
  enabled: number
  // 所属门店：普通员工的全部数据访问都限定为该门店
  hotel_id: string
}

// 门户公开房型 DTO：只含对外可公开的字段，不含 enabled / hotel_id 等内部信息
export interface PublicRoomType {
  // 房型主键
  id: string
  // 房型名称
  name: string
  // 房型描述
  description: string
  // 床型
  bedType: string
  // 最大可住人数
  capacity: number
  // 设施清单（已由 JSON 文本还原为字符串数组）
  amenities: string[]
  // 图片 URL 清单（已还原为数组）
  imageUrls: string[]
  // 每晚价格（分）
  nightlyRateCents: number
  // 计价币种
  currency: string
  // 是否可售：仅在请求带了入住/离店日期时才有值；未带日期则不输出该字段
  available?: boolean
}

// 后台房型 DTO：在公开字段基础上增加上架状态，后台需要据此做上下架操作
export interface AdminRoomType extends PublicRoomType {
  // 是否已上架（真实的 boolean，由 0/1 转换而来）
  enabled: boolean
}

// 房间 DTO：对外暴露房号与状态，隐藏 hotel_id（门店信息由会话上下文决定）
export interface Room {
  // 房间主键
  id: string
  // 房号
  roomNumber: string
  // 所属房型
  roomTypeId: string
  // 楼层
  floor: string
  // 是否启用（真实布尔）
  enabled: boolean
  // 是否维修中（真实布尔）
  maintenance: boolean
  // 清洁状态
  cleaningStatus: CleaningStatus
}

// 预订摘要 DTO：列表接口使用，故意不含联系电话与入住/退房操作人，减少不必要的信息暴露
export interface ReservationSummary {
  // 预订主键
  id: string
  // 房型
  roomTypeId: string
  // 计划入住日
  checkinDate: string
  // 计划离店日
  checkoutDate: string
  // 入住人数
  guestCount: number
  // 联系人姓名
  contactName: string
  // 预订状态
  status: ReservationStatus
  // 已分配房间（可能为 null）
  roomId: string | null
  // 创建时间
  createdAt: string
  // 更新时间
  updatedAt: string
}

// 预订详情 DTO：在摘要基础上补充联系方式与入住/退房留痕，供后台详情页使用
export interface Reservation extends ReservationSummary {
  // 联系电话（详情才返回）
  contactPhone: string
  // 实际入住时间戳
  checkedInAt: string | null
  /**
   * 实际入住日期（门店时区 `YYYY-MM-DD`）。提前入住时它早于 `checkinDate`，
   * 房态看板与库存占用都从这里起算，不随查询日期移动。
   */
  // 实际入住日：库存占用窗口起点，提前入住时为具体日期，未入住为 null
  checkedInDate: string | null
  // 办理入住的员工 ID
  checkedInBy: string | null
  // 实际退房时间戳
  checkedOutAt: string | null
  // 办理退房的员工 ID
  checkedOutBy: string | null
}

// 员工 DTO：账号/姓名/岗位/启用状态/所属门店；永不包含密码哈希
export interface Staff {
  // 员工主键
  id: string
  // 登录账号
  username: string
  // 显示姓名
  displayName: string
  // 岗位（决定权限码集合）
  role: StaffRole
  // 是否启用（真实布尔）
  enabled: boolean
  /** 员工所属门店；普通员工的全部数据访问都限定为该门店。 */
  // 门店 ID：前端据此显示门店名，并作为默认数据范围
  hotelId: string
}

// 房态看板条目 DTO：房间维度 + 推导出的状态，供前台一屏查看所有房间
export interface RoomStatusItem {
  // 房间主键
  roomId: string
  // 房号
  roomNumber: string
  // 所属房型
  roomTypeId: string
  // 楼层
  floor: string
  // 当日状态：空闲 / 已预订 / 在住 / 待打扫 / 维修
  status: RoomStatus
}

// 审计日志数据库行：由中间件写入，记录「谁在什么门店、用什么方法、访问了哪个资源、结果如何」
export interface AuditLogRow {
  // 日志主键
  id: string
  // 操作人员工 ID
  actor_id: string
  // 操作人账号（冗余存储，员工被删除后日志仍可读）
  actor_username: string
  // 操作人岗位（冗余存储，便于按角色审计）
  actor_role: StaffRole
  // 动作名（如 login / room.update），业务语义标签
  action: string
  // 资源类型（如 room / reservation）
  resource_type: string
  // 资源 ID；批量操作或非资源级动作时为 null
  resource_id: string | null
  // HTTP 方法
  method: string
  // 请求路径（不含查询串中的敏感值）
  path: string
  // 响应状态码：2xx 成功、4xx 业务拒绝、5xx 服务异常
  status_code: number
  // 明细：JSON 文本（如变更前后字段快照），可能为 null 或脏数据
  detail: string | null
  // 记录时间
  created_at: string
  // 发生门店：审计查询按门店隔离
  hotel_id: string
}

// 审计日志 DTO：camelCase + detail 已由 JSON 文本还原为对象，便于前端直接渲染
export interface AuditLog {
  // 日志主键
  id: string
  // 操作人 ID
  actorId: string
  // 操作人账号
  actorUsername: string
  // 操作人岗位
  actorRole: StaffRole
  // 动作名
  action: string
  // 资源类型
  resourceType: string
  // 资源 ID
  resourceId: string | null
  // HTTP 方法
  method: string
  // 请求路径
  path: string
  // 响应状态码
  statusCode: number
  // 明细（已解析为对象；无法解析时为 null）
  detail: Record<string, unknown> | null
  // 记录时间
  createdAt: string
  // 发生门店
  hotelId: string
}

/** 门店参数，与 API.md 的 `Hotel` 一致。 */
// 门店数据库行：time_zone 决定「今天」的判定（见 availability.hotelToday），
// currency 是新门店的默认计价币种，enabled 控制门店整体可用性
export interface HotelRow {
  // 门店主键
  id: string
  // 门店名称（登录页选择项与页面标题展示）
  name: string
  // 门店地址
  address: string
  // IANA 时区（如 Asia/Shanghai）：所有「今天」与房晚计算都按它
  time_zone: string
  // 默认计价币种
  currency: string
  // 是否启用：1 启用 / 0 停用；停用门店的员工仍可登录（便于运维重新启用）
  enabled: number
  // 创建时间
  created_at: string
  // 更新时间
  updated_at: string
}

// 门店 DTO：camelCase + 真实布尔；created_at / updated_at 不对外暴露
export interface Hotel {
  // 门店主键
  id: string
  // 门店名称
  name: string
  // 门店地址
  address: string
  // IANA 时区
  timeZone: string
  // 默认计价币种
  currency: string
  // 是否启用
  enabled: boolean
}

/** 汇率：`ratePerCny` 为 1 CNY 可兑换的目标币数量。 */
// 汇率 DTO：面向前端的小数形式（库里按百万分之一整数存储，避免浮点误差）
export interface ExchangeRate {
  // 目标币种（三字母大写）
  currency: string
  // 1 CNY 可兑换的目标币数量（小数，最多 6 位）
  ratePerCny: number
  // 最后更新时间
  updatedAt: string
}

// 汇率数据库行：rate_micro 为「1 CNY = N 个目标币」乘以 1e6 后的整数
export interface ExchangeRateRow {
  // 目标币种
  currency: string
  // 百万分之一单位的汇率整数（除以 1_000_000 得到真实汇率）
  rate_micro: number
  // 最后更新时间
  updated_at: string
}

/** 一次性员工邀请码。 */
// 邀请码数据库行：角色与门店由邀请码决定，注册者不能自选，避免越权注册
export interface InviteRow {
  // 邀请码本体（作为主键，本身即凭证）
  code: string
  // 该邀请码只能创建这一个岗位的账号
  role: StaffRole
  // 新员工将归属的门店
  hotel_id: string
  // 创建者（经理/运维）的 ID，可为 null（系统生成）
  created_by: string | null
  // 过期时间：过期的邀请码不能再注册
  expires_at: string
  // 使用时间：非 null 即已使用，同一邀请码只能用一次
  used_at: string | null
  // 创建时间
  created_at: string
}

// 邀请码 DTO：不暴露 used_at / created_by，前端只需展示码、角色、门店与有效期
export interface Invite {
  // 邀请码
  code: string
  // 目标岗位
  role: StaffRole
  // 目标门店
  hotelId: string
  // 过期时间
  expiresAt: string
  // 创建时间
  createdAt: string
}

/** 把 JSON 文本列还原为字符串数组；脏数据按空数组处理。 */
// 解析 JSON 数组文本列（amenities / image_urls）：任何异常都退化为空数组，
// 保证「一条脏数据」不会让整个列表接口 500
// 参数 value：数据库里的 JSON 文本
// 返回：只保留其中的字符串元素；非数组 / 解析失败 → []
export function toStringArray(value: string): string[] {
  // JSON.parse 可能因脏数据抛错，必须包 try/catch
  try {
    // 用 unknown 承接解析结果：先判类型再使用，避免直接断言成 any
    const parsed: unknown = JSON.parse(value)
    // 不是数组（如存成了对象或标量）：按空数组处理，后续前端渲染不会崩
    if (!Array.isArray(parsed)) {
      // 统一退化值
      return []
    }
    // 过滤掉数组里的非字符串元素（历史脏数据可能混入 null / 数字）
    return parsed.filter((entry): entry is string => typeof entry === 'string')
  } catch {
    // 非法 JSON（截断、空串等）：同样退化为空数组，不向上抛错
    return []
  }
}

// 房型行 → 门户公开 DTO：逐字段 snake_case → camelCase，JSON 列展开为数组
// 参数 available：仅当查询带上入住/离店日期时传入可售判定结果；
//   为 undefined 时**不输出** available 字段（前端据此区分「未查询可售」与「不可售」）
export function toPublicRoomType(row: RoomTypeRow, available?: boolean): PublicRoomType {
  // 返回全新对象，避免把数据库行（含 enabled / hotel_id）泄露给门户
  return {
    // 主键原样传递
    id: row.id,
    // 名称
    name: row.name,
    // 描述
    description: row.description,
    // 床型：snake_case → camelCase
    bedType: row.bed_type,
    // 可住人数
    capacity: row.capacity,
    // 设施：JSON 文本 → 字符串数组
    amenities: toStringArray(row.amenities),
    // 图片：JSON 文本 → 字符串数组
    imageUrls: toStringArray(row.image_urls),
    // 价格（分）
    nightlyRateCents: row.nightly_rate_cents,
    // 币种
    currency: row.currency,
    // 条件展开：未查询可售时不写该键，保持响应体形状与「带日期查询」可区分
    ...(available === undefined ? {} : { available }),
  }
}

// 房型行 → 后台 DTO：在公开字段基础上补充上架状态（0/1 → 真实布尔）
// 注意这里逐个字段重列而不复用 toPublic()，因为后台需要 enabled 且不需要 available
export function toAdminRoomType(row: RoomTypeRow): AdminRoomType {
  // 返回后台专用对象
  return {
    // 主键
    id: row.id,
    // 名称
    name: row.name,
    // 描述
    description: row.description,
    // 床型
    bedType: row.bed_type,
    // 可住人数
    capacity: row.capacity,
    // 设施数组
    amenities: toStringArray(row.amenities),
    // 图片数组
    imageUrls: toStringArray(row.image_urls),
    // 价格（分）
    nightlyRateCents: row.nightly_rate_cents,
    // 币种
    currency: row.currency,
    // 上架状态：库里 0/1 → 对外布尔，杜绝前端拿到数字做真假判断
    enabled: row.enabled === 1,
  }
}

// 房间行 → 房间 DTO：两个 0/1 布尔列都要显式转成 true/false
export function toRoom(row: RoomRow): Room {
  // 返回对外房间对象
  return {
    // 主键
    id: row.id,
    // 房号
    roomNumber: row.room_number,
    // 所属房型
    roomTypeId: row.room_type_id,
    // 楼层
    floor: row.floor,
    // 启用状态：0/1 → boolean（停用房间不参与可售库存统计）
    enabled: row.enabled === 1,
    // 维修状态：0/1 → boolean（维修中房间同样不计库存）
    maintenance: row.maintenance === 1,
    // 清洁状态原样传递（已是字面量联合类型）
    cleaningStatus: row.cleaning_status,
  }
}

// 预订行 → 摘要 DTO：只映射列表需要的字段，刻意跳过 contact_phone 与操作人字段
export function toReservationSummary(row: ReservationRow): ReservationSummary {
  // 返回摘要对象
  return {
    // 主键
    id: row.id,
    // 房型
    roomTypeId: row.room_type_id,
    // 计划入住日
    checkinDate: row.checkin_date,
    // 计划离店日
    checkoutDate: row.checkout_date,
    // 入住人数
    guestCount: row.guest_count,
    // 联系人姓名
    contactName: row.contact_name,
    // 预订状态
    status: row.status,
    // 已分配房间（可能为 null）
    roomId: row.room_id,
    // 创建时间
    createdAt: row.created_at,
    // 更新时间
    updatedAt: row.updated_at,
  }
}

// 预订行 → 详情 DTO：复用摘要映射，再补联系电话与实际入住/退房留痕
export function toReservation(row: ReservationRow): Reservation {
  // 展开摘要字段，保证列表与详情的公共字段永远一致（不会出现两处映射分叉）
  return {
    // 复用摘要映射结果
    ...toReservationSummary(row),
    // 联系电话（仅详情返回）
    contactPhone: row.contact_phone,
    // 实际入住时间戳
    checkedInAt: row.checked_in_at,
    // 实际入住日：库存占用窗口的起点，必须原样透出给前端做房态判断
    checkedInDate: row.checked_in_date,
    // 办理入住的员工
    checkedInBy: row.checked_in_by,
    // 实际退房时间戳
    checkedOutAt: row.checked_out_at,
    // 办理退房的员工
    checkedOutBy: row.checked_out_by,
  }
}

// 员工行 → 员工 DTO：password_hash 不在此行类型中，因此不存在「顺手透出哈希」的风险
export function toStaff(row: StaffRow): Staff {
  // 返回对外员工对象
  return {
    // 主键
    id: row.id,
    // 登录账号
    username: row.username,
    // 显示姓名
    displayName: row.display_name,
    // 岗位（决定前端菜单与按钮可见性）
    role: row.role,
    // 启用状态：0/1 → boolean
    enabled: row.enabled === 1,
    // 所属门店：前端据此显示门店名并确定数据范围
    hotelId: row.hotel_id,
  }
}

// 审计行 → 审计 DTO：detail 列需要 JSON 解析，其余字段只是重命名
export function toAuditLog(row: AuditLogRow): AuditLog {
  // 返回对外审计对象
  return {
    // 主键
    id: row.id,
    // 操作人 ID
    actorId: row.actor_id,
    // 操作人账号
    actorUsername: row.actor_username,
    // 操作人岗位
    actorRole: row.actor_role,
    // 动作名
    action: row.action,
    // 资源类型
    resourceType: row.resource_type,
    // 资源 ID
    resourceId: row.resource_id,
    // HTTP 方法
    method: row.method,
    // 请求路径
    path: row.path,
    // 响应状态码
    statusCode: row.status_code,
    // 明细：JSON 文本 → 对象；脏数据回落为 null，避免审计页整页报错
    detail: parseAuditDetail(row.detail),
    // 记录时间
    createdAt: row.created_at,
    // 发生门店
    hotelId: row.hotel_id,
  }
}

// 门店行 → 门店 DTO：时区与币种重命名为 camelCase，enabled 转为布尔
export function toHotel(row: HotelRow): Hotel {
  // 返回对外门店对象
  return {
    // 主键
    id: row.id,
    // 名称
    name: row.name,
    // 地址
    address: row.address,
    // IANA 时区：前端展示与「今天」的判定都依赖它
    timeZone: row.time_zone,
    // 默认币种
    currency: row.currency,
    // 启用状态：0/1 → boolean
    enabled: row.enabled === 1,
  }
}

/** 百万分之一精度还原为小数，最多 6 位小数。 */
// 汇率行 → 汇率 DTO：整数微单位除以 1e6 还原成小数
// 用整数存储是为了在 SQLite 中精确保存（REAL 会有二进制浮点误差）
export function toExchangeRate(row: ExchangeRateRow): ExchangeRate {
  // 返回对外汇率对象
  return {
    // 目标币种
    currency: row.currency,
    // 微单位 → 小数：1 CNY 可兑换的目标币数量
    ratePerCny: row.rate_micro / 1_000_000,
    // 最后更新时间
    updatedAt: row.updated_at,
  }
}

// 邀请码行 → 邀请码 DTO：隐藏 used_at 与 created_by，只透出注册需要的字段
export function toInvite(row: InviteRow): Invite {
  // 返回对外邀请码对象
  return {
    // 邀请码本体
    code: row.code,
    // 目标岗位
    role: row.role,
    // 目标门店
    hotelId: row.hotel_id,
    // 过期时间
    expiresAt: row.expires_at,
    // 创建时间
    createdAt: row.created_at,
  }
}

/** 审计明细以 JSON 文本存储，读取时还原为对象；脏数据按 null 处理。 */
// 解析审计 detail 列：只接受「普通对象」，数组或标量一律视为无效（明细约定为对象）
// 参数 value：数据库文本，可能为 null
// 返回：解析成功的对象；空值 / 非法 JSON / 非对象 → null；不抛错
export function parseAuditDetail(value: string | null): Record<string, unknown> | null {
  // 空列或纯空白：没有明细，直接返回 null（也避免 JSON.parse('') 抛错）
  if (value === null || value.trim() === '') {
    // 无明细
    return null
  }
  // 解析可能失败，必须捕获异常
  try {
    // unknown 承接，先判型再断言
    const parsed: unknown = JSON.parse(value)
    // 排除标量与数组：审计明细约定必须是对象，其他形状都按脏数据处理
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      // 形状不符，视为脏数据
      return null
    }
    // 已确认是普通对象，安全断言为 Record
    return parsed as Record<string, unknown>
  } catch {
    // 非法 JSON：按脏数据处理，不向上抛错
    return null
  }
}
