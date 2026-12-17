/**
 * 管理后台接口封装。
 * 统一复用 `@/shared/api-client` 的 `requestJson`；写请求自动附带当前会话的 `X-CSRF-Token`。
 * 新建预订、取消、入住、退房四个业务动作额外携带 `Idempotency-Key`。
 * 门店范围内的业务资源还会自动附带当前门店的 `hotelId`（见 `withHotelId`）。
 * 所有失败统一抛 `ApiError`，页面用 `toApiError` 取文案与 `fieldErrors`。
 */

/*
 * 模块补充说明（admin/api/admin-api.ts）：
 * 1. 本文件是后台页面与后端之间的唯一契约层：页面只调这里导出的函数，不直接写 URL；
 * 2. 三个横切关注点在此统一处理：
 *    - 鉴权头：写请求必须带 CSRF 令牌（csrfHeaders / writeHeaders）；
 *    - 幂等：四个关键业务动作带 Idempotency-Key，防止网络重试造成重复下单/重复退房；
 *    - 数据范围：门店相关请求统一注入 hotelId（withHotelId），服务端据此做隔离；
 * 3. 路径参数一律经 encodeURIComponent 转义，避免 ID 含特殊字符时拼出错误 URL；
 * 4. 导出类接口用 requestText 取 CSV 文本，错误分支与 JSON 接口一致，便于页面统一提示。
 */
// 引入统一客户端与错误契约：ApiError/ErrorCode 用于本地快速失败，requestJson/requestText 发送请求
import { ApiError, ErrorCode, requestJson, requestText } from '@/shared/api-client'
// 读取当前会话的 CSRF 令牌：写请求必须携带，否则服务端拒绝
import { currentCsrfToken } from '@/features/auth/session'
// 读取当前门店上下文：把 hotelId 注入到每个门店范围请求，保证数据隔离口径一致
import { currentHotelId } from '../hotel-store'
// 生成幂等键：写业务动作的请求头需要它，避免网络重试造成重复业务
import { newIdempotencyKey } from './idempotency'
// 集中引入本模块用到的契约类型，保证返回值与入参均有静态检查
import type {
  // 后台房型实体
  AdminRoomType,
  // 审计日志条目
  AuditLog,
  // 审计日志导出参数（不含分页）
  AuditLogExportQuery,
  // 审计日志查询参数
  AuditLogQuery,
  // 汇率实体
  ExchangeRate,
  // 门店实体
  Hotel,
  // 门店写请求
  HotelInput,
  // CSV 导入结果
  ImportResult,
  // 员工邀请码
  Invite,
  // 通用分页外壳
  Page,
  // 通用分页参数
  PageQuery,
  // 公开房型（可售判断）
  PublicRoomType,
  // 公开房型查询参数
  PublicRoomTypeQuery,
  // 预订详情
  Reservation,
  // 预订写请求
  ReservationInput,
  // 预订查询参数
  ReservationQuery,
  // 预订列表项
  ReservationSummary,
  // 营收报表
  RevenueReport,
  // 营收报表查询参数
  RevenueReportQuery,
  // 房间实体
  Room,
  // 房间写请求
  RoomInput,
  // 房态看板条目
  RoomStatusItem,
  // 房态查询参数
  RoomStatusQuery,
  // 房型导入请求
  RoomTypeImportInput,
  // 房型写请求
  RoomTypeInput,
  // 员工实体
  Staff,
  // 员工写请求
  StaffInput,
  // 邀请码签发请求
  StaffInviteInput,
} from './types'

/** 写请求所需的 CSRF 头；缺少令牌时直接失败，避免无谓的服务端 403 */
// 返回可直接并入请求头的对象；无令牌时抛出 UNAUTHENTICATED 让上层统一跳登录
function csrfHeaders(): Record<string, string> {
  // 从会话读取当前 CSRF 令牌（登录时由服务端下发）
  const token = currentCsrfToken()
  // 没有令牌说明会话已失效或尚未登录，此时请求注定被拒，应提前失败
  if (!token) {
    // 抛出与 HTTP 401 等价的错误，页面按 UNAUTHENTICATED 分支处理即可
    throw new ApiError({
      // 未认证错误码：上层据此跳登录页
      code: ErrorCode.UNAUTHENTICATED,
      // 面向用户的可读提示
      message: '登录状态已失效，请重新登录',
      // 显式标注 401，保持与真实响应一致的语义
      status: 401,
    })
  }
  // 组装 CSRF 头，服务端按此校验写请求来源
  return { 'X-CSRF-Token': token }
}

