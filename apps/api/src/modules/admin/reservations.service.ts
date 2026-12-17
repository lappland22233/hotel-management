/**
 * 预订领域服务（业务规则的真正落点）。
 *
 * 本文件承载酒店最核心的流程与不变量：
 * - 下单：校验容量与房型库存（按房晚逐晚比较「需求 vs 供给」）；
 * - 改单：先与既有行合并，再重新做同样的校验（改日期 / 改房型都可能超卖）；
 * - 取消：只有「待入住」可取消，取消即释放库存；
 * - 入住：校验房间房型、启用 / 维修 / 清洁状态、是否仍有客人在住，并按**实际占用窗口**
 *   重新校验库存（提前入住会新增「今天」这一晚的占用），随后写入实际入住日；
 * - 退房：把房间置为「待清洁」，让房态看板立刻反映需要打扫。
 *
 * 事务：所有写操作都在 withTransaction 内完成，校验与写入原子化，
 * 因此并发请求不会同时占到同一份库存或同一间房。
 *
 * 异常约定：参数与状态问题抛 400（VALIDATION）或 409（INVALID_STATE / ROOM_UNAVAILABLE /
 * INVENTORY_CONFLICT），跨店资源统一按 404 处理，避免泄露其它门店的数据是否存在。
 */
// randomUUID：预订主键由服务端生成。
import { randomUUID } from 'node:crypto'

// getDb：只读查询；withTransaction：写操作的原子边界（嵌套调用复用外层事务）。
import { getDb, withTransaction } from '../../db/index.ts'
// nowIso：统一时间戳；isValidDateRange：判断离店日是否严格晚于入住日。
import { nowIso, isValidDateRange } from '../../lib/date.ts'
// errors：统一的业务错误构造器。
import { errors } from '../../http/errors.ts'
import {
  // checkInOccupancyWindow：入住时的实际占用窗口（考虑提前入住与逾期未退）。
  checkInOccupancyWindow,
  // findRoomTypeShortageNight：逐晚找出房型库存不足的那一晚（用于精确报错）。
  findRoomTypeShortageNight,
  // hasOccupyingStay：该房间是否仍有未退房的客人（与日期无关的物理占用）。
  hasOccupyingStay,
  // hotelToday：门店时区的「今天」（不能用部署机时区）。
  hotelToday,
  // isRoomFree：指定房间在给定半开区间内是否空闲。
  isRoomFree,
  // isRoomTypeAvailable：房型在给定区间内是否还有可用房量。
  isRoomTypeAvailable,
} from '../shared/availability.ts'
// 行 → DTO 的映射：详情用 toReservation，列表用 toReservationSummary（字段更少）。
import { toReservation, toReservationSummary } from '../shared/mappers.ts'
// 相关类型：Reservation 对外 DTO、ReservationRow 表行、ReservationSummary 列表项。
import type { Reservation, ReservationRow, ReservationSummary } from '../shared/mappers.ts'

/**
 * 下单 / 改单的可写字段（不含门店、状态、房间等由服务端决定的字段）。
 * 刻意不包含价格：房价始终取房型当前值，避免客户端篡改金额。
 */
export interface ReservationInputValue {
  // 房型 id：决定房价与容量。
  roomTypeId: string
  // 计划入住日（含）。
  checkinDate: string
  // 计划离店日（不含）。
  checkoutDate: string
  // 入住人数：不得超过房型容量。
  guestCount: number
  // 联系人姓名。
  contactName: string
  // 联系电话。
  contactPhone: string
}

// 改单入参：所有字段可选，未提供的字段沿用数据库中的现值。
export type ReservationPatch = Partial<ReservationInputValue>

/**
 * 列表筛选条件。
 * status 用表行类型里的联合类型，保证与数据库状态值一致；
 * 日期筛选针对**计划入住日**，对应前台「查某天到店」的场景。
 */
export interface ReservationFilters {
  // 状态筛选：缺省为全部。
  status?: ReservationRow['status']
  // 入住日下限（含）。
  checkinDateFrom?: string
  // 入住日上限（含）。
  checkinDateTo?: string
}

/**
 * 入住要用的房间快照（只取校验所需的列）。
 * cleaning_status 参与「未清洁不能入住」的判断；hotel_id 用于跨店校验。
 */
