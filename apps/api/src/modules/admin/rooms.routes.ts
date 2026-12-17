/**
 * 房间管理（物理房间：房号、楼层、所属房型、启停 / 维修、清洁状态）。
 *
 * 房型是「产品」，房间是「库存单位」：房型的可用房量 = 该房型下
 * `enabled = 1 且 maintenance = 0` 的房间数，因此本模块的每次写操作都可能改变某个房型的供给。
 *
 * 由此产生本文件最重要的业务约束：**任何会减少房型供给的变更**（停用、置维修、把房间
 * 换成别的房型）都必须按「变更后」的供给逐晚校验，确认已售出的预订仍有房可住，
 * 否则客到店时会发现「订到了房型，但没有可住的房间」。
 *
 * 端点：GET /rooms、POST /rooms、PATCH /rooms/:id、POST /rooms/:id/mark-clean。
 */
// randomUUID：新建房间时生成主键。
import { randomUUID } from 'node:crypto'
// Router：本模块的子路由实例。
import { Router } from 'express'
// z：请求体 / 查询参数校验。
import { z } from 'zod'

// requirePermission：读用 room:view，维护用 room:manage，清洁用 room:clean。
import { requirePermission } from '../../http/auth.ts'
// errors：构造 404 / 409 / 400 业务错误。
import { errors } from '../../http/errors.ts'
// resolveHotelId：只读作用域；resolveWritableHotelId：写作用域（停用门店 404）。
import { resolveHotelId, resolveWritableHotelId } from '../../http/scope.ts'
// parseWith：schema 校验，失败抛 400。
import { parseWith } from '../../http/validation.ts'
// getDb：只读 / 直写；withTransaction：新建房间时的原子写入。
import { getDb, withTransaction } from '../../db/index.ts'
// nightDates：展开房晚区间（逐晚校验库存用）；nowIso：时间戳。
import { nightDates, nowIso } from '../../lib/date.ts'
// countUsableRoomsAfterChange：变更后的房型可用房量；hotelToday：门店今天；occupancyWindow：实际占用窗口。
import { countUsableRoomsAfterChange, hotelToday, occupancyWindow } from '../shared/availability.ts'
// UsableSupplyAdjustment：描述「某间房进出某房型」的调整参数类型（仅类型导入）。
import type { UsableSupplyAdjustment } from '../shared/availability.ts'
// toRoom：表行 → 对外 DTO。
import { toRoom } from '../shared/mappers.ts'
// RoomRow：房间表行类型（仅类型导入）。
import type { RoomRow } from '../shared/mappers.ts'
import {
  // hotelScopeShape：hotelId 参数（仅 ops_admin 生效）。
  hotelScopeShape,
  // idParamsSchema：:id 路径参数校验。
  idParamsSchema,
  // nonEmptyTextSchema：非空文本（房号 / 楼层）。
  nonEmptyTextSchema,
  // paginationSchema：page / pageSize 定义。
  paginationSchema,
  // toPagination：分页参数 → page / pageSize / offset。
  toPagination,
} from '../shared/schemas.ts'

/**
 * 新建房间的字段定义。
 * `maintenance` 可选（缺省为 false）；清洁状态不在这里设置 —— 新房间默认 clean。
 */
const createRoomSchema = z.strictObject({
  // 房号：门店内唯一（如 1201、A-305）。
  roomNumber: nonEmptyTextSchema,
  // 所属房型：必须存在于同一门店，决定这间房贡献给哪个房型的库存。
  roomTypeId: z.string().trim().min(1, '请选择房型'),
  // 楼层：用于房态看板排序与按楼层筛选。
  floor: nonEmptyTextSchema,
  // 是否启用：停用的房间不计入房型可用房量。
  enabled: z.boolean(),
  // 是否维修中：可省略，缺省为 false；维修中的房间同样不计入可用房量。
  maintenance: z.boolean().optional(),
  // 门店范围参数。
  ...hotelScopeShape,
})

// 编辑用 schema：全部字段可选（PATCH 语义）。
const updateRoomSchema = createRoomSchema.partial()

