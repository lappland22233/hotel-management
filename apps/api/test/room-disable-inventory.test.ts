/*
 * 停用 / 维修房间时的「已售库存保护」逐晚校验测试。
 *
 * 测试目标：
 *   把房间从可售池里移出（enabled=false 或 maintenance=true），或把房间换到别的房型时，
 *   必须保证「每一个房晚」的供给仍然够用；否则会出现"已卖出的房间被下线，客人无房可住"。
 *
 * 历史缺陷（旧口径只比较「剩余可售房量」与「未分房 reserved 总数」）：
 *   (a) 忽略同晚已分房的占用：房间 A 已入住、房间 B 有待入住预订时，把 B 置维修仍会成功，
 *       A 那晚以外的客人（B 的预订）无房；
 *   (b) 不区分日期：两笔日期完全不重叠的预订被当成同时占用，导致合法请求被误拒。
 *
 * 修复后口径：取该房型所有活跃预订（`reserved` / `checked_in`）的
 * `[min(checkin), max(checkout))` 区间，逐晚比较「重叠预订数（含已分房）」与「变更后可用房量」，
 * 任一晚不足即 409 并指出具体日期与房型。
 *
 * 换房型同样要两侧都校验：变更后旧房型少了这间房、新房型多了它（仅当变更后仍可入住），
 * 只看新房型会漏掉旧房型「少一间却还顶着已售预订」。
 *
 * 覆盖场景：
 *   1. 同晚「A 已入住 + B 有待入住」→ 把 B 置维修/停用 409，message 指出日期；
 *   2. 已分房占用计入需求但不重复算供给（3 间房时停用多余一间 200）；
 *   3. 两笔日期不重叠的预订：停用一间 200（旧口径会误拒）；
 *   4. 仅 1 间可用 + 1 条未分房预订 → 停用唯一房间 409；有 2 间时 200；
 *   5. 停用"已有活跃预订绑定"的房间 409；
 *   6. enabled=false 与 maintenance=true 判定与文案一致，且失败不落库；
 *   7. 换房型：旧房型不足 409（message 含房型名），旧房型够用 200，保持启用时新房型库存增加；
 *   8. 只改房号/楼层等非可售字段不做库存校验；
 *   9. 逾期未退房（checked_in 且离店日已过）实际仍占用，占用窗口延长到今天。
 *
 * 隔离策略：每个用例自建房型与房间（名称/房号带时间戳或自增计数器），
 * 日期用互不重叠的远期窗口（400、404、410、420…），避免相互影响。
 */
// 严格断言
import assert from 'node:assert/strict'
// 测试钩子与用例
import { after, before, describe, test } from 'node:test'

// 测试基础设施：含幂等键生成器
import {
  createClient,
  login,
  nextIdempotencyKey,
  prepareEnv,
  removeEnvDir,
  startServer,
} from './support.ts'
// 仅类型引入
import type { Client } from './support.ts'

// 统一错误响应体
interface ErrorBody {
  code: string
  message: string
}

// 房型：本文件只需 id 与 name（name 用于断言错误信息指明房型）
interface AdminRoomType {
  id: string
  name: string
}

// 房间：enabled/maintenance 是本文件的两个"退出可售池"开关
interface Room {
  id: string
  roomNumber: string
  roomTypeId: string
  floor: string
  enabled: boolean
  maintenance: boolean
}

// 预订：只需 id 与状态，用于串起入住流程
interface Reservation {
  id: string
  status: string
}