interface RoomStayRow {
  // 房间 id。
  id: string
  // 房间所属房型：必须与预订房型一致。
  room_type_id: string
  // 是否启用（0/1）：停用的房间不能办理入住。
  enabled: number
  // 是否维修中（0/1）：维修中的房间不能办理入住。
  maintenance: number
  // 清洁状态：只有 clean 才能安排客人。
  cleaning_status: 'clean' | 'needs_cleaning'
  // 房号：仅用于错误文案与日志可读性。
  room_number: string
  // 房间所属门店：必须与请求门店一致。
  hotel_id: string
}

/**
 * 按 id 读取预订，并校验门店归属。
 * 跨店访问与不存在同样返回 404，避免泄露其它门店的资源是否存在。
 */
// 所有读写入口都先过这道校验，是门店隔离的「单点收口」。
export function loadReservationRow(id: string, hotelId: string): ReservationRow {
  // 按主键查询整行（列表 / 详情映射需要全部列）。
  const row = getDb().prepare('SELECT * FROM reservations WHERE id = ?').get(id) as
    | ReservationRow
    | undefined
  // 不存在 **或** 属于别家门店：统一 404，两个分支返回同样的错误文案。
  if (!row || row.hotel_id !== hotelId) {
    // 不存在或跨店：统一 404，不暴露资源是否存在
    throw errors.notFound('未找到该预订')
  }
  // 返回属于当前门店的预订行。
  return row
}

/**
 * 校验房型存在、启用且容量足够。
 * 三条规则分别对应三种前台常见错误：选错房型、选了已下架的房型、人数填多了。
 */
// 在同一次查询里取 capacity 与 enabled，避免两次往返。
function assertRoomTypeCapacity(roomTypeId: string, hotelId: string, guestCount: number): void {
  // 带上 hotel_id 条件：防止把别家门店的房型 id 拿来下单。
  const row = getDb()
    // 只取校验需要的两列
    .prepare('SELECT capacity, enabled FROM room_types WHERE id = ? AND hotel_id = ?')
    // 查询结果可能为空（房型不存在或不属于本店）
    .get(roomTypeId, hotelId) as { capacity: number; enabled: number } | undefined
  // 房型不存在（或不属于本店）：400 并提示重新选择，不暴露跨店信息。
  if (!row) {
    // 房型不存在：400，提示重新选择
    throw errors.validation('房型不存在', { roomTypeId: '请选择有效的房型' })
  }
  // 房型已停用：不能再接受新预订（历史预订仍可正常入住 / 退房）。
  if (row.enabled !== 1) {
    // 房型已停用：不再接受新预订（历史预订仍可处理）
    throw errors.validation('房型已停用', { roomTypeId: '请选择已启用的房型' })
  }
  // 人数超过房型容量：属于录入错误，提示该房型的上限。
  if (guestCount > row.capacity) {
    // 人数超过房型容量：属于录入错误
    throw errors.validation('入住人数超过房型上限', {
      // 错误文案带上该房型的具体上限
      guestCount: `该房型最多入住 ${row.capacity} 人`,
    })
  }
}

/**
 * 校验日期区间：离店日必须严格晚于入住日（至少住一晚）。
 * 日历合法性由 schema 保证，这里只做跨字段关系校验。
 */
function assertDateRange(checkinDate: string, checkoutDate: string): void {
  // 同一天或倒序都属于非法区间：酒店没有「0 晚」的预订。
  if (!isValidDateRange(checkinDate, checkoutDate)) {
    // 区间非法：酒店没有「0 晚」的预订
    throw errors.validation('离店日必须晚于入住日', { checkoutDate: '离店日必须晚于入住日' })
  }
}

/**
 * 创建预订。
 *
 * 流程：日期校验（无需事务）→ 事务内校验容量与房型库存 → 插入 → 回读返回。
 * 房价不写入预订表：首版统一取房型当前房价，报表也按当前房价计算（见 reports.service）。
 *
 * 副作用：新增一条 reservations 行（room_id 为 NULL，表示尚未分配具体房间）。
 * 异常：日期非法 / 房型不可用 / 人数超限 → 400；库存不足 → 409 INVENTORY_CONFLICT。
 */