// 列表查询：只支持门店范围与分页。
const listQuerySchema = z.strictObject({
  // 门店范围参数。
  ...hotelScopeShape,
  // 分页参数。
  ...paginationSchema.shape,
})

/** 按 id 读取房间并校验门店归属；跨店与不存在同样返回 404。 */
// 单点收口：所有按 id 操作房间的地方都走这里，避免漏掉门店隔离。
function loadRoom(id: string, hotelId: string): RoomRow {
  // 按主键查整行。
  const row = getDb().prepare('SELECT * FROM rooms WHERE id = ?').get(id) as RoomRow | undefined
  // 不存在或属于别家门店：统一 404。
  if (!row || row.hotel_id !== hotelId) {
    // 不存在或跨店：统一 404
    throw errors.notFound('未找到该房间')
  }
  // 返回属于当前门店的房间行。
  return row
}

/** 房号在门店内唯一（见 005 迁移的 UNIQUE (hotel_id, room_number)）；跨店同号互不影响。 */
// exceptId 用于编辑场景排除自身。
function roomNumberTaken(roomNumber: string, hotelId: string, exceptId?: string): boolean {
  // id <> ? 配合 exceptId ?? ''，不传时不会排除任何行。
  const row = getDb()
    // 查询本店同号房间
    .prepare('SELECT id FROM rooms WHERE hotel_id = ? AND room_number = ? AND id <> ?')
    // 查询结果可能为空（房号未被占用）
    .get(hotelId, roomNumber, exceptId ?? '') as { id: string } | undefined
  // 查到行说明房号已被占用。
  return row !== undefined
}

/** 房型必须存在于同一门店，否则会把房间挂到别家门店的房型上。 */
// 房型是房间的归属维度，跨店挂靠会破坏库存统计与报表口径。
function assertRoomTypeExists(roomTypeId: string, hotelId: string): void {
  // 带 hotel_id 条件查询，天然实现门店隔离。
  const row = getDb()
    // 按 (id, 门店) 查询房型
    .prepare('SELECT id FROM room_types WHERE id = ? AND hotel_id = ?')
    // 查询结果可能为空（房型不存在或跨店）
    .get(roomTypeId, hotelId) as { id: string } | undefined
  // 不存在则 400：属于录入错误，提示重新选择房型。
  if (!row) {
    // 房型不存在：400，提示重新选择
    throw errors.validation('房型不存在', { roomTypeId: '请选择有效的房型' })
  }
}

/**
 * 该房间上未完成的预订数（reserved + checked_in）。
 * 只要这间房还被某笔在途订单占用，就不允许停用 / 置维修 / 换房型。
 */
function activeRoomReservationCount(roomId: string): number {
  // 只统计在途状态。
  const row = getDb()
    // 统计该房间上的在途预订
    .prepare(
      `SELECT COUNT(*) AS count FROM reservations
        WHERE room_id = ? AND status IN ('reserved', 'checked_in')`,
    )
    // 取 count 作为结果
    .get(roomId) as { count: number }
  // 返回计数（> 0 即受保护）。
  return row.count
}

/**
 * 该房型在本门店的所有活跃预订（`reserved` / `checked_in`）。
 * `room_id` 非空表示已经分房（占用了那间房的当晚），为空表示还没分房但已售出库存。
 * 停用/维修房间必须同时照顾这两类：已分房的占用 × 未分房的待安置。
 */
interface ActiveReservationRow {
  // 预订 id（用于稳定排序与排除自身）。
  id: string
  // 已分配的房间 id；NULL 表示尚未分房。
  room_id: string | null
  // 状态：只会是这两种（SQL 已过滤）。
  status: 'reserved' | 'checked_in'
  // 计划入住日（占用窗口起点候选）。
  checkin_date: string
  // 计划离店日（占用窗口终点候选）。
  checkout_date: string
  /** 实际入住日期（门店时区）；`checked_in` 的占用起点以它为准。 */
  checked_in_date: string | null
}

/**
 * 读取某房型的全部活跃预订。
 * 按计划入住日升序：便于后续求「最早起点」，也让报错日期更容易理解。
 */
