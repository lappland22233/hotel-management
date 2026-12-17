/*
 * 预订全流程与状态机测试。
 *
 * 测试目标：
 *   验证 `/admin/reservations` 的完整生命周期——创建（幂等）、办理入住、退房、取消、修改，
 *   以及状态机、房型库存、日期/人数校验、房态看板联动与列表字段裁剪。
 *
 * 覆盖场景：
 *   1. 写操作必须带 Idempotency-Key，缺失即 400；
 *   2. 幂等重放：同键同体返回首次结果且不新增记录；同键不同体 409 IDEMPOTENCY_CONFLICT；
 *   3. 入住/退房联动：入住后看板显示 occupied；退房后房间转 needs_cleaning，
 *      未清洁的房间不能再入住（409 ROOM_UNAVAILABLE），清洁后恢复 available；
 *   4. 状态机：已入住不可修改、已退房不可再退房、已取消不可再取消，均 409 INVALID_STATE；
 *   5. 房型库存：可售量 = 启用房间数，超出即 409 INVENTORY_CONFLICT，取消后名额释放；
 *   6. 日期与人数校验：离店不晚于入住、人数超容量都 400 VALIDATION_ERROR；
 *   7. 待入住预订可 PATCH，且只改请求里提供的字段；
 *   8. 列表按状态筛选、起止过滤参数校验、列表省略联系电话而详情包含；
 *   9. 回归：前一位住客未退房时，即使日期区间不重叠，同一房间也不能再入住
 *      （防止数据库出现两条 checked_in）。
 *
 * 隔离策略：各用例使用互不重叠的日期区间（day(38)、day(40)、day(60)、day(80)…），
 * 避免相互影响房型库存；日期一律用「今天 + offset」生成，不写死，避免跨天失败。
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

// 分页响应结构
interface PageBody<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

// 统一错误响应体
interface ErrorBody {
  code: string
  message: string
}

// 管理端房间：cleaningStatus 是入住前置条件之一
interface Room {
  id: string
  roomNumber: string
  roomTypeId: string
  floor: string
  enabled: boolean
  maintenance: boolean
  cleaningStatus: 'clean' | 'needs_cleaning'
}

// 房态看板条目：status 取 available / occupied / needs_cleaning 等
interface RoomStatusItem {
  roomId: string
  roomNumber: string
  roomTypeId: string
  floor: string
  status: string
}

// 管理端房型：capacity 用于人数超限校验
interface AdminRoomType {
  id: string
  name: string
  capacity: number
}

// 预订列表项：注意不含 contactPhone（列表做了字段裁剪）
interface ReservationSummary {
  id: string
  roomTypeId: string
  checkinDate: string
  checkoutDate: string
  guestCount: number
  contactName: string
  status: string
  roomId: string | null
  createdAt: string
  updatedAt: string
}

// 预订详情：在摘要基础上多出联系电话
interface Reservation extends ReservationSummary {
  contactPhone: string
}

// 构造请求体时允许任意字段覆盖，故用宽松的字典类型
type ReservationBody = Record<string, unknown>

/**
 * 预订全流程与状态机。
 * 覆盖幂等键、入住退房与房态联动、状态机约束、房型库存、日期校验与列表字段裁剪。
 * 各用例使用互不重叠的日期区间，避免相互影响库存。
 */
