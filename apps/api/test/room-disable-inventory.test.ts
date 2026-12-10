import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import {
  createClient,
  login,
  nextIdempotencyKey,
  prepareEnv,
  removeEnvDir,
  startServer,
} from './support.ts'
import type { Client } from './support.ts'

interface ErrorBody {
  code: string
  message: string
}

interface AdminRoomType {
  id: string
  name: string
}

interface Room {
  id: string
  roomNumber: string
  roomTypeId: string
  floor: string
  enabled: boolean
  maintenance: boolean
}

interface Reservation {
  id: string
  status: string
}

interface Result<T> {
  status: number
  /** 成功时是资源本体，失败时是错误体。 */
  body: T & Partial<ErrorBody>
}

/**
 * 停用 / 维修房间时对「已售库存」的保护必须**逐晚按需**校验。
 *
 * 历史缺陷（旧口径只比较「剩余可售房量」与「未分房 reserved 总数」）：
 * (a) 忽略同晚已分房的占用：房间 A 已入住、房间 B 有待入住预订时，把 B 置维修仍会成功，
 *     A 那晚以外的客人（B 的预订）无房；
 * (b) 不区分日期：两笔日期完全不重叠的预订被当成同时占用，导致合法请求被误拒。
 *
 * 修复后：取该房型所有活跃预订（`reserved` / `checked_in`）的 `[min(checkin), max(checkout))`，
 * 逐晚比较「重叠预订数（含已分房）」与「变更后可用房量」，任一晚不足即 409 并指出日期。
 *
 * 同一口径也覆盖**换房型**：变更后旧房型少了这间房、新房型多了它（仅当变更后仍可入住），
 * 两侧都要逐晚校验 —— 只看新房型会漏掉旧房型「少一间却还顶着已售预订」。
 *
 * 每个用例自建房型与房间（名称/房号带时间戳），日期用互不重叠的远期窗口。
 */