export function createReservation(input: ReservationInputValue, hotelId: string): Reservation {
  // 先做纯参数校验：不合法就没必要开事务。
  assertDateRange(input.checkinDate, input.checkoutDate)

  // 事务包裹「校验 + 写入」：避免校验通过后、写入前被并发请求抢走库存。
  return withTransaction((db) => {
    // 房型存在性、启用状态与容量校验。
    assertRoomTypeCapacity(input.roomTypeId, hotelId, input.guestCount)
    // 房型维度逐晚校验库存（需求 = 已有活跃预订，供给 = 可入住房间数）。
    if (
      // 库存不足：409，提示换日期或换房型
      !isRoomTypeAvailable(input.roomTypeId, hotelId, input.checkinDate, input.checkoutDate)
    ) {
      // 库存不足：409，提示换日期或换房型。
      throw errors.inventoryConflict()
    }
    // 生成预订主键。
    const id = randomUUID()
    // 创建与更新时间取同一时刻。
    const timestamp = nowIso()
    // 插入预订：状态固定为 reserved，房间与入住 / 退房字段全部留空。
    db.prepare(
      `INSERT INTO reservations (
         id, hotel_id, room_type_id, room_id, checkin_date, checkout_date, guest_count,
         contact_name, contact_phone, status, checked_in_at, checked_in_by,
         checked_out_at, checked_out_by, created_at, updated_at
       ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, 'reserved', NULL, NULL, NULL, NULL, ?, ?)`,
    ).run(
      // 主键与门店归属。
      id,
      // 门店归属
      hotelId,
      // 房型（库存已校验）。
      input.roomTypeId,
      // 计划入住 / 离店日。
      input.checkinDate,
      // 计划离店日
      input.checkoutDate,
      // 人数与联系人信息。
      input.guestCount,
      // 联系人姓名
      input.contactName,
      // 联系电话
      input.contactPhone,
      // 创建 / 更新时间。
      timestamp,
      // 创建时间（与 updated_at 相同）
      timestamp,
    )
    // 回读并映射成 DTO：保证响应反映落库后的真实值（含数据库默认值与状态）。
    return toReservation(loadReservationRow(id, hotelId))
  })
}

/**
 * 修改预订（仅待入住的预订可改）。
 *
 * 合并策略：请求里出现的字段覆盖原值，其余沿用数据库中的现值 ——
 * 这样「只改日期」的请求不会因为缺 contactPhone 而被判非法。
 * 合并后重新做与下单同样的校验：改日期或改房型都可能造成超卖。
 *
 * 副作用：更新 reservations 行（room_type_id / 日期 / 人数 / 联系人 / updated_at）。
 * 异常：状态不是 reserved → 409；容量或库存不足 → 400 / 409。
 */
