/*
 * 测试文件：apps/api/test/inventory-maintenance.test.ts
 * 测试目标：保证「可售库存」严格等于「真的能住进去的房量」，把房间维度的可用性（enabled / maintenance）
 *          正确折算到房型维度的库存与门户可售状态上。
 * 覆盖两个口径问题：
 *   1) 维修中的房间不贡献库存：房型下唯一房间被置维修后，门户 available 变 false，下单返回 409 INVENTORY_CONFLICT；
 *      维修结束后恢复可售并能正常下单（回归：不能把维修状态永久残留）。
 *   2) 停用/置维修不能吃掉已售库存：当剩余可用房量少于「已售但未分房的 reserved 预订数」时，
 *      停止售卖（停用/维修）最后一间房应返回 409 INVALID_STATE，且该房间保持原状（事务性拒绝）。
 * 用例自建房型与房间（名称/房号带时间戳与自增号），不依赖演示数据的房间数量，用例之间互不干扰。
 * 约定：本文件仅补充中文注释，未改动任何测试代码、断言值与用例名称。
 */
// 引入 Node 内置断言（strict 变体）
import assert from 'node:assert/strict'
// 引入 node:test 的钩子与用例声明
import { after, before, describe, test } from 'node:test'

// 引入测试支撑工具：客户端工厂、登录、幂等键生成、隔离环境准备/清理、真实服务启动
import { createClient, login, nextIdempotencyKey, prepareEnv, removeEnvDir, startServer } from './support.ts'
// 以 type-only 方式引入 Client 类型用于变量标注
import type { Client } from './support.ts'

// 分页响应体形状（泛型 T 为条目类型）
interface PageBody<T> {
  // items：本页数据
  items: T[]
  // total：总条数
  total: number
  // page：当前页码
  page: number
  // pageSize：每页条数
  pageSize: number
}

// 统一错误响应体形状
interface ErrorBody {
  // code：错误码（INVENTORY_CONFLICT / INVALID_STATE 等）
  code: string
  // message：提示文案（用例会匹配其中的关键词）
  message: string
}

// 管理端房型响应体形状（只取本文件用到的字段）
interface AdminRoomType {
  // id：房型主键，用于后续建房与下单
  id: string
  // name：房型名称（带时间戳保证唯一）
  name: string
  // capacity：可住人数
  capacity: number
  // enabled：房型是否售卖中
  enabled: boolean
}

// 房间响应体形状
interface Room {
  // id：房间主键（PATCH 时用）
  id: string
  // roomNumber：房号（本文件用自增数字，避免与种子房号冲突）
  roomNumber: string
  // roomTypeId：所属房型
  roomTypeId: string
  // enabled：房间是否启用；停用的房间不参与售卖
  enabled: boolean
  // maintenance：房间是否维修中；维修房间同样不贡献库存
  maintenance: boolean
}

// 门户房型响应体形状
interface PublicRoomType {
  // id：房型主键
  id: string
  // available：该日期区间内是否可售——由「可实际入住的房量 - 已售数量」推导
  available?: boolean
}

// 预订响应体形状（只取 id 与状态）
interface Reservation {
  // id：预订主键
  id: string
  // status：预订状态，未分房成功下单后应为 reserved
  status: string
}

// 文件级说明（原文保留）：两个口径问题与自建数据策略
/**
 * 可售库存必须等于「真的能住进去的房量」。
 *
 * 覆盖两个口径问题：
 * 1. 维修中的房间不贡献库存：唯一房间维修时门户 available 为 false，下单 409 INVENTORY_CONFLICT；
 * 2. 停用/置维修不能吃掉已售库存：剩余可用房量少于「未分房的 reserved 预订数」时 409 INVALID_STATE。
 *
 * 用例自建房型与房间（名称/房号带时间戳），不依赖演示数据的房间数。
 */
