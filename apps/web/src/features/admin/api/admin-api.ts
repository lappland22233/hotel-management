/**
 * 管理后台接口封装。
 * 统一复用 `@/shared/api-client` 的 `requestJson`；写请求自动附带当前会话的 `X-CSRF-Token`。
 * 新建预订、取消、入住、退房四个业务动作额外携带 `Idempotency-Key`。
 * 所有失败统一抛 `ApiError`，页面用 `toApiError` 取文案与 `fieldErrors`。
 */
import { ApiError, ErrorCode, requestJson } from '@/shared/api-client'
import { currentCsrfToken } from '@/features/auth/session'
import { newIdempotencyKey } from './idempotency'
import type {
  AdminRoomType,
  AuditLog,
  AuditLogQuery,
  Page,
  PageQuery,
  Reservation,
  ReservationInput,
  ReservationQuery,
  ReservationSummary,
  Room,
  RoomInput,
  RoomStatusItem,
  RoomStatusQuery,
  RoomTypeInput,
  Staff,
  StaffInput,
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

/* ---------------- 房态 ---------------- */

/** 房态看板：`date` 必填，其余为筛选 */
export function fetchRoomStatus(params: RoomStatusQuery): Promise<Page<RoomStatusItem>> {
  return requestJson<Page<RoomStatusItem>>('/admin/room-status', { query: toQuery(params) })
}

/* ---------------- 房型 ---------------- */

export function fetchRoomTypes(params: PageQuery = {}): Promise<Page<AdminRoomType>> {
  return requestJson<Page<AdminRoomType>>('/admin/room-types', { query: toQuery(params) })
}

export async function createRoomType(input: RoomTypeInput): Promise<AdminRoomType> {
  return requestJson<AdminRoomType>('/admin/room-types', {
    method: 'POST',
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
    body: input,
    headers: writeHeaders(),
  })
}

/* ---------------- 房间 ---------------- */

export function fetchRooms(params: PageQuery = {}): Promise<Page<Room>> {
  return requestJson<Page<Room>>('/admin/rooms', { query: toQuery(params) })
}

export async function createRoom(input: RoomInput): Promise<Room> {
  return requestJson<Room>('/admin/rooms', {
    method: 'POST',
    body: input,
    headers: writeHeaders(),
  })
}

export async function updateRoom(id: string, input: Partial<RoomInput>): Promise<Room> {
  return requestJson<Room>(`/admin/rooms/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: input,
    headers: writeHeaders(),
  })
}

/** 确认清洁：已清洁的房间可安全重复确认 */
export async function markRoomClean(id: string): Promise<Room> {
  return requestJson<Room>(`/admin/rooms/${encodeURIComponent(id)}/mark-clean`, {
    method: 'POST',
    headers: writeHeaders(),
  })
}

/* ---------------- 预订 ---------------- */

export function fetchReservations(
  params: ReservationQuery = {},
): Promise<Page<ReservationSummary>> {
  return requestJson<Page<ReservationSummary>>('/admin/reservations', {
    query: toQuery(params),
  })
}

export function fetchReservation(id: string): Promise<Reservation> {
  return requestJson<Reservation>(`/admin/reservations/${encodeURIComponent(id)}`)
}

/** 新建预订，需幂等键 */
export async function createReservation(
  input: ReservationInput,
  idempotencyKey: string = newIdempotencyKey(),
): Promise<Reservation> {
  return requestJson<Reservation>('/admin/reservations', {
    method: 'POST',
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
    headers: writeHeaders({ 'Idempotency-Key': idempotencyKey }),
  })
}

/* ---------------- 员工 ---------------- */

export function fetchStaff(params: PageQuery = {}): Promise<Page<Staff>> {
  return requestJson<Page<Staff>>('/admin/staff', { query: toQuery(params) })
}

export async function createStaff(input: StaffInput): Promise<Staff> {
  return requestJson<Staff>('/admin/staff', {
    method: 'POST',
    body: input,
    headers: writeHeaders(),
  })
}

export async function updateStaff(id: string, input: Partial<StaffInput>): Promise<Staff> {
  return requestJson<Staff>(`/admin/staff/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: input,
    headers: writeHeaders(),
  })
}

/* ---------------- 审计日志 ---------------- */

/** 审计日志查询：日期区间为 `dateFrom`/`dateTo`，另可筛操作人与资源类型 */
export function fetchAuditLogs(params: AuditLogQuery = {}): Promise<Page<AuditLog>> {
  return requestJson<Page<AuditLog>>('/admin/audit-logs', { query: toQuery(params) })
}

export { idempotencyHeaders }
