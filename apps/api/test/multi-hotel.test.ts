/*
 * 测试文件：apps/api/test/multi-hotel.test.ts
 * 测试目标：验证多门店（多酒店）数据隔离在多条链路上的实现是否彻底 —— 即「租户」边界是否无处不在。
 * 覆盖场景：
 *   1) 普通角色只看本店：房型、房间、预订、房态看板的列表中都不得出现别家门店的数据；
 *   2) 跨店资源按 id 访问一律 404（不泄露「资源存在但无权」的存在性信息）；
 *   3) 运维通过 hotelId 查询参数切换可见门店；不传时按本店（hotel-main）处理，不存在的门店 404 而非空列表；
 *   4) 普通角色传入的 hotelId 被忽略（不能靠参数越权切店）；
 *   5) 跨店入住被拒：预订属于本店但房间属于他店 -> 404；
 *   6) 库存不跨店串用：hotel-main 售罄不影响 hotel-riverside 的可售量与下单；
 *   7) 会话响应带所属门店 hotelId；公开房型查询缺省用首家启用门店，可按 hotelId 指定；
 *   8) 员工读写按门店隔离（经理看不到也改不了他店员工，新建员工自动落到本店）；
 *   9) 审计日志按门店隔离：经理只看本店，运维可按 hotelId 查看他店；
 *  10) 唯一性只在店内生效：房型名、房号、账号跨店同名成功，同店重复 409 DUPLICATE_RESOURCE；
 *      并附带验证同名账号跨店存在时，登录以「密码匹配的账号」为准来定位门店。
 * 约定：本文件仅补充中文注释，未改动任何测试代码、断言值与用例名称。
 */
// 引入 Node 内置断言（strict 变体）
import assert from 'node:assert/strict'
// 引入 node:test 的钩子与用例声明
import { after, before, describe, test } from 'node:test'

// 从测试支撑模块导入工具（多行 import，逐个说明）
import {
  // createClient：创建带独立 Cookie 罐的客户端（多角色各一个）
  createClient,
  // login：封装登录并保存会话与 CSRF 令牌
  login,
  // nextIdempotencyKey：为所有写操作生成唯一幂等键
  nextIdempotencyKey,
  // prepareEnv：准备隔离的临时数据目录与数据库
  prepareEnv,
  // removeEnvDir：结束后删除临时目录
  removeEnvDir,
  // startServer：启动真实 HTTP 服务
  startServer,
} from './support.ts'
// 以 type-only 方式引入 Client 类型用于变量标注
import type { Client } from './support.ts'

// 分页响应体形状（泛型 T 为条目类型）
interface PageBody<T> {
  // items：本页数据
  items: T[]
  // total：总条数（隔离用例大量断言「共几条」，用于确认没有漏进别店数据）
  total: number
  // page：当前页码
  page: number
  // pageSize：每页条数
  pageSize: number
}

// 统一错误响应体形状
interface ErrorBody {
  // code：错误码（NOT_FOUND / DUPLICATE_RESOURCE / INVENTORY_CONFLICT）
  code: string
  // message：提示文案
  message: string
}

// 管理端房型响应体（只用 id 与 name）
interface AdminRoomType {
  // id：房型主键
  id: string
  // name：房型名称
  name: string
}

// 房间响应体（只用 id / 房号 / 房型）
interface Room {
  // id：房间主键（前缀 room-riverside- 可用来识别门店归属）
  id: string
  // roomNumber：房号
  roomNumber: string
  // roomTypeId：所属房型
  roomTypeId: string
}

// 房态看板条目（本文件用 roomNumber 识别别家门店的房间）
interface RoomStatusItem {
  // roomId：房间 id
  roomId: string
  // roomNumber：房号（河畔分店用的是 501 / 601 系列）
  roomNumber: string
}

// 预订摘要（列表项形状）
interface ReservationSummary {
  // id：预订主键
  id: string
  // roomTypeId：房型
  roomTypeId: string
  // status：预订状态
  status: string
}

// 员工列表项形状
interface StaffItem {
  // id：员工主键
  id: string
  // username：登录名（门店内唯一）
  username: string
  // role：角色
  role: string
  // hotelId：所属门店（隔离断言的核心字段）
  hotelId: string
}

// 审计日志条目形状
interface AuditLogItem {
  // id：审计主键
  id: string
  // hotelId：审计记录所属门店（隔离断言的核心字段）
  hotelId: string
  // resourceId：被操作资源 id（用于确认看到了他店的写操作记录）
  resourceId: string | null
  // path：请求路径
  path: string
}

// 会话响应体形状（登录与 /auth/session 共用）
interface SessionBody {
  // user：会话用户；hotelId 是该账号所属门店
  user: { id: string; role: string; hotelId: string }
  // csrfToken：后续写操作需要的令牌
  csrfToken: string
}

// 门户房型响应体
interface PublicRoomType {
  // id：房型主键
  id: string
  // available：该日期区间是否可售
  available?: boolean
}

// 主门店常量（房型前缀 deluxe-*、房间前缀 room- 不带 riverside）
const MAIN = 'hotel-main'
// 河畔分店常量（房型 riverside-*、房间 room-riverside-*）
const RIVERSIDE = 'hotel-riverside'

// 文件级说明（原文保留）：覆盖范围概述
/**
 * 多门店数据隔离。
 * 覆盖：普通角色只看本店、跨店资源 404、运维按 hotelId 切换与缺省回本店、
 * 普通角色传入的 hotelId 被忽略、跨店入住拒绝、库存不跨店串用、
 * 会话返回 hotelId 与公开查询的门店缺省值。
 */
