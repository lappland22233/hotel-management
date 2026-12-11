/**
 * 管理后台接口封装。
 * 统一复用 `@/shared/api-client` 的 `requestJson`；写请求自动附带当前会话的 `X-CSRF-Token`。
 * 新建预订、取消、入住、退房四个业务动作额外携带 `Idempotency-Key`。
 * 门店范围内的业务资源还会自动附带当前门店的 `hotelId`（见 `withHotelId`）。
 * 所有失败统一抛 `ApiError`，页面用 `toApiError` 取文案与 `fieldErrors`。
 */
import { ApiError, ErrorCode, requestJson, requestText } from '@/shared/api-client'
import { currentCsrfToken } from '@/features/auth/session'
import { currentHotelId } from '../hotel-store'
import { newIdempotencyKey } from './idempotency'
import type {
  AdminRoomType,
  AuditLog,
  AuditLogExportQuery,
  AuditLogQuery,
  ExchangeRate,
  Hotel,
  HotelInput,
  ImportResult,
  Invite,
  Page,
  PageQuery,
  PublicRoomType,
  PublicRoomTypeQuery,
  Reservation,
  ReservationInput,
  ReservationQuery,
  ReservationSummary,
  RevenueReport,
  RevenueReportQuery,
  Room,
  RoomInput,
  RoomStatusItem,
  RoomStatusQuery,
  RoomTypeImportInput,
  RoomTypeInput,
  Staff,
  StaffInput,
  StaffInviteInput,
} from './types'

/** 写请求所需的 CSRF 头；缺少令牌时直接失败，避免无谓的服务端 403 */
function csrfHeaders(): Record<string, string> {
  const token = currentCsrfToken()
  if (!token) {
    throw new ApiError({
      code: ErrorCode.UNAUTHENTICATED,
      message: '登录状态已失效，请重新登录',
      status: 401,
    })
  }
  return { 'X-CSRF-Token': token }
}

function writeHeaders(extra?: Record<string, string>): Record<string, string> {
  return { ...csrfHeaders(), ...extra }
}

/** 生成幂等键请求头；一次业务提交只生成一次 */
function idempotencyHeaders(): Record<string, string> {
  return { 'Idempotency-Key': newIdempotencyKey() }
}

function toQuery<T extends object>(params: T): Record<string, string | number | undefined> {
  const query: Record<string, string | number | undefined> = {}
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') {
      continue
    }
    query[key] = value as string | number
  }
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
function withHotelId(
  query: Record<string, string | number | undefined> = {},
  hotelId?: string,
): Record<string, string | number | undefined> {
  const id = hotelId ?? currentHotelId()
  return id ? { ...query, hotelId: id } : query
}

/* ---------------- 房态 ---------------- */

/** 房态看板：`date` 必填，其余为筛选 */
export function fetchRoomStatus(params: RoomStatusQuery): Promise<Page<RoomStatusItem>> {
  return requestJson<Page<RoomStatusItem>>('/admin/room-status', {
    query: withHotelId(toQuery(params)),
  })
}

/* ---------------- 房型 ---------------- */

export function fetchRoomTypes(params: PageQuery = {}): Promise<Page<AdminRoomType>> {
  return requestJson<Page<AdminRoomType>>('/admin/room-types', {
    query: withHotelId(toQuery(params)),
  })
}

export async function createRoomType(input: RoomTypeInput): Promise<AdminRoomType> {
  return requestJson<AdminRoomType>('/admin/room-types', {
    method: 'POST',
    query: withHotelId(),
    body: input,
    headers: writeHeaders(),
  })
}