// 合并写请求头：CSRF 是必需项，extra 用于附加幂等键等可选头（后者覆盖前者以避免冲突）
function writeHeaders(extra?: Record<string, string>): Record<string, string> {
  // 展开顺序保证 extra 中的同名键生效（如需要覆盖 CSRF 的场景）
  return { ...csrfHeaders(), ...extra }
}

/** 生成幂等键请求头；一次业务提交只生成一次 */
// 返回形如 { 'Idempotency-Key': uuid } 的请求头；调用方应在「一次业务提交」内复用同一个键
function idempotencyHeaders(): Record<string, string> {
  // 每次调用生成新键；如需在重试间复用，调用方必须自己持有该键而不是重复调用本函数
  return { 'Idempotency-Key': newIdempotencyKey() }
}

// 把查询参数对象转换为请求客户端需要的扁平结构，并剔除空值，避免拼出 `status=` 这类无意义参数
function toQuery<T extends object>(params: T): Record<string, string | number | undefined> {
  // 结果容器：只允许字符串/数字/undefined，与 RequestOptions.query 的类型对齐
  const query: Record<string, string | number | undefined> = {}
  // 遍历入参对象的可枚举自有属性
  for (const [key, value] of Object.entries(params)) {
    // 跳过 undefined / null / 空字符串：这三种都表示「该筛选项未填写」
    if (value === undefined || value === null || value === '') {
      // 不加入查询串
      continue
    }
    // 收敛类型后写入结果（契约中的查询值只需字符串或数字）
    query[key] = value as string | number
  }
  // 返回清洗后的查询参数
  return query
}

/**
 * 给门店范围内的请求注入 `hotelId`。
 *
 * - 取值顺序：显式覆盖参数 → 门店上下文（顶栏已切换的门店，或会话所属门店）；
 * - GET 与写请求都放在查询串里，与服务端「统一接受可选查询参数 `hotelId`」的约定一致，
 *   调用方的函数签名因此完全不变；
 * - 取不到门店时省略该参数，由服务端按本店处理（普通员工本来也只能看到本店）。
 */
// 入参：原始查询参数与可选的显式门店 ID；返回：注入 hotelId 后的查询参数
function withHotelId(
  query: Record<string, string | number | undefined> = {},
  hotelId?: string,
): Record<string, string | number | undefined> {
  // 优先使用显式传入的门店 ID，其次回落到门店上下文（含会话兜底）
  const id = hotelId ?? currentHotelId()
  // 有门店 ID 才注入；没有则原样返回，交给服务端按本店处理
  return id ? { ...query, hotelId: id } : query
}

/* ---------------- 房态 ---------------- */

/** 房态看板：`date` 必填，其余为筛选 */
// 入参：房态查询参数（date 必填）；返回：当天房态分页结果
export function fetchRoomStatus(params: RoomStatusQuery): Promise<Page<RoomStatusItem>> {
  // GET /admin/room-status，查询串由参数清洗后注入 hotelId
  return requestJson<Page<RoomStatusItem>>('/admin/room-status', {
    // 查询参数：先剔除空值，再补 hotelId
    query: withHotelId(toQuery(params)),
  })
}

/* ---------------- 房型 ---------------- */

// 房型列表：支持分页，默认空参数（由服务端使用默认页大小）
export function fetchRoomTypes(params: PageQuery = {}): Promise<Page<AdminRoomType>> {
  // GET /admin/room-types，返回分页房型
  return requestJson<Page<AdminRoomType>>('/admin/room-types', {
    // 查询参数：分页 + hotelId
    query: withHotelId(toQuery(params)),
  })
}

// 新建房型：写请求，需 CSRF
export async function createRoomType(input: RoomTypeInput): Promise<AdminRoomType> {
  // POST /admin/room-types，返回创建后的完整房型
  return requestJson<AdminRoomType>('/admin/room-types', {
    // 使用 POST 创建资源
    method: 'POST',
    // 注入当前门店，保证房型归属正确
    query: withHotelId(),
    // 请求体即房型写请求
    body: input,
    // 写请求头：CSRF 令牌
    headers: writeHeaders(),
  })
}