// 主测试组：五种身份（经理/前台/保洁/运维/游客）在两家门店间的可见性与可操作性边界
describe('多门店数据隔离', () => {
  // dir：本次测试的隔离临时目录
  let dir = ''
  // close：HTTP 服务关闭函数
  let close: () => Promise<void>
  // baseUrl：随机端口服务根地址
  let baseUrl = ''
  // today：酒店时区下的今天（房态看板与日期偏移的基准）
  let today = ''
  // addDays：日期加减工具（来自业务代码）
  let addDays: (date: string, days: number) => string
  // manager：经理客户端（主门店的普通角色）
  let manager: Client
  // frontDesk：前台客户端（主门店的普通角色，权限更低）
  let frontDesk: Client
  // housekeeping：保洁客户端（用于验证传入 hotelId 也被忽略）
  let housekeeping: Client
  // ops：运维客户端（唯一可跨店的角色）
  let ops: Client
  // anonymous：游客客户端（公开接口与登录用）
  let anonymous: Client

  // 辅助函数 day：把「今天 + offset 天」格式化为日期字符串
  function day(offset: number): string {
    // 与业务共用同一套日期实现
    return addDays(today, offset)
  }

  // 辅助函数 signIn：登录指定账号并断言成功，返回已持有会话的客户端
  async function signIn(username: string, password: string): Promise<Client> {
    // 独立客户端，Cookie 罐互不干扰
    const client = createClient(baseUrl)
    // 调用登录并同时保存 CSRF 令牌
    const response = await login(client, username, password)
    // 断言登录成功：前置失败会让整组隔离断言失去意义
    assert.equal(response.status, 200, `${username} 登录失败`)
    // 返回已登录客户端
    return client
  }

  // 辅助函数 listAll：以指定身份查询列表并断言成功（默认一页 100 条，便于用 total 断言条数）
  async function listAll<T>(
    // 发起请求的客户端（决定门店作用域）
    client: Client,
    // 列表路径
    path: string,
    // 查询串（隔离用例会显式传 hotelId）
    query = 'pageSize=100',
  ): Promise<PageBody<T>> {
    // GET 请求，附带查询串
    const response = await client.request<PageBody<T>>('GET', path, { query })
    // 断言查询成功，失败消息带路径便于定位
    assert.equal(response.status, 200, `${path} 查询失败`)
    // 返回分页体
    return response.body
  }

  // before：一次性环境准备 + 五种身份登录（角色不同才覆盖全权限矩阵）
  before(async () => {
    // 创建隔离临时目录并注入数据库等环境变量
    dir = prepareEnv()
    // 并行动态导入应用、迁移器、种子脚本与日期工具
    const [{ createApp }, { runMigrations }, { seedDemoData }, dates] = await Promise.all([
      // createApp：装配中间件与路由
      import('../src/app.ts'),
      // runMigrations：建表（含门店范围唯一约束）
      import('../src/db/migrate.ts'),
      // seedDemoData：写入 hotel-main 与 hotel-riverside 两组数据
      import('../src/db/seed.ts'),
      // 日期工具：按门店时区求今天
      import('../src/lib/date.ts'),
    ])
    // 执行迁移
    runMigrations()
    // 灌入种子数据（两家门店的房型/房间/预订/账号是隔离断言的数据基础）
    seedDemoData()
    // 启动真实 HTTP 服务
    const server = await startServer(createApp())
    // 记录关闭函数
    close = server.close
    // 记录根地址
    baseUrl = server.baseUrl
    // 保存日期加减函数
    addDays = dates.addDays
    // 取酒店时区下的今天
    today = dates.todayInHotelTimeZone()

    // 经理（主门店）
    manager = await signIn('manager', 'Manager@2026')
    // 前台（主门店）
    frontDesk = await signIn('frontdesk', 'FrontDesk@2026')
    // 保洁（主门店）
    housekeeping = await signIn('housekeeping', 'HouseKeeping@2026')
    // 运维（可跨店）
    ops = await signIn('ops', 'OpsAdmin@2026')
    // 游客（未登录）
    anonymous = createClient(baseUrl)
  })

  // after：释放服务、数据库连接与临时目录
  after(async () => {
    // 关闭 HTTP 服务
    await close()
    // 动态导入数据库模块以取得 closeDb
    const { closeDb } = await import('../src/db/index.ts')
    // 关闭 SQLite 连接句柄
    closeDb()
    // 删除临时目录
    removeEnvDir(dir)
  })

  // 用例 1：前台（普通角色）的四类列表都只能看到本店数据
  test('前台只能看到本店房型、房间、预订与房态', async () => {
    // 读取房型列表（前台未传 hotelId，服务端按会话所属门店过滤）
    const roomTypes = await listAll<AdminRoomType>(frontDesk, '/admin/room-types')
    // 断言本店房型总数 > 0：先确认接口有返回，再断言「没有别店数据」才有意义
    assert.ok(roomTypes.total > 0)
    // 断言列表里没有河畔分店的房型
    assert.equal(
      // 检查是否存在 riverside-queen
      roomTypes.items.some((item) => item.id === 'riverside-queen'),
      // 期望不存在
      false,
      // 断言消息：前台不应看到河畔分店的房型
      '前台不应看到河畔分店的房型',
    )

    // 读取房间列表
    const rooms = await listAll<Room>(frontDesk, '/admin/rooms')
    // 断言本店房间总数 > 0
    assert.ok(rooms.total > 0)
    // 断言没有 id 以 room-riverside- 开头的房间
    assert.equal(
      // 检查是否有河畔分店的房间前缀
      rooms.items.some((item) => item.id.startsWith('room-riverside-')),
      // 期望不存在
      false,
      // 断言消息：前台不应看到河畔分店的房间
      '前台不应看到河畔分店的房间',
    )

    // 读取预订列表
    const reservations = await listAll<ReservationSummary>(frontDesk, '/admin/reservations')
    // 断言本店预订总数 > 0
    assert.ok(reservations.total > 0)
    // 断言没有河畔分店的预订
    assert.equal(
      // 检查是否存在该预订 id
      reservations.items.some((item) => item.id === 'reservation-riverside-reserved'),
      // 期望不存在
      false,
      // 断言消息：前台不应看到河畔分店的预订
      '前台不应看到河畔分店的预订',
    )

    // 读取房态看板（date 必填，显式传今天）
    const board = await listAll<RoomStatusItem>(
      // 发起请求的客户端：前台
      frontDesk,
      // 路径：房态看板
      '/admin/room-status',
      // 查询串：今天的日期 + 一页 100 条
      `date=${today}&pageSize=100`,
    )
    // 断言本店看板条目数 > 0
    assert.ok(board.total > 0)
    // 断言看板里没有河畔分店的房间（其房号为 501 / 601）
    assert.equal(
      // 按房号判断是否属于河畔分店
      board.items.some((item) => item.roomNumber === '501' || item.roomNumber === '601'),
      // 期望不存在
      false,
      // 断言消息：房态看板不应包含河畔分店的房间
      '房态看板不应包含河畔分店的房间',
    )
  })

  // 用例 2：跨店资源按 id 直接访问一律 404 —— 用「不存在」而不是「无权」以免泄露资源存在性
  test('按 id 访问他店资源返回 404（不泄露存在性）', async () => {
    // 改他店房间的楼层（经理只有本店权限）
    const patchRoom = await manager.request<ErrorBody>('PATCH', '/admin/rooms/room-riverside-501', {
      // 请求体：改楼层
      body: { floor: '9' },
    })
    // 断言 404：跨店资源视为不存在
    assert.equal(patchRoom.status, 404)
    // 断言错误码 NOT_FOUND（不是 403，避免泄露「该房间存在」）
    assert.equal(patchRoom.body.code, 'NOT_FOUND')

    // 对他店房间做写动作（确认清洁）
    const markClean = await manager.request<ErrorBody>(
      // 方法：POST
      'POST',
      // 路径：他店房间的 mark-clean
      '/admin/rooms/room-riverside-501/mark-clean',
    )
    // 断言 404
    assert.equal(markClean.status, 404)

    // 改他店房型的容量
    const patchRoomType = await manager.request<ErrorBody>(
      // 方法：PATCH
      'PATCH',
      // 路径：他店房型
      '/admin/room-types/riverside-queen',
      // 请求体：改可住人数
      { body: { capacity: 3 } },
    )
    // 断言 404
    assert.equal(patchRoomType.status, 404)

    // 读取他店预订详情
    const reservation = await manager.request<ErrorBody>(
      // 方法：GET
      'GET',
      // 路径：他店预订详情
      '/admin/reservations/reservation-riverside-reserved',
    )
    // 断言 404
    assert.equal(reservation.status, 404)
    // 断言错误码 NOT_FOUND
    assert.equal(reservation.body.code, 'NOT_FOUND')

    // 取消他店预订（写动作）
    const cancel = await manager.request<ErrorBody>(
      // 方法：POST
      'POST',
      // 路径：他店预订的 cancel
      '/admin/reservations/reservation-riverside-reserved/cancel',
      // 幂等键
      { idempotencyKey: nextIdempotencyKey('cross-hotel-cancel') },
    )
    // 断言 404：不能通过写动作影响别家门店的数据
    assert.equal(cancel.status, 404)
  })

  // 用例 3：运维用 hotelId 切换作用域后，四类读接口与详情都能看到他店数据
  test('运维通过 hotelId 切换可见他店数据', async () => {
    // 读他店房型列表
    const roomTypes = await listAll<AdminRoomType>(
      // 运维客户端
      ops,
      // 路径：房型列表
      '/admin/room-types',
      // 查询串：显式指定河畔分店
      `hotelId=${RIVERSIDE}&pageSize=100`,
    )
    // 断言恰好 2 个房型：数量精确，能抓住「漏进别店数据」的实现
    assert.equal(roomTypes.total, 2)
    // 断言房型 id 集合（排序后比较，避免顺序差异）
    assert.deepEqual(
      // 映射出 id 数组
      roomTypes.items.map((item) => item.id).sort(),
      // 期望：riverside-queen 与 riverside-twin 两个
      ['riverside-queen', 'riverside-twin'],
    )

    // 读他店房间列表
    const rooms = await listAll<Room>(ops, '/admin/rooms', `hotelId=${RIVERSIDE}&pageSize=100`)
    // 断言恰好 4 间
    assert.equal(rooms.total, 4)
    // 断言每间房的 id 都带 room-riverside- 前缀，确认作用域完全切换
    assert.ok(rooms.items.every((item) => item.id.startsWith('room-riverside-')))

    // 读他店预订列表
    const reservations = await listAll<ReservationSummary>(
      // 运维客户端
      ops,
      // 路径：预订列表
      '/admin/reservations',
      // 查询串：显式指定河畔分店
      `hotelId=${RIVERSIDE}&pageSize=100`,
    )
    // 断言恰好 1 条种子预订
    assert.equal(reservations.total, 1)
    // 断言该条正是河畔分店的那条待入住预订
    assert.equal(reservations.items[0]?.id, 'reservation-riverside-reserved')

    // 读他店房态看板
    const board = await listAll<RoomStatusItem>(
      // 运维客户端
      ops,
      // 路径：房态看板
      '/admin/room-status',
      // 查询串：今天 + 指定河畔分店
      `date=${today}&hotelId=${RIVERSIDE}&pageSize=100`,
    )
    // 断言看板条目数为他店的 4 间房
    assert.equal(board.total, 4)

    // 读取他店预订详情（详情接口也要支持 hotelId 切换）
    const detail = await ops.request<ReservationSummary>(
      // 方法：GET
      'GET',
      // 路径：该预订详情
      '/admin/reservations/reservation-riverside-reserved',
      // 查询串：指定河畔分店
      { query: `hotelId=${RIVERSIDE}` },
    )
    // 断言 200：运维可见
    assert.equal(detail.status, 200)
    // 断言返回的正是目标预订 id
    assert.equal(detail.body.id, 'reservation-riverside-reserved')
  })

  // 用例 4：运维不传 hotelId 时按本店（hotel-main）处理；不存在的门店 404 而非空列表
  test('运维不传 hotelId 时按本店（hotel-main）处理', async () => {
    // 读房型列表（不传 hotelId）
    const roomTypes = await listAll<AdminRoomType>(ops, '/admin/room-types')
    // 断言至少 4 个房型：运维的 403 例外不等于「返回全部门店」
    assert.ok(roomTypes.total >= 4)
    // 断言列表中没有 riverside- 前缀的房型（默认仍是单店作用域）
    assert.equal(
      // 检查是否存在 riverside- 前缀
      roomTypes.items.some((item) => item.id.startsWith('riverside-')),
      // 期望不存在
      false,
    )

    // 读房间列表（不传 hotelId）
    const rooms = await listAll<Room>(ops, '/admin/rooms')
    // 断言至少 12 间（主门店房间数）
    assert.ok(rooms.total >= 12)
    // 断言没有 room-riverside- 前缀的房间
    assert.equal(
      // 检查是否存在该前缀
      rooms.items.some((item) => item.id.startsWith('room-riverside-')),
      // 期望不存在
      false,
    )

    // 不存在的门店返回 404，而不是静默返回空列表
    // 传入一个不存在的门店 id
    const missing = await ops.request<ErrorBody>('GET', '/admin/rooms', {
      // 查询串：hotelId=hotel-missing
      query: 'hotelId=hotel-missing',
    })
    // 断言 404：非法门店应明确报错，而不是静默返回空列表（后者会让前端误以为「没有数据」）
    assert.equal(missing.status, 404)
    // 断言错误码 NOT_FOUND
    assert.equal(missing.body.code, 'NOT_FOUND')
  })

  // 用例 5：普通角色传 hotelId 被忽略 —— 不能靠查询参数越权切店
  test('普通角色传入的 hotelId 被忽略，仍只看本店', async () => {
    // 经理带着他店的 hotelId 读房型列表
    const roomTypes = await listAll<AdminRoomType>(
      // 发起请求的客户端：经理
      manager,
      // 路径：房型列表
      '/admin/room-types',
      // 查询串：故意指定河畔分店
      `hotelId=${RIVERSIDE}&pageSize=100`,
    )
    // 断言结果里没有 riverside- 前缀的房型
    assert.equal(
      // 检查是否存在 riverside- 前缀
      roomTypes.items.some((item) => item.id.startsWith('riverside-')),
      // 期望不存在
      false,
      // 断言消息：经理传入 hotelId 不应切到别家门店
      '经理传入 hotelId 不应切到别家门店',
    )

    // 保洁同样带着他店 hotelId 读房间列表
    const rooms = await listAll<Room>(housekeeping, '/admin/rooms', `hotelId=${RIVERSIDE}`)
    // 断言结果里没有河畔分店的房间
    assert.equal(
      // 检查是否存在 room-riverside- 前缀
      rooms.items.some((item) => item.id.startsWith('room-riverside-')),
      // 期望不存在
      false,
    )

    // 即使传入别家门店，本店资源仍可正常访问
    // 即使传入别家门店，本店资源仍可正常访问（参数被忽略而不是报错）
    const mainReservation = await manager.request<ReservationSummary>(
      // 经理读取本店的某条预订详情，但查询串仍带他店 hotelId
      'GET',
      // 方法：GET
      '/admin/reservations/reservation-arriving',
      // 路径：主门店的预订
      { query: `hotelId=${RIVERSIDE}` },
    // 查询串：故意指定河畔分店（应被忽略）
    )
    // 断言 200：忽略参数后仍能读到本店资源
    assert.equal(mainReservation.status, 200)
  })

  // 用例 6：跨店入住被拒 —— 预订属于本店但被指派的房间属于他店
  test('跨店入住（房间属于他店）返回 404', async () => {
    // 先由经理在本店创建一条预订（供后续分房使用）
    const created = await manager.request<{ id: string }>('POST', '/admin/reservations', {
      // 请求体
      body: {
        // 本店房型
        roomTypeId: 'deluxe-king',
        // 入住日 +70
        checkinDate: day(70),
        // 离店日 +71
        checkoutDate: day(71),
        // 2 位住客
        guestCount: 2,
        // 联系人
        contactName: '跨店测试',
        // 电话
        contactPhone: '13800000009',
      },
      // 幂等键
      idempotencyKey: nextIdempotencyKey('cross-hotel-checkin'),
    })
    // 断言预订创建成功 201（否则后续 404 可能来自「预订不存在」）
    assert.equal(created.status, 201)

    // 尝试用他店房间办理入住
    const checkIn = await manager.request<ErrorBody>(
      // 方法：POST
      'POST',
      // 路径：该预订的 check-in
      `/admin/reservations/${created.body.id}/check-in`,
      // 请求体：房间 id 指向河畔分店的 501
      {
        // 请求体字段
        body: { roomId: 'room-riverside-501' },
        // 幂等键
        idempotencyKey: nextIdempotencyKey('cross-hotel-checkin-action'),
      },
    )
    // 断言 404：分房必须校验房间与预订同店，否则会出现在别家门店房间里的「幽灵入住」
    assert.equal(checkIn.status, 404)
    // 断言错误码 NOT_FOUND
    assert.equal(checkIn.body.code, 'NOT_FOUND')
  })

  // 用例 7：库存不跨店串用 —— hotel-main 售罄不能影响 hotel-riverside
  test('库存不跨店串用：hotel-main 售罄不影响 hotel-riverside', async () => {
    // 统一的入住日 +80
    const checkinDate = day(80)
    // 统一的离店日 +81（住 1 晚）
    const checkoutDate = day(81)

    // 高级大床房在 hotel-main 只有 3 间，订满 3 条后第 4 条应冲突
    // 循环 3 次把主门店的高级大床房订满（该房型在主门店正好 3 间）
    for (let index = 0; index < 3; index += 1) {
      // 每次调用分别下单
      const created = await manager.request<{ id: string }>('POST', '/admin/reservations', {
        // 请求体
        body: {
          // 房型：高级大床房
          roomTypeId: 'deluxe-king',
          // 入住日
          checkinDate,
          // 离店日
          checkoutDate,
          // 2 位住客
          guestCount: 2,
          // 联系人（带序号便于区分）
          contactName: `售罄测试${index}`,
          // 电话
          contactPhone: '13800000010',
        },
        // 幂等键（每单都不同，模拟 3 个不同订单）
        idempotencyKey: nextIdempotencyKey('sold-out'),
      })
      // 断言每单都成功 201
      assert.equal(created.status, 201)
    }

    // 第 4 条应因库存不足被拒
    const soldOut = await manager.request<ErrorBody>('POST', '/admin/reservations', {
      // 请求体
      body: {
        // 同一房型与日期
        roomTypeId: 'deluxe-king',
        // 入住日
        checkinDate,
        // 离店日
        checkoutDate,
        // 2 位住客
        guestCount: 2,
        // 联系人
        contactName: '售罄测试超额',
        // 电话
        contactPhone: '13800000010',
      },
      // 幂等键
      idempotencyKey: nextIdempotencyKey('sold-out'),
    })
    // 断言 409：超卖保护生效
    assert.equal(soldOut.status, 409)
    // 断言错误码 INVENTORY_CONFLICT
    assert.equal(soldOut.body.code, 'INVENTORY_CONFLICT')

    // hotel-main 的门户列表：该房型不可售
    // 看主门店门户：该房型应不可售
    const mainList = await anonymous.request<PageBody<PublicRoomType>>('GET', '/public/room-types', {
      // 查询串：同一日期区间，不传 hotelId（默认为首家启用门店）
      query: `checkinDate=${checkinDate}&checkoutDate=${checkoutDate}`,
    })
    // 断言请求成功
    assert.equal(mainList.status, 200)
    // 找到主门店的高级大床房
    const mainKing = mainList.body.items.find((item) => item.id === 'deluxe-king')
    // 断言 available 为 false：库存确实售罄
    assert.equal(mainKing?.available, false)

    // hotel-riverside 的房型不受影响
    // 看河畔分店门户：房型不受影响
    const riversideList = await anonymous.request<PageBody<PublicRoomType>>(
      // 方法：GET
      'GET',
      // 路径：公开房型列表
      '/public/room-types',
      // 查询串：同一日期区间 + 指定河畔分店
      { query: `checkinDate=${checkinDate}&checkoutDate=${checkoutDate}&hotelId=${RIVERSIDE}` },
    )
    // 断言请求成功
    assert.equal(riversideList.status, 200)
    // 断言河畔分店共 2 个房型
    assert.equal(riversideList.body.total, 2)
    // 逐条断言都可售
    for (const item of riversideList.body.items) {
      // 断言 available 为 true，并说明「不受别家门店售罄影响」
      assert.equal(item.available, true, `${item.id} 不应受别家门店售罄影响`)
    }

    // 河畔分店自己也能正常下单，证明库存按门店独立统计
    // 河畔分店自己也能正常下单，证明库存按门店独立统计
    const riversideReservation = await ops.request<{ id: string }>('POST', '/admin/reservations', {
      // 请求体
      body: {
        // 河畔分店自己的房型
        roomTypeId: 'riverside-queen',
        // 入住日
        checkinDate,
        // 离店日
        checkoutDate,
        // 2 位住客
        guestCount: 2,
        // 联系人
        contactName: '河畔住客',
        // 电话
        contactPhone: '13800000011',
        // 显式指定河畔分店（运维跨店下单）
        hotelId: RIVERSIDE,
      },
      // 幂等键
      idempotencyKey: nextIdempotencyKey('riverside-create'),
    })
    // 断言 201：别家门店售罄完全不影响本店
    assert.equal(riversideReservation.status, 201)
  })

  // 用例 8：会话响应必须带上账号所属门店 hotelId（前端靠它确定作用域）
  test('会话响应带所属门店 hotelId', async () => {
    // 新客户端，避免复用已有会话
    const client = createClient(baseUrl)
    // 用经理账号登录
    const response = await login(client, 'manager', 'Manager@2026')
    // 断言登录成功
    assert.equal(response.status, 200)
    // 断言登录响应里的 user.hotelId 为主门店
    assert.equal(response.body.user.hotelId, MAIN)

    // 再读 /auth/session 恢复登录态
    const session = await client.request<SessionBody>('GET', '/auth/session')
    // 断言 200
    assert.equal(session.status, 200)
    // 断言会话接口返回的 hotelId 同样是主门店（刷新页面后不会丢门店信息）
    assert.equal(session.body.user.hotelId, MAIN)

    // 运维的会话也带 hotelId（其默认作用域是主门店）
    const opsSession = await ops.request<SessionBody>('GET', '/auth/session')
    // 断言 200
    assert.equal(opsSession.status, 200)
    // 断言运维会话的 hotelId 为主门店
    assert.equal(opsSession.body.user.hotelId, MAIN)
  })

  // 用例 9：公开房型查询的门店缺省规则与 hotelId 指定
  test('公开房型查询缺省使用首家启用门店，可按 hotelId 指定门店', async () => {
    // 不传 hotelId 查询公开房型列表
    const defaultList = await anonymous.request<PageBody<PublicRoomType>>(
      // 方法：GET
      'GET',
      // 路径：公开房型列表
      '/public/room-types',
      // 查询串：只指定分页
      { query: 'pageSize=100' },
    )
    // 断言请求成功
    assert.equal(defaultList.status, 200)
    // 断言至少 4 个房型（主门店的房型数）
    assert.ok(defaultList.body.total >= 4)
    // 断言没有 riverside- 前缀的房型，即缺省落到主门店
    assert.equal(
      // 检查是否存在该前缀
      defaultList.body.items.some((item) => item.id.startsWith('riverside-')),
      // 期望不存在
      false,
      // 断言消息：缺省门店应为 hotel-main（首家启用门店）
      '缺省门店应为 hotel-main',
    )

    // 指定 hotelId 查询河畔分店
    const riversideList = await anonymous.request<PageBody<PublicRoomType>>(
      // 方法：GET
      'GET',
      // 路径：公开房型列表
      '/public/room-types',
      // 查询串：指定河畔分店
      { query: `hotelId=${RIVERSIDE}&pageSize=100` },
    )
    // 断言请求成功
    assert.equal(riversideList.status, 200)
    // 断言河畔分店共 2 个房型
    assert.equal(riversideList.body.total, 2)

    // 本店房型在他店查询时视作不存在
    // 本店房型在他店查询时视作不存在
    const crossDetail = await anonymous.request<ErrorBody>(
      // 方法：GET
      'GET',
      // 路径：主门店房型的详情
      '/public/room-types/deluxe-king',
      // 查询串：指定河畔分店
      { query: `hotelId=${RIVERSIDE}` },
    )
    // 断言 404：详情查询同样受门店作用域约束
    assert.equal(crossDetail.status, 404)

    // 他店房型在他店查询则应成功
    const ownDetail = await anonymous.request<PublicRoomType>(
      // 方法：GET
      'GET',
      // 路径：河畔分店的房型详情
      '/public/room-types/riverside-queen',
      // 查询串：指定河畔分店
      { query: `hotelId=${RIVERSIDE}` },
    )
    // 断言 200
    assert.equal(ownDetail.status, 200)
    // 断言返回的房型 id 正确
    assert.equal(ownDetail.body.id, 'riverside-queen')
  })

  // 用例 10：员工数据的读写隔离（经理看不到也改不了他店员工，新建员工自动落到本店）
  test('员工读写按门店隔离，经理看不到也改不了他店员工', async () => {
    // 运维在河畔分店新建一名前台
    const created = await ops.request<StaffItem>('POST', '/admin/staff', {
      // 请求体
      body: {
        // 用户名（带时间戳唯一）
        username: `riverside-staff-${Date.now()}`,
        // 显示名
        displayName: '河畔前台',
        // 角色：前台
        role: 'front_desk',
        // 启用
        enabled: true,
        // 初始密码
        password: 'Riverside@2026',
        // 归属河畔分店
        hotelId: RIVERSIDE,
      },
    })
    // 断言创建成功 201
    assert.equal(created.status, 201)
    // 断言返回的 hotelId 为河畔分店
    assert.equal(created.body.hotelId, RIVERSIDE)

    // 经理名单只含本店员工
    // 经理读员工列表
    const managerList = await listAll<StaffItem>(manager, '/admin/staff')
    // 断言列表里每条员工的 hotelId 都是主门店
    assert.ok(
      // 检查 hotelId 字段
      managerList.items.every((item) => item.hotelId === MAIN),
      // 期望全部为主门店
      '经理不应看到其它门店的员工',
    // 断言消息：经理不应看到其它门店的员工
    )
    // 断言列表中不包含刚创建的他店员工
    assert.equal(
      // 检查是否存在该员工 id
      managerList.items.some((item) => item.id === created.body.id),
      // 期望不存在
      false,
    )

    // 按 id 修改他店员工
    // 按 id 改他店员工返回 404
    // 方法：PATCH
    const patch = await manager.request<ErrorBody>('PATCH', `/admin/staff/${created.body.id}`, {
      // 请求体：改显示名
      body: { displayName: '越权改名' },
    })
    // 断言 404：越权修改他店员工视为不存在
    assert.equal(patch.status, 404)
    // 断言错误码 NOT_FOUND
    assert.equal(patch.body.code, 'NOT_FOUND')

    // 经理新建员工自动落在本店
    // 经理新建员工（不传 hotelId）
    const ownCreated = await manager.request<StaffItem>('POST', '/admin/staff', {
      // 请求体
      body: {
        // 用户名（带时间戳唯一）
        username: `main-staff-${Date.now()}`,
        // 显示名
        displayName: '本店前台',
        // 角色：前台
        role: 'front_desk',
        // 启用
        enabled: true,
        // 初始密码
        password: 'MainHotel@2026',
      },
    })
    // 断言创建成功 201
    assert.equal(ownCreated.status, 201)
    // 断言新员工自动落在主门店：普通角色不能指定别家门店
    assert.equal(ownCreated.body.hotelId, MAIN)

    // 运维在河畔分店范围内能看到该门店员工
    // 运维在河畔分店范围内查看员工
    const opsRiverside = await listAll<StaffItem>(
      // 运维客户端
      ops,
      // 路径：员工列表
      '/admin/staff',
      // 查询串：指定河畔分店
      `hotelId=${RIVERSIDE}&pageSize=100`,
    )
    // 断言恰好 1 名员工（前面刚创建的那位）
    assert.equal(opsRiverside.total, 1)
    // 断言就是刚创建的那名员工，证明门店作用域筛选生效
    assert.equal(opsRiverside.items[0]?.id, created.body.id)
  })

  // 用例 11：审计日志同样按门店隔离（经理只看本店，运维可按 hotelId 查他店）
  test('审计日志按门店隔离：经理只看本店，运维可按 hotelId 查看他店', async () => {
    // 运维在河畔分店新建一个房间（产生一条他店审计记录）
    const room = await ops.request<Room>('POST', '/admin/rooms', {
      // 请求体
      body: {
        // 房号 701
        roomNumber: '701',
        // 归属河畔分店的房型
        roomTypeId: 'riverside-twin',
        // 楼层 7
        floor: '7',
        // 启用
        enabled: true,
        // 归属河畔分店
        hotelId: RIVERSIDE,
      },
    })
    // 断言创建成功 201
    assert.equal(room.status, 201)

    // 路径带资源 ID 的写操作会记录 resourceId，便于精确定位这条审计
    // 路径带资源 ID 的写操作会记录 resourceId，便于精确定位这条审计
    const markClean = await ops.request<Room>(
      // 对刚创建的房间做确认清洁（写操作，会留下审计记录）
      'POST',
      // 方法：POST
      `/admin/rooms/${room.body.id}/mark-clean`,
      // 查询串：指定河畔分店（该写操作的门店作用域）
      { query: `hotelId=${RIVERSIDE}` },
    )
    // 断言写操作成功 200
    assert.equal(markClean.status, 200)

    // 运维读取河畔分店的审计日志
    const opsLogs = await listAll<AuditLogItem>(
      // 运维客户端
      ops,
      // 路径：审计日志列表
      '/admin/audit-logs',
      // 查询串：指定河畔分店
      `hotelId=${RIVERSIDE}&pageSize=100`,
    )
    // 断言至少 1 条记录
    assert.ok(opsLogs.total >= 1)
    // 断言运维能看到刚那条他店写操作的记录（resourceId 指向新建房间）
    assert.ok(
      // 检查是否存在该 resourceId
      opsLogs.items.some((item) => item.resourceId === room.body.id),
      // 断言消息：运维应能看到河畔分店的写操作记录
      '运维应能看到河畔分店的写操作记录',
    )
    // 断言该页每条记录的 hotelId 都是河畔分店
    assert.ok(opsLogs.items.every((item) => item.hotelId === RIVERSIDE))

    // 经理读取自己的审计日志（不传 hotelId）
    const managerLogs = await listAll<AuditLogItem>(manager, '/admin/audit-logs')
    // 断言至少 1 条记录
    assert.ok(managerLogs.total >= 1)
    // 断言经理看到的每条记录 hotelId 都是主门店
    assert.ok(
      // 检查 hotelId 字段
      managerLogs.items.every((item) => item.hotelId === MAIN),
      // 期望全部为主门店
      '经理不应看到其它门店的审计记录',
    // 断言消息：经理不应看到其它门店的审计记录
    )
    // 断言经理的审计列表里没有那条他店写操作记录
    assert.equal(
      // 检查是否存在该 resourceId
      managerLogs.items.some((item) => item.resourceId === room.body.id),
      // 期望不存在
      false,
    )
  })

  // 用例 12：唯一性只在门店范围内生效（房型名、房号、账号），并附带同名跨店登录定位
  test('房型名、房号与账号只在店内唯一：跨店同名成功，同店重复 409', async () => {
    // 一份可复用的房型请求体（名称故意与主门店已有房型同名）
    const roomTypeBody = {
      // 名称：与主门店种子房型同名（跨店应允许）
      name: '高级大床房',
      // 床型
      bedType: '1 张 1.8 米大床',
      // 可住 2 人
      capacity: 2,
      // 每晚 600.00 元
      nightlyRateCents: 60_000,
      // 币种
      currency: 'CNY',
      // 启用
      enabled: true,
    }

    // 河畔分店可以有一条与主店同名的房型
    // 河畔分店可以有一条与主店同名的房型
    const riversideType = await ops.request<AdminRoomType>('POST', '/admin/room-types', {
      // 请求体：同一份内容 + hotelId=河畔分店
      body: { ...roomTypeBody, hotelId: RIVERSIDE },
    })
    // 断言 201：唯一约束带门店作用域（005 迁移），跨店同名合法
    assert.equal(riversideType.status, 201)
    // 断言名称原样回显
    assert.equal(riversideType.body.name, '高级大床房')

    // 同店重名仍是 409
    // 同店重名仍是 409
    const duplicateType = await ops.request<ErrorBody>('POST', '/admin/room-types', {
      // 请求体与上一次完全相同（同名同店）
      body: { ...roomTypeBody, hotelId: RIVERSIDE },
    })
    // 断言 409
    assert.equal(duplicateType.status, 409)
    // 断言错误码 DUPLICATE_RESOURCE
    assert.equal(duplicateType.body.code, 'DUPLICATE_RESOURCE')

    // 主门店再建同名房型也应被拒
    const mainDuplicateType = await manager.request<ErrorBody>('POST', '/admin/room-types', {
      // 请求体：同名房型，不传 hotelId（落到主门店）
      body: roomTypeBody,
    })
    // 断言 409
    assert.equal(mainDuplicateType.status, 409)
    // 断言错误码 DUPLICATE_RESOURCE
    assert.equal(mainDuplicateType.body.code, 'DUPLICATE_RESOURCE')

    // PATCH 改名同样按本店判重
    // PATCH 改名同样按本店判重：先建一个不重名的房型
    const mainType = await manager.request<AdminRoomType>('POST', '/admin/room-types', {
      // 请求体：改用不重名的名称
      body: { ...roomTypeBody, name: '跨店测试房型' },
    })
    // 断言创建成功 201
    assert.equal(mainType.status, 201)
    // 把该房型改名为本店已存在的「高级大床房」
    const renameToDuplicate = await manager.request<ErrorBody>(
      // 方法：PATCH
      'PATCH',
      // 路径：刚创建的房型
      `/admin/room-types/${mainType.body.id}`,
      // 请求体：改成重名
      { body: { name: '高级大床房' } },
    )
    // 断言 409：改名路径也必须走同一份唯一性校验
    assert.equal(renameToDuplicate.status, 409)
    // 断言错误码 DUPLICATE_RESOURCE
    assert.equal(renameToDuplicate.body.code, 'DUPLICATE_RESOURCE')

    // 房间号：河畔分店可以也有 201 房
    // 房间号：河畔分店可以也有 201 房（同号跨店合法）
    const riversideRoom = await ops.request<Room>('POST', '/admin/rooms', {
      // 请求体
      body: {
        // 房号 201（与主门店某个房间同号）
        roomNumber: '201',
        // 归属河畔分店刚创建的房型
        roomTypeId: riversideType.body.id,
        // 楼层 2
        floor: '2',
        // 启用
        enabled: true,
        // 归属河畔分店
        hotelId: RIVERSIDE,
      },
    })
    // 断言 201：房号唯一性也被限定在门店范围内
    assert.equal(riversideRoom.status, 201)
    // 断言房号回显为 201
    assert.equal(riversideRoom.body.roomNumber, '201')

    // 同店再建同号房间应 409
    const duplicateNumberSameHotel = await ops.request<ErrorBody>('POST', '/admin/rooms', {
      // 请求体
      body: {
        // 相同的房号 201
        roomNumber: '201',
        // 同一房型
        roomTypeId: riversideType.body.id,
        // 楼层 2
        floor: '2',
        // 启用
        enabled: true,
        // 同一门店
        hotelId: RIVERSIDE,
      },
    })
    // 断言 409
    assert.equal(duplicateNumberSameHotel.status, 409)
    // 断言错误码 DUPLICATE_RESOURCE
    assert.equal(duplicateNumberSameHotel.body.code, 'DUPLICATE_RESOURCE')

    // 主店已有 201，再建同号返回 409
    // 主门店已有 201，再建同号返回 409
    const mainDuplicateNumber = await manager.request<ErrorBody>('POST', '/admin/rooms', {
      // 请求体：201 + 主门店房型，不传 hotelId
      body: { roomNumber: '201', roomTypeId: 'deluxe-king', floor: '2', enabled: true },
    })
    // 断言 409
    assert.equal(mainDuplicateNumber.status, 409)

    // 同店改房号重名也 409
    // 同店改房号重名也 409（PATCH 路径）
    const renameRoom = await manager.request<ErrorBody>('PATCH', '/admin/rooms/room-205', {
      // 请求体：把 room-205 的房号改成 201
      body: { roomNumber: '201' },
    })
    // 断言 409
    assert.equal(renameRoom.status, 409)
    // 断言错误码 DUPLICATE_RESOURCE
    assert.equal(renameRoom.body.code, 'DUPLICATE_RESOURCE')

    // 账号：河畔分店可以有一条与主店同名的账号
    // 账号：河畔分店可以有一条与主店同名的账号（用户名只在店内唯一）
    const riversideStaff = await ops.request<StaffItem>('POST', '/admin/staff', {
      // 请求体
      body: {
        // 用户名：与主门店种子经理同名
        username: 'manager',
        // 显示名
        displayName: '河畔经理',
        // 角色：前台（故意与主店的经理角色不同，便于区分会话）
        role: 'front_desk',
        // 启用
        enabled: true,
        // 初始密码（与主店经理不同，用于后面的登录定位断言）
        password: 'RiversideManager@2026',
        // 归属河畔分店
        hotelId: RIVERSIDE,
      },
    })
    // 断言 201：跨店同名账号合法
    assert.equal(riversideStaff.status, 201)
    // 断言用户名回显
    assert.equal(riversideStaff.body.username, 'manager')
    // 断言归属河畔分店
    assert.equal(riversideStaff.body.hotelId, RIVERSIDE)

    // 河畔分店内再建同名账号应 409
    const duplicateStaffSameHotel = await ops.request<ErrorBody>('POST', '/admin/staff', {
      // 请求体
      body: {
        // 相同用户名
        username: 'manager',
        // 不同显示名（干扰项，确保冲突只来自用户名）」
        displayName: '河畔经理二',
        // 角色：前台
        role: 'front_desk',
        // 启用
        enabled: true,
        // 相同密码
        password: 'RiversideManager@2026',
        // 同一门店
        hotelId: RIVERSIDE,
      },
    })
    // 断言 409
    assert.equal(duplicateStaffSameHotel.status, 409)
    // 断言错误码 DUPLICATE_RESOURCE
    assert.equal(duplicateStaffSameHotel.body.code, 'DUPLICATE_RESOURCE')

    // 主门店内再建同名账号（manager）同样 409
    const duplicateStaffMain = await manager.request<ErrorBody>('POST', '/admin/staff', {
      // 请求体
      body: {
        // 与主门店种子经理同名
        username: 'manager',
        // 显示名
        displayName: '重名经理',
        // 角色：前台
        role: 'front_desk',
        // 启用
        enabled: true,
        // 初始密码
        password: 'AnotherManager@2026',
      },
    })
    // 断言 409
    assert.equal(duplicateStaffMain.status, 409)
    // 断言错误码 DUPLICATE_RESOURCE
    assert.equal(duplicateStaffMain.body.code, 'DUPLICATE_RESOURCE')

    // 同名账号跨店存在：登录以「密码匹配的账号」为准 —— 两家密码不同，凭据即可定位门店
    // 同名账号跨店存在：登录以「密码匹配的账号」为准 —— 两家密码不同，凭据即可定位门店
    // 用主门店经理的密码登录同名账号
    const mainByPassword = await createClient(baseUrl).request<SessionBody & ErrorBody>(
      // 方法：POST
      'POST',
      // 路径：登录入口
      '/auth/login',
      {
        // 请求体：manager + 主店密码
        body: { username: 'manager', password: 'Manager@2026' },
        // 登录不要求 CSRF 令牌
        csrf: false,
      },
    )
    // 断言 200；失败消息带响应体
    assert.equal(mainByPassword.status, 200, JSON.stringify(mainByPassword.body))
    // 断言返回主门店：只有主店的密码匹配
    assert.equal(mainByPassword.body.user.hotelId, MAIN, '只有主店的密码匹配，返回主店')

    // 用河畔分店经理的密码登录同名账号
    const riversideByPassword = await createClient(baseUrl).request<SessionBody & ErrorBody>(
      // 方法：POST
      'POST',
      // 路径：登录入口
      '/auth/login',
      {
        // 请求体：manager + 河畔分店密码
        body: { username: 'manager', password: 'RiversideManager@2026' },
        // 登录不要求 CSRF 令牌
        csrf: false,
      },
    )
    // 断言 200；失败消息带响应体
    assert.equal(riversideByPassword.status, 200, JSON.stringify(riversideByPassword.body))
    // 断言返回河畔分店：只有河畔的密码匹配
    assert.equal(riversideByPassword.body.user.hotelId, RIVERSIDE, '只有河畔的密码匹配，返回河畔')

    // 指定门店后只在该店校验并命中本店账号
    // 指定门店后只在该店校验并命中本店账号
    // 新客户端（避免与前面两次登录的 Cookie 混用）
    const relogin = createClient(baseUrl)
    // 请求体显式带 hotelId=主门店
    const session = await relogin.request<SessionBody>('POST', '/auth/login', {
      // 请求体：用户名 + 主店密码 + 主门店 id
      body: { username: 'manager', password: 'Manager@2026', hotelId: MAIN },
      // 登录不要求 CSRF 令牌
      csrf: false,
    })
    // 断言 200
    assert.equal(session.status, 200)
    // 断言会话属于主门店，证明 hotelId 在多家匹配时能唯一消歧
    assert.equal(session.body.user.hotelId, MAIN)
  })
})