export async function updateRoomType(
  id: string,
  input: Partial<RoomTypeInput>,
): Promise<AdminRoomType> {
  return requestJson<AdminRoomType>(`/admin/room-types/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    query: withHotelId(),
    body: input,
    headers: writeHeaders(),
  })
}

/**
 * 导出房型 CSV（`GET /admin/room-types/export?format=csv`，`roomType:view`）。
 * 返回含 BOM 的 CSV 文本，文件名由页面拼接。
 */
export function exportRoomTypesCsv(): Promise<string> {
  return requestText('/admin/room-types/export', {
    query: withHotelId({ format: 'csv' }),
  })
}

/**
 * 导入房型 CSV（`POST /admin/room-types/import`，`roomType:manage`）。
 * `dryRun` 为真时只校验不写入，返回结果与正式导入一致，供页面预览。
 * 字段是否合法一律由服务端判定，前端只做结构性预检。
 */
export function importRoomTypes(content: string, dryRun = false): Promise<ImportResult> {
  const body: RoomTypeImportInput = { format: 'csv', content, dryRun }
  return requestJson<ImportResult>('/admin/room-types/import', {
    method: 'POST',
    query: withHotelId(),
    body,
    headers: writeHeaders(),
  })
}

/* ---------------- 公开房型（可售判断） ---------------- */

/**
 * 公开房型查询（`GET /public/room-types`）。
 * 预订表单用它判断所选区间是否还有房：带日期时每项都有 `available`。
 * 公开接口同样接受可选 `hotelId`，这里沿用当前门店，保证与后台数据同店。
 */
export function fetchPublicRoomTypes(
  params: PublicRoomTypeQuery = {},
): Promise<Page<PublicRoomType>> {
  return requestJson<Page<PublicRoomType>>('/public/room-types', {
    query: withHotelId(toQuery(params)),
  })
}

/* ---------------- 房间 ---------------- */

export function fetchRooms(params: PageQuery = {}): Promise<Page<Room>> {
  return requestJson<Page<Room>>('/admin/rooms', { query: withHotelId(toQuery(params)) })
}

export async function createRoom(input: RoomInput): Promise<Room> {
  return requestJson<Room>('/admin/rooms', {
    method: 'POST',
    query: withHotelId(),
    body: input,
    headers: writeHeaders(),
  })
}

export async function updateRoom(id: string, input: Partial<RoomInput>): Promise<Room> {
  return requestJson<Room>(`/admin/rooms/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    query: withHotelId(),
    body: input,
    headers: writeHeaders(),
  })
}

/** 确认清洁：已清洁的房间可安全重复确认 */
export async function markRoomClean(id: string): Promise<Room> {
  return requestJson<Room>(`/admin/rooms/${encodeURIComponent(id)}/mark-clean`, {
    method: 'POST',
    query: withHotelId(),
    headers: writeHeaders(),
  })
}

/* ---------------- 预订 ---------------- */

export function fetchReservations(
  params: ReservationQuery = {},
): Promise<Page<ReservationSummary>> {
  return requestJson<Page<ReservationSummary>>('/admin/reservations', {
    query: withHotelId(toQuery(params)),
  })
}

export function fetchReservation(id: string): Promise<Reservation> {
  return requestJson<Reservation>(`/admin/reservations/${encodeURIComponent(id)}`, {
    query: withHotelId(),
  })
}

/** 新建预订，需幂等键 */
export async function createReservation(
  input: ReservationInput,
  idempotencyKey: string = newIdempotencyKey(),
): Promise<Reservation> {
  return requestJson<Reservation>('/admin/reservations', {
    method: 'POST',
    query: withHotelId(),
    body: input,
    headers: writeHeaders({ 'Idempotency-Key': idempotencyKey }),
  })
}

export async function updateReservation(
  id: string,
  input: Partial<ReservationInput>,
): Promise<Reservation> {
  return requestJson<Reservation>(`/admin/reservations/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    query: withHotelId(),
    body: input,
    headers: writeHeaders(),
  })
}

/** 取消预订，需幂等键 */
export async function cancelReservation(
  id: string,
  idempotencyKey: string = newIdempotencyKey(),
): Promise<Reservation> {
  return requestJson<Reservation>(`/admin/reservations/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
    query: withHotelId(),
    headers: writeHeaders({ 'Idempotency-Key': idempotencyKey }),
  })
}

/** 办理入住并绑定房间，需幂等键 */
export async function checkInReservation(
  id: string,
  roomId: string,
  idempotencyKey: string = newIdempotencyKey(),
): Promise<Reservation> {
  return requestJson<Reservation>(`/admin/reservations/${encodeURIComponent(id)}/check-in`, {
    method: 'POST',
    query: withHotelId(),
    body: { roomId },
    headers: writeHeaders({ 'Idempotency-Key': idempotencyKey }),
  })
}

/** 办理退房，需幂等键 */
export async function checkOutReservation(
  id: string,
  idempotencyKey: string = newIdempotencyKey(),
): Promise<Reservation> {
  return requestJson<Reservation>(`/admin/reservations/${encodeURIComponent(id)}/check-out`, {
    method: 'POST',
    query: withHotelId(),
    headers: writeHeaders({ 'Idempotency-Key': idempotencyKey }),
  })
}

/* ---------------- 员工 ---------------- */

export function fetchStaff(params: PageQuery = {}): Promise<Page<Staff>> {
  return requestJson<Page<Staff>>('/admin/staff', { query: withHotelId(toQuery(params)) })
}