// 统一结果包装：成功时 body 是资源本体，失败时是错误体
// 这样同一变量既能读 status 又能读 code/message，便于对比"两种口径"的响应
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
  // 临时数据目录
  let dir = ''
  // 服务关闭函数
  let close: () => Promise<void>
  // 服务基地址
  let baseUrl = ''
  // 经理客户端：房型/房间/预订全部操作
  let manager: Client
  // 日期工具（在 before 里被赋值为"今天 + offset"，保证与门店时区一致）
  let day: (offset: number) => string

  // 本轮测试的时间戳后缀：保证房型名唯一，多次运行互不冲突
  const stamp = `${Date.now()}`
  // 房间号自增计数器：避免同一门店内房号重复
  let roomNumberCounter = 1000

  // 建一个房型：定价 500 元、2 人、启用；名称带时间戳保证唯一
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

  // 建一间房并挂到指定房型下；房号用自增计数器，保证不与种子数据或本文件其它用例冲突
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

  // 建一笔预订：日期由偏移量给出，允许负数/0（逾期用例要造"过去"的区间）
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

  // 办理入住：把预订与具体房间绑定，使其成为"已分房占用"
  async function checkIn(reservationId: string, roomId: string): Promise<void> {
    const response = await manager.request<Reservation>(
      'POST',
      `/admin/reservations/${reservationId}/check-in`,
      { body: { roomId }, idempotencyKey: nextIdempotencyKey('room-disable-checkin') },
    )
    assert.equal(response.status, 200, `办理入住失败：${JSON.stringify(response.body)}`)
    assert.equal(response.body.status, 'checked_in')
  }

  // PATCH 房间：不做状态断言，交给各用例按"应 200 / 应 409"分别判断
  function patchRoom(roomId: string, body: Record<string, unknown>): Promise<Result<Room>> {
    return manager.request<Room>('PATCH', `/admin/rooms/${roomId}`, { body })
  }

  // 准备：隔离库 → 迁移 → 播种 → 起服务 → 准备日期工具 → 登录经理
  before(async () => {
    dir = prepareEnv()
    const [{ createApp }, { runMigrations }, { seedDemoData }, dates] = await Promise.all([
      import('../src/app.ts'),
      import('../src/db/migrate.ts'),
      import('../src/db/seed.ts'),
      import('../src/lib/date.ts'),
    ])
    runMigrations()
    // 播种演示数据（本文件主要自建房型，但迁移与基础门店需要种子数据保证可用）
    seedDemoData()
    const server = await startServer(createApp())
    close = server.close
    baseUrl = server.baseUrl
    // 以门店时区的今天为基准，保证 day(0) 恰好是"酒店今天"
    const today = dates.todayInHotelTimeZone()
    day = (offset: number) => dates.addDays(today, offset)

    manager = createClient(baseUrl)
    assert.equal((await login(manager, 'manager', 'Manager@2026')).status, 200)
  })

  // 收尾清理
  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  // 用例 1：同晚既有已入住占用、又有待入住预订时，减少一间房必须被拦
  test('同晚「A 已入住 + B 有待入住预订」：把 B 置维修返回 409，并指出具体日期', async () => {
    // 两间房：A 用于入住，B 用于"想被下线"的那间
    const roomType = await createRoomType('入住冲突房型')
    const roomA = await createRoom(roomType.id)
    const roomB = await createRoom(roomType.id)

    // 第一笔预订入住到 A（分房占用）
    const stay = await reserve(roomType.id, 400, 402)
    await checkIn(stay.id, roomA.id)
    // 第二笔预订不指定房间（未分房需求），与第一笔同晚重叠
    await reserve(roomType.id, 400, 402)

    // 此时把 B 置维修：供给从 2 降到 1，而需求是 2（A 上的入住 + 1 条未分房），必须 409
    const blocked = await patchRoom(roomB.id, { maintenance: true })
    assert.equal(blocked.status, 409, '已入住的当晚仍占着一间房，置维修会让待入住的客人无房')
    assert.equal(blocked.body.code, 'INVALID_STATE')
    // 错误信息必须给出具体冲突日期（用 day(400) 动态生成正则，避免写死日期）
    assert.match(blocked.body.message ?? '', new RegExp(day(400)), 'message 要指出具体日期')
    // 并且说明是库存/入住相关原因，便于前端提示与客服解释
    assert.match(blocked.body.message ?? '', /库存|入住/)

    // 同样的场景，停用也必须被拦
    // 停用与维修是两条不同的代码路径，必须共用同一套库存校验
    const disabledAttempt = await patchRoom(roomB.id, { enabled: false })
    assert.equal(disabledAttempt.status, 409)
    assert.equal(disabledAttempt.body.code, 'INVALID_STATE')
    assert.match(disabledAttempt.body.message ?? '', new RegExp(day(400)))
  })

  // 用例 2：已分房的占用只算需求、不额外占用供给（防止"重复计数"导致误拒）
  test('已分房的占用计入需求但不重复算供给：3 间房时停用多余的一间返回 200', async () => {
    // 三间房：停掉一间后仍有 2 间，刚好够 2 条需求
    const roomType = await createRoomType('三间房型')
    const roomA = await createRoom(roomType.id)
    const roomB = await createRoom(roomType.id)
    const roomC = await createRoom(roomType.id)

    // A 上一条已入住（占 1 间供给），另有 1 条未分房需求
    const stay = await reserve(roomType.id, 404, 406)
    await checkIn(stay.id, roomA.id)
    await reserve(roomType.id, 404, 406)

    // 变更后仍可用 A、B 两间：需求 2（A 上的入住 + 1 条未分房），供给 2
    // 若实现把"已分房的占用"既算需求又扣供给，就会得出供给 1 而错误拒绝
    const disabled = await patchRoom(roomC.id, { enabled: false })
    assert.equal(disabled.status, 200, JSON.stringify(disabled.body))
    assert.equal(disabled.body.enabled, false)

    // 再减一间只剩 A：供给 1 < 需求 2，必须 409
    // 这条反向断言证明上一步的 200 不是"校验被整体关掉"造成的
    const stillThere = await patchRoom(roomB.id, { maintenance: true })
    assert.equal(stillThere.status, 409, '再减一间后只剩 A，仍有 2 条需求')
    assert.equal(stillThere.body.code, 'INVALID_STATE')
  })

  // 用例 3：日期不重叠时不能被当成同时占用（修复"误拒"缺陷）
  test('两笔日期不重叠的预订 + 2 间房：停用其中一间返回 200（旧口径会误拒）', async () => {
    const roomType = await createRoomType('不重叠房型')
    const roomX = await createRoom(roomType.id)
    const roomY = await createRoom(roomType.id)

    // 第一笔入住到 X（410–411），第二笔在 415–416（与第一笔完全不重叠）
    const first = await reserve(roomType.id, 410, 411)
    await checkIn(first.id, roomX.id)
    await reserve(roomType.id, 415, 416)

    // 停用 Y 后供给 1（X），而任一晚的需求都只有 1 → 应放行
    // 旧实现用"总需求 2 > 供给 1"会误判为 409，这条用例专门锁住该回归
    const disabled = await patchRoom(roomY.id, { enabled: false })
    assert.equal(disabled.status, 200, `日期不重叠时供给 1 仍够：${JSON.stringify(disabled.body)}`)
    assert.equal(disabled.body.enabled, false)
  })

  // 用例 4：两笔不重叠的「未分房」预订同样不该被全局计数误拒
  test('两笔不重叠的未分房预订 + 2 间房：置维修返回 200（全局计数会算成 2 > 1）', async () => {
    const roomType = await createRoomType('不重叠未分房房型')
    // 第一间房留作唯一供给（不入住），第二间房是待下线的对象
    await createRoom(roomType.id)
    const roomY = await createRoom(roomType.id)

    // 两笔都不分房，日期分别 420–421 与 425–426
    await reserve(roomType.id, 420, 421)
    await reserve(roomType.id, 425, 426)

    // 逐晚校验下每晚需求都是 1、供给 1 → 放行
    const maintained = await patchRoom(roomY.id, { maintenance: true })
    assert.equal(maintained.status, 200, JSON.stringify(maintained.body))
    assert.equal(maintained.body.maintenance, true)
  })

  // 用例 5：上下边界——唯一可售房不能被下线，但有两间时可以下线一间
  test('仅 1 间可用房 + 1 条未分房预订：停用唯一房间 409，有 2 间时 200', async () => {
    // 单间房型：停用唯一房间 → 供给 0 < 需求 1
    const singleType = await createRoomType('单间房型')
    const onlyRoom = await createRoom(singleType.id)
    await reserve(singleType.id, 430, 432)

    const blocked = await patchRoom(onlyRoom.id, { enabled: false })
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.code, 'INVALID_STATE')
    // 指出冲突日期 430
    assert.match(blocked.body.message ?? '', new RegExp(day(430)))

    // 双间房型：停用其中一间后仍有 1 间，刚好够
    const pairType = await createRoomType('双间房型')
    const firstRoom = await createRoom(pairType.id)
    const secondRoom = await createRoom(pairType.id)
    await reserve(pairType.id, 430, 432)

    const allowed = await patchRoom(secondRoom.id, { enabled: false })
    assert.equal(allowed.status, 200, '剩余 1 间仍能安置那 1 条未分房预订')
    assert.equal(allowed.body.enabled, false)

    // 再停用剩下那一间：供给 0，必须 409
    const blockedSecond = await patchRoom(firstRoom.id, { enabled: false })
    assert.equal(blockedSecond.status, 409, '最后一间可用房不能停用')
  })

  // 用例 6：房间已被活跃预订绑定时，直接拒（回归：不能靠库存数量蒙过）
  test('停用有绑定房间的活跃预订的房间 409（回归）', async () => {
    const roomType = await createRoomType('已绑定房型')
    const roomA = await createRoom(roomType.id)
    // 第二间房存在，让"供给数量"看起来充足，从而暴露"只看数量不看绑定"的旧缺陷
    await createRoom(roomType.id)

    // 让 A 承载一条已入住记录（房间被硬绑定）
    const stay = await reserve(roomType.id, 435, 437)
    await checkIn(stay.id, roomA.id)

    // 停用 A：即使还有一间空房，也不能把已入住的房间下线
    const blocked = await patchRoom(roomA.id, { enabled: false })
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.code, 'INVALID_STATE')
    // 原因应指向"有预订/入住"，让运营知道要先处理住客
    assert.match(blocked.body.message ?? '', /预订|入住/)

    // 置维修同样被拦：维修意味着房间不可用，与停用等价
    const maintained = await patchRoom(roomA.id, { maintenance: true })
    assert.equal(maintained.status, 409)
    assert.equal(maintained.body.code, 'INVALID_STATE')
  })

  // 用例 7：两种"退出可售池"的方式必须完全等价（含文案一致）
  test('enabled=false 与 maintenance=true 行为一致：同场景都因库存不足 409，房间状态不变', async () => {
    const roomType = await createRoomType('口径一致房型')
    const roomA = await createRoom(roomType.id)
    const roomB = await createRoom(roomType.id)

    // A 已入住 + 1 条同晚未分房预订 → 需求 2，供给 2；去掉 B 后供给 1 → 必拒
    const stay = await reserve(roomType.id, 440, 442)
    await checkIn(stay.id, roomA.id)
    await reserve(roomType.id, 440, 442)

    // 对同一间房分别用 maintenance 与 enabled 触发校验
    const byMaintenance = await patchRoom(roomB.id, { maintenance: true })
    const byEnabled = await patchRoom(roomB.id, { enabled: false })

    // 两个请求都应得到同一结果与同一错误码
    assert.equal(byMaintenance.status, byEnabled.status, '两种退出库存的方式必须同样判断')
    assert.equal(byMaintenance.status, 409)
    assert.equal(byMaintenance.body.code, byEnabled.body.code)
    assert.equal(byMaintenance.body.code, 'INVALID_STATE')
    // 文案也必须一致：若两处各自硬编码提示，很容易出现口径漂移
    assert.equal(byMaintenance.body.message, byEnabled.body.message, '两种口径的文案一致')

    // 失败请求不能落库：读回房间确认 enabled/maintenance 都未改变
    const rooms = await manager.request<{ items: Room[] }>('GET', '/admin/rooms', {
      query: 'pageSize=100',
    })
    assert.equal(rooms.status, 200)
    const kept = rooms.body.items.find((item) => item.id === roomB.id)
    assert.equal(kept?.enabled, true, '被拒绝的变更不能落库')
    assert.equal(kept?.maintenance, false)
  })

  // 用例 8：换房型 + 退出库存＝同时减少两侧供给，旧房型不足必须拦
  test('原房型仅 1 间可用 + 1 条未分房预订：把该房间改到别的房型并停用返回 409', async () => {
    // 旧房型只有这一间房，新房型是空的
    const oldType = await createRoomType('换房型-旧单间')
    const newType = await createRoomType('换房型-新空型')
    const onlyRoom = await createRoom(oldType.id)
    await reserve(oldType.id, 450, 452)

    // 房间离开旧房型后旧房型一间可用房都不剩，那条未分房预订就无处安置
    // 注意：这个场景"新房型"是变好的（多了一间），只看新房型会误放行
    const blocked = await patchRoom(onlyRoom.id, { roomTypeId: newType.id, enabled: false })
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body))
    assert.equal(blocked.body.code, 'INVALID_STATE')
    assert.match(blocked.body.message ?? '', new RegExp(day(450)), 'message 要指出具体日期')
    assert.match(blocked.body.message ?? '', /库存|入住/)
    // 错误信息应指明是哪个房型不足，运营才知道去哪里加房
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

  // 用例 9：换房型 + 退出库存，但旧房型仍够用 → 放行
  test('原房型 2 间可用 + 1 条未分房预订：把其中一间改到别的房型并停用返回 200', async () => {
    const oldType = await createRoomType('换房型-旧双间')
    const newType = await createRoomType('换房型-新空型2')
    // 旧房型两间房，其中一间将被移走
    await createRoom(oldType.id)
    const movingRoom = await createRoom(oldType.id)
    await reserve(oldType.id, 455, 457)

    // 变更后旧房型仍剩 1 间，需求也是 1，够安置
    const changed = await patchRoom(movingRoom.id, { roomTypeId: newType.id, enabled: false })
    assert.equal(changed.status, 200, JSON.stringify(changed.body))
    assert.equal(changed.body.roomTypeId, newType.id)
    assert.equal(changed.body.enabled, false)

    // 旧房型只剩 1 间可用，再停用最后一间就该 409
    // 通过查询接口动态找出"最后那间可用房"，避免依赖创建顺序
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

  // 用例 10：换房型但保持启用 → 新房型库存增加，旧房型库存减少（双向生效）
  test('改房型但保持启用：200，且新房型库存增加（随后能多接一单）', async () => {
    const oldType = await createRoomType('换房型-旧房源型')
    const newType = await createRoomType('换房型-新房源型')
    // 旧房型两间，其中一间将迁到新房型
    await createRoom(oldType.id)
    const movingRoom = await createRoom(oldType.id)

    // 只改 roomTypeId，不改 enabled：应 200，且房间仍是可用状态
    const changed = await patchRoom(movingRoom.id, { roomTypeId: newType.id })
    assert.equal(changed.status, 200, JSON.stringify(changed.body))
    assert.equal(changed.body.roomTypeId, newType.id)
    assert.equal(changed.body.enabled, true)
    assert.equal(changed.body.maintenance, false)

    // 新房型原先没有任何房间，变更后可以接一单
    // 用下单成功来证明"库存真的增加了"，而不是只看字段变更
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

    // 第二单超出旧房型剩余库存（1 间）→ 409 INVENTORY_CONFLICT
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

  // 用例 11：非可售字段的修改不应触发库存校验（避免"改个房号都被拒"）
  test('只改房号 / 楼层等非可售字段：不做库存校验，不会误判为 409', async () => {
    const roomType = await createRoomType('仅改房号房型')
    const onlyRoom = await createRoom(roomType.id)
    // 该房型正好住满（1 间可用 + 1 条未分房预订），但改房号不影响可售房量
    await reserve(roomType.id, 470, 471)

    // 只改房号与楼层：房间仍在可售池里，库存没变，应 200
    roomNumberCounter += 1
    const renamed = await patchRoom(onlyRoom.id, {
      roomNumber: `${roomNumberCounter}`,
      floor: '7',
    })
    assert.equal(renamed.status, 200, `改房号不该被库存校验拦下：${JSON.stringify(renamed.body)}`)
    assert.equal(renamed.body.roomNumber, `${roomNumberCounter}`)
    assert.equal(renamed.body.floor, '7')
    // 关键：enabled 保持 true，说明没有被顺带改坏
    assert.equal(renamed.body.enabled, true)

    // 房型未变且仍启用：同样不受影响（回归）
    // 把 roomTypeId 改成同一个值，等价于"无变化"，不应触发库存校验
    const sameType = await patchRoom(onlyRoom.id, { roomTypeId: roomType.id })
    assert.equal(sameType.status, 200, JSON.stringify(sameType.body))
    assert.equal(sameType.body.roomTypeId, roomType.id)

    // 相比之下，真正退出库存的停用仍会被拦下
    // 这条对比断言证明前两次 200 不是因为校验整体失效
    const blocked = await patchRoom(onlyRoom.id, { enabled: false })
    assert.equal(blocked.status, 409, '唯一可用房不能停用')
    assert.equal(blocked.body.code, 'INVALID_STATE')
  })

  // 用例 12：校验失败必须整体不落库（同一事务里其它字段也不能被部分写入）
  test('换房型失败的请求不改库：roomTypeId 与 enabled 保持原值', async () => {
    const oldType = await createRoomType('换房型-回滚型')
    const newType = await createRoomType('换房型-回滚新')
    const onlyRoom = await createRoom(oldType.id)
    await reserve(oldType.id, 465, 467)

    // 一个请求里同时改 4 个字段：若实现"先更新后校验"或分步提交，
    // 就可能出现 roomNumber/floor 已改而 roomTypeId 未改的中间状态
    const blocked = await patchRoom(onlyRoom.id, {
      roomTypeId: newType.id,
      enabled: false,
      roomNumber: '滚动房号',
      floor: '8',
    })
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.code, 'INVALID_STATE')

    // 读回房间：四个字段都必须保持原值，证明请求被整体回滚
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
    // 用 reserve(-3, -1) 构造"前天入住、隔天就该退"的区间，再立即入住，
    // 于是该房间的计划区间已经过去，但 status 仍是 checked_in（真实逾期场景）
    async function checkInOverdue(roomTypeId: string, roomId: string): Promise<void> {
      const overdue = await reserve(roomTypeId, -3, -1)
      await checkIn(overdue.id, roomId)
    }

    // 逾期占用必须计入今天的需求，因此减少同类房供给要拦
    test('逾期在住 A + 今天待入住：把 B 置维修 409，message 含今天', async () => {
      const roomType = await createRoomType('逾期在住-双间')
      const roomA = await createRoom(roomType.id)
      const roomB = await createRoom(roomType.id)

      // A 逾期在住（实际占用到今天），另有 1 条今天入住的需求
      await checkInOverdue(roomType.id, roomA.id)
      await reserve(roomType.id, 0, 1)

      // 把 B 置维修：供给降为 1，而今晚需求是 2 → 409
      const blocked = await patchRoom(roomB.id, { maintenance: true })
      assert.equal(
        blocked.status,
        409,
        `A 逾期未退仍占着一间房，再减 B 会让今天入住的客人无房：${JSON.stringify(blocked.body)}`,
      )
      assert.equal(blocked.body.code, 'INVALID_STATE')
      // 冲突日期必须是"今天"（因为逾期占用把窗口延长到了今天）
      assert.match(blocked.body.message ?? '', new RegExp(day(0)), 'message 要指出今天')
      assert.match(blocked.body.message ?? '', /库存|入住/)

      // 停用是另一种退出库存的方式，同口径也要拦
      const disabledAttempt = await patchRoom(roomB.id, { enabled: false })
      assert.equal(disabledAttempt.status, 409, JSON.stringify(disabledAttempt.body))
      assert.equal(disabledAttempt.body.code, 'INVALID_STATE')
      assert.match(disabledAttempt.body.message ?? '', new RegExp(day(0)))
    })

    // 供给仍然够时不能误拒（防止修复过度导致一律 409）
    test('逾期在住 A + 今天待入住 + 3 间房：把空闲的 C 置维修 200，客人仍住得进 B', async () => {
      const roomType = await createRoomType('逾期在住-三间')
      const roomA = await createRoom(roomType.id)
      const roomB = await createRoom(roomType.id)
      const roomC = await createRoom(roomType.id)

      await checkInOverdue(roomType.id, roomA.id)
      // 保存今天那笔待入住预订，稍后用它证明"确实还住得进去"
      const pending = await reserve(roomType.id, 0, 1)

      // 变更后仍有 A、B 两间：需求 2（A 上的逾期在住 + 1 条今天的待入住），供给 2
      const maintained = await patchRoom(roomC.id, { maintenance: true })
      assert.equal(maintained.status, 200, `供给仍够时不该误拒：${JSON.stringify(maintained.body)}`)
      assert.equal(maintained.body.maintenance, true)

      // 供给真的够：今天那笔预订能落到 B 上
      // 这是最有力的证明——不仅接口放行，业务上也确实能安排住客
      await checkIn(pending.id, roomB.id)
    })

    // 没有今天的需求时，逾期占用只占自己那一间，多余的房间可以下线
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

    // 逾期占用所在的那间房本身不能下线（绑定预订拦截优先于库存数量）
    test('逾期在住 A + 今天待入住：把 A 所在房间置维修 409（绑定预订拦截）', async () => {
      const roomType = await createRoomType('逾期在住-绑定房')
      const roomA = await createRoom(roomType.id)
      // 第二间空房存在，使"数量上够"——从而确保拦截理由只能来自"该房间被绑定"
      await createRoom(roomType.id)

      await checkInOverdue(roomType.id, roomA.id)
      await reserve(roomType.id, 0, 1)

      const blocked = await patchRoom(roomA.id, { maintenance: true })
      assert.equal(blocked.status, 409, JSON.stringify(blocked.body))
      assert.equal(blocked.body.code, 'INVALID_STATE')
      assert.match(blocked.body.message ?? '', /预订|入住/)

      // 停用同样被拦：不能把还在住人的房间从可售池里摘掉
      const disabled = await patchRoom(roomA.id, { enabled: false })
      assert.equal(disabled.status, 409, '绑定了逾期在住记录的房间同样不能停用')
      assert.equal(disabled.body.code, 'INVALID_STATE')
    })

    // 被拒绝的组合变更（同时改两个状态字段）同样不能有部分落库
    test('逾期在住 A 与今天待入住重叠在今晚：直接把 B 置维修的尝试不改库（回归）', async () => {
      const roomType = await createRoomType('逾期在住-不改库')
      const roomA = await createRoom(roomType.id)
      const roomB = await createRoom(roomType.id)

      await checkInOverdue(roomType.id, roomA.id)
      // 今天入住、住 2 晚：与逾期占用在今晚重叠，需求更高
      await reserve(roomType.id, 0, 2)

      // 一个请求同时置维修 + 停用：必须整体失败
      const blocked = await patchRoom(roomB.id, { maintenance: true, enabled: false })
      assert.equal(blocked.status, 409)
      assert.equal(blocked.body.code, 'INVALID_STATE')

      // 读回确认两个字段都未被写入
      const rooms = await manager.request<{ items: Room[] }>('GET', '/admin/rooms', {
        query: 'pageSize=100',
      })
      const kept = rooms.body.items.find((item) => item.id === roomB.id)
      assert.equal(kept?.maintenance, false, '被拒绝的变更不能落库')
      assert.equal(kept?.enabled, true)
    })
  })
})