export function updateReservation(
  // 目标预订 id。
  id: string,
  // 部分字段的修改意图。
  patch: ReservationPatch,
  // 门店作用域：读写都受限于此。
  hotelId: string,
): Reservation {
  // 先读既有行：既用于合并，也用于状态校验（同时完成门店归属校验）。
  const existing = loadReservationRow(id, hotelId)
  // 只有「待入住」的预订可以修改：已入住 / 已退房 / 已取消都不允许改（会破坏历史与营收）。
  if (existing.status !== 'reserved') {
    // 非待入住状态：409，不允许修改
    throw errors.invalidState('只有待入住的预订可以修改')
  }

  // 合并成完整输入：patch 中为 undefined 的字段回落到数据库现值。
  const merged: ReservationInputValue = {
    // 房型：未传则沿用原值
    roomTypeId: patch.roomTypeId ?? existing.room_type_id,
    // 入住日：未传则沿用原值
    checkinDate: patch.checkinDate ?? existing.checkin_date,
    // 离店日：未传则沿用原值
    checkoutDate: patch.checkoutDate ?? existing.checkout_date,
    // 人数：未传则沿用原值
    guestCount: patch.guestCount ?? existing.guest_count,
    // 联系人：未传则沿用原值
    contactName: patch.contactName ?? existing.contact_name,
    // 电话：未传则沿用原值
    contactPhone: patch.contactPhone ?? existing.contact_phone,
  }
  // 用合并后的值做日期校验：避免「只改离店日」导致区间反转。
  assertDateRange(merged.checkinDate, merged.checkoutDate)

  // 事务包裹「校验 + 写入」，与下单保持一致的并发安全。
  return withTransaction((db) => {
    // 重新校验房型与容量（房型可能已被停用、容量可能已被下调）。
    assertRoomTypeCapacity(merged.roomTypeId, hotelId, merged.guestCount)
    // 库存校验：注意传入 id 作为「排除自身」，否则自己的旧占用会被算成竞争者导致误判不足。
    if (
      // 重新做库存校验（改日期 / 改房型都可能造成超卖）
      !isRoomTypeAvailable(
        // 目标房型（可能已换）
        merged.roomTypeId,
        // 门店作用域
        hotelId,
        // 新的入住日
        merged.checkinDate,
        // 新的离店日
        merged.checkoutDate,
        // 排除自身，避免把旧占用算成竞争者
        id,
      )
    ) {
      // 目标区间已满：409，提示改日期或房型。
      throw errors.inventoryConflict()
    }
    // 写回合并后的字段，并刷新 updated_at。
    db.prepare(
      `UPDATE reservations
          SET room_type_id = ?, checkin_date = ?, checkout_date = ?, guest_count = ?,
              contact_name = ?, contact_phone = ?, updated_at = ?
        WHERE id = ?`,
    ).run(
      // 参数顺序与 SQL 占位符严格一致。
      merged.roomTypeId,
      // 入住日
      merged.checkinDate,
      // 离店日
      merged.checkoutDate,
      // 人数
      merged.guestCount,
      // 联系人姓名
      merged.contactName,
      // 联系电话
      merged.contactPhone,
      // 刷新更新时间
      nowIso(),
      // 目标预订 id
      id,
    )
    // 回读并返回最新状态。
    return toReservation(loadReservationRow(id, hotelId))
  })
}

/**
 * 取消预订（仅待入住可取消）。
 *
 * 取消即释放库存：库存是按状态实时计算的（只有 reserved / checked_in 计入需求），
 * 因此这里只需要把状态改成 cancelled，无需额外「归还」库存的动作。
 *
 * 副作用：更新 reservations.status = 'cancelled' 与 updated_at。
 * 异常：状态不是 reserved → 409 INVALID_STATE。
 */
export function cancelReservation(id: string, hotelId: string): Reservation {
  // 读取并校验门店归属。
  const existing = loadReservationRow(id, hotelId)
  // 已入住的订单不能「取消」，必须走退房流程（否则会留下已入住却已取消的矛盾状态）。
  if (existing.status !== 'reserved') {
    // 已入住 / 已退房不能取消：必须走退房流程
    throw errors.invalidState('只有待入住的预订可以取消')
  }
  // 只改状态与更新时间：不删除行，保留历史用于报表与审计追溯。
  getDb()
    // 只改状态，不删除行：保留历史用于报表与审计追溯
    .prepare(`UPDATE reservations SET status = 'cancelled', updated_at = ? WHERE id = ?`)
    // 参数：更新时间与预订 id
    .run(nowIso(), id)
  // 返回取消后的预订。
  return toReservation(loadReservationRow(id, hotelId))
}

/**
 * 读取入住要用的房间。
 * 房间不存在、或存在但不属于本次请求的门店时都按 404 处理：
 * 跨店房间不能用于本店预订，也不应暴露它属于谁。
 */
// 注意「不存在」用 400（录入错误）、「跨店」用 404（不泄露存在性），两者语义不同。
function loadRoomStay(roomId: string, hotelId: string): RoomStayRow {
  // 只取校验需要的列，避免整行读取。
  const row = getDb()
    // 只取入住校验所需的列
    .prepare(
      `SELECT id, room_type_id, enabled, maintenance, cleaning_status, room_number, hotel_id
         FROM rooms WHERE id = ?`,
    )
    // 查询结果可能为空
    .get(roomId) as RoomStayRow | undefined
  // 房间不存在：属于前台选错了房间，按 400 提示重新选择。
  if (!row) {
    // 房间不存在：400（前台选错房间）
    throw errors.validation('房间不存在', { roomId: '请选择有效的房间' })
  }
  // 房间属于别家门店：按 404 处理，不暴露该房间归属。
  if (row.hotel_id !== hotelId) {
    // 跨店房间：404，不暴露该房间归属
    throw errors.notFound('未找到该房间')
  }
  // 返回房间快照。
  return row
}