// 更新房型：局部更新（PATCH），只提交发生变化的字段
export async function updateRoomType(
  // 房型 ID，会经 encodeURIComponent 转义后拼入路径
  id: string,
  // 允许只传需要修改的字段
  input: Partial<RoomTypeInput>,
): Promise<AdminRoomType> {
  // PATCH /admin/room-types/{id}
  return requestJson<AdminRoomType>(`/admin/room-types/${encodeURIComponent(id)}`, {
    // PATCH 语义为部分更新，避免覆盖未提交字段
    method: 'PATCH',
    // 门店上下文：服务端据此校验该房型属于本店
    query: withHotelId(),
    // 变更字段集合
    body: input,
    // 写请求头：CSRF 令牌
    headers: writeHeaders(),
  })
}

/**
 * 导出房型 CSV（`GET /admin/room-types/export?format=csv`，`roomType:view`）。
 * 返回含 BOM 的 CSV 文本，文件名由页面拼接。
 */
// 无参；返回 CSV 文本，页面用 downloadCsv 触发下载
export function exportRoomTypesCsv(): Promise<string> {
  // 用 requestText 取纯文本：导出接口返回 CSV 而非 JSON
  return requestText('/admin/room-types/export', {
    // 显式指定 format=csv，同时注入 hotelId
    query: withHotelId({ format: 'csv' }),
  })
}

/**
 * 导入房型 CSV（`POST /admin/room-types/import`，`roomType:manage`）。
 * `dryRun` 为真时只校验不写入，返回结果与正式导入一致，供页面预览。
 * 字段是否合法一律由服务端判定，前端只做结构性预检。
 */
// 入参：CSV 原文与是否仅校验；返回：逐行统计与错误明细
export function importRoomTypes(content: string, dryRun = false): Promise<ImportResult> {
  // 组装导入请求体：格式固定 csv，dryRun 默认 false 表示真实写入
  const body: RoomTypeImportInput = { format: 'csv', content, dryRun }
  // POST /admin/room-types/import
  return requestJson<ImportResult>('/admin/room-types/import', {
    // 导入是创建/更新操作，使用 POST
    method: 'POST',
    // 注入门店，保证导入数据落到当前门店
    query: withHotelId(),
    // 请求体含 CSV 内容与 dryRun 开关
    body,
    // 写请求头：CSRF 令牌
    headers: writeHeaders(),
  })
}

/* ---------------- 公开房型（可售判断） ---------------- */

/**
 * 公开房型查询（`GET /public/room-types`）。
 * 预订表单用它判断所选区间是否还有房：带日期时每项都有 `available`。
 * 公开接口同样接受可选 `hotelId`，这里沿用当前门店，保证与后台数据同店。
 */
// 入参：公开查询参数（日期、人数、分页）；返回：分页的公开房型
export function fetchPublicRoomTypes(
  params: PublicRoomTypeQuery = {},
): Promise<Page<PublicRoomType>> {
  // GET /public/room-types：公开接口无需 CSRF，但仍需门店上下文
  return requestJson<Page<PublicRoomType>>('/public/room-types', {
    // 查询参数：剔除空值 + 注入 hotelId
    query: withHotelId(toQuery(params)),
  })
}

/* ---------------- 房间 ---------------- */

// 房间列表：支持分页
export function fetchRooms(params: PageQuery = {}): Promise<Page<Room>> {
  // GET /admin/rooms，查询参数含分页与门店
  return requestJson<Page<Room>>('/admin/rooms', { query: withHotelId(toQuery(params)) })
}

// 新建房间
export async function createRoom(input: RoomInput): Promise<Room> {
  // POST /admin/rooms，返回创建后的房间
  return requestJson<Room>('/admin/rooms', {
    // 创建资源使用 POST
    method: 'POST',
    // 门店上下文
    query: withHotelId(),
    // 房间写请求体
    body: input,
    // 写请求头：CSRF 令牌
    headers: writeHeaders(),
  })
}

// 更新房间（部分字段）
export async function updateRoom(id: string, input: Partial<RoomInput>): Promise<Room> {
  // PATCH /admin/rooms/{id}，仅提交变更字段
  return requestJson<Room>(`/admin/rooms/${encodeURIComponent(id)}`, {
    // 部分更新语义
    method: 'PATCH',
    // 门店上下文
    query: withHotelId(),
    // 变更字段
    body: input,
    // 写请求头：CSRF 令牌
    headers: writeHeaders(),
  })
}

