/*
 * 测试文件：apps/api/test/occupancy-early-checkin.test.ts
 * 测试目标：占用窗口的起点必须固定为【实际入住日】，且提前入住当天就要占住库存 —— 两条互补的口径回归。
 * 第一部分（第一个 describe）：起点固定的回归。
 *   历史缺陷：occupancyWindow 用 min(计划入住日, 查询时的今天) 当起点，起点会随日期移动。
 *   客人 10 日入住（计划 12 日到店），11 日回查 10 日时起点被抬到 11 日，已经被住过的那一晚又显示成可用。
 *   修复：办理入住时把门店当天日期写进 checked_in_date，起点固定为 min(计划入住日, checked_in_date ?? 计划入住日)，
 *   跨过午夜也不回退。看板（MIN(checkin_date, COALESCE(checked_in_date, checkin_date))）与门户可售共用同一口径。
 *   历史日期无法用接口造出来，测试里直接改库写 checked_in_date 与 checked_in_at（测试库允许）。
 * 第二部分（第二个 describe）：提前入住即占库存的回归。
 *   历史缺陷：checked_in 只延长结束（逾期未退），起点仍用计划 checkin_date。客人提前一天办完入住时，
 *   当天看板仍显示可用、门户 available 仍为 true、当天还能下单，新客人到店办入住才 409 ROOM_UNAVAILABLE。
 *   修复：checked_in 的占用窗口为 [min(计划入住日, 实际入住日), max(计划离店日, 门店今天+1))。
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
  // code：错误码（INVENTORY_CONFLICT / ROOM_UNAVAILABLE）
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
  // enabled：是否启用
  enabled: boolean
  // maintenance：是否维修中
  maintenance: boolean
  // cleaningStatus：清洁状态（退房后转 needs_cleaning）
  cleaningStatus: 'clean' | 'needs_cleaning'
}

// 房态看板单条记录形状
interface RoomStatusItem {
  // roomId：房间 id
  roomId: string
  // status：该日期下的房态（available / occupied / needs_cleaning）
  status: string
}

// 门户房型响应体形状
interface PublicRoomType {
  // id：房型主键
  id: string
  // available：该日期区间是否可售
  available?: boolean
}

// 预订响应体形状
interface Reservation {
  // id：预订主键
  id: string
  // status：预订状态
  status: string
  // roomId：已分房则记录房间
  roomId: string | null
  // checkinDate：计划入住日
  checkinDate: string
  // checkoutDate：计划离店日
  checkoutDate: string
  // checkedInDate：实际入住日（办理入住时写入门店当天日期）
  checkedInDate: string | null
}

// 第一部分文件级说明（原文保留）：起点固定的缺陷、修复口径与测试手段
/**
 * 「占用起点必须固定在实际入住日」的回归。
 *
 * 历史缺陷：`occupancyWindow` 用 `min(计划入住日, 查询时的今天)` 当起点，起点会随日期移动。
 * 客人 10 日入住（计划 12 日到店），11 日回查 10 日时起点被抬到 11 日，
 * 已经被住过的那一晚又显示成可用。
 *
 * 修复后办理入住时把门店当天的日期写进 `checked_in_date`，起点固定为
 * `min(计划入住日, checked_in_date ?? 计划入住日)`，跨过午夜也不回退。
 * 看板（`MIN(checkin_date, COALESCE(checked_in_date, checkin_date))`）与门户可售
 * （`isRoomTypeAvailable` → `occupancyWindow`）共用同一口径。
 *
 * 历史日期无法用接口造出来，测试里直接改库写 `checked_in_date` 与 `checked_in_at`
 * （测试库允许）：计划入住日保持在未来，实际入住日改成两天前。
 */