/** 房型名仅用于错误文案：房型行缺失时退回 id，保证提示仍可定位。 */
// 纯查询、无副作用；容错设计让错误文案在最坏情况下仍能指明是哪个房型。
function roomTypeName(roomTypeId: string, hotelId: string): string {
  // 按 (id, hotel_id) 查询名称，天然带上门店隔离。
  const row = getDb()
    // 按 (id, 门店) 查询房型名
    .prepare('SELECT name FROM room_types WHERE id = ? AND hotel_id = ?')
    // 查不到时返回 undefined，由调用方兜底
    .get(roomTypeId, hotelId) as { name: string } | undefined
  // 查不到（房型被删）时退回 id：文案信息量下降但仍可定位问题。
  return row?.name ?? roomTypeId
}

/**
 * 入住时房型库存不足的提示。
 *
 * 只有「实际占用窗口的起点早于计划入住日」才是提前入住新增的房晚，
 * 这时必须点明「会占用当天已售出的库存」—— 前台看到的不是房型整体售罄，
 * 而是提前入住这一动作把当天最后一间房（别人已经付过钱的那间）抢掉了。
 */
// 错误文案按两种成因给出不同指引：提前入住 → 腾房或改约；正常日期 → 腾房或改约。
function roomShortageMessage(existing: ReservationRow, hotelId: string, night: string): string {
  // 取房型当前名称（缺失时退回 id）。
  const name = roomTypeName(existing.room_type_id, hotelId)
  // 统一标签：名称 + id，既人可读又便于技术排查。
  const label = `房型「${name}」（${existing.room_type_id}）`
  // 起点早于计划入住日 → 这次入住新增了「今天」这一晚的占用，需要特别提示。
  if (night < existing.checkin_date) {
    // 明确告知客人会占用已售出库存：这是业务上最需要解释清楚的一种 409。
    return `${night} 当晚${label}已无可用房量：提前入住会占用当天已售出的库存，请先为该房型腾出房间或改约日期`
  }
  // 普通库存不足：提示腾房或改约。
  return `${night} 当晚${label}已无可用房量，请先为该房型腾出房间或改约日期`
}

/**
 * 办理入住。
 *
 * 校验的是**实际占用窗口**而不是计划区间：`[min(计划入住, 今天), max(计划离店, 今天+1))`
 * （`checkInOccupancyWindow`，「今天」取门店时区）。提前入住的客人计划入住日还在未来，
 * 但从今天起就真的住着人 —— 这一晚是**新增**的占用，必须按新窗口重算库存：
 * - 房型维度逐晚校验：需求 = 本次入住 1 间 + 该房型其他活跃预订（`reserved` / `checked_in`）
 *   覆盖该晚的数量，供给 = 可入住房间数（`enabled && !maintenance`），
 *   任一晚需求 > 供给即 409 `ROOM_UNAVAILABLE`。只按计划日期校验会漏掉「今天」这一晚，
 *   于是当天最后一间房被提前入住占掉，当天客人到场办理入住才 409。
 * - 房间维度：`isRoomFree` 用双方的实际占用窗口判断重叠（其他预订各自按
 *   `occupancyWindow` 换算），提前入住同样会把「今天」纳入重叠判断。
 *
 * 实际入住日期随后写进 `checked_in_date`：占用起点从此固定，跨过午夜后回查
 * 已被住过的那一晚不会再变回可用。
 * 校验与写入在同一事务内完成，并发请求不会同时占到同一份库存或同一间房。
 */