/** 确认清洁：已清洁的房间可安全重复确认 */
// 入参：房间 ID；返回：更新后的房间（cleaningStatus 变为 clean）
export async function markRoomClean(id: string): Promise<Room> {
  // POST /admin/rooms/{id}/mark-clean：动作型接口，无请求体
  return requestJson<Room>(`/admin/rooms/${encodeURIComponent(id)}/mark-clean`, {
    // 动作使用 POST
    method: 'POST',
    // 门店上下文
    query: withHotelId(),
    // 写请求头：CSRF 令牌（该动作幂等，故不需要幂等键）
    headers: writeHeaders(),
  })
}

/* ---------------- 预订 ---------------- */

// 预订列表：只返回摘要（不含联系电话）
export function fetchReservations(
  params: ReservationQuery = {},
): Promise<Page<ReservationSummary>> {
  // GET /admin/reservations，按状态/入住日期区间筛选
  return requestJson<Page<ReservationSummary>>('/admin/reservations', {
    // 查询参数：剔除空值 + 注入门店
    query: withHotelId(toQuery(params)),
  })
}

// 预订详情：含电话与办理时间等敏感字段
export function fetchReservation(id: string): Promise<Reservation> {
  // GET /admin/reservations/{id}
  return requestJson<Reservation>(`/admin/reservations/${encodeURIComponent(id)}`, {
    // 门店上下文：服务端校验该预订属于本店
    query: withHotelId(),
  })
}

/** 新建预订，需幂等键 */
// 入参：预订写请求与幂等键（默认新生成，页面重试时应传入同一个键）；返回：创建后的预订
export async function createReservation(
  input: ReservationInput,
  idempotencyKey: string = newIdempotencyKey(),
): Promise<Reservation> {
  // POST /admin/reservations
  return requestJson<Reservation>('/admin/reservations', {
    // 创建资源使用 POST
    method: 'POST',
    // 门店上下文
    query: withHotelId(),
    // 预订写请求体
    body: input,
    // 写请求头：CSRF + 幂等键，确保网络重试不会重复下单
    headers: writeHeaders({ 'Idempotency-Key': idempotencyKey }),
  })
}

// 更新预订（部分字段，如改期、改联系人）
export async function updateReservation(
  id: string,
  input: Partial<ReservationInput>,
): Promise<Reservation> {
  // PATCH /admin/reservations/{id}
  return requestJson<Reservation>(`/admin/reservations/${encodeURIComponent(id)}`, {
    // 部分更新语义
    method: 'PATCH',
    // 门店上下文
    query: withHotelId(),
    // 变更字段
    body: input,
    // 写请求头：CSRF（更新为幂等操作，无需幂等键）
    headers: writeHeaders(),
  })
}

/** 取消预订，需幂等键 */
// 入参：预订 ID 与幂等键；返回：取消后的预订（status 为 cancelled）
export async function cancelReservation(
  id: string,
  idempotencyKey: string = newIdempotencyKey(),
): Promise<Reservation> {
  // POST /admin/reservations/{id}/cancel：状态流转接口
  return requestJson<Reservation>(`/admin/reservations/${encodeURIComponent(id)}/cancel`, {
    // 状态流转使用 POST
    method: 'POST',
    // 门店上下文
    query: withHotelId(),
    // 写请求头：CSRF + 幂等键，避免重试导致重复取消
    headers: writeHeaders({ 'Idempotency-Key': idempotencyKey }),
  })
}

/** 办理入住并绑定房间，需幂等键 */
// 入参：预订 ID、分配的房间 ID、幂等键；返回：入住后的预订
export async function checkInReservation(
  id: string,
  roomId: string,
  idempotencyKey: string = newIdempotencyKey(),
): Promise<Reservation> {
  // POST /admin/reservations/{id}/check-in
  return requestJson<Reservation>(`/admin/reservations/${encodeURIComponent(id)}/check-in`, {
    // 状态流转使用 POST
    method: 'POST',
    // 门店上下文
    query: withHotelId(),
    // 请求体只需 roomId：入住时必须绑定具体房间
    body: { roomId },
    // 写请求头：CSRF + 幂等键，避免重复入住造成房态错乱
    headers: writeHeaders({ 'Idempotency-Key': idempotencyKey }),
  })
}

