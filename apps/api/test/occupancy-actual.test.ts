/*
 * 测试文件：apps/api/test/occupancy-actual.test.ts
 * 测试目标：占用量（库存扣减）必须按【实际状态窗口】统计，而不是只按计划离店日统计 ——
 *          否则「逾期待退（checked_in 但计划离店日已过）+ 另一间房维修」会造成门户显示可售、后台仍能下单的超卖。
 * 历史缺陷：可售查询（isRoomTypeAvailable）与 POST /admin/reservations 仍按计划离店日统计占用。
 *          于是「A 逾期未退 + B 置维修」的房型在当天门户显示 available: true，后台也能创建当天预订，
 *          随后两间房都住不进人。
 * 修复后占用按实际窗口：reserved 用计划区间；checked_in 在退房前持续占用，
 *          计划离店日已到/已过时把占用右端延到「门店今天 + 1」。查询、下单与维修校验共用同一口径。
 * 覆盖场景：
 *   1) 2 间房：A 逾期在住 + B 维修 -> 列表与详情 available 均为 false，当天下单 409 INVENTORY_CONFLICT；
 *   2) A 退房后恢复可售 -> available 为 true 且能下单（防止修复时把占用做成永久）；
 *   3) 供给够时不误拒：逾期在住 + 3 间房、仅 1 间维修 -> 仍可售且可下单；
 *   4) 逾期只占用今天：查询明天 available 为 true，明天可下单；
 *   5) reserved 仍按计划日期：过期未入住的 reserved 不额外占用今天（延长规则只适用于 checked_in）；
 *   6) 房间接口不回归：维修状态照旧、重复置维修幂等、确认清洁不受库存口径影响。
 * 每段用例自建房型与房间（名称/房号带时间戳），互不影响。
 * 约定：本文件仅补充中文注释，未改动任何测试代码、断言值与用例名称。
 */
// 引入 Node 内置断言（strict 变体）
import assert from 'node:assert/strict'
// 引入 node:test 的钩子与用例声明
import { after, before, describe, test } from 'node:test'