// 参数说明：id 预订、roomId 分配的房间、staffId 操作人（落 checked_in_by 便于追责）。
export function checkIn(id: string, roomId: string, staffId: string, hotelId: string): Reservation {
  // 读取预订并校验门店归属。
  const existing = loadReservationRow(id, hotelId)
  // 只有「待入住」能办理入住；重复办理会产生矛盾的实际入住时间。
  if (existing.status !== 'reserved') {
    // 非待入住状态：409，不能重复办理入住
    throw errors.invalidState('只有待入住的预订可以办理入住')
  }

  // 事务包裹全部校验与写入：库存 / 房间校验与状态更新必须原子。
  return withTransaction((db) => {
    // 读取房间快照（含跨店校验）。
    const room = loadRoomStay(roomId, hotelId)
    // 房间房型必须与预订房型一致，否则会出现「订标准间住套房」或库存口径错乱。
    if (room.room_type_id !== existing.room_type_id) {
      // 房型不一致：订的是 A 房型却分配到 B 房型的房间
      throw errors.validation('房间与预订房型不一致', { roomId: '请选择该房型的房间' })
    }
    // 停用或维修中的房间不能安排客人入住。
    if (room.enabled !== 1 || room.maintenance === 1) {
      // 停用 / 维修中的房间不能安排客人
      throw errors.roomUnavailable('该房间已停用或处于维修中')
    }
    // 未清洁的房间不能入住：房间必须处于 clean 状态（退房会置为 needs_cleaning）。
    if (room.cleaning_status !== 'clean') {
      // 未清洁的房间不能入住（退房会置为待清洁）
      throw errors.roomUnavailable('该房间尚未清洁，请先确认清洁')
    }
    // 前一位客人未退房时不能把新客人安排进同一间房（与日期区间无关）
    // 这是物理占用检查：房里还有人，就不能再安排别人进来。
    if (hasOccupyingStay(roomId, hotelId, id)) {
      // 房内仍有客人在住：物理占用冲突
      throw errors.roomUnavailable('该房间仍有未退房的客人')
    }

    // 实际占用窗口：「今天」按门店时区，提前入住会新增今天这一晚的占用
    // 起点取 min(计划入住日, 今天)，终点取 max(计划离店日, 今天+1)。
    const today = hotelToday(hotelId)
    // 实际占用窗口：[min(计划入住, 今天), max(计划离店, 今天+1))
    const window = checkInOccupancyWindow(existing.checkin_date, existing.checkout_date, today)

    // 房型维度逐晚校验：找出第一晚库存不足的日期（null 表示全部够用）。
    const shortageNight = findRoomTypeShortageNight(existing.room_type_id, hotelId, window, id)
    // 有一晚不够：409，错误文案区分「提前入住抢库存」与普通售罄。
    if (shortageNight !== null) {
      // 某一晚库存不足：409，文案区分「提前入住抢库存」与普通售罄
      throw errors.roomUnavailable(roomShortageMessage(existing, hotelId, shortageNight))
    }

    // 房间维度校验：该房间在占用窗口内不能与其他预订重叠（排除自身）。
    if (!isRoomFree(roomId, hotelId, window.start, window.endExclusive, id)) {
      // 房间在窗口内已被其他预订占用
      throw errors.roomUnavailable('该房间在入住区间已有其他占用')
    }

    // 统一时间戳：入住时间与 updated_at 取同一时刻。
    const timestamp = nowIso()
    // 写入：分配房间、置为已入住、记录操作人与实际入住日。
    db.prepare(
      `UPDATE reservations
          SET room_id = ?, status = 'checked_in', checked_in_at = ?, checked_in_by = ?,
              checked_in_date = ?, updated_at = ?
        WHERE id = ?`,
    ).run(roomId, timestamp, staffId, today, timestamp, id)
    // 返回入住后的预订（含 room_id 与 checked_in_date）。
    return toReservation(loadReservationRow(id, hotelId))
  })
}

/**
 * 办理退房（仅已入住可退房）。
 *
 * 副作用（同一事务内）：
 * 1. reservations 置为 checked_out 并记录操作人与时间；
 * 2. 房间 cleaning_status 置为 needs_cleaning —— 房态看板据此提示保洁，
 *    且 checkIn 会拒绝未清洁的房间，形成「退房 → 打扫 → 可入住」的闭环。
 *
 * 异常：状态不是 checked_in → 409 INVALID_STATE（未入住就退房属于非法流程）。
 */