// 第一组测试：占用起点固定在实际入住日，跨过午夜回查不回退
describe('实际入住日期固定占用起点（跨午夜不回退）', () => {
  // dir：本次测试的隔离临时目录
  let dir = ''
  // close：HTTP 服务关闭函数
  let close: () => Promise<void>
  // baseUrl：随机端口服务根地址
  let baseUrl = ''
  // manager：经理客户端
  let manager: Client
  // anonymous：游客客户端（读取门户 available）
  let anonymous: Client
  // day：把「酒店时区下的今天 + offset 天」格式化为日期字符串（offset 可为负数）
  let day: (offset: number) => string

  // 运行时间戳后缀：拼进房型名保证唯一
  const stamp = `${Date.now()}`
  // 房号计数器：从 8000 起自增，避开种子房号
  let roomNumberCounter = 8000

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
        // 每晚 440.00 元
        nightlyRateCents: 44_000,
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
        // 楼层 8
        floor: '8',
        // 启用
        enabled: true,
      },
    })
    // 断言 201；失败消息带响应体
    assert.equal(created.status, 201, `创建房间失败：${JSON.stringify(created.body)}`)
    // 返回房间对象
    return created.body
  }

  // 辅助函数 reserve：创建预订并断言成功（offset 可为负数构造过去区间）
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
        contactName: '实际入住日住客',
        // 电话
        contactPhone: '13900000033',
      },
      // 幂等键
      idempotencyKey: nextIdempotencyKey('actual-create'),
    })
    // 断言 201；失败消息带响应体
    assert.equal(response.status, 201, `创建预订失败：${JSON.stringify(response.body)}`)
    // 返回预订对象
    return response.body
  }

  // 辅助函数 checkIn：办理入住并断言成功，返回预订（含 checkedInDate）
  async function checkIn(reservationId: string, roomId: string): Promise<Reservation> {
    // POST /admin/reservations/:id/check-in
    const response = await manager.request<Reservation>(
      // 方法：POST
      'POST',
      // 路径：带预订 id
      `/admin/reservations/${reservationId}/check-in`,
      // 请求体只带房间 id + 幂等键
      { body: { roomId }, idempotencyKey: nextIdempotencyKey('actual-checkin') },
    )
    // 断言 200；失败消息带响应体
    assert.equal(response.status, 200, `办理入住失败：${JSON.stringify(response.body)}`)
    // 断言状态为 checked_in
    assert.equal(response.body.status, 'checked_in')
    // 返回预订（调用方会校验 checkedInDate）
    return response.body
  }

  // 辅助函数 checkOut：办理退房并断言成功
  async function checkOut(reservationId: string): Promise<void> {
    // POST /admin/reservations/:id/check-out
    const response = await manager.request<Reservation>(
      // 方法：POST
      'POST',
      // 路径：带预订 id
      `/admin/reservations/${reservationId}/check-out`,
      // 请求体只带幂等键
      { idempotencyKey: nextIdempotencyKey('actual-checkout') },
    )
    // 断言 200；失败消息带响应体
    assert.equal(response.status, 200, `办理退房失败：${JSON.stringify(response.body)}`)
  }

  // 辅助函数说明（原文保留）：房态看板上某房间在指定日期的状态
  /** 房态看板上某房间在指定日期的状态。 */
  // 辅助函数 boardStatus：查询指定日期的看板并取出目标房间的状态
  async function boardStatus(date: string, roomId: string): Promise<string | undefined> {
    // GET /admin/room-status（date 为必填参数）
    const response = await manager.request<{ items: RoomStatusItem[] }>(
      // 方法：GET
      'GET',
      // 路径：房态看板
      '/admin/room-status',
      // 查询串：指定日期 + 一页 100 条
      { query: `date=${date}&pageSize=100` },
    )
    // 断言请求成功；失败消息带响应体
    assert.equal(response.status, 200, JSON.stringify(response.body))
    // 找到目标房间并返回其状态
    return response.body.items.find((item) => item.roomId === roomId)?.status
  }

  // 辅助函数说明（原文保留）：门户房型列表里某房型的 available
  /** 门户房型列表里某房型的 available。 */
  // 辅助函数 publicAvailable：以游客身份查询指定日期区间的 available
  async function publicAvailable(
    // 房型 id
    roomTypeId: string,
    // 查询区间的入住日
    checkinDate: string,
    // 查询区间的离店日
    checkoutDate: string,
  ): Promise<boolean | undefined> {
    // GET /public/room-types（公开接口）
    const response = await anonymous.request<{ items: PublicRoomType[] }>(
      // 方法：GET
      'GET',
      // 路径：公开房型列表
      '/public/room-types',
      // 查询串：日期区间 + 一页 100 条
      { query: `checkinDate=${checkinDate}&checkoutDate=${checkoutDate}&pageSize=100` },
    )
    // 断言请求成功；失败消息带响应体
    assert.equal(response.status, 200, JSON.stringify(response.body))
    // 找到目标房型并返回 available
    return response.body.items.find((item) => item.id === roomTypeId)?.available
  }

  // 辅助函数说明（原文保留）：直接改库回写历史入住日期，模拟「两天前办的入住」
  /** 直接改库：把实际入住日回写成历史日期（模拟「两天前办的入住」）。 */
  // 辅助函数 backdateCheckIn：把 checked_in_date 与 checked_in_at 改成指定的历史日期
  async function backdateCheckIn(reservationId: string, date: string): Promise<void> {
    // 动态导入数据库模块以取得 getDb
    const { getDb } = await import('../src/db/index.ts')
    // 执行 UPDATE 并保存结果（用于断言影响行数）
    const result = getDb()
      // 预编译 UPDATE
      .prepare(
        // SQL：同时回写实际入住日与入住时间戳（两者必须一致，否则时区相关逻辑会读到不同口径）
        `UPDATE reservations
            SET checked_in_date = ?, checked_in_at = ?
          WHERE id = ?`,
      )
      // 时间戳用「日期 + T06:30:00.000Z」，保证换算到门店时区仍是同一天
      .run(date, `${date}T06:30:00.000Z`, reservationId)
    // 断言恰好更新 1 行：否则后续断言会基于错误的前置数据
    assert.equal(Number(result.changes), 1, '回写历史入住日期失败')
  }

  // 辅助函数说明（原文保留）：造一条「计划入住日在未来、实际入住日改到 offset 天前」的在住记录
  /**
   * 造一条「计划入住日还在未来、实际入住日改到 offset 天前」的在住记录。
   * 计划区间取 [今天+3, 今天+5)，实际入住日 / checked_in_at 回写成历史日期。
   */
  // 辅助函数 earlyStayWithHistoricalCheckIn：先按真实路径入住，再把实际入住日改到历史日期
  async function earlyStayWithHistoricalCheckIn(
    // 目标房型
    roomTypeId: string,
    // 分房房间
    roomId: string,
    // 实际入住日回写的偏移（负数表示过去）
    checkInOffset: number,
  ): Promise<Reservation> {
    // 先建一条计划区间在未来的预订 [今天+3, 今天+5)：这样「起点是否随查询日期移动」才有区分度
    const reservation = await reserve(roomTypeId, 3, 5)
    // 按真实业务路径办理入住（此时 checked_in_date 会被写成门店今天）
    const checkedIn = await checkIn(reservation.id, roomId)
    // 断言入住接口写入的 checkedInDate 就是门店今天：确认基础行为正确
    assert.equal(checkedIn.checkedInDate, day(0), '办理入住先记门店今天')
    // 再把实际入住日回写成历史日期（模拟「客人两天前就住进来了」）
    await backdateCheckIn(reservation.id, day(checkInOffset))
    // 返回入住响应（含 id，供退房用例使用）
    return checkedIn
  }

  // before（第一组）：一次性环境准备（迁移 + 种子 + 起服务 + 日期工具 + 经理与游客客户端）
  before(async () => {
    // 创建隔离临时目录并注入数据库等环境变量
    dir = prepareEnv()
    // 并行动态导入应用、迁移器、种子脚本与日期工具
    const [{ createApp }, { runMigrations }, { seedDemoData }, dates] = await Promise.all([
      // createApp：装配中间件与路由
      import('../src/app.ts'),
      // runMigrations：建表（含 checked_in_date 列）
      import('../src/db/migrate.ts'),
      // seedDemoData：写入演示数据与账号
      import('../src/db/seed.ts'),
      // 日期工具：按门店时区求今天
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
    // 取酒店时区下的今天
    const today = dates.todayInHotelTimeZone()
    // 生成可正可负的偏移日期
    day = (offset: number) => dates.addDays(today, offset)

    // 经理客户端
    manager = createClient(baseUrl)
    // 登录并断言成功
    assert.equal((await login(manager, 'manager', 'Manager@2026')).status, 200)
    // 游客客户端（读取门户可售状态）
    anonymous = createClient(baseUrl)
  })

  // after（第一组）：释放服务、数据库连接与临时目录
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

  // 用例 1：直接测纯函数 occupancyWindow —— 起点取实际入住日，跨午夜不回退
  test('纯函数：起点取实际入住日，跨午夜不回退', async () => {
    // 动态导入被测纯函数（不经过 HTTP，直接验证区间计算逻辑）
    const { occupancyWindow } = await import('../src/modules/shared/availability.ts')

    // 客人 2026-12-10 实际入住、计划 12-12 到店，12-11 回查
    // 构造：客人 2026-12-10 实际入住、计划 12-12 到店，查询日期是 12-11（跨过一次午夜）
    const window = occupancyWindow(
      // 传入记录快照
      {
        // 状态为 checked_in（在住）
        status: 'checked_in',
        // 计划入住日 12-12（在未来）
        checkin_date: '2026-12-12',
        // 计划离店日 12-14
        checkout_date: '2026-12-14',
        // 实际入住日 12-10（历史日期）
        checked_in_date: '2026-12-10',
      },
      // 查询时的「今天」为 12-11（已越过实际入住日）
      '2026-12-11',
    )
    // 断言起点是 12-10（实际入住日），不随查询日期前移到 12-11 —— 这正是被修复的缺陷
    assert.equal(window.start, '2026-12-10', '起点固定在实际入住日，不随查询日期前移')
    // 断言终点仍是计划离店日 12-14（右开区间）
    assert.equal(window.endExclusive, '2026-12-14', '终点仍是计划离店日')

    // 缺 checked_in_date（升级遗留、且回填写不出日期的脏数据）时退回计划入住日：
    // 正因如此迁移 007 用 substr(checked_in_at, 1, 10) 回填了既有在住记录。
    // 构造脏数据场景：checked_in_date 为 null（升级遗留），应退回计划入住日
    const fallback = occupancyWindow(
      // 传入记录快照
      {
        // 在住
        status: 'checked_in',
        // 计划入住日 12-12
        checkin_date: '2026-12-12',
        // 计划离店日 12-14
        checkout_date: '2026-12-14',
        // 实际入住日缺失
        checked_in_date: null,
      },
      // 查询日期 12-11
      '2026-12-11',
    )
    // 断言退回计划入住日 12-12：没有实际入住日时不能把起点算成 null/今天
    assert.equal(fallback.start, '2026-12-12', '没有实际入住日时退回计划入住日')

    // 逾期未退仍占住今天：起点不晚于实际入住日，终点延到 today+1
    // 构造逾期未退场景：计划区间早已结束，客人仍住着
    const overdue = occupancyWindow(
      // 传入记录快照
      {
        // 在住
        status: 'checked_in',
        // 计划入住 12-01
        checkin_date: '2026-12-01',
        // 计划离店 12-05（已过去）
        checkout_date: '2026-12-05',
        // 实际入住 12-01
        checked_in_date: '2026-12-01',
      },
      // 查询日期 12-11
      '2026-12-11',
    )
    // 断言起点仍是实际入住日 12-01（占用不能因为逾期而缩短）
    assert.equal(overdue.start, '2026-12-01')
    // 断言终点延到今天 + 1（12-12）：逾期未退必须继续占住今天
    assert.equal(overdue.endExclusive, '2026-12-12')

    // 提前入住当天的房晚：计划 12-14、实际 12-10，占住 12-10 这一晚
    // 构造提前入住场景：计划 12-14 到店，实际 12-10 已入住，查询日期 12-12
    const early = occupancyWindow(
      // 传入记录快照
      {
        // 在住
        status: 'checked_in',
        // 计划入住 12-14（未来）
        checkin_date: '2026-12-14',
        // 计划离店 12-16
        checkout_date: '2026-12-16',
        // 实际入住 12-10
        checked_in_date: '2026-12-10',
      },
      // 查询日期 12-12
      '2026-12-12',
    )
    // 断言起点是实际入住日 12-10
    assert.equal(early.start, '2026-12-10')
    // 断言 12-10 这一晚落在占用区间内：提前入住当天就该占住库存
    assert.ok(early.start <= '2026-12-10' && '2026-12-10' < early.endExclusive)
  })

  // 用例 2：看板口径——实际入住日当天仍是 occupied，前一天不能是 occupied
  test('看板：实际入住日当天仍是 occupied，前一天不再 occupied', async () => {
    // 建房型
    const roomType = await createRoomType('实际入住日看板房型')
    // 建一间房
    const roomA = await createRoom(roomType.id)

    // 造一条「两天前就入住」的在住记录（计划入住日在未来）
    await earlyStayWithHistoricalCheckIn(roomType.id, roomA.id, -2)

    // 查询实际入住日那天的看板
    assert.equal(
      // 日期：今天 -2（即实际入住日）
      await boardStatus(day(-2), roomA.id),
      // 期望 occupied
      'occupied',
      // 断言消息：跨过午夜后仍显示入住中（旧口径会把起点抬到今天，从而显示可用）
      '实际入住日那一晚被住过，跨过午夜后仍显示入住中',
    )
    // 查询实际入住日的前一天
    assert.notEqual(
      // 日期：今天 -3
      await boardStatus(day(-3), roomA.id),
      // 期望不是 occupied
      'occupied',
      // 断言消息：还没住进来，不能显示入住中
      '实际入住日之前还没住进来，不能显示入住中',
    )
    // 断言前一天是 available：占用起点确实固定在 12-10，没有向前蔓延
    assert.equal(await boardStatus(day(-3), roomA.id), 'available', '实际入住日之前是可用的')
    // 断言今天同样 occupied：在住状态一直延续到今天
    assert.equal(await boardStatus(day(0), roomA.id), 'occupied', '今天同样在住')
  })

  // 用例 3：门户可售口径——实际入住日当天不可售，前一天仍可售
  test('门户可售：实际入住日当天不可售，前一天仍可售', async () => {
    // 建房型
    const roomType = await createRoomType('实际入住日门户房型')
    // 建一间房
    const roomA = await createRoom(roomType.id)

    // 造一条两天前入住的在住记录
    await earlyStayWithHistoricalCheckIn(roomType.id, roomA.id, -2)

    // 查询实际入住日那一晚的可售状态，断言不可售（被占用）
    assert.equal(await publicAvailable(roomType.id, day(-2), day(-1)), false, '实际入住日已被占用')
    // 查询实际入住日之前那一晚
    assert.equal(
      // 日期区间 [今天-3, 今天-2)
      await publicAvailable(roomType.id, day(-3), day(-2)),
      // 期望 true
      true,
      // 断言消息：占用起点之前的房晚没有被占，仍可售
      '实际入住日之前的房晚没有被占',
    )
  })

  // 用例 4（回归）：退房后不再占用实际入住日，房间转待清洁且库存放开
  test('退房后不再占用实际入住日（回归）', async () => {
    // 建房型
    const roomType = await createRoomType('实际入住日退房房型')
    // 建一间房
    const roomA = await createRoom(roomType.id)

    // 造一条两天前入住的在住记录
    const stay = await earlyStayWithHistoricalCheckIn(roomType.id, roomA.id, -2)
    // 断言退房前实际入住日显示 occupied
    assert.equal(await boardStatus(day(-2), roomA.id), 'occupied')
    // 断言退房前该晚不可售
    assert.equal(await publicAvailable(roomType.id, day(-2), day(-1)), false)

    // 办理退房
    await checkOut(stay.id)

    // 查退房后实际入住日的看板
    assert.equal(
      // 日期：今天 -2
      await boardStatus(day(-2), roomA.id),
      // 期望 needs_cleaning
      'needs_cleaning',
      // 断言消息：退房后转待清洁，不再算入住中
      '退房后转待清洁，不再算入住中',
    )
    // 断言 checked_out 不占库存：该晚重新可售
    assert.equal(await publicAvailable(roomType.id, day(-2), day(-1)), true, 'checked_out 不占库存')
  })
})