function loadActiveReservations(roomTypeId: string, hotelId: string): ActiveReservationRow[] {
  // 查询该房型的活跃预订（需求侧）
  return getDb()
    // 只取校验所需列
    .prepare(
      // 同时限定房型与门店，避免把别家门店的同房型 id 预订算进来。
      `SELECT id, room_id, status, checkin_date, checkout_date, checked_in_date
         FROM reservations
        WHERE room_type_id = ? AND hotel_id = ?
          AND status IN ('reserved', 'checked_in')
        ORDER BY checkin_date ASC, id ASC`,
    )
    // 参数：房型与门店
    .all(roomTypeId, hotelId) as unknown as ActiveReservationRow[]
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
 * 占用窗口与入住校验同口径：共享的 `occupancyWindow` 把提前入住（`checked_in` 但计划入住日
 * 还在未来）的占用起点固定在实际入住日 `checked_in_date`，把逾期未退房（`checked_in` 且
 * 计划离店日已到/已过）的占用延到「门店今天 + 1」，区间两端也用同一口径取极值，
 * 保证提前入住新占的房晚和今天这一晚都会被评估到。「今天」取门店时区的 `hotelToday(hotelId)`，
 * 不能用部署时区：跨时区门店会漏拦。
 */
function assertUsableRoomsRemainAfterChange(
  // 目标房型（变更前或变更后所属的房型）。
  roomTypeId: string,
  // 门店作用域。
  hotelId: string,
  // 供给调整：excludeRoomId（某房离开该房型）/ includeRoomId + includeAsUsable（某房进入且是否可用）。
  adjustment: UsableSupplyAdjustment,
): void {
  // 取该房型全部活跃预订（这些是需要被安置的「需求」）。
  const reservations = loadActiveReservations(roomTypeId, hotelId)
  // 没有活跃预订时，供给怎么变都不会导致客人无房，直接放行（省掉展开计算）。
  if (reservations.length === 0) {
    // 直接放行，省掉展开计算
    return
  }

  // 门店时区的今天：用于把「逾期未退」与「提前入住」纳入占用窗口。
  const today = hotelToday(hotelId)
  // 受影响区间取所有活跃预订的 [min(实际占用起点), max(实际占用结束日))
  // 起点用窗口而不是计划入住日：提前入住的在住记录从实际入住日就开始占用，
  // 只按计划入住日取前缀会漏评估提前入住新占的那几晚。
  // 先用第一笔预订初始化区间，可以避免引入 ±Infinity 这类哨兵值。
  let from = occupancyWindow(reservations[0]!, today).start
  // 初始化区间终点（第一笔预订的窗口结束日）
  let to = occupancyWindow(reservations[0]!, today).endExclusive
  // 遍历全部预订，把区间扩到能覆盖所有占用窗口。
  for (const reservation of reservations) {
    // 计算该笔预订的实际占用窗口（起点考虑提前入住，终点考虑逾期未退）。
    const window = occupancyWindow(reservation, today)
    // 起点取更早的一个。
    if (window.start < from) {
      // 起点取更早的一个
      from = window.start
    }
    // 终点取更晚的一个（半开区间，直接比较即可）。
    if (window.endExclusive > to) {
      // 终点取更晚的一个（半开区间可直接比较）
      to = window.endExclusive
    }
  }

  // 供给：按「变更后」的状态计算该房型的可用房量（而不是当前的可用房量）。
  const supply = countUsableRoomsAfterChange(roomTypeId, hotelId, adjustment)
  // 房型标签：名称 + id，用于错误文案（名称便于人读，id 便于技术定位）。
  const typeLabel = `${roomTypeName(roomTypeId, hotelId)}（${roomTypeId}）`
  // 逐晚校验：任一晚需求超过供给就拒绝整个变更（不做部分放行）。
  for (const night of nightDates(from, to)) {
    // 当晚需求：覆盖这一晚的活跃预订数（每笔占 1 间）。
    let demand = 0
    // 累加覆盖该晚的预订（半开区间判断：start <= night < endExclusive）。
    for (const reservation of reservations) {
      // 复用同一口径的占用窗口。
      const window = occupancyWindow(reservation, today)
      // 命中该晚则需求 +1。
      if (window.start <= night && night < window.endExclusive) {
        // 命中该晚：需求 +1
        demand += 1
      }
    }
    // 需求超过供给：409，并明确指出是哪一晚、哪个房型，便于前台立刻处理。
    if (demand > supply) {
      // 需求超过供给：409，拒绝整个变更
      throw errors.invalidState(
        // 文案指出具体日期与房型，便于前台立刻处理
        `${night} 当晚房型「${typeLabel}」可用房量不足（库存不足），停用或置维修会导致已售出的预订无法入住，请先处理该房型的预订`,
      )
    }
  }
}

/** 房型名仅用于错误文案：调用方已校验房型存在，缺失时退回 id 便于定位。 */
function roomTypeName(roomTypeId: string, hotelId: string): string {
  // 按 (id, hotel_id) 查询名称，天然带门店隔离。
  const row = getDb()
    // 按 (id, 门店) 查询房型名
    .prepare('SELECT name FROM room_types WHERE id = ? AND hotel_id = ?')
    // 查不到时返回 undefined，由调用方兜底
    .get(roomTypeId, hotelId) as { name: string } | undefined
  // 查不到时退回 id，保证错误文案仍能定位。
  return row?.name ?? roomTypeId
}

/** 房间管理：查看对全部员工开放，维护仅经理与运维管理员。 */
// 子路由实例：由 admin 聚合路由挂载。
export const adminRoomsRouter: Router = Router()

// GET /rooms：分页列表。权限码 room:view。
adminRoomsRouter.get('/rooms', requirePermission('room:view'), (req, res) => {
  // 校验门店范围与分页参数。
  const query = parseWith(listQuerySchema, req.query)
  // 分页换算。
  const { page, pageSize, offset } = toPagination(query)
  // 门店作用域：读操作不校验门店启用（可查停用门店的历史房间）。
  const hotelId = resolveHotelId(res, req)
  // 复用同一连接执行两次查询。
  const db = getDb()
  // 总数用于分页器。
  const total = (
    // 统计本店房间总数
    db.prepare('SELECT COUNT(*) AS count FROM rooms WHERE hotel_id = ?').get(hotelId) as {
      // 房间数量。
      count: number
    }
  ).count
  // 当前页数据：按楼层 → 房号排序，符合前台按楼层巡视的习惯。
  const rows = db
    // 当前页查询：按楼层 → 房号排序
    .prepare(
      `SELECT * FROM rooms WHERE hotel_id = ?
        ORDER BY floor ASC, room_number ASC, id ASC
        LIMIT ? OFFSET ?`,
    )
    // 参数：门店、pageSize、offset
    .all(hotelId, pageSize, offset) as unknown as RoomRow[]
  // 返回统一列表结构。
  res.json({ items: rows.map(toRoom), total, page, pageSize })
})

// POST /rooms：新建房间。权限码 room:manage（经理及以上）。
adminRoomsRouter.post('/rooms', requirePermission('room:manage'), (req, res) => {
  // 校验请求体。
  const input = parseWith(createRoomSchema, req.body)
  // 写作用域（停用门店 404）。
  const hotelId = resolveWritableHotelId(res, req)
  // 房型必须存在于本店，否则房间会挂到别家门店的房型上。
  assertRoomTypeExists(input.roomTypeId, hotelId)
  // 房号门店内唯一。
  if (roomNumberTaken(input.roomNumber, hotelId)) {
    // 房号已被占用：409
    throw errors.duplicateResource('房号已存在')
  }
  // 主键由服务端生成。
  const id = randomUUID()
  // 创建与更新时间同一时刻。
  const timestamp = nowIso()
  // 事务包裹单条插入：为将来可能的多表写入（如库存流水）预留原子边界。
  withTransaction((db) => {
    // 插入房间：新建房间默认 clean（可直接入住），enabled / maintenance 由入参决定。
    db.prepare(
      `INSERT INTO rooms (
         id, hotel_id, room_number, room_type_id, floor, enabled, maintenance,
         cleaning_status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'clean', ?, ?)`,
    ).run(
      // 主键与门店。
      id,
      // 门店归属
      hotelId,
      // 房号、房型、楼层。
      input.roomNumber,
      // 房型（已校验存在且同店）
      input.roomTypeId,
      // 楼层
      input.floor,
      // 布尔转 0/1（maintenance 缺省为 false）。
      input.enabled ? 1 : 0,
      // 维修状态（缺省 false → 0）
      input.maintenance ? 1 : 0,
      // 创建 / 更新时间。
      timestamp,
      // 创建时间（与 updated_at 相同）
      timestamp,
    )
  })
  // 回读并返回 201 + DTO。
  res.status(201).json(toRoom(loadRoom(id, hotelId)))
})

// PATCH /rooms/:id：编辑房间。权限码 room:manage。
adminRoomsRouter.patch('/rooms/:id', requirePermission('room:manage'), (req, res) => {
  // 校验路径参数。
  const { id } = parseWith(idParamsSchema, req.params)
  // 校验请求体（部分字段）。
  const input = parseWith(updateRoomSchema, req.body)
  // 写作用域（停用门店 404）。
  const hotelId = resolveWritableHotelId(res, req)
  // 读既有行（同时完成门店归属校验）。
  const existing = loadRoom(id, hotelId)

  // 换房型：先确认目标房型存在，再确认这间房上没有在途预订（换房型会让原预订「住错房型」）。
  if (input.roomTypeId !== undefined) {
    // 目标房型必须存在且同店
    assertRoomTypeExists(input.roomTypeId, hotelId)
    // 换房型时，房间里不能还有在途预订
    if (input.roomTypeId !== existing.room_type_id && activeRoomReservationCount(id) > 0) {
      // 409：先处理预订再换房型
      throw errors.invalidState('该房间仍有未完成的预订或入住，不能更换房型')
    }
  }
  // 改房号：只有真的改了才查重（exceptId 排除自身）。
  if (input.roomNumber !== undefined && input.roomNumber !== existing.room_number) {
    // 房号被本店其它房间占用
    if (roomNumberTaken(input.roomNumber, hotelId, id)) {
      // 409：提示换一个房号
      throw errors.duplicateResource('房号已存在')
    }
  }
  // 停用护栏：房间上还有在途预订时不能停用（客人可能今晚就住这间）。
  if (input.enabled === false && existing.enabled === 1 && activeRoomReservationCount(id) > 0) {
    // 409：停用前先结清在途预订
    throw errors.invalidState('该房间仍有未完成的预订或入住，不能停用')
  }
  // 置维修护栏：同理，房间上还有在途预订时不能置维修。
  if (
    // 仅当从「非维修」变为「维修」时才需要检查
    input.maintenance === true &&
    // 当前不在维修中
    existing.maintenance === 0 &&
    // 且房间里仍有在途预订
    activeRoomReservationCount(id) > 0
  ) {
    // 409：置维修前先结清
    throw errors.invalidState('该房间仍有未完成的预订或入住，不能置为维修')
  }

  // 变更后房间的房型与可售状态：停用、置维修、换房型都会改变某个房型的可用房量，
  // 必须按「变更后」的供给逐晚校验，避免已售出的库存变成住不进去的房间
  // （已绑定该房间的活跃预订由上面的检查拦截）。
  // 三个「变更后」快照：房型、启用、维修（?? 表示未传则沿用现值）。
  const nextRoomTypeId = input.roomTypeId ?? existing.room_type_id
  // 变更后的启用状态（未传则沿用现值）
  const nextEnabled = input.enabled ?? (existing.enabled === 1)
  // 变更后的维修状态（未传则沿用现值）
  const nextMaintenance = input.maintenance ?? (existing.maintenance === 1)
  // 是否换了房型：决定要校验一个还是两个房型的供给。
  const roomTypeChanged = nextRoomTypeId !== existing.room_type_id
  // 变更后这间房是否仍能入住：决定它是否给新房型贡献 1 间供给。
  const nextUsable = nextEnabled && !nextMaintenance

  // 按变更类型选择校验范围。
  if (roomTypeChanged) {
    // 换房型：旧房型少了这间房（无论它原本是否可用），新房型多了它（可用时才计入），
    // 两边各校验一次 —— 只校验新房型会漏掉旧房型「少一间房却还顶着已售预订」。
    assertUsableRoomsRemainAfterChange(existing.room_type_id, hotelId, { excludeRoomId: id })
    // 新房型：把这间房计入，可用时才贡献供给
    assertUsableRoomsRemainAfterChange(nextRoomTypeId, hotelId, {
      // 新房型把这间房计入，但只有变更后仍可用时才算作供给。
      includeRoomId: id,
      // 只有变更后仍可入住才计入供给
      includeAsUsable: nextUsable,
    })
  // 房型不变但变为不可用：该房型供给减少 1 间
  } else if (!nextUsable) {
    // 房型不变但变不可用（停用 / 置维修）：该房型的供给减少 1 间，需要重新校验。
    assertUsableRoomsRemainAfterChange(existing.room_type_id, hotelId, { excludeRoomId: id })
  }

  // 动态 SET 片段：只拼请求里出现的字段。
  const assignments: string[] = []
  // 与占位符一一对应的参数数组。
  const params: Array<string | number> = []
  // 小工具：追加 `列 = ?` 与参数。
  const push = (column: string, value: string | number): void => {
    // 列名为代码常量，值走占位符绑定。
    assignments.push(`${column} = ?`)
    // 值一律走占位符绑定
    params.push(value)
  }

  // 逐字段判断是否更新。
  if (input.roomNumber !== undefined) push('room_number', input.roomNumber)
  // 房型：未传则不改
  if (input.roomTypeId !== undefined) push('room_type_id', input.roomTypeId)
  // 楼层：未传则不改
  if (input.floor !== undefined) push('floor', input.floor)
  // 布尔转 0/1。
  if (input.enabled !== undefined) push('enabled', input.enabled ? 1 : 0)
  // 维修状态：未传则不改
  if (input.maintenance !== undefined) push('maintenance', input.maintenance ? 1 : 0)

  // 有实际变更才执行 UPDATE。
  if (assignments.length > 0) {
    // 刷新 updated_at。
    push('updated_at', nowIso())
    // 按主键定位单条房间。
    getDb()
      // 按主键更新单条房间记录
      .prepare(`UPDATE rooms SET ${assignments.join(', ')} WHERE id = ?`)
      // 参数：SET 值 → id
      .run(...params, id)
  }
  // 回读并返回最新 DTO。
  res.json(toRoom(loadRoom(id, hotelId)))
})

// POST /rooms/:id/mark-clean：标记房间已清洁。权限码 room:clean（保洁 / 前台均可授予）。
adminRoomsRouter.post('/rooms/:id/mark-clean', requirePermission('room:clean'), (req, res) => {
  // 校验路径参数。
  const { id } = parseWith(idParamsSchema, req.params)
  // 写作用域（停用门店 404）：停用门店不需要再维护清洁状态。
  const hotelId = resolveWritableHotelId(res, req)
  // 读既有行（同时完成门店归属校验；房间不存在则 404）。
  const existing = loadRoom(id, hotelId)
  // 只有确实需要打扫的房间才写库：已是 clean 时不产生无意义的写操作与 updated_at 抖动。
  if (existing.cleaning_status !== 'clean') {
    // 置为 clean，房间立刻可被办理入住（checkIn 会校验 clean 状态）。
    getDb()
      // 置为 clean，房间立刻可被办理入住
      .prepare(`UPDATE rooms SET cleaning_status = 'clean', updated_at = ? WHERE id = ?`)
      // 参数：更新时间与房间 id
      .run(nowIso(), id)
  }
  // 返回最新房间状态（幂等：重复标记不会报错）。
  res.json(toRoom(loadRoom(id, hotelId)))
})
