import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { z } from 'zod'

import { requirePermission } from '../../http/auth.ts'
import { errors } from '../../http/errors.ts'
import { resolveHotelId, resolveWritableHotelId } from '../../http/scope.ts'
import { parseWith } from '../../http/validation.ts'
import { getDb, withTransaction } from '../../db/index.ts'
import { addDays, nightDates, nowIso, todayInHotelTimeZone } from '../../lib/date.ts'
import { countUsableRoomsAfterChange } from '../shared/availability.ts'
import type { UsableSupplyAdjustment } from '../shared/availability.ts'
import { toRoom } from '../shared/mappers.ts'
import type { RoomRow } from '../shared/mappers.ts'
import {
  hotelScopeShape,
  idParamsSchema,
  nonEmptyTextSchema,
  paginationSchema,
  toPagination,
} from '../shared/schemas.ts'

const createRoomSchema = z.strictObject({
  roomNumber: nonEmptyTextSchema,
  roomTypeId: z.string().trim().min(1, '请选择房型'),
  floor: nonEmptyTextSchema,
  enabled: z.boolean(),
  maintenance: z.boolean().optional(),
  ...hotelScopeShape,
})

const updateRoomSchema = createRoomSchema.partial()

const listQuerySchema = z.strictObject({
  ...hotelScopeShape,
  ...paginationSchema.shape,
})

/** 按 id 读取房间并校验门店归属；跨店与不存在同样返回 404。 */
function loadRoom(id: string, hotelId: string): RoomRow {
  const row = getDb().prepare('SELECT * FROM rooms WHERE id = ?').get(id) as RoomRow | undefined
  if (!row || row.hotel_id !== hotelId) {
    throw errors.notFound('未找到该房间')
  }
  return row
}

/** 房号在门店内唯一（见 005 迁移的 UNIQUE (hotel_id, room_number)）；跨店同号互不影响。 */
function roomNumberTaken(roomNumber: string, hotelId: string, exceptId?: string): boolean {
  const row = getDb()
    .prepare('SELECT id FROM rooms WHERE hotel_id = ? AND room_number = ? AND id <> ?')
    .get(hotelId, roomNumber, exceptId ?? '') as { id: string } | undefined
  return row !== undefined
}

/** 房型必须存在于同一门店，否则会把房间挂到别家门店的房型上。 */
function assertRoomTypeExists(roomTypeId: string, hotelId: string): void {
  const row = getDb()
    .prepare('SELECT id FROM room_types WHERE id = ? AND hotel_id = ?')
    .get(roomTypeId, hotelId) as { id: string } | undefined
  if (!row) {
    throw errors.validation('房型不存在', { roomTypeId: '请选择有效的房型' })
  }
}