// 从测试支撑模块导入工具（多行 import，逐个说明）
import {
  // createClient：创建带独立 Cookie 罐的客户端（经理与游客各一个）
  createClient,
  // login：封装登录并保存会话与 CSRF 令牌
  login,
  // nextIdempotencyKey：为下单/入住/退房生成唯一幂等键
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

// 统一错误响应体形状
interface ErrorBody {
  // code：错误码（INVENTORY_CONFLICT / INVALID_STATE）
  code: string
  // message：提示文案
  message: string
}

// 管理端房型响应体形状
interface AdminRoomType {
  // id：房型主键
  id: string
  // name：房型名称（带时间戳唯一）
  name: string
}

// 房间响应体形状
interface Room {
  // id：房间主键
  id: string
  // roomNumber：房号
  roomNumber: string
  // roomTypeId：所属房型
  roomTypeId: string
  // floor：楼层
  floor: string
  // enabled：是否启用（仍在库存里）
  enabled: boolean
  // maintenance：是否维修中（维修房不贡献库存）
  maintenance: boolean
}

// 门户房型响应体形状
interface PublicRoomType {
  // id：房型主键
  id: string
  // available：该日期区间内是否可售
  available?: boolean
}

// 预订响应体形状
interface Reservation {
  // id：预订主键
  id: string
  // status：预订状态
  status: string
}

// 文件级说明（原文保留）：缺陷、修复口径与用例独立性
/**
 * 「先维修、后下单仍会超卖」的回归。
 *
 * 历史缺陷：可售查询（`isRoomTypeAvailable`）与 `POST /admin/reservations` 仍按
 * **计划离店日**统计占用。于是「A 逾期未退（`checked_in`，计划离店日已过）+ B 置维修」
 * 的房型在当天门户显示 `available: true`，后台也能创建当天预订，随后两间房都住不进人。
 *
 * 修复后占用改按**实际窗口**：`reserved` 用计划区间；`checked_in` 在退房前持续占用，
 * 计划离店日已到/已过时延到「门店今天 + 1」。查询、下单与维修校验共用同一口径。
 *
 * 每段用例自建房型与房间（名称/房号带时间戳），互不影响。
 */
// 主测试组：验证「逾期未退仍占住今天」这条口径在门户查询、后台下单与维修校验上的一致性
describe('占用按实际状态统计（逾期未退占住今天）', () => {
  // dir：本次测试的隔离临时目录
  let dir = ''
  // close：HTTP 服务关闭函数
  let close: () => Promise<void>
  // baseUrl：随机端口服务根地址
  let baseUrl = ''
  // manager：经理客户端（建房型/房间、下单、入住退房）
  let manager: Client
  // anonymous：游客客户端（读取公开门户的 available）
  let anonymous: Client
  // day：把「酒店时区下的今天 + offset 天」格式化为日期字符串（offset 可为负数表示过去）
  let day: (offset: number) => string

  // 运行时间戳后缀：拼进房型名称保证唯一
  const stamp = `${Date.now()}`
  // 房号计数器：从 2000 起自增，避开种子房号
  let roomNumberCounter = 2000

  // 辅助函数 createRoomType：建房型并断言成功
  async function createRoomType(name: string): Promise<AdminRoomType> {
    // POST /admin/room-types
    const created = await manager.request<AdminRoomType>('POST', '/admin/room-types', {
      // 请求体
      body: {
        // 名称 + 时间戳
        name: `${name}-${stamp}`,
        // 床型
        bedType: '1 张 1.8 米大床',
        // 可住 2 人
        capacity: 2,
        // 每晚 520.00 元
        nightlyRateCents: 52_000,
        // 币种
        currency: 'CNY',
        // 启用
        enabled: true,
      },
    })
    // 断言 201；失败消息带响应体
    assert.equal(created.status, 201, `创建房型失败：${JSON.stringify(created.body)}`)
    // 返回房型对象
    return created.body
  }

  // 辅助函数 createRoom：建房并断言成功
  async function createRoom(roomTypeId: string): Promise<Room> {
    // 房号自增，避免唯一约束冲突
    roomNumberCounter += 1
    // POST /admin/rooms
    const created = await manager.request<Room>('POST', '/admin/rooms', {
      // 请求体
      body: {
        // 房号
        roomNumber: `${roomNumberCounter}`,
        // 归属房型
        roomTypeId,
        // 楼层 9
        floor: '9',
        // 启用
        enabled: true,
      },
    })
    // 断言 201；失败消息带响应体
    assert.equal(created.status, 201, `创建房间失败：${JSON.stringify(created.body)}`)
    // 返回房间对象
    return created.body
  }

  // 辅助函数 reserve：在相对日期区间创建预订（offset 可为负数，用于构造过去区间）
  async function reserve(
    // 目标房型
    roomTypeId: string,
    // 入住日偏移
    checkinOffset: number,
    // 离店日偏移
    checkoutOffset: number,
  ): Promise<Reservation> {
    // POST /admin/reservations
    const response = await manager.request<Reservation>('POST', '/admin/reservations', {
      // 请求体
      body: {
        // 房型
        roomTypeId,
        // 入住日
        checkinDate: day(checkinOffset),
        // 离店日
        checkoutDate: day(checkoutOffset),
        // 1 位住客
        guestCount: 1,
        // 联系人
        contactName: '占用口径住客',
        // 电话
        contactPhone: '13900000021',
      },
      // 幂等键
      idempotencyKey: nextIdempotencyKey('occupancy'),
    })
    // 断言 201；失败消息带响应体
    assert.equal(response.status, 201, `创建预订失败：${JSON.stringify(response.body)}`)
    // 返回预订对象
    return response.body
  }

  // 辅助函数 checkIn：办理入住并断言成功（用于构造在住状态）
  async function checkIn(reservationId: string, roomId: string): Promise<void> {
    // POST /admin/reservations/:id/check-in
    const response = await manager.request<Reservation>(
      // 方法：POST
      'POST',
      // 路径：带预订 id
      `/admin/reservations/${reservationId}/check-in`,
      // 请求体只带房间 id + 幂等键
      { body: { roomId }, idempotencyKey: nextIdempotencyKey('occupancy-checkin') },
    )
    // 断言 200；失败消息带响应体
    assert.equal(response.status, 200, `办理入住失败：${JSON.stringify(response.body)}`)
    // 断言状态为 checked_in
    assert.equal(response.body.status, 'checked_in')
  }

  // 辅助函数 checkOut：办理退房并断言成功（用于验证「退房后恢复可售」）
  async function checkOut(reservationId: string): Promise<void> {
    // POST /admin/reservations/:id/check-out
    const response = await manager.request<Reservation>(
      // 方法：POST
      'POST',
      // 路径：带预订 id
      `/admin/reservations/${reservationId}/check-out`,
      // 请求体只带幂等键
      { idempotencyKey: nextIdempotencyKey('occupancy-checkout') },
    )
    // 断言 200；失败消息带响应体
    assert.equal(response.status, 200, `办理退房失败：${JSON.stringify(response.body)}`)
    // 断言状态为 checked_out
    assert.equal(response.body.status, 'checked_out')
  }

  // 辅助函数 setMaintenance：设置房间维修状态（true/false），返回结果供断言
  function setMaintenance(
    // 房间 id
    roomId: string,
    // 目标维修状态
    value: boolean,
  ): Promise<{ status: number; body: Room & Partial<ErrorBody> }> {
    // PATCH 房间，只改 maintenance 字段
    return manager.request<Room & Partial<ErrorBody>>('PATCH', `/admin/rooms/${roomId}`, {
      // 请求体
      body: { maintenance: value },
    })
  }

  // 辅助函数说明（原文保留）：门户列表里某房型的 available，恒定带日期查询
  /** 门户列表里某房型的 available（恒定带日期查询）。 */
  // 辅助函数 publicAvailable：以游客身份查询门户房型列表中该房型的 available
  async function publicAvailable(
    // 房型 id
    roomTypeId: string,
    // 查询区间的入住偏移
    checkinOffset: number,
    // 查询区间的离店偏移
    checkoutOffset: number,
  ): Promise<boolean | undefined> {
    // GET /public/room-types（公开接口）
    const response = await anonymous.request<{ items: PublicRoomType[] }>(
      // 方法：GET
      'GET',
      // 路径：公开房型列表
      '/public/room-types',
      {
        // 查询串：日期区间必须与用例意图一致，否则库存口径不可比
        query: `checkinDate=${day(checkinOffset)}&checkoutDate=${day(checkoutOffset)}&pageSize=100`,
      },
    )
    // 断言查询成功；失败消息带响应体
    assert.equal(response.status, 200, JSON.stringify(response.body))
    // 找到目标房型并取出 available（缺失时 undefined）
    return response.body.items.find((item) => item.id === roomTypeId)?.available
  }

  // 辅助函数 publicDetailAvailable：查询门户房型详情的 available（与列表口径对照）
  async function publicDetailAvailable(
    // 房型 id
    roomTypeId: string,
    // 入住偏移
    checkinOffset: number,
    // 离店偏移
    checkoutOffset: number,
  ): Promise<boolean | undefined> {
    // GET /public/room-types/:id
    const response = await anonymous.request<PublicRoomType>(
      // 方法：GET
      'GET',
      // 路径：带房型 id
      `/public/room-types/${roomTypeId}`,
      // 查询串：日期区间
      { query: `checkinDate=${day(checkinOffset)}&checkoutDate=${day(checkoutOffset)}` },
    )
    // 断言查询成功；失败消息带响应体
    assert.equal(response.status, 200, JSON.stringify(response.body))
    // 返回 available
    return response.body.available
  }

  // 辅助函数说明（原文保留）：后台下单，成功 201，库存不足 409 INVENTORY_CONFLICT
  /** 后台下单：成功 201，库存不足 409 INVENTORY_CONFLICT。 */
  // 辅助函数 book：以经理身份下单但不预设结果，返回状态码 + 响应体
  function book(
    // 房型
    roomTypeId: string,
    // 入住偏移
    checkinOffset: number,
    // 离店偏移
    checkoutOffset: number,
  ): Promise<{ status: number; body: Reservation & Partial<ErrorBody> }> {
    // POST /admin/reservations，泛型用交叉类型表达「成功体或错误体」
    return manager.request<Reservation & Partial<ErrorBody>>('POST', '/admin/reservations', {
      // 请求体
      body: {
        // 房型
        roomTypeId,
        // 入住日
        checkinDate: day(checkinOffset),
        // 离店日
        checkoutDate: day(checkoutOffset),
        // 1 位住客
        guestCount: 1,
        // 联系人
        contactName: '占用口径下单',
        // 电话
        contactPhone: '13900000022',
      },
      // 幂等键
      idempotencyKey: nextIdempotencyKey('occupancy-book'),
    })
  }

  // 辅助函数说明（原文保留）：造一条「逾期未退」的在住记录，与真实业务路径一致
  /**
   * 造一条「逾期未退」的在住记录：计划离店日早于今天，客人还没退房。
   * 先建预订（过去区间）再办入住，与真实业务路径一致。
   */
  // 辅助函数 checkInOverdue：先建过去区间的预订（今天 -3 到昨天），再办入住，得到逾期在住记录
  async function checkInOverdue(roomTypeId: string, roomId: string): Promise<Reservation> {
    // 预订区间 [今天-3, 今天-1)：计划离店日已过（昨天），本应早退房
    const overdue = await reserve(roomTypeId, -3, -1)
    // 办理入住（分到指定房间），状态变为 checked_in 但不会自动退房
    await checkIn(overdue.id, roomId)
    // 返回该预订
    return overdue
  }

  // before：一次性环境准备（迁移 + 种子 + 起服务 + 日期工具 + 经理与游客客户端）
  before(async () => {
    // 创建隔离临时目录并注入数据库等环境变量
    dir = prepareEnv()
    // 并行动态导入应用、迁移器、种子脚本与日期工具
    const [{ createApp }, { runMigrations }, { seedDemoData }, dates] = await Promise.all([
      // createApp：装配中间件与路由
      import('../src/app.ts'),
      // runMigrations：建表
      import('../src/db/migrate.ts'),
      // seedDemoData：写入演示数据与账号
      import('../src/db/seed.ts'),
      // 日期工具：按门店时区求今天并做偏移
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
    // 取酒店时区下的今天：逾期判定必须基于门店时区
    const today = dates.todayInHotelTimeZone()
    // 生成可正可负的偏移日期
    day = (offset: number) => dates.addDays(today, offset)

    // 经理客户端
    manager = createClient(baseUrl)
    // 登录并断言成功
    assert.equal((await login(manager, 'manager', 'Manager@2026')).status, 200)
    // 游客客户端（无会话），读取公开门户的真实可售状态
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

  // 用例 1（核心回归）：2 间房、A 逾期在住 + B 维修 -> 今天无可售量，列表/详情均 false，下单 409
  test('2 间房：A 逾期在住 + B 维修 → 列表与详情 available 为 false，下单 409', async () => {
    // 建房型
    const roomType = await createRoomType('逾期超卖房型')
    // 房间 A：将被逾期在住占用
    const roomA = await createRoom(roomType.id)
    // 房间 B：将被置维修
    const roomB = await createRoom(roomType.id)

    // 在 A 上造一条逾期未退的在住记录
    await checkInOverdue(roomType.id, roomA.id)
    // B 置维修时供给仍有 1 间（A），需求只有 A 自己的逾期占用，所以允许
    // 把 B 置维修：此刻还没有「今天的客人」，减掉 B 不违反库存不变量，因此应允许
    const maintained = await setMaintenance(roomB.id, true)
    // 断言 200：这一步必须成功，否则后面「当天无房」的场景就构造不出来
    assert.equal(maintained.status, 200, '此时还没有当天的客人，减掉 B 不冲突')

    // 复现点：A 逾期未退仍占着今晚，B 在维修 → 当天没有可售量
    // 复现点：A 逾期未退仍占着今晚，B 在维修 -> 当天没有可售量（旧实现会错误显示可售）
    assert.equal(
      // 查询今天到明天的可售状态
      await publicAvailable(roomType.id, 0, 1),
      // 期望 false
      false,
      // 断言消息：逾期在住仍占住今晚，门户不能显示可售
      '逾期在住仍占住今晚，门户不能显示可售',
    )
    // 断言详情接口同口径（列表与详情必须一致，否则前端两处显示不同）
    assert.equal(await publicDetailAvailable(roomType.id, 0, 1), false, '详情同口径')

    // 尝试在当天后台下单
    const blocked = await book(roomType.id, 0, 1)
    // 断言 409；失败消息带响应体
    assert.equal(blocked.status, 409, `当天下单必须被拒：${JSON.stringify(blocked.body)}`)
    // 断言错误码 INVENTORY_CONFLICT
    assert.equal(blocked.body.code, 'INVENTORY_CONFLICT')
  })

  // 用例 2：A 退房后今晚空出一间 -> available 为 true 且能下单（防止修复把占用做成永久）
  test('A 退房后恢复可售：available 为 true 且能下单', async () => {
    // 建房型
    const roomType = await createRoomType('退房恢复房型')
    // 房间 A
    const roomA = await createRoom(roomType.id)
    // 房间 B
    const roomB = await createRoom(roomType.id)

    // 在 A 上造逾期在住记录
    const overdue = await checkInOverdue(roomType.id, roomA.id)
    // 把 B 置维修，并断言成功
    assert.equal((await setMaintenance(roomB.id, true)).status, 200)
    // 断言此刻今天不可售（回到用例 1 的场景）
    assert.equal(await publicAvailable(roomType.id, 0, 1), false)

    // 让 A 上的客人退房（占用应该结束）
    await checkOut(overdue.id)
    // 断言今天恢复可售：退房后占用窗口结束，B 仍在维修但 A 已空出
    assert.equal(await publicAvailable(roomType.id, 0, 1), true, '客人退房后今晚空出一间')
    // 断言详情同样为 true
    assert.equal(await publicDetailAvailable(roomType.id, 0, 1), true)

    // 当天后台下单应成功
    const bookable = await book(roomType.id, 0, 1)
    // 断言 201；失败消息带响应体
    assert.equal(bookable.status, 201, JSON.stringify(bookable.body))
    // 断言状态为 reserved
    assert.equal(bookable.body.status, 'reserved')
  })

  // 用例 3：供给够时不误拒——逾期在住 + 3 间房、仅 1 间维修 -> 仍可售且可下单
  test('逾期在住 + 3 间房、仅 1 间维修 → 仍可售且可下单（供给够）', async () => {
    // 建房型
    const roomType = await createRoomType('逾期三间房型')
    // 房间 A：被逾期记录占用
    const roomA = await createRoom(roomType.id)
    // 第二间房：保持可用（不关心 id，只为凑供给）
    await createRoom(roomType.id)
    // 房间 C：将被置维修
    const roomC = await createRoom(roomType.id)

    // 在 A 上造逾期在住记录
    await checkInOverdue(roomType.id, roomA.id)
    // 把 C 置维修
    const maintained = await setMaintenance(roomC.id, true)
    // 断言 200；失败消息带响应体
    assert.equal(maintained.status, 200, JSON.stringify(maintained.body))

    // 供给 2（A 以外还有一间）、需求 1（A 的逾期占用）→ 当天仍可售
    // 供给 2（除 A 外还有一间可用）、需求 1（A 的逾期占用）-> 当天仍可售
    assert.equal(await publicAvailable(roomType.id, 0, 1), true)
    // 当天后台下单应成功
    const bookable = await book(roomType.id, 0, 1)
    // 断言 201；失败消息带响应体
    assert.equal(bookable.status, 201, JSON.stringify(bookable.body))
  })

  // 用例 4：逾期延长只作用于「今天」——查询明天应可售，且明天能下单
  test('逾期只占用今天：查询明天 available 为 true', async () => {
    // 建房型
    const roomType = await createRoomType('逾期明日可售房型')
    // 房间 A
    const roomA = await createRoom(roomType.id)
    // 房间 B
    const roomB = await createRoom(roomType.id)

    // 在 A 上造逾期在住记录
    await checkInOverdue(roomType.id, roomA.id)
    // 把 B 置维修并断言成功
    assert.equal((await setMaintenance(roomB.id, true)).status, 200)

    // 断言今晚不可售（被逾期记录占住）
    assert.equal(await publicAvailable(roomType.id, 0, 1), false, '今晚被逾期占用')
    // 断言明天可售：逾期记录的延长占用只延到「门店今天 + 1」，不会无限延长
    assert.equal(await publicAvailable(roomType.id, 1, 2), true, '明天不再被逾期记录占用')
    // 断言详情同样为 true
    assert.equal(await publicDetailAvailable(roomType.id, 1, 2), true)

    // 明天后台下单应成功
    const tomorrow = await book(roomType.id, 1, 2)
    // 断言 201；失败消息带响应体
    assert.equal(tomorrow.status, 201, JSON.stringify(tomorrow.body))
  })

  // 用例 5：延长规则不适用于 reserved —— 过期未入住的预订只占计划区间，不额外占用今天
  test('reserved 仍按计划日期：逾期延长规则不适用于未入住记录', async () => {
    // 建房型
    const roomType = await createRoomType('计划日期房型')
    // 建一间房（供给 1）
    await createRoom(roomType.id)

    // 一条计划离店日已过的 `reserved`（客人一直没来）：它只占计划区间，不占今天
    // 一条计划区间已过去的 reserved（客人一直没来）：只占 [今天-5, 今天-3)
    await reserve(roomType.id, -5, -3)

    // 断言计划区间内的那一晚仍算占用（reserved 按计划日期生效）
    assert.equal(await publicAvailable(roomType.id, -5, -4), false, '计划区间当晚仍算占用')
    // 断言今天不被这条过期 reserved 额外占用：若延长规则被误用到 reserved 上，这里会变成 false
    assert.equal(await publicAvailable(roomType.id, 0, 1), true, '过期的 reserved 不额外占用今天')
    // 当天后台下单应成功
    const bookable = await book(roomType.id, 0, 1)
    // 断言 201；失败消息带响应体
    assert.equal(bookable.status, 201, JSON.stringify(bookable.body))
  })

  // 用例 6（回归）：房间维度的既有接口不受库存口径改动影响
  test('房间列表与直接改房间不回归：维修状态照旧、确认清洁仍可用', async () => {
    // 建房型
    const roomType = await createRoomType('房间接口回归房型')
    // 房间 A：将被逾期在住占用
    const roomA = await createRoom(roomType.id)
    // 房间 B：将被置维修
    const roomB = await createRoom(roomType.id)

    // 在 A 上造逾期在住记录
    await checkInOverdue(roomType.id, roomA.id)
    // 把 B 置维修并断言成功
    assert.equal((await setMaintenance(roomB.id, true)).status, 200)

    // 列表仍按真实字段返回（GET /admin/rooms 是房间读取入口，契约无 /admin/rooms/:id）
    // 读取房间列表（GET /admin/rooms 是房间读取入口，契约里没有 /admin/rooms/:id）
    const rooms = await manager.request<{ items: Room[] }>('GET', '/admin/rooms', {
      // 查询串：一页 100 条
      query: 'pageSize=100',
    })
    // 断言请求成功
    assert.equal(rooms.status, 200)
    // 找到房间 B
    const keptB = rooms.body.items.find((item) => item.id === roomB.id)
    // 断言 maintenance 为 true：维修标记必须按真实字段返回，不能被库存口径改写
    assert.equal(keptB?.maintenance, true)
    // 断言 enabled 仍为 true：维修不等于停用，两者是不同维度
    assert.equal(keptB?.enabled, true)
    // 找到房间 A
    const keptA = rooms.body.items.find((item) => item.id === roomA.id)
    // 断言 A 仍为启用：在住房间仍然在库存里（房间本身可用，只是被占用）
    assert.equal(keptA?.enabled, true, '在住房间仍在库存里（房间本身可用）')

    // 直接操作房间：重复置维修是幂等的，确认清洁不受库存口径影响
    // 重复置维修：应当是幂等操作，第二次仍 200
    const again = await setMaintenance(roomB.id, true)
    // 断言 200；失败消息带响应体
    assert.equal(again.status, 200, JSON.stringify(again.body))
    // 对在住的房间 A 确认清洁：清洁状态与库存占用是两个独立维度
    const cleaned = await manager.request<Room>('POST', `/admin/rooms/${roomA.id}/mark-clean`)
    // 断言 200；失败消息带响应体
    assert.equal(cleaned.status, 200, JSON.stringify(cleaned.body))
    // 断言返回的是房间 A，说明清洁操作作用于目标房间
    assert.equal(cleaned.body.id, roomA.id)
  })
})