/** 办理退房，需幂等键 */
// 入参：预订 ID 与幂等键；返回：退房后的预订（含退房时间与操作人）
export async function checkOutReservation(
  id: string,
  idempotencyKey: string = newIdempotencyKey(),
): Promise<Reservation> {
  // POST /admin/reservations/{id}/check-out
  return requestJson<Reservation>(`/admin/reservations/${encodeURIComponent(id)}/check-out`, {
    // 状态流转使用 POST
    method: 'POST',
    // 门店上下文
    query: withHotelId(),
    // 写请求头：CSRF + 幂等键，避免重复退房
    headers: writeHeaders({ 'Idempotency-Key': idempotencyKey }),
  })
}

/* ---------------- 员工 ---------------- */

// 员工列表：支持分页
export function fetchStaff(params: PageQuery = {}): Promise<Page<Staff>> {
  // GET /admin/staff，普通员工只能看到本店员工
  return requestJson<Page<Staff>>('/admin/staff', { query: withHotelId(toQuery(params)) })
}

// 新建员工账号：password 必填（由调用方保证）
export async function createStaff(input: StaffInput): Promise<Staff> {
  // POST /admin/staff
  return requestJson<Staff>('/admin/staff', {
    // 创建资源使用 POST
    method: 'POST',
    // 门店上下文：新员工归属当前门店
    query: withHotelId(),
    // 员工写请求体（含初始密码）
    body: input,
    // 写请求头：CSRF 令牌
    headers: writeHeaders(),
  })
}

// 更新员工信息（不含密码时表示不改密码）
export async function updateStaff(id: string, input: Partial<StaffInput>): Promise<Staff> {
  // PATCH /admin/staff/{id}
  return requestJson<Staff>(`/admin/staff/${encodeURIComponent(id)}`, {
    // 部分更新语义
    method: 'PATCH',
    // 门店上下文
    query: withHotelId(),
    // 变更字段（password 可选，不传即保持原密码）
    body: input,
    // 写请求头：CSRF 令牌
    headers: writeHeaders(),
  })
}

/**
 * 签发一次性员工邀请码（`POST /admin/staff/invites`，`staff:manage`）。
 * 24 小时有效、注册成功即失效；经理不能签发 `ops_admin`（服务端同样校验）。
 */
// 入参：角色与可选门店；返回：含明文邀请码与过期时间的邀请对象
export async function createStaffInvite(input: StaffInviteInput): Promise<Invite> {
  // POST /admin/staff/invites
  return requestJson<Invite>('/admin/staff/invites', {
    // 创建资源使用 POST
    method: 'POST',
    // 请求体：优先使用显式门店，未传则用当前门店，都没有则交由服务端按本店处理
    body: { ...input, hotelId: input.hotelId ?? currentHotelId() ?? undefined },
    // 写请求头：CSRF 令牌
    headers: writeHeaders(),
  })
}

/**
 * 未使用且未过期的邀请码列表（`GET /admin/staff/invites`，`staff:manage`）。
 * 契约未明确是否分页，这里同时接受数组与 `{ items }` 两种形状。
 */
// 无参；返回：已清洗的邀请码数组（只保留含 code 的合法项）
export async function fetchStaffInvites(): Promise<Invite[]> {
  // 请求接口：响应类型同时兼容两种形状，避免契约变化导致页面崩溃
  const body = await requestJson<Invite[] | { items?: Invite[] }>('/admin/staff/invites', {
    // 门店上下文
    query: withHotelId(),
  })
  // 归一化：数组直接用，对象形状取 items，缺失时给空数组
  const list = Array.isArray(body) ? body : (body?.items ?? [])
  // 过滤脏数据：只有 code 为字符串的项才能安全展示与复制
  return list.filter((item): item is Invite => typeof item?.code === 'string')
}

/* ---------------- 审计日志 ---------------- */

/** 审计日志查询：日期区间为 `dateFrom`/`dateTo`，另可筛操作人与资源类型 */
// 入参：审计查询参数；返回：分页审计日志
export function fetchAuditLogs(params: AuditLogQuery = {}): Promise<Page<AuditLog>> {
  // GET /admin/audit-logs，参数清洗后注入门店
  return requestJson<Page<AuditLog>>('/admin/audit-logs', {
    // 查询参数
    query: withHotelId(toQuery(params)),
  })
}