function activeRoomReservationCount(roomId: string): number {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS count FROM reservations
        WHERE room_id = ? AND status IN ('reserved', 'checked_in')`,
    )
    .get(roomId) as { count: number }
  return row.count
}

/**
 * 该房型在本门店的所有活跃预订（`reserved` / `checked_in`）。
 * `room_id` 非空表示已经分房（占用了那间房的当晚），为空表示还没分房但已售出库存。
 * 停用/维修房间必须同时照顾这两类：已分房的占用 × 未分房的待安置。
 */
interface ActiveReservationRow {
  id: string
  room_id: string | null
  status: 'reserved' | 'checked_in'
  checkin_date: string
  checkout_date: string
}

function loadActiveReservations(roomTypeId: string, hotelId: string): ActiveReservationRow[] {
  return getDb()
    .prepare(
      `SELECT id, room_id, status, checkin_date, checkout_date FROM reservations
        WHERE room_type_id = ? AND hotel_id = ?
          AND status IN ('reserved', 'checked_in')
        ORDER BY checkin_date ASC, id ASC`,
    )
    .all(roomTypeId, hotelId) as unknown as ActiveReservationRow[]
}

/**
 * 这笔预订实际占用到的右端日（不含）。
 *
 * `reserved` 按计划离店日；`checked_in` 表示客人还没退房 —— 计划离店日已过（逾期未退）
 * 时房间仍被占着，入住校验（`checkIn` → `isRoomFree` → `hasOccupyingStay`）也是按
 * 「还有未退房的记录」直接拒绝同一间房的下一位客人。因此逾期在住要按**酒店今天**
 * 延长到 `max(离店日, 今天 + 1)`：否则「A 逾期在住 + 今天有待入住预订」时把 B 置维修
 * 会被放行，等给待入住预订办入住才发现无房。
 */
function occupancyEnd(reservation: ActiveReservationRow, today: string): string {
  if (reservation.status !== 'checked_in' || reservation.checkout_date > today) {
    return reservation.checkout_date
  }
  const extended = addDays(today, 1)
  return extended > reservation.checkout_date ? extended : reservation.checkout_date
}

/**
 * 变更后该房型的可用房量是否还够安置区间内的活跃预订（逐晚校验）。
 *
 * 只比较总数会漏掉两类问题，因此这里按房晚展开：
 * - 已分房的预订（含 `checked_in`）同样占用当晚的一间房，必须计入需求，
 *   否则「A 已入住、B 有待入住预订」时把 B 置维修会被放行，B 的客人反而无房；
 * - 两笔日期不重叠的预订不能当成同时占用，否则会误拒合法的停用操作。
 *
 * 供给 = **变更后**该房型的可用房量（`adjustment` 表达房间进出该房型，见
 * `countUsableRoomsAfterChange`）；需求 = 该晚重叠的活跃预订数；
 * 只要有一晚 `需求 > 供给` 就 409，并指出具体日期与房型。
 * 不逐一匹配具体房间（数量够即可），已绑定本房间的预订由调用方先拦截。
 *
 * 占用窗口与入住校验同口径：逾期未退房（`checked_in` 且离店日已过）按酒店今天延长
 * 到「今天 + 1」，见 `occupancyEnd`。区间右端也用同一口径取最大值，保证今天这一晚
 * 一定被评估到。
 */
function assertUsableRoomsRemainAfterChange(
  roomTypeId: string,
  hotelId: string,
  adjustment: UsableSupplyAdjustment,
): void {
  const reservations = loadActiveReservations(roomTypeId, hotelId)
  if (reservations.length === 0) {
    return
  }

  const today = todayInHotelTimeZone()
  // 受影响区间取所有活跃预订的 [min(入住日), max(实际占用结束日))
  let from = reservations[0]!.checkin_date
  let to = occupancyEnd(reservations[0]!, today)
  for (const reservation of reservations) {
    if (reservation.checkin_date < from) {
      from = reservation.checkin_date
    }
    const end = occupancyEnd(reservation, today)
    if (end > to) {
      to = end
    }
  }

  const supply = countUsableRoomsAfterChange(roomTypeId, hotelId, adjustment)
  const typeLabel = `${roomTypeName(roomTypeId, hotelId)}（${roomTypeId}）`
  for (const night of nightDates(from, to)) {
    let demand = 0
    for (const reservation of reservations) {
      if (reservation.checkin_date <= night && night < occupancyEnd(reservation, today)) {
        demand += 1
      }
    }
    if (demand > supply) {
      throw errors.invalidState(
        `${night} 当晚房型「${typeLabel}」可用房量不足（库存不足），停用或置维修会导致已售出的预订无法入住，请先处理该房型的预订`,
      )
    }
  }
}

/** 房型名仅用于错误文案：调用方已校验房型存在，缺失时退回 id 便于定位。 */
function roomTypeName(roomTypeId: string, hotelId: string): string {
  const row = getDb()
    .prepare('SELECT name FROM room_types WHERE id = ? AND hotel_id = ?')
    .get(roomTypeId, hotelId) as { name: string } | undefined
  return row?.name ?? roomTypeId
}

/** 房间管理：查看对全部员工开放，维护仅经理与运维管理员。 */
export const adminRoomsRouter: Router = Router()

adminRoomsRouter.get('/rooms', requirePermission('room:view'), (req, res) => {
  const query = parseWith(listQuerySchema, req.query)
  const { page, pageSize, offset } = toPagination(query)
  const hotelId = resolveHotelId(res, req)
  const db = getDb()
  const total = (
    db.prepare('SELECT COUNT(*) AS count FROM rooms WHERE hotel_id = ?').get(hotelId) as {
      count: number
    }
  ).count
  const rows = db
    .prepare(
      `SELECT * FROM rooms WHERE hotel_id = ?
        ORDER BY floor ASC, room_number ASC, id ASC
        LIMIT ? OFFSET ?`,
    )
    .all(hotelId, pageSize, offset) as unknown as RoomRow[]
  res.json({ items: rows.map(toRoom), total, page, pageSize })
})

adminRoomsRouter.post('/rooms', requirePermission('room:manage'), (req, res) => {
  const input = parseWith(createRoomSchema, req.body)
  const hotelId = resolveWritableHotelId(res, req)
  assertRoomTypeExists(input.roomTypeId, hotelId)
  if (roomNumberTaken(input.roomNumber, hotelId)) {
    throw errors.duplicateResource('房号已存在')
  }
  const id = randomUUID()
  const timestamp = nowIso()
  withTransaction((db) => {
    db.prepare(
      `INSERT INTO rooms (
         id, hotel_id, room_number, room_type_id, floor, enabled, maintenance,
         cleaning_status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'clean', ?, ?)`,
    ).run(
      id,
      hotelId,
      input.roomNumber,
      input.roomTypeId,
      input.floor,
      input.enabled ? 1 : 0,
      input.maintenance ? 1 : 0,
      timestamp,
      timestamp,
    )
  })
  res.status(201).json(toRoom(loadRoom(id, hotelId)))
})

adminRoomsRouter.patch('/rooms/:id', requirePermission('room:manage'), (req, res) => {
  const { id } = parseWith(idParamsSchema, req.params)
  const input = parseWith(updateRoomSchema, req.body)
  const hotelId = resolveWritableHotelId(res, req)
  const existing = loadRoom(id, hotelId)

  if (input.roomTypeId !== undefined) {
    assertRoomTypeExists(input.roomTypeId, hotelId)
    if (input.roomTypeId !== existing.room_type_id && activeRoomReservationCount(id) > 0) {
      throw errors.invalidState('该房间仍有未完成的预订或入住，不能更换房型')
    }
  }
  if (input.roomNumber !== undefined && input.roomNumber !== existing.room_number) {
    if (roomNumberTaken(input.roomNumber, hotelId, id)) {
      throw errors.duplicateResource('房号已存在')
    }
  }
  if (input.enabled === false && existing.enabled === 1 && activeRoomReservationCount(id) > 0) {
    throw errors.invalidState('该房间仍有未完成的预订或入住，不能停用')
  }
  if (
    input.maintenance === true &&
    existing.maintenance === 0 &&
    activeRoomReservationCount(id) > 0
  ) {
    throw errors.invalidState('该房间仍有未完成的预订或入住，不能置为维修')
  }

  // 变更后房间的房型与可售状态：停用、置维修、换房型都会改变某个房型的可用房量，
  // 必须按「变更后」的供给逐晚校验，避免已售出的库存变成住不进去的房间
  // （已绑定该房间的活跃预订由上面的检查拦截）。
  const nextRoomTypeId = input.roomTypeId ?? existing.room_type_id
  const nextEnabled = input.enabled ?? (existing.enabled === 1)
  const nextMaintenance = input.maintenance ?? (existing.maintenance === 1)
  const roomTypeChanged = nextRoomTypeId !== existing.room_type_id
  // 变更后这间房是否仍能入住：决定它是否给新房型贡献 1 间供给。
  const nextUsable = nextEnabled && !nextMaintenance

  if (roomTypeChanged) {
    // 换房型：旧房型少了这间房（无论它原本是否可用），新房型多了它（可用时才计入），
    // 两边各校验一次 —— 只校验新房型会漏掉旧房型「少一间房却还顶着已售预订」。
    assertUsableRoomsRemainAfterChange(existing.room_type_id, hotelId, { excludeRoomId: id })
    assertUsableRoomsRemainAfterChange(nextRoomTypeId, hotelId, {
      includeRoomId: id,
      includeAsUsable: nextUsable,
    })
  } else if (!nextUsable) {
    assertUsableRoomsRemainAfterChange(existing.room_type_id, hotelId, { excludeRoomId: id })
  }

  const assignments: string[] = []
  const params: Array<string | number> = []
  const push = (column: string, value: string | number): void => {
    assignments.push(`${column} = ?`)
    params.push(value)
  }

  if (input.roomNumber !== undefined) push('room_number', input.roomNumber)
  if (input.roomTypeId !== undefined) push('room_type_id', input.roomTypeId)
  if (input.floor !== undefined) push('floor', input.floor)
  if (input.enabled !== undefined) push('enabled', input.enabled ? 1 : 0)
  if (input.maintenance !== undefined) push('maintenance', input.maintenance ? 1 : 0)

  if (assignments.length > 0) {
    push('updated_at', nowIso())
    getDb()
      .prepare(`UPDATE rooms SET ${assignments.join(', ')} WHERE id = ?`)
      .run(...params, id)
  }
  res.json(toRoom(loadRoom(id, hotelId)))
})

adminRoomsRouter.post('/rooms/:id/mark-clean', requirePermission('room:clean'), (req, res) => {
  const { id } = parseWith(idParamsSchema, req.params)
  const hotelId = resolveWritableHotelId(res, req)
  const existing = loadRoom(id, hotelId)
  if (existing.cleaning_status !== 'clean') {
    getDb()
      .prepare(`UPDATE rooms SET cleaning_status = 'clean', updated_at = ? WHERE id = ?`)
      .run(nowIso(), id)
  }
  res.json(toRoom(loadRoom(id, hotelId)))
})