// 第二部分文件级说明（原文保留）：提前入住即占库存的缺陷与修复口径
/**
 * 「提前入住后，实际已占用的房间仍可出售」的回归。
 *
 * 历史缺陷：`occupancyWindow` 对 `checked_in` 只延长**结束**（逾期未退），
 * 起点仍用计划 `checkin_date`。客人提前一天办完入住（计划入住日 = 明天，实际今天已 `checked_in`）时，
 * 当天的房态看板仍显示「可用」、门户 `available` 仍为 `true`、当天还能下单，
 * 新客人到店办理入住才 409 `ROOM_UNAVAILABLE`。
 *
 * 修复后 `checked_in` 的占用窗口是
 * `[min(计划入住日, 实际入住日), max(计划离店日, 门店今天+1))`：
 * 提前入住从实际入住当天开始占用（起点固定，不随查询日期移动），逾期未退仍占住今天。
 * 看板、门户可售量、下单与入住校验共用同一口径。
 *
 * 每段用例自建房型与房间（名称/房号唯一），互不影响库存。
 */
// 第二组测试：提前入住从实际入住当天就开始占库存（今天起即不可售）
describe('提前入住按实际占用窗口统计（今天起即占库存）', () => {
  // dir：本次测试的隔离临时目录
  let dir = ''
  // close：HTTP 服务关闭函数
  let close: () => Promise<void>
  // baseUrl：随机端口服务根地址
  let baseUrl = ''
  // manager：经理客户端
  let manager: Client
  // anonymous：游客客户端
  let anonymous: Client
  // day：把「酒店时区下的今天 + offset 天」格式化为日期字符串
  let day: (offset: number) => string

  // 运行时间戳后缀：拼进房型名保证唯一
  const stamp = `${Date.now()}`
  // 房号计数器：从 7000 起自增（与第一组错开，避免房号冲突）
  let roomNumberCounter = 7000

  // 辅助函数 createRoomType（第二组）：建房型并断言成功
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
        // 每晚 480.00 元
        nightlyRateCents: 48_000,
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

  // 辅助函数 createRoom（第二组）：建房并断言成功
  async function createRoom(roomTypeId: string): Promise<Room> {
    // 房号自增
    roomNumberCounter += 1
    // POST /admin/rooms
    const created = await manager.request<Room>('POST', '/admin/rooms', {
      // 请求体
      body: {
        // 房号
        roomNumber: `${roomNumberCounter}`,
        // 归属房型
        roomTypeId,
        // 楼层 7
        floor: '7',
        // 启用
        enabled: true,
      },
    })
    // 断言 201；失败消息带响应体
    assert.equal(created.status, 201, `创建房间失败：${JSON.stringify(created.body)}`)
    // 返回房间对象
    return created.body
  }

  // 辅助函数说明（原文保留）：按「今天 + offset」建预订，成功 201
  /** 按「今天 + offset」建预订（成功 201）。 */
  // 辅助函数 reserve（第二组）：创建预订并断言成功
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
        contactName: '提前入住住客',
        // 电话
        contactPhone: '13900000031',
      },
      // 幂等键
      idempotencyKey: nextIdempotencyKey('early-create'),
    })
    // 断言 201；失败消息带响应体
    assert.equal(response.status, 201, `创建预订失败：${JSON.stringify(response.body)}`)
    // 返回预订对象
    return response.body
  }

  // 辅助函数 checkIn（第二组）：办理入住并断言成功，返回预订
  async function checkIn(reservationId: string, roomId: string): Promise<Reservation> {
    // POST /admin/reservations/:id/check-in
    const response = await manager.request<Reservation>(
      // 方法：POST
      'POST',
      // 路径：带预订 id
      `/admin/reservations/${reservationId}/check-in`,
      // 请求体只带房间 id + 幂等键
      { body: { roomId }, idempotencyKey: nextIdempotencyKey('early-checkin') },
    )
    // 断言 200；失败消息带响应体
    assert.equal(response.status, 200, `办理入住失败：${JSON.stringify(response.body)}`)
    // 断言状态为 checked_in
    assert.equal(response.body.status, 'checked_in')
    // 返回预订
    return response.body
  }

  // 辅助函数 checkOut（第二组）：办理退房并断言成功
  async function checkOut(reservationId: string): Promise<void> {
    // POST /admin/reservations/:id/check-out
    const response = await manager.request<Reservation>(
      // 方法：POST
      'POST',
      // 路径：带预订 id
      `/admin/reservations/${reservationId}/check-out`,
      // 请求体只带幂等键
      { idempotencyKey: nextIdempotencyKey('early-checkout') },
    )
    // 断言 200；失败消息带响应体
    assert.equal(response.status, 200, `办理退房失败：${JSON.stringify(response.body)}`)
    // 断言状态为 checked_out
    assert.equal(response.body.status, 'checked_out')
  }

  // 辅助函数说明（原文保留）：后台下单，成功 201，库存不足 409
  /** 后台下单：成功 201，库存不足 409 INVENTORY_CONFLICT。 */
  // 辅助函数 book（第二组）：下单但不预设结果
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
        contactName: '提前入住下单住客',
        // 电话
        contactPhone: '13900000032',
      },
      // 幂等键
      idempotencyKey: nextIdempotencyKey('early-book'),
    })
  }

  // 辅助函数说明（原文保留）：房态看板上某房间在指定日期的状态
  /** 房态看板上某房间在指定日期的状态。 */
  // 辅助函数 boardStatus（第二组）：查询指定日期的看板并取出目标房间状态
  async function boardStatus(date: string, roomId: string): Promise<string | undefined> {
    // GET /admin/room-status
    const response = await manager.request<{ items: RoomStatusItem[] }>(
      // 方法：GET
      'GET',
      // 路径：房态看板
      '/admin/room-status',
      // 查询串：日期 + 一页 100 条
      { query: `date=${date}&pageSize=100` },
    )
    // 断言请求成功；失败消息带响应体
    assert.equal(response.status, 200, JSON.stringify(response.body))
    // 找到目标房间并返回状态
    return response.body.items.find((item) => item.roomId === roomId)?.status
  }

  // 辅助函数说明（原文保留）：门户房型列表里某房型的 available，恒定带日期查询
  /** 门户房型列表里某房型的 available（恒定带日期查询）。 */
  // 辅助函数 publicAvailable（第二组）：按偏移日期查询门户可售状态
  async function publicAvailable(
    // 房型 id
    roomTypeId: string,
    // 入住偏移
    checkinOffset: number,
    // 离店偏移
    checkoutOffset: number,
  ): Promise<boolean | undefined> {
    // GET /public/room-types
    const response = await anonymous.request<{ items: PublicRoomType[] }>(
      // 方法：GET
      'GET',
      // 路径：公开房型列表
      '/public/room-types',
      {
        // 查询串：换算后的日期区间 + 一页 100 条
        query: `checkinDate=${day(checkinOffset)}&checkoutDate=${day(checkoutOffset)}&pageSize=100`,
      },
    )
    // 断言请求成功；失败消息带响应体
    assert.equal(response.status, 200, JSON.stringify(response.body))
    // 找到目标房型并返回 available
    return response.body.items.find((item) => item.id === roomTypeId)?.available
  }

  // 辅助函数说明（原文保留）：造一条「计划入住日是明天、今天就办完入住」的提前入住记录
  /**
   * 造一条「提前入住」：计划入住日 = 明天、计划离店日 = 后天，客人今天就办完入住。
   * 与真实业务路径一致（先建预订再办入住），也正好落在旧口径漏掉的那条 SQL 条件上：
   * `checkin_date(明天) < 今天` 为假，候选集会把这条在住记录整条丢掉。
   */
  // 辅助函数 checkInEarly：先建明天入住的预订，再今天就办入住（与真实业务路径一致）
  async function checkInEarly(roomTypeId: string, roomId: string): Promise<Reservation> {
    // 计划区间 [今天+1, 今天+2)，即计划入住日是明天
    const early = await reserve(roomTypeId, 1, 2)
    // 今天就办理入住：实际入住日 = 门店今天（正是旧口径漏掉的那条 SQL 条件的场景）
    await checkIn(early.id, roomId)
    // 返回预订
    return early
  }

  // before（第二组）：一次性环境准备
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
      // 日期工具：按门店时区求今天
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
    // 取酒店时区下的今天
    const today = dates.todayInHotelTimeZone()
    // 生成偏移日期字符串
    day = (offset: number) => dates.addDays(today, offset)

    // 经理客户端
    manager = createClient(baseUrl)
    // 登录并断言成功
    assert.equal((await login(manager, 'manager', 'Manager@2026')).status, 200)
    // 游客客户端
    anonymous = createClient(baseUrl)
  })

  // after（第二组）：释放服务、数据库连接与临时目录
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

  // 用例 5（核心）：提前入住后，房态看板「今天」必须显示 occupied
  test('提前入住后，房态看板「今天」显示该房间 occupied', async () => {
    // 建房型
    const roomType = await createRoomType('提前入住看板房型')
    // 建一间房
    const roomA = await createRoom(roomType.id)

    // 入住前今天是可用的
    // 入住前先断言今天是 available（作为对照，否则后面的 occupied 可能本来就存在）
    assert.equal(await boardStatus(day(0), roomA.id), 'available')

    // 造一条「计划明天、今天已入住」的提前入住记录
    await checkInEarly(roomType.id, roomA.id)

    // 再查今天的看板
    assert.equal(
      // 日期：今天
      await boardStatus(day(0), roomA.id),
      // 期望 occupied
      'occupied',
      // 断言消息：客人今天已住进去，看板不能还显示可用（旧口径正是在这里出错）
      '客人今天已住进去，看板不能还显示可用',
    )
  })

  // 用例 6：提前入住后，门户同房型「今天」的 available 必须为 false
  test('提前入住后，门户同房型「今天」available 为 false', async () => {
    // 建房型
    const roomType = await createRoomType('提前入住门户房型')
    // 建一间房
    const roomA = await createRoom(roomType.id)

    // 造提前入住记录
    await checkInEarly(roomType.id, roomA.id)

    // 断言今晚已被实际占用（门户不能再卖）
    assert.equal(await publicAvailable(roomType.id, 0, 1), false, '今晚已被实际占用')
  })

  // 用例 7：提前入住后，今天下单必须 409 INVENTORY_CONFLICT（后台不能被门户口径绕过）
  test('提前入住后，今天下单返回 409 INVENTORY_CONFLICT', async () => {
    // 建房型
    const roomType = await createRoomType('提前入住下单房型')
    // 建一间房
    const roomA = await createRoom(roomType.id)

    // 造提前入住记录
    await checkInEarly(roomType.id, roomA.id)

    // 尝试今天下单
    const blocked = await book(roomType.id, 0, 1)
    // 断言 409；失败消息带响应体
    assert.equal(blocked.status, 409, `当天下单必须被拒：${JSON.stringify(blocked.body)}`)
    // 断言错误码 INVENTORY_CONFLICT
    assert.equal(blocked.body.code, 'INVENTORY_CONFLICT')
  })

  // 用例 8：提前入住后，计划入住日（明天）同样是 occupied（占用区间覆盖计划区间）
  test('提前入住后查询计划入住日（明天）仍为 occupied', async () => {
    // 建房型
    const roomType = await createRoomType('提前入住明日房型')
    // 建一间房
    const roomA = await createRoom(roomType.id)

    // 造提前入住记录
    await checkInEarly(roomType.id, roomA.id)

    // 断言明天的看板仍 occupied：占用区间从实际入住日延续到计划离店日
    assert.equal(await boardStatus(day(1), roomA.id), 'occupied', '在住区间覆盖计划入住日')
    // 断言计划入住那晚同样不可售
    assert.equal(await publicAvailable(roomType.id, 1, 2), false, '计划入住那晚同样不可售')
    // 尝试明天（计划入住日）下单
    const blocked = await book(roomType.id, 1, 2)
    // 断言 409
    assert.equal(blocked.status, 409)
    // 断言错误码 INVENTORY_CONFLICT
    assert.equal(blocked.body.code, 'INVENTORY_CONFLICT')
  })

  // 用例 9：提前入住后退房 —— 房间转待清洁、房型恢复可售，清洁后可下单并入住（完整闭环）
  test('退房后当天：房间转待清洁、房型恢复可售，清洁后可下单并入住', async () => {
    // 建房型
    const roomType = await createRoomType('提前入住退房房型')
    // 建一间房
    const roomA = await createRoom(roomType.id)

    // 造提前入住记录
    const early = await checkInEarly(roomType.id, roomA.id)
    // 断言入住后今天 occupied
    assert.equal(await boardStatus(day(0), roomA.id), 'occupied')

    // 办理退房
    await checkOut(early.id)

    // 查退房后今天的看板
    assert.equal(
      // 日期：今天
      await boardStatus(day(0), roomA.id),
      // 期望 needs_cleaning
      'needs_cleaning',
      // 断言消息：退房后转待清洁，不再是在住
      '退房后房间转待清洁，不再是在住',
    )
    // 断言 checked_out 不占库存：房型今晚重新可售
    assert.equal(await publicAvailable(roomType.id, 0, 1), true, 'checked_out 不占库存')

    // 确认清洁（把房间从 needs_cleaning 变为 clean）
    const cleaned = await manager.request<Room>('POST', `/admin/rooms/${roomA.id}/mark-clean`)
    // 断言 200；失败消息带响应体
    assert.equal(cleaned.status, 200, JSON.stringify(cleaned.body))
    // 断言清洁状态为 clean
    assert.equal(cleaned.body.cleaningStatus, 'clean')
    // 断言清洁后看板显示 available：清洁是「可入住」的最后一环
    assert.equal(await boardStatus(day(0), roomA.id), 'available')

    // 清洁后今天重新下单
    const bookable = await book(roomType.id, 0, 1)
    // 断言 201；失败消息带响应体
    assert.equal(bookable.status, 201, JSON.stringify(bookable.body))
    // 并且真的能办理入住（验证整条链路闭环，而不只是下单成功）
    await checkIn(bookable.body.id, roomA.id)
  })

  // 用例 10：供给够时不误拒——2 间房只有 1 间提前入住，仍可售且可下单
  test('同房型 2 间、仅 1 间提前入住：仍可售且可下单（供给够）', async () => {
    // 建房型
    const roomType = await createRoomType('提前入住两间房型')
    // 建第一间房（将被提前入住占用）
    const roomA = await createRoom(roomType.id)
    // 建第二间房（保持空置，提供剩余供给）
    await createRoom(roomType.id)

    // 造提前入住记录（只占一间）
    await checkInEarly(roomType.id, roomA.id)

    // 断言被占的那间今天 occupied
    assert.equal(await boardStatus(day(0), roomA.id), 'occupied')
    // 断言房型整体仍可售：还有一间空房
    assert.equal(await publicAvailable(roomType.id, 0, 1), true, '还有一间空房')
    // 今天仍可下单
    const bookable = await book(roomType.id, 0, 1)
    // 断言 201；失败消息带响应体
    assert.equal(bookable.status, 201, JSON.stringify(bookable.body))
  })

  // 用例 11（回归）：提前入住的新口径不能破坏逾期未退的既有行为
  test('不改变逾期未退的既有行为：今天仍显示入住中、仍占库存', async () => {
    // 建房型
    const roomType = await createRoomType('逾期未退回归房型')
    // 建一间房
    const roomA = await createRoom(roomType.id)

    // 计划区间 [今天-3, 今天-1)，客人一直没退房
    // 计划区间 [今天-3, 今天-1)，客人一直没退房（逾期未退）
    const overdue = await reserve(roomType.id, -3, -1)
    // 办理入住，使其成为 checked_in 的在住记录
    await checkIn(overdue.id, roomA.id)

    // 断言逾期未退今天仍显示在住（占用右端延到门店今天 + 1）
    assert.equal(await boardStatus(day(0), roomA.id), 'occupied', '逾期未退今天仍是在住')
    // 断言逾期未退仍占住今晚（门户不可售）
    assert.equal(await publicAvailable(roomType.id, 0, 1), false, '逾期未退仍占住今晚')

    // 尝试今天下单
    const blocked = await book(roomType.id, 0, 1)
    // 断言 409
    assert.equal(blocked.status, 409)
    // 断言错误码 INVENTORY_CONFLICT
    assert.equal(blocked.body.code, 'INVENTORY_CONFLICT')
  })
})