describe('停用/维修房间的逐晚库存校验', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let manager: Client
  let day: (offset: number) => string

  const stamp = `${Date.now()}`
  let roomNumberCounter = 1000

  async function createRoomType(name: string): Promise<AdminRoomType> {
    const created = await manager.request<AdminRoomType>('POST', '/admin/room-types', {
      body: {
        name: `${name}-${stamp}`,
        bedType: '1 张 1.8 米大床',
        capacity: 2,
        nightlyRateCents: 50_000,
        currency: 'CNY',
        enabled: true,
      },
    })
    assert.equal(created.status, 201, `创建房型失败：${JSON.stringify(created.body)}`)
    return created.body
  }

  async function createRoom(roomTypeId: string): Promise<Room> {
    roomNumberCounter += 1
    const created = await manager.request<Room>('POST', '/admin/rooms', {
      body: {
        roomNumber: `${roomNumberCounter}`,
        roomTypeId,
        floor: '9',
        enabled: true,
      },
    })
    assert.equal(created.status, 201, `创建房间失败：${JSON.stringify(created.body)}`)
    return created.body
  }

  async function reserve(
    roomTypeId: string,
    checkinOffset: number,
    checkoutOffset: number,
  ): Promise<Reservation> {
    const response = await manager.request<Reservation>('POST', '/admin/reservations', {
      body: {
        roomTypeId,
        checkinDate: day(checkinOffset),
        checkoutDate: day(checkoutOffset),
        guestCount: 1,
        contactName: '库存校验住客',
        contactPhone: '13900000011',
      },
      idempotencyKey: nextIdempotencyKey('room-disable'),
    })
    assert.equal(response.status, 201, `创建预订失败：${JSON.stringify(response.body)}`)
    return response.body
  }

  async function checkIn(reservationId: string, roomId: string): Promise<void> {
    const response = await manager.request<Reservation>(
      'POST',
      `/admin/reservations/${reservationId}/check-in`,
      { body: { roomId }, idempotencyKey: nextIdempotencyKey('room-disable-checkin') },
    )
    assert.equal(response.status, 200, `办理入住失败：${JSON.stringify(response.body)}`)
    assert.equal(response.body.status, 'checked_in')
  }

  function patchRoom(roomId: string, body: Record<string, unknown>): Promise<Result<Room>> {
    return manager.request<Room>('PATCH', `/admin/rooms/${roomId}`, { body })
  }

  before(async () => {
    dir = prepareEnv()
    const [{ createApp }, { runMigrations }, { seedDemoData }, dates] = await Promise.all([
      import('../src/app.ts'),
      import('../src/db/migrate.ts'),
      import('../src/db/seed.ts'),
      import('../src/lib/date.ts'),
    ])
    runMigrations()
    seedDemoData()
    const server = await startServer(createApp())
    close = server.close
    baseUrl = server.baseUrl
    const today = dates.todayInHotelTimeZone()
    day = (offset: number) => dates.addDays(today, offset)

    manager = createClient(baseUrl)
    assert.equal((await login(manager, 'manager', 'Manager@2026')).status, 200)
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('同晚「A 已入住 + B 有待入住预订」：把 B 置维修返回 409，并指出具体日期', async () => {
    const roomType = await createRoomType('入住冲突房型')
    const roomA = await createRoom(roomType.id)
    const roomB = await createRoom(roomType.id)

    const stay = await reserve(roomType.id, 400, 402)
    await checkIn(stay.id, roomA.id)
    await reserve(roomType.id, 400, 402)

    const blocked = await patchRoom(roomB.id, { maintenance: true })
    assert.equal(blocked.status, 409, '已入住的当晚仍占着一间房，置维修会让待入住的客人无房')
    assert.equal(blocked.body.code, 'INVALID_STATE')
    assert.match(blocked.body.message ?? '', new RegExp(day(400)), 'message 要指出具体日期')
    assert.match(blocked.body.message ?? '', /库存|入住/)

    // 同样的场景，停用也必须被拦
    const disabledAttempt = await patchRoom(roomB.id, { enabled: false })
    assert.equal(disabledAttempt.status, 409)
    assert.equal(disabledAttempt.body.code, 'INVALID_STATE')
    assert.match(disabledAttempt.body.message ?? '', new RegExp(day(400)))
  })

  test('已分房的占用计入需求但不重复算供给：3 间房时停用多余的一间返回 200', async () => {
    const roomType = await createRoomType('三间房型')
    const roomA = await createRoom(roomType.id)
    const roomB = await createRoom(roomType.id)
    const roomC = await createRoom(roomType.id)

    const stay = await reserve(roomType.id, 404, 406)
    await checkIn(stay.id, roomA.id)
    await reserve(roomType.id, 404, 406)

    // 变更后仍可用 A、B 两间：需求 2（A 上的入住 + 1 条未分房），供给 2
    const disabled = await patchRoom(roomC.id, { enabled: false })
    assert.equal(disabled.status, 200, JSON.stringify(disabled.body))
    assert.equal(disabled.body.enabled, false)

    const stillThere = await patchRoom(roomB.id, { maintenance: true })
    assert.equal(stillThere.status, 409, '再减一间后只剩 A，仍有 2 条需求')
    assert.equal(stillThere.body.code, 'INVALID_STATE')
  })

  test('两笔日期不重叠的预订 + 2 间房：停用其中一间返回 200（旧口径会误拒）', async () => {
    const roomType = await createRoomType('不重叠房型')
    const roomX = await createRoom(roomType.id)
    const roomY = await createRoom(roomType.id)

    const first = await reserve(roomType.id, 410, 411)
    await checkIn(first.id, roomX.id)
    await reserve(roomType.id, 415, 416)

    const disabled = await patchRoom(roomY.id, { enabled: false })
    assert.equal(disabled.status, 200, `日期不重叠时供给 1 仍够：${JSON.stringify(disabled.body)}`)
    assert.equal(disabled.body.enabled, false)
  })

  test('两笔不重叠的未分房预订 + 2 间房：置维修返回 200（全局计数会算成 2 > 1）', async () => {
    const roomType = await createRoomType('不重叠未分房房型')
    await createRoom(roomType.id)
    const roomY = await createRoom(roomType.id)

    await reserve(roomType.id, 420, 421)
    await reserve(roomType.id, 425, 426)

    const maintained = await patchRoom(roomY.id, { maintenance: true })
    assert.equal(maintained.status, 200, JSON.stringify(maintained.body))
    assert.equal(maintained.body.maintenance, true)
  })

  test('仅 1 间可用房 + 1 条未分房预订：停用唯一房间 409，有 2 间时 200', async () => {
    const singleType = await createRoomType('单间房型')
    const onlyRoom = await createRoom(singleType.id)
    await reserve(singleType.id, 430, 432)

    const blocked = await patchRoom(onlyRoom.id, { enabled: false })
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.code, 'INVALID_STATE')
    assert.match(blocked.body.message ?? '', new RegExp(day(430)))

    const pairType = await createRoomType('双间房型')
    const firstRoom = await createRoom(pairType.id)
    const secondRoom = await createRoom(pairType.id)
    await reserve(pairType.id, 430, 432)

    const allowed = await patchRoom(secondRoom.id, { enabled: false })
    assert.equal(allowed.status, 200, '剩余 1 间仍能安置那 1 条未分房预订')
    assert.equal(allowed.body.enabled, false)

    const blockedSecond = await patchRoom(firstRoom.id, { enabled: false })
    assert.equal(blockedSecond.status, 409, '最后一间可用房不能停用')
  })

  test('停用有绑定房间的活跃预订的房间 409（回归）', async () => {
    const roomType = await createRoomType('已绑定房型')
    const roomA = await createRoom(roomType.id)
    await createRoom(roomType.id)

    const stay = await reserve(roomType.id, 435, 437)
    await checkIn(stay.id, roomA.id)

    const blocked = await patchRoom(roomA.id, { enabled: false })
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.code, 'INVALID_STATE')
    assert.match(blocked.body.message ?? '', /预订|入住/)

    const maintained = await patchRoom(roomA.id, { maintenance: true })
    assert.equal(maintained.status, 409)
    assert.equal(maintained.body.code, 'INVALID_STATE')
  })

  test('enabled=false 与 maintenance=true 行为一致：同场景都因库存不足 409，房间状态不变', async () => {
    const roomType = await createRoomType('口径一致房型')
    const roomA = await createRoom(roomType.id)
    const roomB = await createRoom(roomType.id)

    const stay = await reserve(roomType.id, 440, 442)
    await checkIn(stay.id, roomA.id)
    await reserve(roomType.id, 440, 442)

    const byMaintenance = await patchRoom(roomB.id, { maintenance: true })
    const byEnabled = await patchRoom(roomB.id, { enabled: false })

    assert.equal(byMaintenance.status, byEnabled.status, '两种退出库存的方式必须同样判断')
    assert.equal(byMaintenance.status, 409)
    assert.equal(byMaintenance.body.code, byEnabled.body.code)
    assert.equal(byMaintenance.body.code, 'INVALID_STATE')
    assert.equal(byMaintenance.body.message, byEnabled.body.message, '两种口径的文案一致')

    const rooms = await manager.request<{ items: Room[] }>('GET', '/admin/rooms', {
      query: 'pageSize=100',
    })
    assert.equal(rooms.status, 200)
    const kept = rooms.body.items.find((item) => item.id === roomB.id)
    assert.equal(kept?.enabled, true, '被拒绝的变更不能落库')
    assert.equal(kept?.maintenance, false)
  })

  test('原房型仅 1 间可用 + 1 条未分房预订：把该房间改到别的房型并停用返回 409', async () => {
    const oldType = await createRoomType('换房型-旧单间')
    const newType = await createRoomType('换房型-新空型')
    const onlyRoom = await createRoom(oldType.id)
    await reserve(oldType.id, 450, 452)

    // 房间离开旧房型后旧房型一间可用房都不剩，那条未分房预订就无处安置
    const blocked = await patchRoom(onlyRoom.id, { roomTypeId: newType.id, enabled: false })
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body))
    assert.equal(blocked.body.code, 'INVALID_STATE')
    assert.match(blocked.body.message ?? '', new RegExp(day(450)), 'message 要指出具体日期')
    assert.match(blocked.body.message ?? '', /库存|入住/)
    assert.ok(
      (blocked.body.message ?? '').includes(oldType.name),
      `message 要指出房型：${blocked.body.message}`,
    )

    // 换房型 + 停用同样会让旧房型少一间可用房
    const byMaintenance = await patchRoom(onlyRoom.id, {
      roomTypeId: newType.id,
      maintenance: true,
    })
    assert.equal(byMaintenance.status, 409, '任一侧不足都要拦')
    assert.equal(byMaintenance.body.code, 'INVALID_STATE')
    assert.match(byMaintenance.body.message ?? '', new RegExp(day(450)))
  })

  test('原房型 2 间可用 + 1 条未分房预订：把其中一间改到别的房型并停用返回 200', async () => {
    const oldType = await createRoomType('换房型-旧双间')
    const newType = await createRoomType('换房型-新空型2')
    await createRoom(oldType.id)
    const movingRoom = await createRoom(oldType.id)
    await reserve(oldType.id, 455, 457)

    // 变更后旧房型仍剩 1 间，需求也是 1，够安置
    const changed = await patchRoom(movingRoom.id, { roomTypeId: newType.id, enabled: false })
    assert.equal(changed.status, 200, JSON.stringify(changed.body))
    assert.equal(changed.body.roomTypeId, newType.id)
    assert.equal(changed.body.enabled, false)

    // 旧房型只剩 1 间可用，再停用最后一间就该 409
    const rooms = await manager.request<{ items: Room[] }>('GET', '/admin/rooms', {
      query: 'pageSize=100',
    })
    const lastUsable = rooms.body.items.find(
      (item) => item.roomTypeId === oldType.id && item.enabled && !item.maintenance,
    )
    assert.ok(lastUsable, '旧房型还剩一间可用房')
    const blockedLast = await patchRoom(lastUsable.id, { enabled: false })
    assert.equal(blockedLast.status, 409, '旧房型最后一间可用房不能停用')
    assert.equal(blockedLast.body.code, 'INVALID_STATE')
  })

  test('改房型但保持启用：200，且新房型库存增加（随后能多接一单）', async () => {
    const oldType = await createRoomType('换房型-旧房源型')
    const newType = await createRoomType('换房型-新房源型')
    await createRoom(oldType.id)
    const movingRoom = await createRoom(oldType.id)

    const changed = await patchRoom(movingRoom.id, { roomTypeId: newType.id })
    assert.equal(changed.status, 200, JSON.stringify(changed.body))
    assert.equal(changed.body.roomTypeId, newType.id)
    assert.equal(changed.body.enabled, true)
    assert.equal(changed.body.maintenance, false)

    // 新房型原先没有任何房间，变更后可以接一单
    const accepted = await manager.request<Reservation>('POST', '/admin/reservations', {
      body: {
        roomTypeId: newType.id,
        checkinDate: day(460),
        checkoutDate: day(462),
        guestCount: 1,
        contactName: '换房型后新单',
        contactPhone: '13900000033',
      },
      idempotencyKey: nextIdempotencyKey('room-disable-new-type'),
    })
    assert.equal(accepted.status, 201, `新房型应多出 1 间库存：${JSON.stringify(accepted.body)}`)

    // 旧房型少了这一间：只剩 1 间，第二单就该因库存不足被拒
    const firstOnOld = await manager.request<Reservation>('POST', '/admin/reservations', {
      body: {
        roomTypeId: oldType.id,
        checkinDate: day(460),
        checkoutDate: day(462),
        guestCount: 1,
        contactName: '换房型后老单',
        contactPhone: '13900000034',
      },
      idempotencyKey: nextIdempotencyKey('room-disable-old-type-1'),
    })
    assert.equal(firstOnOld.status, 201, JSON.stringify(firstOnOld.body))

    const conflicted = await manager.request<ErrorBody>('POST', '/admin/reservations', {
      body: {
        roomTypeId: oldType.id,
        checkinDate: day(460),
        checkoutDate: day(462),
        guestCount: 1,
        contactName: '换房型后超卖',
        contactPhone: '13900000035',
      },
      idempotencyKey: nextIdempotencyKey('room-disable-old-type-2'),
    })
    assert.equal(conflicted.status, 409, '房间已离开旧房型，旧房型只剩 1 间库存')
    assert.equal(conflicted.body.code, 'INVENTORY_CONFLICT')
  })

  test('只改房号 / 楼层等非可售字段：不做库存校验，不会误判为 409', async () => {
    const roomType = await createRoomType('仅改房号房型')
    const onlyRoom = await createRoom(roomType.id)
    // 该房型正好住满（1 间可用 + 1 条未分房预订），但改房号不影响可售房量
    await reserve(roomType.id, 470, 471)

    roomNumberCounter += 1
    const renamed = await patchRoom(onlyRoom.id, {
      roomNumber: `${roomNumberCounter}`,
      floor: '7',
    })
    assert.equal(renamed.status, 200, `改房号不该被库存校验拦下：${JSON.stringify(renamed.body)}`)
    assert.equal(renamed.body.roomNumber, `${roomNumberCounter}`)
    assert.equal(renamed.body.floor, '7')
    assert.equal(renamed.body.enabled, true)

    // 房型未变且仍启用：同样不受影响（回归）
    const sameType = await patchRoom(onlyRoom.id, { roomTypeId: roomType.id })
    assert.equal(sameType.status, 200, JSON.stringify(sameType.body))
    assert.equal(sameType.body.roomTypeId, roomType.id)

    // 相比之下，真正退出库存的停用仍会被拦下
    const blocked = await patchRoom(onlyRoom.id, { enabled: false })
    assert.equal(blocked.status, 409, '唯一可用房不能停用')
    assert.equal(blocked.body.code, 'INVALID_STATE')
  })

  test('换房型失败的请求不改库：roomTypeId 与 enabled 保持原值', async () => {
    const oldType = await createRoomType('换房型-回滚型')
    const newType = await createRoomType('换房型-回滚新')
    const onlyRoom = await createRoom(oldType.id)
    await reserve(oldType.id, 465, 467)

    const blocked = await patchRoom(onlyRoom.id, {
      roomTypeId: newType.id,
      enabled: false,
      roomNumber: '滚动房号',
      floor: '8',
    })
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.code, 'INVALID_STATE')

    const rooms = await manager.request<{ items: Room[] }>('GET', '/admin/rooms', {
      query: 'pageSize=100',
    })
    const kept = rooms.body.items.find((item) => item.id === onlyRoom.id)
    assert.equal(kept?.roomTypeId, oldType.id, '失败的换房型不能落库')
    assert.equal(kept?.enabled, true)
    assert.equal(kept?.roomNumber, onlyRoom.roomNumber)
    assert.equal(kept?.floor, onlyRoom.floor)
  })

  /**
   * 逾期未退房（`checked_in` 且离店日已过）的房间**实际仍被占着**：
   * 入住校验走的是「该房间还有未退房的记录」（`hasOccupyingStay` / `isRoomFree`），
   * 与计划日期无关。库存校验若仍旧只按计划区间算占用，
   * 「A 逾期在住 + 今天有待入住预订」时会把同类房的 B 置维修放行，
   * 等给待入住预订办入住才发现 A 被占、B 已维修 —— 客人无房可住。
   *
   * 修复后占用窗口对 `checked_in` 延长到酒店今天：`[入住日, max(离店日, 今天 + 1))`，
   * 受影响区间右端同样取这个「实际占用结束日」。
   */
  describe('逾期未退房占用的房间仍算占用', () => {
    /** 造一条逾期在住的记录：计划离店日早于今天，客人还没退房。 */
    async function checkInOverdue(roomTypeId: string, roomId: string): Promise<void> {
      const overdue = await reserve(roomTypeId, -3, -1)
      await checkIn(overdue.id, roomId)
    }

    test('逾期在住 A + 今天待入住：把 B 置维修 409，message 含今天', async () => {
      const roomType = await createRoomType('逾期在住-双间')
      const roomA = await createRoom(roomType.id)
      const roomB = await createRoom(roomType.id)

      await checkInOverdue(roomType.id, roomA.id)
      await reserve(roomType.id, 0, 1)

      const blocked = await patchRoom(roomB.id, { maintenance: true })
      assert.equal(
        blocked.status,
        409,
        `A 逾期未退仍占着一间房，再减 B 会让今天入住的客人无房：${JSON.stringify(blocked.body)}`,
      )
      assert.equal(blocked.body.code, 'INVALID_STATE')
      assert.match(blocked.body.message ?? '', new RegExp(day(0)), 'message 要指出今天')
      assert.match(blocked.body.message ?? '', /库存|入住/)

      // 停用是另一种退出库存的方式，同口径也要拦
      const disabledAttempt = await patchRoom(roomB.id, { enabled: false })
      assert.equal(disabledAttempt.status, 409, JSON.stringify(disabledAttempt.body))
      assert.equal(disabledAttempt.body.code, 'INVALID_STATE')
      assert.match(disabledAttempt.body.message ?? '', new RegExp(day(0)))
    })

    test('逾期在住 A + 今天待入住 + 3 间房：把空闲的 C 置维修 200，客人仍住得进 B', async () => {
      const roomType = await createRoomType('逾期在住-三间')
      const roomA = await createRoom(roomType.id)
      const roomB = await createRoom(roomType.id)
      const roomC = await createRoom(roomType.id)

      await checkInOverdue(roomType.id, roomA.id)
      const pending = await reserve(roomType.id, 0, 1)

      // 变更后仍有 A、B 两间：需求 2（A 上的逾期在住 + 1 条今天的待入住），供给 2
      const maintained = await patchRoom(roomC.id, { maintenance: true })
      assert.equal(maintained.status, 200, `供给仍够时不该误拒：${JSON.stringify(maintained.body)}`)
      assert.equal(maintained.body.maintenance, true)

      // 供给真的够：今天那笔预订能落到 B 上
      await checkIn(pending.id, roomB.id)
    })

    test('逾期在住 A 但今天没有待入住：把 B 置维修 200（不误拒）', async () => {
      const roomType = await createRoomType('逾期在住-无今日预订')
      const roomA = await createRoom(roomType.id)
      const roomB = await createRoom(roomType.id)

      await checkInOverdue(roomType.id, roomA.id)

      // 需求只有 A 自己那一间，供给剩 1 间（A），够
      const maintained = await patchRoom(roomB.id, { maintenance: true })
      assert.equal(maintained.status, 200, `多余的房间不该被拦：${JSON.stringify(maintained.body)}`)
      assert.equal(maintained.body.maintenance, true)
    })

    test('逾期在住 A + 今天待入住：把 A 所在房间置维修 409（绑定预订拦截）', async () => {
      const roomType = await createRoomType('逾期在住-绑定房')
      const roomA = await createRoom(roomType.id)
      await createRoom(roomType.id)

      await checkInOverdue(roomType.id, roomA.id)
      await reserve(roomType.id, 0, 1)

      const blocked = await patchRoom(roomA.id, { maintenance: true })
      assert.equal(blocked.status, 409, JSON.stringify(blocked.body))
      assert.equal(blocked.body.code, 'INVALID_STATE')
      assert.match(blocked.body.message ?? '', /预订|入住/)

      const disabled = await patchRoom(roomA.id, { enabled: false })
      assert.equal(disabled.status, 409, '绑定了逾期在住记录的房间同样不能停用')
      assert.equal(disabled.body.code, 'INVALID_STATE')
    })

    test('逾期在住 A 与今天待入住重叠在今晚：直接把 B 置维修的尝试不改库（回归）', async () => {
      const roomType = await createRoomType('逾期在住-不改库')
      const roomA = await createRoom(roomType.id)
      const roomB = await createRoom(roomType.id)

      await checkInOverdue(roomType.id, roomA.id)
      await reserve(roomType.id, 0, 2)

      const blocked = await patchRoom(roomB.id, { maintenance: true, enabled: false })
      assert.equal(blocked.status, 409)
      assert.equal(blocked.body.code, 'INVALID_STATE')

      const rooms = await manager.request<{ items: Room[] }>('GET', '/admin/rooms', {
        query: 'pageSize=100',
      })
      const kept = rooms.body.items.find((item) => item.id === roomB.id)
      assert.equal(kept?.maintenance, false, '被拒绝的变更不能落库')
      assert.equal(kept?.enabled, true)
    })
  })
})