// 主测试组：房间可用性（启用/维修）与房型可售库存的口径一致性
describe('可售库存与房间维修/停用', () => {
  // dir：本次测试的隔离临时目录
  let dir = ''
  // close：HTTP 服务关闭函数
  let close: () => Promise<void>
  // baseUrl：随机端口服务根地址
  let baseUrl = ''
  // manager：经理客户端（有房型/房间/预订的日常运营权限）
  let manager: Client
  // anonymous：未登录客户端，用于读取公开门户数据（游客视角）
  let anonymous: Client
  // day：把「酒店时区下的今天 + N 天」格式化为日期字符串
  let day: (offset: number) => string

  // 运行时间戳后缀：拼进房型名称，避免多次运行或并行测试重名
  const stamp = `${Date.now()}`
  // 房号计数器：从 900 起自增，避开种子房号且保证唯一
  let roomNumberCounter = 900

  // 辅助函数 listAll：查询管理端列表并断言成功，默认一页取 100 条（便于用 items 找特定房间）
  async function listAll<T>(path: string, query = 'pageSize=100'): Promise<PageBody<T>> {
    // 发起 GET 列表请求
    const response = await manager.request<PageBody<T>>('GET', path, { query })
    // 断言查询成功，失败消息带上路径便于定位
    assert.equal(response.status, 200, `${path} 查询失败`)
    // 返回分页体
    return response.body
  }

  // 辅助函数 createRoomType：创建一个启用的房型（每次调用都是新数据，保证用例相互独立）
  async function createRoomType(name: string): Promise<AdminRoomType> {
    // POST /admin/room-types 建房型
    const created = await manager.request<AdminRoomType>('POST', '/admin/room-types', {
      // 请求体
      body: {
        // 名称（带时间戳）
        name,
        // 床型：1 张 1.8 米大床
        bedType: '1 张 1.8 米大床',
        // 可住 2 人
        capacity: 2,
        // 每晚 450.00 元（以分为单位存储，避免浮点误差）
        nightlyRateCents: 45_000,
        // 币种：人民币
        currency: 'CNY',
        // 创建后即为售卖中
        enabled: true,
      },
    })
    // 断言 201：建房型成功（前置失败会让后续所有库存断言失去意义）
    assert.equal(created.status, 201, '房型创建应成功')
    // 返回创建结果（含服务端生成的 id）
    return created.body
  }

  // 辅助函数 createRoom：给指定房型创建一间启用的房间
  async function createRoom(roomTypeId: string): Promise<Room> {
    // 房号自增，保证不与已有房号冲突（房号通常有唯一约束）
    roomNumberCounter += 1
    // POST /admin/rooms 建房间
    const created = await manager.request<Room>('POST', '/admin/rooms', {
      // 请求体
      body: {
        // 房号（字符串，保留前导零能力）
        roomNumber: `${roomNumberCounter}`,
        // 归属房型
        roomTypeId,
        // 楼层固定 9
        floor: '9',
        // 创建即启用
        enabled: true,
      },
    })
    // 断言 201：建房间成功
    assert.equal(created.status, 201, '房间创建应成功')
    // 返回创建结果（含房间 id，后续 PATCH 用）
    return created.body
  }

  // 辅助函数说明（原文保留）：不预设结果，由用例自己断言状态码
  /** 创建预订：成功时 body 为预订，失败时为错误体，交由用例断言状态码。 */
  // 辅助函数 createReservation：为指定房型下单，返回状态码 + 响应体（成功为预订，失败为错误体）
  async function createReservation(
    roomTypeId: string,
    // 返回类型：并集形状，调用方按 status 判断是成功体还是错误体
    contactName: string,
  ): Promise<{ status: number; body: Reservation & Partial<ErrorBody> }> {
    // POST /admin/reservations 创建预订
    return manager.request<Reservation & Partial<ErrorBody>>('POST', '/admin/reservations', {
      // 请求体
      body: {
        // 目标房型
        roomTypeId,
        // 入住日期：今天 +120 天（远离种子数据与其他用例的区间）
        checkinDate: day(120),
        // 离店日期：今天 +122 天（住 2 晚）
        checkoutDate: day(122),
        // 入住 2 人
        guestCount: 2,
        // 联系人姓名（用于识别该用例的数据）
        contactName,
        // 联系电话
        contactPhone: '13900000000',
      },
      // 每次下单用新的幂等键：这里要测的是库存口径，不是幂等回放
      idempotencyKey: nextIdempotencyKey('inventory-create'),
    })
  }

  // 辅助函数说明（原文保留）：不带日期时 available 缺省，因此恒定带日期查询
  /** 门户列表里某房型的 available；不带日期时该字段缺省，这里恒定带日期查询。 */
  // 辅助函数 publicAvailable：以游客身份查询门户房型列表中该房型的 available 字段
  async function publicAvailable(roomTypeId: string): Promise<boolean | undefined> {
    // GET /public/room-types（公开接口，无需登录）
    const response = await anonymous.request<PageBody<PublicRoomType>>('GET', '/public/room-types', {
      // 查询串：必须与下单区间一致，否则库存口径不同无法对比
      query: `checkinDate=${day(120)}&checkoutDate=${day(122)}&pageSize=100`,
    })
    // 断言查询成功
    assert.equal(response.status, 200)
    // 找到目标房型并取出 available（找不到时为 undefined，交给用例断言）
    return response.body.items.find((item) => item.id === roomTypeId)?.available
  }

  // before：一次性环境准备（迁移 + 种子 + 起服务 + 日期工具 + 经理与游客客户端）
  before(async () => {
    // 创建隔离临时目录并注入数据库等环境变量
    dir = prepareEnv()
    // 并行动态导入应用、迁移器、种子脚本与日期工具
    const [{ createApp }, { runMigrations }, { seedDemoData }, dates] = await Promise.all([
      // createApp：装配中间件与路由
      import('../src/app.ts'),
      // runMigrations：建表（房型、房间、预订、库存相关表）
      import('../src/db/migrate.ts'),
      // seedDemoData：写入演示酒店、房型、房间与账号
      import('../src/db/seed.ts'),
      // 日期工具：按门店时区计算今天
      import('../src/lib/date.ts'),
    ])
    // 执行迁移
    runMigrations()
    // 灌入种子数据
    seedDemoData()
    // 启动真实 HTTP 服务
    const server = await startServer(createApp())
    // 记录关闭函数
    close = server.close
    // 记录根地址
    baseUrl = server.baseUrl
    // 取酒店时区下的今天，作为相对日期基准（避免 UTC 跨日误差）
    const today = dates.todayInHotelTimeZone()
    // 生成偏移日期字符串
    day = (offset: number) => dates.addDays(today, offset)

    // 经理客户端（建数据与下订都用它）
    manager = createClient(baseUrl)
    // 登录并断言成功
    assert.equal((await login(manager, 'manager', 'Manager@2026')).status, 200)
    // 游客客户端（无会话），用于读取公开门户的真实可售状态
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

  // 用例 1（基线）：唯一房间可用的房型，门户应显示可售 —— 为后面的「维修 -> 不可售」提供对照
  test('唯一房间的房型初始为可售：门户 available 为 true', async () => {
    // 新建一个只有一间房的房型
    const roomType = await createRoomType(`唯一房型-${stamp}`)
    // 给该房型加唯一一间房（默认启用、非维修）
    await createRoom(roomType.id)
    // 断言门户 available 为 true：可用房量 1 > 已售 0，因此可售
    assert.equal(await publicAvailable(roomType.id), true)
  })

  // 用例 2：唯一房间置维修后，房型必须立刻不可售，且下单被库存冲突拒绝
  test('唯一房间置维修后门户 available 为 false，创建预订返回 409 INVENTORY_CONFLICT', async () => {
    // 新建房型
    const roomType = await createRoomType(`维修房型-${stamp}`)
    // 建唯一一间房
    const room = await createRoom(roomType.id)
    // 先断言初始可售（否则后面的 false 可能来自别的原因）
    assert.equal(await publicAvailable(roomType.id), true)

    // 把该房间置为维修中（PATCH 房间的 maintenance 字段）
    const maintained = await manager.request<Room>('PATCH', `/admin/rooms/${room.id}`, {
      // 只提交维修状态
      body: { maintenance: true },
    })
    // 断言 200：房间状态可修改（此时没有已售库存，允许置维修）
    assert.equal(maintained.status, 200)
    // 断言回显 maintenance 为 true
    assert.equal(maintained.body.maintenance, true)

    // 列表与详情都按「可实际入住的房量」给 available
    // 断言门户列表的 available 变为 false：维修房间不贡献库存（这是本文件的核心口径）
    assert.equal(await publicAvailable(roomType.id), false)
    // 再检查房型详情接口，避免只有列表口径修好、详情口径仍然错误
    const detail = await anonymous.request<PublicRoomType>(
      // GET /public/room-types/:id 详情
      'GET',
      // 路径带上房型 id
      `/public/room-types/${roomType.id}`,
      // 日期区间与列表查询保持一致
      { query: `checkinDate=${day(120)}&checkoutDate=${day(122)}` },
    )
    // 断言详情请求成功
    assert.equal(detail.status, 200)
    // 断言详情里的 available 也是 false：列表与详情两个口径必须一致
    assert.equal(detail.body.available, false)

    // 尝试下单（此时房型下唯一房间在维修，可售库存为 0）
    const booking = await createReservation(roomType.id, '维修期住客')
    // 断言 409：库存不足属于状态冲突，不是参数错误
    assert.equal(booking.status, 409)
    // 断言错误码 INVENTORY_CONFLICT，前端据此提示「该日期已满房」
    assert.equal(booking.body.code, 'INVENTORY_CONFLICT')
  })

  // 用例 3：维修不消耗库存 —— 下单被拒、结束维修后恢复可售并可再次下单（回归）
  test('维修房间不计库存：下单直接 409，结束维修后恢复可售并可再次下单', async () => {
    // 新建房型
    const roomType = await createRoomType(`维修恢复房型-${stamp}`)
    // 建唯一一间房
    const room = await createRoom(roomType.id)

    // 置维修（此处不检查返回，只关注后续下单结果）
    await manager.request<Room>('PATCH', `/admin/rooms/${room.id}`, {
      // 提交 maintenance: true
      body: { maintenance: true },
    })

    // 维修期间尝试下单（直接构造请求，便于断言错误体）
    const blocked = await manager.request<ErrorBody>('POST', '/admin/reservations', {
      // 请求体
      body: {
        // 目标房型
        roomTypeId: roomType.id,
        // 入住日期
        checkinDate: day(120),
        // 离店日期
        checkoutDate: day(122),
        // 2 位住客
        guestCount: 2,
        // 联系人
        contactName: '维修期住客',
        // 电话
        contactPhone: '13900000000',
      },
      // 幂等键（本用例关心库存，不关心幂等）
      idempotencyKey: nextIdempotencyKey('maintenance-blocked'),
    })
    // 断言 409：维修房间不贡献库存，必然超卖保护
    assert.equal(blocked.status, 409)
    // 断言错误码 INVENTORY_CONFLICT
    assert.equal(blocked.body.code, 'INVENTORY_CONFLICT')

    // 结束维修，把 maintenance 改回 false
    const restored = await manager.request<Room>('PATCH', `/admin/rooms/${room.id}`, {
      // 提交 maintenance: false
      body: { maintenance: false },
    })
    // 断言 200：恢复操作本身成功
    assert.equal(restored.status, 200)
    // 断言门户重新变为可售：证明维修状态没有把房间永久从库存里剔除
    assert.equal(await publicAvailable(roomType.id), true)

    // 恢复后再次下单，应成功
    const welcome = await createReservation(roomType.id, '维修结束住客')
    // 断言 201 Created
    assert.equal(welcome.status, 201)
    // 断言预订状态为 reserved（未分房）：说明库存确实被这单占用
    assert.equal(welcome.body.status, 'reserved')
  })

  // 用例 4：还有第二间可用房时，停用其中一间应被允许（剩余房量仍能安置已售未分房的预订）
  test('存在未分房预订时，停用有第二间可用房的房间返回 200', async () => {
    // 新建房型
    const roomType = await createRoomType(`停用房型A-${stamp}`)
    // 建第一间房
    const firstRoom = await createRoom(roomType.id)
    // 建第二间房
    const secondRoom = await createRoom(roomType.id)

    // 先下 1 单，使其成为「未分房的 reserved 预订」（必须占用一间房的容量）
    const reserved = await createReservation(roomType.id, '未分房住客')
    // 断言下单成功 201
    assert.equal(reserved.status, 201)
    // 断言状态为 reserved（未分房），这正是库存必须保护的对象
    assert.equal(reserved.body.status, 'reserved')

    // 停用第二间房（此时可用房 2 - 已售 1 = 1，仍够用）
    const disabled = await manager.request<Room>('PATCH', `/admin/rooms/${secondRoom.id}`, {
      // 提交 enabled: false
      body: { enabled: false },
    })
    // 断言 200：允许停用，因为剩余 1 间仍能安置那 1 条未分房预订
    assert.equal(disabled.status, 200)
    // 断言回显 enabled 为 false
    assert.equal(disabled.body.enabled, false)

    // 剩余 1 间可用房，仍能安置那 1 条未分房预订
    // 读房间列表，确认第一间房没有被动到
    const rooms = await listAll<Room>('/admin/rooms')
    // 断言第一间房仍为启用（停用操作的作用范围只应是目标房间）
    assert.equal(rooms.items.find((item) => item.id === firstRoom.id)?.enabled, true)
  })

  // 用例 5：停用最后一间可用房必须被拒绝（否则已售的未分房预订将无法安置 = 超卖）
  test('停用该房型最后一间可用房返回 409 INVALID_STATE，房间保持启用', async () => {
    // 新建房型
    const roomType = await createRoomType(`停用房型B-${stamp}`)
    // 建第一间房
    const firstRoom = await createRoom(roomType.id)
    // 建第二间房
    const secondRoom = await createRoom(roomType.id)

    // 下 1 单占用 1 间容量
    const reserved = await createReservation(roomType.id, '未分房住客')
    // 断言下单成功
    assert.equal(reserved.status, 201)
    // 断言未分房状态
    assert.equal(reserved.body.status, 'reserved')

    // 先停用第二间（可用 2 - 已售 1 = 1，仍够，允许）
    assert.equal(
      // 提交 enabled: false
      (await manager.request<Room>('PATCH', `/admin/rooms/${secondRoom.id}`, {
        // 只改启用状态
        body: { enabled: false },
      })).status,
      200,
    )

    // 再停用最后一间可用房：此时会导致已售预订无法安置
    const blocked = await manager.request<ErrorBody>('PATCH', `/admin/rooms/${firstRoom.id}`, {
      // 提交 enabled: false
      body: { enabled: false },
    })
    // 断言 409 Conflict：与当前库存状态冲突
    assert.equal(blocked.status, 409)
    // 断言错误码 INVALID_STATE：状态不变量被破坏，而非请求参数非法
    assert.equal(blocked.body.code, 'INVALID_STATE')
    // 断言错误文案包含「库存」或「入住」关键词：让运营人员能看懂被拒原因
    assert.match(blocked.body.message, /库存|入住/)

    // 回读房间列表，验证被拒的请求没有产生副作用
    const rooms = await listAll<Room>('/admin/rooms')
    // 断言第一间房仍为启用：409 不是「先改后报错」，必须整笔拒绝
    assert.equal(rooms.items.find((item) => item.id === firstRoom.id)?.enabled, true)
  })

  // 用例 6：维修与停用同源 —— 还有第二间可用房时，置维修其中一间应被允许
  test('存在未分房预订时，置维修有第二间可用房的房间返回 200', async () => {
    // 新建房型
    const roomType = await createRoomType(`维修房型A-${stamp}`)
    // 建第一间房
    const firstRoom = await createRoom(roomType.id)
    // 建第二间房
    const secondRoom = await createRoom(roomType.id)

    // 下 1 单占用 1 间容量
    const reserved = await createReservation(roomType.id, '未分房住客')
    // 断言下单成功
    assert.equal(reserved.status, 201)
    // 断言未分房状态
    assert.equal(reserved.body.status, 'reserved')

    // 把第二间房置维修（可用 2 - 已售 1 = 1，仍够）
    const maintained = await manager.request<Room>('PATCH', `/admin/rooms/${secondRoom.id}`, {
      // 提交 maintenance: true
      body: { maintenance: true },
    })
    // 断言 200：允许置维修
    assert.equal(maintained.status, 200)
    // 断言回显 maintenance 为 true
    assert.equal(maintained.body.maintenance, true)

    // 读房间列表，确认第一间房未被连带处理
    const rooms = await listAll<Room>('/admin/rooms')
    // 断言第一间房 maintenance 仍为 false
    assert.equal(rooms.items.find((item) => item.id === firstRoom.id)?.maintenance, false)
  })

  // 用例 7：置维修最后一间可用房同样必须被拒绝（维修与停用共用同一库存不变量）
  test('置维修该房型最后一间可用房返回 409 INVALID_STATE，房间保持非维修', async () => {
    // 新建房型
    const roomType = await createRoomType(`维修房型B-${stamp}`)
    // 建第一间房
    const firstRoom = await createRoom(roomType.id)
    // 建第二间房
    const secondRoom = await createRoom(roomType.id)

    // 下 1 单占用 1 间容量
    const reserved = await createReservation(roomType.id, '未分房住客')
    // 断言下单成功
    assert.equal(reserved.status, 201)
    // 断言未分房状态
    assert.equal(reserved.body.status, 'reserved')

    // 先把第二间置维修（仍剩 1 间，允许）
    assert.equal(
      // 提交 maintenance: true
      (await manager.request<Room>('PATCH', `/admin/rooms/${secondRoom.id}`, {
        // 只改维修状态
        body: { maintenance: true },
      })).status,
      200,
    )

    // 再把最后一间可用房置维修：会导致已售预订无处安置
    const blocked = await manager.request<ErrorBody>('PATCH', `/admin/rooms/${firstRoom.id}`, {
      // 提交 maintenance: true
      body: { maintenance: true },
    })
    // 断言 409 Conflict
    assert.equal(blocked.status, 409)
    // 断言错误码 INVALID_STATE（与停用分支同码，说明两者共用同一校验）
    assert.equal(blocked.body.code, 'INVALID_STATE')

    // 回读房间列表验证无副作用
    const rooms = await listAll<Room>('/admin/rooms')
    // 断言第一间房 maintenance 仍为 false：被拒的维修请求没有落库
    assert.equal(rooms.items.find((item) => item.id === firstRoom.id)?.maintenance, false)
  })
})