export function checkOut(id: string, staffId: string, hotelId: string): Reservation {
  // 读取预订并校验门店归属。
  const existing = loadReservationRow(id, hotelId)
  // 只有已入住才能退房：待入住的订单应走「取消」，否则会留下从未入住的离店记录。
  if (existing.status !== 'checked_in') {
    // 非已入住状态：409，未入住不能退房
    throw errors.invalidState('只有已入住的预订可以办理退房')
  }

  // 事务：状态变更与房间清洁标记必须同时生效，否则房态会与实际不一致。
  return withTransaction((db) => {
    // 退房时间与 updated_at 同一时刻。
    const timestamp = nowIso()
    // 第一件事：把预订置为已退房并记录操作人。
    db.prepare(
      `UPDATE reservations
          SET status = 'checked_out', checked_out_at = ?, checked_out_by = ?, updated_at = ?
        WHERE id = ?`,
    ).run(timestamp, staffId, timestamp, id)
    // 第二件事：把房间标记为待清洁。
    // room_id 可能为空（理论上已入住必然有房间，这里做防御，避免 WHERE id = NULL 的空更新）。
    if (existing.room_id) {
      // 房间置为待清洁：房态看板据此提示保洁
      db.prepare(
        `UPDATE rooms SET cleaning_status = 'needs_cleaning', updated_at = ? WHERE id = ?`,
      ).run(timestamp, existing.room_id)
    }
    // 返回退房后的预订。
    return toReservation(loadReservationRow(id, hotelId))
  })
}

/**
 * 分页查询预订列表。
 *
 * 排序：按计划入住日倒序（最近的日期在前，符合前台关注「近期到店」的习惯），
 * 同一天再按 id 升序，保证分页稳定不会出现重复 / 漏项。
 *
 * 返回：{ items, total, page, pageSize }，total 与 items 使用完全相同的筛选条件。
 */
export function listReservations(
  // 筛选条件（状态 + 入住日区间）。
  filters: ReservationFilters,
  // 页码（从 1 开始）。
  page: number,
  // 每页条数。
  pageSize: number,
  // 门店作用域：多酒店隔离的第一条件。
  hotelId: string,
): { items: ReservationSummary[]; total: number; page: number; pageSize: number } {
  // 动态条件数组：第一个条件恒为门店，保证不会跨店查询。
  const conditions: string[] = ['hotel_id = ?']
  // 参数数组，顺序必须与条件追加顺序一致。
  const params: Array<string | number> = [hotelId]

  // 状态筛选：缺省表示不限状态（含已取消，便于查看历史）。
  if (filters.status !== undefined) {
    // 状态条件
    conditions.push('status = ?')
    // 绑定状态值
    params.push(filters.status)
  }
  // 入住日下限（含）。
  if (filters.checkinDateFrom !== undefined) {
    // 入住日下界条件
    conditions.push('checkin_date >= ?')
    // 绑定入住日下界
    params.push(filters.checkinDateFrom)
  }
  // 入住日上限（含）。
  if (filters.checkinDateTo !== undefined) {
    // 入住日上界条件
    conditions.push('checkin_date <= ?')
    // 绑定入住日上界
    params.push(filters.checkinDateTo)
  }
  // 拼成完整 WHERE 子句，供 count 与 list 共用（两处口径必然一致）。
  const where = `WHERE ${conditions.join(' AND ')}`

  // 复用同一连接执行两次查询。
  const db = getDb()
  // 总数：用于分页器与「共 N 条」展示。
  const total = (
    // 统计总数（与列表使用完全相同的条件）
    db.prepare(`SELECT COUNT(*) AS count FROM reservations ${where}`).get(...params) as {
      // 记录条数。
      count: number
    }
  ).count

  // 当前页数据：页码从 1 开始，因此偏移量为 (page - 1) * pageSize。
  const rows = db
    // 当前页查询：排序与分页写在同一语句里
    .prepare(
      `SELECT * FROM reservations ${where}
        ORDER BY checkin_date DESC, id ASC
        LIMIT ? OFFSET ?`,
    )
    // 参数：筛选参数 → pageSize → offset
    .all(...params, pageSize, (page - 1) * pageSize) as unknown as ReservationRow[]

  // 列表用 summary 映射：字段更精简（适合列表页），并保持 total / page / pageSize 回显。
  return { items: rows.map(toReservationSummary), total, page, pageSize }
}