describe('预订全流程与状态机', () => {
  // 临时数据目录
  let dir = ''
  // 服务关闭函数
  let close: () => Promise<void>
  // 服务基地址
  let baseUrl = ''
  // 共用的已登录客户端（manager：具备预订全部操作权限）
  let staff: Client
  // 门店时区下的今天
  let today = ''
  // 日期加减工具
  let addDays: (date: string, days: number) => string

  /** 以「今天 + offset」的方式生成酒店时区日历日，不写死日期。 */
  // 好处：测试永不过期；且与后端计算"今天"的口径（门店时区）保持一致
  function day(offset: number): string {
    return addDays(today, offset)
  }

  // 生成合法预订请求体：默认 deluxe-king、2 晚、2 人，可用 overrides 覆盖任意字段
  // 用展开 overrides 让各用例只写差异，避免重复样板
  function reservationBody(overrides: ReservationBody = {}): ReservationBody {
    return {
      roomTypeId: 'deluxe-king',
      checkinDate: day(40),
      checkoutDate: day(42),
      guestCount: 2,
      contactName: '测试住客',
      contactPhone: '13800000000',
      ...overrides,
    }
  }

  // 拉取一页列表（默认 pageSize=100，尽量一次取全便于断言）
  async function listAll<T>(path: string, query = 'pageSize=100'): Promise<PageBody<T>> {
    const response = await staff.request<PageBody<T>>('GET', path, { query })
    assert.equal(response.status, 200, `${path} 查询失败`)
    return response.body
  }

  /**
   * 取一间该房型下可入住、且在看板上确实空闲的房间。
   * 除了启用/未维修/已清洁，还要排除看板上 non-available 的房间。
   *
   * 看板按**实际占用窗口**判断入住中（提前入住从今天起算），同一间房在「查询日」空闲、
   * 但今天还住着人时仍不能办理入住（`hasOccupyingStay` 与日期无关）。这里的用例都在
   * 「今天」就办理入住，所以必须同时要求 `stayDate` 与今天都空闲，否则会挑到在住房间。
   */
  // 参数说明：
  //   roomTypeId —— 目标房型（决定房间属于哪个房型）
  //   stayDate   —— 计划入住日，用于查询该日的房态看板
  // 返回值：满足全部条件的房间（找不到就让断言失败，避免后续用 undefined 继续执行）
  async function findCleanRoom(roomTypeId: string, stayDate: string): Promise<Room> {
    // 并行拉三份数据：房间静态属性、入住日看板、（必要时）今天的看板
    const [rooms, board, todayBoard] = await Promise.all([
      listAll<Room>('/admin/rooms'),
      listAll<RoomStatusItem>('/admin/room-status', `date=${stayDate}&pageSize=100`),
      // 入住日就是今天时无需重复查询，省一次请求；否则追加"今天"的看板
      stayDate === today
        ? undefined
        : listAll<RoomStatusItem>('/admin/room-status', `date=${today}&pageSize=100`),
    ])
    // 入住日看板上标记为 available 的房间 id 集合
    const idleRoomIds = new Set(
      board.items.filter((item) => item.status === 'available').map((item) => item.roomId),
    )
    // 今天看板上 available 的房间 id 集合（todayBoard 缺失时退化为使用 board）
    const freeNowIds = new Set(
      (todayBoard?.items ?? board.items)
        .filter((item) => item.status === 'available')
        .map((item) => item.roomId),
    )
    // 同时满足：房型匹配、启用、未维修、已清洁、入住日空闲、今天空闲
    const room = rooms.items.find(
      (item) =>
        item.roomTypeId === roomTypeId &&
        item.enabled &&
        !item.maintenance &&
        item.cleaningStatus === 'clean' &&
        idleRoomIds.has(item.id) &&
        freeNowIds.has(item.id),
    )
    // 找不到合适房间说明前置数据被污染，直接失败并说明房型，便于排查
    assert.ok(room, `未找到 ${roomTypeId} 的可入住房间`)
    return room
  }

  // 查询某房间在某天的看板状态（返回 undefined 表示该房间不在看板里）
  async function roomStatusOn(date: string, roomId: string): Promise<string | undefined> {
    const page = await listAll<RoomStatusItem>('/admin/room-status', `date=${date}&pageSize=100`)
    return page.items.find((item) => item.roomId === roomId)?.status
  }

  // 准备：隔离库 → 迁移 → 播种 → 起服务 → 计算日期基准 → 登录经理
  before(async () => {
    dir = prepareEnv()
    const [{ createApp }, { runMigrations }, { seedDemoData }, dates] = await Promise.all([
      import('../src/app.ts'),
      import('../src/db/migrate.ts'),
      import('../src/db/seed.ts'),
      import('../src/lib/date.ts'),
    ])
    // 建表到最新版本（预订表含 checked_in_date 等列）
    runMigrations()
    // 播种演示数据：deluxe-king / family-room / executive-suite 等房型与房间
    seedDemoData()
    const server = await startServer(createApp())
    close = server.close
    baseUrl = server.baseUrl
    // 统一以门店时区的"今天"为基准，避免 UTC 与本地日期跨天导致区间校验失败
    today = dates.todayInHotelTimeZone()
    addDays = dates.addDays
    // 入住/退房用例共用的远期窗口（50 天后入住，住 2 晚），提前算好
    stayCheckinDate = addDays(today, 50)
    stayCheckoutDate = addDays(today, 52)

    // 登录经理：具备预订与房态的完整权限
    staff = createClient(baseUrl)
    const session = await login(staff, 'manager', 'Manager@2026')
    assert.equal(session.status, 200)
  })

  // 收尾清理
  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  // 用例 1：幂等键是写操作的强制要求
  test('缺少 Idempotency-Key 的创建请求返回 400 VALIDATION_ERROR', async () => {
    // 故意不传 idempotencyKey：预订创建属于"会产生副作用"的写操作，
    // 若不强制幂等键，网络重试就会重复建单，因此后端应直接拒绝
    const response = await staff.request<ErrorBody>('POST', '/admin/reservations', {
      body: reservationBody({ checkinDate: day(38), checkoutDate: day(39) }),
    })
    assert.equal(response.status, 400)
    assert.equal(response.body.code, 'VALIDATION_ERROR')
  })

  // 用例 2：幂等重放——同键同体应返回首次结果，且不产生新记录
  test('创建返回 201，同键同体重放原样返回且不新增记录', async () => {
    // 同一个 key 用两次
    const key = nextIdempotencyKey('reservation-create')
    // 同一份请求体（注意用同一对象，确保序列化结果完全一致）
    const body = reservationBody({ checkinDate: day(40), checkoutDate: day(42) })

    const created = await staff.request<Reservation>('POST', '/admin/reservations', {
      body,
      idempotencyKey: key,
    })
    // 201 Created：首次创建成功
    assert.equal(created.status, 201)
    // 新建预订初始状态为 reserved（尚未分配房间）
    assert.equal(created.body.status, 'reserved')
    // 未办理入住时 roomId 为 null：房间在 check-in 时才确定
    assert.equal(created.body.roomId, null)
    // 详情响应含联系电话（列表则不含，后面有用例验证裁剪）
    assert.equal(created.body.contactPhone, '13800000000')

    // 记录重放前的总数，作为"没有新增记录"的基线
    const totalAfterCreate = (await listAll<ReservationSummary>('/admin/reservations')).total

    // 用同键同体重放：服务端应直接回放首次响应
    const replay = await staff.request<Reservation>('POST', '/admin/reservations', {
      body,
      idempotencyKey: key,
    })
    // 状态码与首次一致（201 而非 200），保证客户端重试逻辑不需要区分
    assert.equal(replay.status, created.status)
    // 返回的是同一笔预订的 id，而不是新建了一条
    assert.equal(replay.body.id, created.body.id)

    // 总数不变：这是幂等的关键——数据库里不会多出一条预订单
    const totalAfterReplay = (await listAll<ReservationSummary>('/admin/reservations')).total
    assert.equal(totalAfterReplay, totalAfterCreate)
  })

  // 用例 3：同键不同体属于客户端错误（键被复用于不同业务）
  test('同键不同体返回 409 IDEMPOTENCY_CONFLICT', async () => {
    const key = nextIdempotencyKey('reservation-conflict')
    const body = reservationBody({ checkinDate: day(43), checkoutDate: day(44) })

    // 首次创建成功
    const created = await staff.request<Reservation>('POST', '/admin/reservations', {
      body,
      idempotencyKey: key,
    })
    assert.equal(created.status, 201)

    // 用同一个 key 但改了 guestCount（请求体哈希不同）：必须 409
    // 若返回首次结果，客户端会误以为"改人数生效了"，实际数据没变
    const conflict = await staff.request<ErrorBody>('POST', '/admin/reservations', {
      body: { ...body, guestCount: 1 },
      idempotencyKey: key,
    })
    assert.equal(conflict.status, 409)
    assert.equal(conflict.body.code, 'IDEMPOTENCY_CONFLICT')
  })

  // 入住/退房用例共享同一笔在住预订，按顺序执行。
  // 说明：node:test 默认按声明顺序串行执行同一 describe 内的 test，
  // 因此可以靠这些外层变量在用例之间传递状态（真实项目里应尽量避免，此处为覆盖状态迁移链）
  let stayReservationId = ''
  let stayRoomId = ''
  let stayCheckinDate = ''
  let stayCheckoutDate = ''

  // 用例 4：办理入住 + 看板联动
  test('办理入住返回 200，房态看板按入住日显示 occupied', async () => {
    // 先建一笔远期预订（50 天后），避免与其它用例的日期区间重叠
    const created = await staff.request<Reservation>('POST', '/admin/reservations', {
      body: reservationBody({
        roomTypeId: 'deluxe-king',
        checkinDate: stayCheckinDate,
        checkoutDate: stayCheckoutDate,
      }),
      idempotencyKey: nextIdempotencyKey('stay-create'),
    })
    assert.equal(created.status, 201)

    // 挑一间该房型下当前可入住的干净房间
    const room = await findCleanRoom('deluxe-king', stayCheckinDate)
    // 办理入住：需要指定具体房间，且仍然要求幂等键
    const checkIn = await staff.request<Reservation>(
      'POST',
      `/admin/reservations/${created.body.id}/check-in`,
      { body: { roomId: room.id }, idempotencyKey: nextIdempotencyKey('stay-checkin') },
    )
    assert.equal(checkIn.status, 200)
    // 状态迁移到 checked_in
    assert.equal(checkIn.body.status, 'checked_in')
    // 房间已绑定到该预订
    assert.equal(checkIn.body.roomId, room.id)
    // 入住响应返回完整详情（含联系电话），供前台核对住客信息
    assert.ok(checkIn.body.contactPhone.length > 0)

    // 保存状态给后续"退房"用例使用
    stayReservationId = created.body.id
    stayRoomId = room.id

    // 关键联动：看板在入住日必须显示该房间 occupied
    assert.equal(await roomStatusOn(stayCheckinDate, stayRoomId), 'occupied')
  })

  // 用例 5：退房 → 房间待清洁 → 未清洁不可入住 → 清洁后恢复
  test('退房返回 200 并置房间待清洁，同房间再次入住返回 409，确认清洁后房态恢复可用', async () => {
    // 前置状态检查：本用例依赖上一用例留下的在住预订
    // 若为空说明上一个用例失败，这里给出明确原因而不是让请求发出 404
    assert.ok(stayReservationId !== '' && stayRoomId !== '', '退房用例依赖入住用例的前置状态')

    const checkOut = await staff.request<Reservation>(
      'POST',
      `/admin/reservations/${stayReservationId}/check-out`,
      { idempotencyKey: nextIdempotencyKey('stay-checkout') },
    )
    assert.equal(checkOut.status, 200)
    // 状态迁移到 checked_out
    assert.equal(checkOut.body.status, 'checked_out')

    // 退房会把房间标记为 needs_cleaning——这是客房清洁流程的起点
    const rooms = await listAll<Room>('/admin/rooms')
    assert.equal(rooms.items.find((item) => item.id === stayRoomId)?.cleaningStatus, 'needs_cleaning')

    // 再建一笔同房型同区间的预订，用于验证"未清洁不可入住"
    const another = await staff.request<Reservation>('POST', '/admin/reservations', {
      body: reservationBody({
        roomTypeId: 'deluxe-king',
        checkinDate: stayCheckinDate,
        checkoutDate: stayCheckoutDate,
        contactName: '后到住客',
      }),
      idempotencyKey: nextIdempotencyKey('stay-second-create'),
    })
    assert.equal(another.status, 201)

    // 尝试住进那间"待清洁"的房间：必须 409 ROOM_UNAVAILABLE
    // 否则客人会住进未打扫的房间（真实业务事故）
    const blocked = await staff.request<ErrorBody>(
      'POST',
      `/admin/reservations/${another.body.id}/check-in`,
      {
        body: { roomId: stayRoomId },
        idempotencyKey: nextIdempotencyKey('stay-second-checkin'),
      },
    )
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.code, 'ROOM_UNAVAILABLE')

    // 保洁确认清洁：cleaningStatus 回到 clean
    const cleaned = await staff.request<Room>('POST', `/admin/rooms/${stayRoomId}/mark-clean`)
    assert.equal(cleaned.status, 200)
    assert.equal(cleaned.body.cleaningStatus, 'clean')

    // 清洁后看板恢复 available：证明房态是由清洁状态驱动的，不是一次性标记
    assert.equal(await roomStatusOn(stayCheckinDate, stayRoomId), 'available')
  })

  // 用例 6：状态机的非法迁移必须被拒绝
  test('状态机：已入住不可修改，已退房不可再退房，已取消不可再取消', async () => {
    // 已入住 PATCH → 409
    // 建一笔 60 天后的预订并入住，得到 checked_in 状态的样本
    const created = await staff.request<Reservation>('POST', '/admin/reservations', {
      body: reservationBody({ checkinDate: day(60), checkoutDate: day(62) }),
      idempotencyKey: nextIdempotencyKey('state-create'),
    })
    assert.equal(created.status, 201)

    // 挑一间 60 天后可入住的房间
    const room = await findCleanRoom('deluxe-king', day(60))
    const checkIn = await staff.request<Reservation>(
      'POST',
      `/admin/reservations/${created.body.id}/check-in`,
      { body: { roomId: room.id }, idempotencyKey: nextIdempotencyKey('state-checkin') },
    )
    assert.equal(checkIn.status, 200)

    // 已入住后修改（改人数）：预约内容已"生效"，不允许再改，应 409 INVALID_STATE
    const patch = await staff.request<ErrorBody>('PATCH', `/admin/reservations/${created.body.id}`, {
      body: { guestCount: 1 },
    })
    assert.equal(patch.status, 409)
    assert.equal(patch.body.code, 'INVALID_STATE')

    // 已退房再退房 → 409
    // 先正常退房，把状态推进到 checked_out
    const checkOut = await staff.request<Reservation>(
      'POST',
      `/admin/reservations/${created.body.id}/check-out`,
      { idempotencyKey: nextIdempotencyKey('state-checkout') },
    )
    assert.equal(checkOut.status, 200)

    // 重复退房：不能再次结算（否则可能重复生成账单/重复释放库存）
    const checkOutAgain = await staff.request<ErrorBody>(
      'POST',
      `/admin/reservations/${created.body.id}/check-out`,
      { idempotencyKey: nextIdempotencyKey('state-checkout-again') },
    )
    assert.equal(checkOutAgain.status, 409)
    assert.equal(checkOutAgain.body.code, 'INVALID_STATE')

    // 已取消再取消 → 409
    // 建一笔新预订并取消，得到 cancelled 状态的样本
    const cancellable = await staff.request<Reservation>('POST', '/admin/reservations', {
      body: reservationBody({ checkinDate: day(70), checkoutDate: day(71) }),
      idempotencyKey: nextIdempotencyKey('state-cancel-create'),
    })
    assert.equal(cancellable.status, 201)

    const cancelled = await staff.request<Reservation>(
      'POST',
      `/admin/reservations/${cancellable.body.id}/cancel`,
      { idempotencyKey: nextIdempotencyKey('state-cancel') },
    )
    assert.equal(cancelled.status, 200)
    assert.equal(cancelled.body.status, 'cancelled')

    // 重复取消：不能重复释放库存（否则同一个名额会被"卖"两次）
    const cancelAgain = await staff.request<ErrorBody>(
      'POST',
      `/admin/reservations/${cancellable.body.id}/cancel`,
      { idempotencyKey: nextIdempotencyKey('state-cancel-again') },
    )
    assert.equal(cancelAgain.status, 409)
    assert.equal(cancelAgain.body.code, 'INVALID_STATE')

    // 清理现场：该房间退房后为待清洁，恢复为干净以便后续用例挑房
    await staff.request('POST', `/admin/rooms/${room.id}/mark-clean`)
  })

  // 用例 7：房型库存（超卖保护与名额释放）
  test('房型库存：可售量等于启用房间数，取消后可再售', async () => {
    const roomTypeId = 'family-room'
    // 先算出该房型的"可售量"：启用房间数（维修中的房间不计入库存）
    const rooms = await listAll<Room>('/admin/rooms')
    const capacityRooms = rooms.items.filter(
      (item) => item.roomTypeId === roomTypeId && item.enabled,
    ).length
    // 库存为 0 就无法测超卖，直接失败提示种子数据被改动
    assert.ok(capacityRooms > 0, '该房型应至少有一间启用房间')

    // 80 天后住 1 晚的窗口，避免与其它用例重叠
    const checkinDate = day(80)
    const checkoutDate = day(81)
    const createdIds: string[] = []
    // 把库存占满：循环创建与可售量相同数量的预订
    for (let index = 0; index < capacityRooms; index += 1) {
      const response = await staff.request<Reservation>('POST', '/admin/reservations', {
        body: reservationBody({
          roomTypeId,
          checkinDate,
          checkoutDate,
          guestCount: 2,
          // 联系人带序号，便于排查是哪一条失败
          contactName: `库存住客${index + 1}`,
        }),
        // 每次用不同幂等键，确保是真正的新建
        idempotencyKey: nextIdempotencyKey(`inventory-${index}`),
      })
      assert.equal(response.status, 201, `第 ${index + 1} 条预订应成功`)
      createdIds.push(response.body.id)
    }

    // 再订第 capacity+1 条：库存已耗尽，必须 409 INVENTORY_CONFLICT（防超卖）
    const overflow = await staff.request<ErrorBody>('POST', '/admin/reservations', {
      body: reservationBody({
        roomTypeId,
        checkinDate,
        checkoutDate,
        guestCount: 2,
        contactName: '超额住客',
      }),
      idempotencyKey: nextIdempotencyKey('inventory-overflow'),
    })
    assert.equal(overflow.status, 409)
    assert.equal(overflow.body.code, 'INVENTORY_CONFLICT')

    // 取消其中一条：库存应释放一个名额
    const firstId = createdIds[0]
    // 类型收窄：确认数组非空后才取下标
    assert.ok(firstId !== undefined)
    const cancelled = await staff.request<Reservation>(
      'POST',
      `/admin/reservations/${firstId}/cancel`,
      { idempotencyKey: nextIdempotencyKey('inventory-cancel') },
    )
    assert.equal(cancelled.status, 200)
    assert.equal(cancelled.body.status, 'cancelled')

    // 补位预订应成功：证明取消真的释放了库存（而不是只改了状态字段）
    const refill = await staff.request<Reservation>('POST', '/admin/reservations', {
      body: reservationBody({
        roomTypeId,
        checkinDate,
        checkoutDate,
        guestCount: 2,
        contactName: '补位住客',
      }),
      idempotencyKey: nextIdempotencyKey('inventory-refill'),
    })
    assert.equal(refill.status, 201)
  })

  // 用例 8：参数校验（日期区间与人数容量）
  test('日期与人数校验：离店日不晚于入住日、人数超房型容量均返回 400', async () => {
    // 离店日 == 入住日：0 晚的预订没有业务意义，应 400
    const sameDay = await staff.request<ErrorBody>('POST', '/admin/reservations', {
      body: reservationBody({ checkinDate: day(90), checkoutDate: day(90) }),
      idempotencyKey: nextIdempotencyKey('invalid-range'),
    })
    assert.equal(sameDay.status, 400)
    assert.equal(sameDay.body.code, 'VALIDATION_ERROR')

    // 先读出房型容量，再用"容量 + 1"构造超员请求
    const roomTypes = await listAll<AdminRoomType>('/admin/room-types')
    const deluxe = roomTypes.items.find((item) => item.id === 'deluxe-king')
    assert.ok(deluxe)

    const overCapacity = await staff.request<ErrorBody>('POST', '/admin/reservations', {
      body: reservationBody({
        roomTypeId: deluxe.id,
        checkinDate: day(92),
        checkoutDate: day(93),
        // 动态依赖房型容量，避免写死数字后与实际容量脱节
        guestCount: deluxe.capacity + 1,
      }),
      idempotencyKey: nextIdempotencyKey('invalid-guest-count'),
    })
    assert.equal(overCapacity.status, 400)
    assert.equal(overCapacity.body.code, 'VALIDATION_ERROR')
    // 冗余断言：确保错误码不是空串（例如异常处理器返回了空 body）
    assert.ok(overCapacity.body.code.length > 0)
  })

  // 用例 9：待入住状态下的部分更新
  test('待入住预订可修改，返回 200 且只改提供的字段', async () => {
    // 建一笔待入住预订（reserved），只有该状态允许 PATCH
    const created = await staff.request<Reservation>('POST', '/admin/reservations', {
      body: reservationBody({
        checkinDate: day(95),
        checkoutDate: day(96),
        contactName: '待改住客',
      }),
      idempotencyKey: nextIdempotencyKey('edit-create'),
    })
    assert.equal(created.status, 201)

    // 只提交 guestCount：期望是部分更新（PATCH 语义），其余字段保持不变
    const patched = await staff.request<Reservation>('PATCH', `/admin/reservations/${created.body.id}`, {
      body: { guestCount: 1 },
    })
    assert.equal(patched.status, 200)
    // 提交的字段被更新
    assert.equal(patched.body.guestCount, 1)
    // 未提交的字段必须原样保留：若实现是"整体替换"，这里会变成 undefined 或默认值
    assert.equal(patched.body.contactName, '待改住客')
    assert.equal(patched.body.checkinDate, created.body.checkinDate)
    assert.equal(patched.body.checkoutDate, created.body.checkoutDate)
    // 状态不因修改而改变
    assert.equal(patched.body.status, 'reserved')
  })

  // 用例 10：列表按状态筛选
  test('列表按状态筛选只返回匹配记录', async () => {
    // 前面的用例已经产生了 cancelled 记录，因此这里应能查到数据
    const page = await listAll<ReservationSummary>('/admin/reservations', 'status=cancelled&pageSize=100')
    // total > 0 确保筛选确实有数据，否则下面的循环空转、断言无意义
    assert.ok(page.total > 0, '应存在已取消的预订')
    // 一次取全时 total 应等于返回条数，若不等说明分页参数被忽略
    assert.equal(page.total, page.items.length)
    // 逐条校验状态：筛选必须在 SQL 层生效，而不是前端过滤
    for (const item of page.items) {
      assert.equal(item.status, 'cancelled')
    }
  })

  // 用例 11：列表参数校验与字段裁剪
  test('列表起止过滤校验，列表省略联系电话而详情包含', async () => {
    // checkinDateFrom 晚于 checkinDateTo：区间反了，应 400 而不是返回空列表
    // 返回空列表会让用户以为"没有数据"，掩盖了参数错误
    const invalidFilter = await staff.request<ErrorBody>('GET', '/admin/reservations', {
      query: `checkinDateFrom=${day(10)}&checkinDateTo=${day(5)}`,
    })
    assert.equal(invalidFilter.status, 400)
    assert.equal(invalidFilter.body.code, 'VALIDATION_ERROR')

    // 列表响应必须裁剪掉联系电话（客人隐私，列表页不需要）
    const page = await listAll<Record<string, unknown>>('/admin/reservations')
    assert.ok(page.items.length > 0)
    for (const item of page.items) {
      assert.equal('contactPhone' in item, false, '列表不应包含联系电话')
    }

    // 但详情接口必须包含联系电话，否则前台无法联系住客
    const first = page.items[0]
    assert.ok(first !== undefined)
    const detail = await staff.request<Reservation>(
      'GET',
      `/admin/reservations/${String(first['id'])}`,
    )
    assert.equal(detail.status, 200)
    assert.equal(typeof detail.body.contactPhone, 'string')
    // 非空校验：避免返回空串这种"字段存在但无内容"的伪实现
    assert.ok(detail.body.contactPhone.length > 0)
  })

  /**
   * 回归：同一房间不能同时存在两条在住记录。
   *
   * 前一位客人 [110, 112) 到期未退房（status 仍为 checked_in），
   * 下一位客人 [112, 114) 与他的日期区间不重叠，旧实现只比较日期区间会放行，
   * 数据库里就会留下两条 checked_in。
   */
  // 日期用函数包装而不是常量：保证每次调用都基于最新的 today（且语义清晰）
  const overdueCheckinDate = (): string => day(110)
  const overdueCheckoutDate = (): string => day(112)
  // 下一位客人的入住日 = 上一位的计划离店日（正常房晚交接）
  const nextCheckinDate = (): string => day(112)
  const nextCheckoutDate = (): string => day(114)
  // 两个用例之间传递状态
  let overdueReservationId = ''
  let overdueRoomId = ''
  let nextGuestReservationId = ''

  // 用例 12：未退房的前一位住客"霸占"房间，即使日期不重叠也不能入住
  test('前一位住客未退房时，日期不重叠的下一位同样无法入住同一房间（409 且不产生第二条在住）', async () => {
    // 建一笔 executive-suite 的预订并入住
    const overdue = await staff.request<Reservation>('POST', '/admin/reservations', {
      body: reservationBody({
        roomTypeId: 'executive-suite',
        checkinDate: overdueCheckinDate(),
        checkoutDate: overdueCheckoutDate(),
        contactName: '超期未退住客',
      }),
      idempotencyKey: nextIdempotencyKey('overdue-create'),
    })
    assert.equal(overdue.status, 201)

    // 挑房并办理入住：此后该房间处于 checked_in（实际占用窗口从今天开始）
    const room = await findCleanRoom('executive-suite', overdueCheckinDate())
    const checkedIn = await staff.request<Reservation>(
      'POST',
      `/admin/reservations/${overdue.body.id}/check-in`,
      { body: { roomId: room.id }, idempotencyKey: nextIdempotencyKey('overdue-check-in') },
    )
    assert.equal(checkedIn.status, 200)
    assert.equal(checkedIn.body.status, 'checked_in')

    // 下一位客人的入住日等于上一位的离店日，日期区间不重叠
    // 构造这个"看起来完全合法"的场景，正是为了暴露只比日期区间的实现缺陷
    const next = await staff.request<Reservation>('POST', '/admin/reservations', {
      body: reservationBody({
        roomTypeId: 'executive-suite',
        checkinDate: nextCheckinDate(),
        checkoutDate: nextCheckoutDate(),
        contactName: '后到住客',
      }),
      idempotencyKey: nextIdempotencyKey('overdue-next-create'),
    })
    assert.equal(next.status, 201)

    // 看板按**实际占用窗口**判断入住中：上一位住客已入住且未退房，
    // 实际窗口是 [今天, 计划离店日)，所以「今天」与计划区间内的房晚都显示入住中。
    // 计划离店日当天（nextCheckinDate）不在窗口内，属于正常的房晚交接日。
    assert.equal(await roomStatusOn(today, room.id), 'occupied')
    // 计划离店日：窗口已结束，不应显示 occupied（否则库里永远交接不了）
    assert.notEqual(
      await roomStatusOn(overdueCheckoutDate(), room.id),
      'occupied',
      '计划离店日不在实际占用窗口内，属于房晚交接日',
    )
    // 计划离店日的前一晚仍在窗口内：验证窗口右边界是"不含"（[start, end) 语义）
    assert.equal(
      await roomStatusOn(day(111), room.id),
      'occupied',
      '计划离店日的前一晚（day(112) 的前一天）仍是在住',
    )

    // 尝试给下一位客人办理入住：必须 409 ROOM_UNAVAILABLE
    // 因为"上一位还没退房"是物理占用，与日期区间无关
    const blocked = await staff.request<ErrorBody>(
      'POST',
      `/admin/reservations/${next.body.id}/check-in`,
      { body: { roomId: room.id }, idempotencyKey: nextIdempotencyKey('overdue-next-check-in') },
    )
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.code, 'ROOM_UNAVAILABLE')
    // 错误信息应说明具体原因（未退房），便于前台判断该怎么做
    assert.match(blocked.body.message, /未退房/)

    // 该房间仍然只有一条在住记录，没有第二条 checked_in
    // 这是本回归的核心：数据库层面不允许同一房间两条在住
    const staying = await listAll<ReservationSummary>(
      '/admin/reservations',
      'status=checked_in&pageSize=100',
    )
    assert.equal(staying.items.filter((item) => item.roomId === room.id).length, 1)

    // 保存状态给下一用例
    overdueReservationId = overdue.body.id
    overdueRoomId = room.id
    nextGuestReservationId = next.body.id
  })

  // 用例 13：前一位退房 + 清洁后，下一位可以正常入住（证明拦截是可恢复的）
  test('前一位住客退房并清洁后，日期不重叠的下一位可以入住（200）', async () => {
    // 依赖上一用例的三份状态；缺失时给出明确失败原因
    assert.ok(overdueReservationId !== '', '依赖上一用例创建的在住预订')
    assert.ok(overdueRoomId !== '')
    assert.ok(nextGuestReservationId !== '')

    // 前一位退房：释放物理占用
    const checkOut = await staff.request<Reservation>(
      'POST',
      `/admin/reservations/${overdueReservationId}/check-out`,
      { idempotencyKey: nextIdempotencyKey('overdue-check-out') },
    )
    assert.equal(checkOut.status, 200)
    assert.equal(checkOut.body.status, 'checked_out')

    // 退房后看板不再显示入住中（窗口已结束，房间转待清洁）
    assert.notEqual(await roomStatusOn(today, overdueRoomId), 'occupied')
    // 具体状态是 needs_cleaning：退房必然触发清洁流程
    assert.equal(await roomStatusOn(today, overdueRoomId), 'needs_cleaning')

    // 保洁确认清洁：房间恢复可用
    const cleaned = await staff.request<Room>('POST', `/admin/rooms/${overdueRoomId}/mark-clean`)
    assert.equal(cleaned.status, 200)

    // 现在下一位客人可以入住：阻塞条件（未退房 + 待清洁）都已解除
    const checkedIn = await staff.request<Reservation>(
      'POST',
      `/admin/reservations/${nextGuestReservationId}/check-in`,
      { body: { roomId: overdueRoomId }, idempotencyKey: nextIdempotencyKey('overdue-recheck-in') },
    )
    assert.equal(checkedIn.status, 200)
    assert.equal(checkedIn.body.status, 'checked_in')
    // 绑定的正是那间刚清洁好的房间
    assert.equal(checkedIn.body.roomId, overdueRoomId)
  })
})