export async function createStaff(input: StaffInput): Promise<Staff> {
  return requestJson<Staff>('/admin/staff', {
    method: 'POST',
    query: withHotelId(),
    body: input,
    headers: writeHeaders(),
  })
}

export async function updateStaff(id: string, input: Partial<StaffInput>): Promise<Staff> {
  return requestJson<Staff>(`/admin/staff/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    query: withHotelId(),
    body: input,
    headers: writeHeaders(),
  })
}

/**
 * 签发一次性员工邀请码（`POST /admin/staff/invites`，`staff:manage`）。
 * 24 小时有效、注册成功即失效；经理不能签发 `ops_admin`（服务端同样校验）。
 */
export async function createStaffInvite(input: StaffInviteInput): Promise<Invite> {
  return requestJson<Invite>('/admin/staff/invites', {
    method: 'POST',
    body: { ...input, hotelId: input.hotelId ?? currentHotelId() ?? undefined },
    headers: writeHeaders(),
  })
}

/**
 * 未使用且未过期的邀请码列表（`GET /admin/staff/invites`，`staff:manage`）。
 * 契约未明确是否分页，这里同时接受数组与 `{ items }` 两种形状。
 */
export async function fetchStaffInvites(): Promise<Invite[]> {
  const body = await requestJson<Invite[] | { items?: Invite[] }>('/admin/staff/invites', {
    query: withHotelId(),
  })
  const list = Array.isArray(body) ? body : (body?.items ?? [])
  return list.filter((item): item is Invite => typeof item?.code === 'string')
}

/* ---------------- 审计日志 ---------------- */

/** 审计日志查询：日期区间为 `dateFrom`/`dateTo`，另可筛操作人与资源类型 */
export function fetchAuditLogs(params: AuditLogQuery = {}): Promise<Page<AuditLog>> {
  return requestJson<Page<AuditLog>>('/admin/audit-logs', {
    query: withHotelId(toQuery(params)),
  })
}

/**
 * 审计日志导出（`GET /admin/audit-logs/export?format=csv`）。
 * 与列表同一口径（同一筛选参数），返回的 CSV 含 BOM；文件名由页面拼接。
 */
export function exportAuditLogsCsv(params: AuditLogExportQuery = {}): Promise<string> {
  return requestText('/admin/audit-logs/export', {
    query: withHotelId(toQuery({ ...params, format: 'csv' })),
  })
}

/* ---------------- 营收报表 ---------------- */

/**
 * 营收报表（`GET /admin/reports/revenue`）。
 * `from`、`to` 必填且含边界，最长 366 天；金额均为门店本币的整数分。
 */
export function fetchRevenueReport(params: RevenueReportQuery): Promise<RevenueReport> {
  return requestJson<RevenueReport>('/admin/reports/revenue', {
    query: withHotelId(toQuery(params)),
  })
}

/** 营收报表导出（`GET /admin/reports/revenue/export?format=csv`），参数与查询一致 */
export function exportRevenueCsv(params: RevenueReportQuery): Promise<string> {
  return requestText('/admin/reports/revenue/export', {
    query: withHotelId(toQuery({ ...params, format: 'csv' })),
  })
}

/* ---------------- 门店与汇率（平台级，不按门店过滤） ---------------- */

/**
 * 门店写请求不注入 `hotelId`：门店本身就是被操作对象，
 * 带上门店参数只会让「停用别家门店」这类操作语义含混。
 */
export function createHotel(input: HotelInput): Promise<Hotel> {
  return requestJson<Hotel>('/admin/hotels', {
    method: 'POST',
    body: input,
    headers: writeHeaders(),
  })
}

export function updateHotel(id: string, input: Partial<HotelInput>): Promise<Hotel> {
  return requestJson<Hotel>(`/admin/hotels/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: input,
    headers: writeHeaders(),
  })
}

/**
 * 写入单个币种汇率：`ratePerCny` 是「1 CNY 可兑换的目标币种数量」，必须是正数，最多 6 位小数。
 * 汇率是全局口径（基准币种固定 CNY），因此同样不带 `hotelId`。
 */
export function updateExchangeRate(currency: string, ratePerCny: number): Promise<ExchangeRate> {
  return requestJson<ExchangeRate>(
    `/admin/exchange-rates/${encodeURIComponent(currency.trim().toUpperCase())}`,
    {
      method: 'PUT',
      body: { ratePerCny },
      headers: writeHeaders(),
    },
  )
}

export { idempotencyHeaders }