/**
 * 审计日志导出（`GET /admin/audit-logs/export?format=csv`）。
 * 与列表同一口径（同一筛选参数），返回的 CSV 含 BOM；文件名由页面拼接。
 */
// 入参：导出参数（与列表同口径但无分页）；返回：CSV 文本
export function exportAuditLogsCsv(params: AuditLogExportQuery = {}): Promise<string> {
  // 用 requestText 获取 CSV 文本，错误分支仍按 JSON 解析
  return requestText('/admin/audit-logs/export', {
    // 复用列表筛选参数，并补上 format=csv，同时注入门店
    query: withHotelId(toQuery({ ...params, format: 'csv' })),
  })
}

/* ---------------- 营收报表 ---------------- */

/**
 * 营收报表（`GET /admin/reports/revenue`）。
 * `from`、`to` 必填且含边界，最长 366 天；金额均为门店本币的整数分。
 */
// 入参：报表查询参数（起止日必填，可选展示币种）；返回：总览 + 两个维度的分组数据
export function fetchRevenueReport(params: RevenueReportQuery): Promise<RevenueReport> {
  // GET /admin/reports/revenue
  return requestJson<RevenueReport>('/admin/reports/revenue', {
    // 查询参数：含 from/to/displayCurrency 与 hotelId
    query: withHotelId(toQuery(params)),
  })
}

/** 营收报表导出（`GET /admin/reports/revenue/export?format=csv`），参数与查询一致 */
// 入参：与查询相同的参数；返回：CSV 文本（含 BOM）
export function exportRevenueCsv(params: RevenueReportQuery): Promise<string> {
  // 用 requestText 获取 CSV，保证导出与页面报表同口径
  return requestText('/admin/reports/revenue/export', {
    // 补齐 format=csv 并注入门店
    query: withHotelId(toQuery({ ...params, format: 'csv' })),
  })
}

/* ---------------- 门店与汇率（平台级，不按门店过滤） ---------------- */

/**
 * 门店写请求不注入 `hotelId`：门店本身就是被操作对象，
 * 带上门店参数只会让「停用别家门店」这类操作语义含混。
 */
// 入参：门店写请求；返回：创建后的门店（含服务端生成的 id）
export function createHotel(input: HotelInput): Promise<Hotel> {
  // POST /admin/hotels：平台级接口，故意不带 hotelId
  return requestJson<Hotel>('/admin/hotels', {
    // 创建资源使用 POST
    method: 'POST',
    // 请求体即门店写请求
    body: input,
    // 写请求头：CSRF 令牌
    headers: writeHeaders(),
  })
}

// 更新门店（部分字段，例如只调整时区或币种）
export function updateHotel(id: string, input: Partial<HotelInput>): Promise<Hotel> {
  // PATCH /admin/hotels/{id}：门店是操作目标，同样不注入 hotelId
  return requestJson<Hotel>(`/admin/hotels/${encodeURIComponent(id)}`, {
    // 部分更新语义
    method: 'PATCH',
    // 变更字段
    body: input,
    // 写请求头：CSRF 令牌
    headers: writeHeaders(),
  })
}

/**
 * 写入单个币种汇率：`ratePerCny` 是「1 CNY 可兑换的目标币种数量」，必须是正数，最多 6 位小数。
 * 汇率是全局口径（基准币种固定 CNY），因此同样不带 `hotelId`。
 */
// 入参：币种代码与汇率值；返回：写入后的汇率记录（含 updatedAt）
export function updateExchangeRate(currency: string, ratePerCny: number): Promise<ExchangeRate> {
  // PUT /admin/exchange-rates/{CURRENCY}：路径中的币种先 trim 再转大写，避免大小写/空格导致 404
  return requestJson<ExchangeRate>(
    // 币种代码经规范化与转义后拼入路径
    `/admin/exchange-rates/${encodeURIComponent(currency.trim().toUpperCase())}`,
    {
      // PUT 为整体替换语义：该币种汇率被设置为新值
      method: 'PUT',
      // 请求体只含汇率值
      body: { ratePerCny },
      // 写请求头：CSRF 令牌
      headers: writeHeaders(),
    },
  )
}

// 重新导出幂等键请求头生成函数：供页面在「同一业务动作重试」时自行生成并复用同一个键
export { idempotencyHeaders }
