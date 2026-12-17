/*
 * 测试文件：apps/api/test/hotel-disable-lifecycle.test.ts
 * 测试目标：验证「停用门店」必须能走完在途订单的生命周期，不允许出现订单被永久卡死的历史缺陷。
 * 历史缺陷：停用门店只写 enabled=0，门店里压着 reserved / checked_in 的订单之后既不能入住也不能结清
 *          （所有写接口都因门店停用而返回 404），订单永久卡死、无法对账。
 * 修复后的口径（见 API.md「数据范围与酒店参数」）：
 *   - 门店还有 reserved / checked_in 时，PATCH /admin/hotels/:id { enabled: false } -> 409 INVALID_STATE，
 *     message 固定为「该门店仍有未完成的预订或入住，请先结清后再停用」；
 *   - cancel 与 check-out 不校验门店启用：已停用门店的在途订单仍能结清（但幂等作用域仍按门店隔离）；
 *   - check-in 仍要求门店启用：不能在被停用的门店上开始新的入住。
 * 测试策略：每个用例自建门店（名称带时间戳），互不干扰；「门店已被停用」的场景直接改库构造，
 *          绕过 PATCH 的前置校验来模拟历史遗留数据。
 * 约定：本文件仅补充中文注释，未改动任何测试代码、断言值与用例名称。
 */
// 引入 Node 内置断言（strict 变体）
import assert from 'node:assert/strict'
// 引入 node:test 的钩子与用例声明
import { after, before, describe, test } from 'node:test'

// 从测试支撑模块导入工具（多行 import，逐个说明）
import {
  // createClient：创建带独立 Cookie 罐的客户端（游客视角也用它）
  createClient,
  // login：封装登录并保存会话与 CSRF 令牌
  login,
  // nextIdempotencyKey：生成本次操作唯一的幂等键（下单、入住、退房、取消都要带）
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
  // code：错误码（INVALID_STATE / NOT_FOUND）
  code: string
  // message：提示文案（本文件会精确比对停用被拒时的文案）
  message: string
}

// 门店响应体形状（只取本文件用到的字段）
interface Hotel {
  // id：门店主键
  id: string
  // name：门店名称
  name: string
  // currency：门店本位币
  currency: string
  // enabled：启用状态，本文件核心断言对象
  enabled: boolean
}

// 房型响应体形状
interface RoomType {
  // id：房型主键
  id: string
  // name：房型名称
  name: string
}

// 房间响应体形状
interface Room {
  // id：房间主键（入住时用于分房）
  id: string
  // roomNumber：房号
  roomNumber: string
  // roomTypeId：所属房型
  roomTypeId: string
  // enabled：房间启用状态
  enabled: boolean
}

// 预订响应体形状
interface Reservation {
  // id：预订主键（后续 check-in/check-out/cancel 的路径参数）
  id: string
  // status：预订/入住状态（reserved / checked_in / checked_out / cancelled）
  status: string
  // roomId：已分房则记录房间 id，未分房为 null
  roomId: string | null
}

// 统一「可能成功也可能失败」的结果包装，便于在不抛异常的前提下断言状态码
interface Result<T> {
  // status：HTTP 状态码
  status: number
  // 原文注释 + 说明：body 的静态类型是「资源本体 & 错误体可选字段」，运行时的实际形状由用例按 status 判断
  /** 成功时是资源本体，失败时是错误体。 */
  // body：成功时是资源本体，失败时是错误体（因此用交叉类型 + 可选错误字段表达）
  body: T & Partial<ErrorBody>
}

// 文件级说明（原文保留）：缺陷成因、修复后的三条口径与测试策略
/**
 * 停止门店必须能走完「结清在途订单」的生命周期。
 *
 * 历史缺陷：停用门店只是一次 `enabled` 写入，门店里压着 `reserved` / `checked_in` 的订单
 * 之后既不能入住也不能结清（所有写接口都因门店停用返回 404），订单永久卡死。
 *
 * 修复后的口径（见 API.md「数据范围与酒店参数」）：
 * - 门店还有 `reserved` / `checked_in` 时 `PATCH /admin/hotels/:id { enabled: false }`
 *   返回 409 `INVALID_STATE`，message 为「该门店仍有未完成的预订或入住，请先结清后再停用」；
 * - `POST /admin/reservations/:id/cancel` 与 `POST /admin/reservations/:id/check-out`
 *   不校验门店启用，已停用门店的在途订单仍能结清（幂等作用域仍按门店）；
 * - `POST /admin/reservations/:id/check-in` 仍要求门店启用（不能开始新的入住）。
 *
 * 每个用例自建门店（名称带时间戳），互不干扰；「门店已被停用」的场景直接改库构造，
 * 绕过 PATCH 的前置校验来模拟历史遗留数据。
 */
// 主测试组：停用门店与在途订单生命周期的相互作用（拒绝停用 / 停用后仍能结清 / 停用后不能入住）
describe('停用门店的在途订单生命周期', () => {
  // dir：本次测试的隔离临时目录
  let dir = ''
  // close：HTTP 服务关闭函数
  let close: () => Promise<void>
  // baseUrl：随机端口服务根地址
  let baseUrl = ''
  // ops：运维客户端（可跨店操作，能创建门店/房型/房间/预订并办理入住退房）
  let ops: Client
  // addDays：日期加减工具（从 src/lib/date.ts 取得，保证与业务同一套日期逻辑）
  let addDays: (date: string, days: number) => string
  // today：酒店时区下的今天，作为所有相对日期的基准
  let today = ''

  // 运行时间戳后缀：拼进门店/房型名称保证唯一
  const stamp = `${Date.now()}`
  // 房号计数器：从 3000 起自增，避开种子房号
  let counter = 3000

  // 辅助函数 day：把「今天 + offset 天」格式化为日期字符串（供各用例构造互不重叠的入住区间）
  function day(offset: number): string {
    // 用同一套 addDays 实现，避免用例自己算日期与时区口径不一致
    return addDays(today, offset)
  }

  // 辅助函数 createHotel：以运维身份新建一家启用门店，返回门店对象
  async function createHotel(label: string): Promise<Hotel> {
    // POST /admin/hotels 新建门店
    const created = await ops.request<Hotel>('POST', '/admin/hotels', {
      // 请求体
      body: {
        // 名称：标签 + 时间戳（保证唯一，便于定位是哪个用例的数据）
        name: `${label}-${stamp}`,
        // 地址可空
        address: '',
        // 时区：中国大陆（决定该门店「今天」的口径）
        timeZone: 'Asia/Shanghai',
        // 本位币：人民币
        currency: 'CNY',
        // 创建即启用（后续才把它停用）
        enabled: true,
      },
    })
    // 断言 201；失败消息带响应体，便于定位校验问题
    assert.equal(created.status, 201, `创建门店失败：${JSON.stringify(created.body)}`)
    // 返回门店对象（含服务端生成的 id）
    return created.body
  }

  // 辅助函数 createRoomType：在指定门店下建房型（hotelId 放在请求体里表达门店作用域）
  async function createRoomType(hotelId: string, label: string): Promise<RoomType> {
    // POST /admin/room-types
    const created = await ops.request<RoomType>('POST', '/admin/room-types', {
      // 请求体
      body: {
        // 名称：标签 + 时间戳
        name: `${label}-${stamp}`,
        // 床型
        bedType: '1 张 1.8 米大床',
        // 可住 2 人
        capacity: 2,
        // 每晚 500.00 元（分）
        nightlyRateCents: 50_000,
        // 币种
        currency: 'CNY',
        // 售卖中
        enabled: true,
        // 归属门店：多酒店隔离的关键字段
        hotelId,
      },
    })
    // 断言 201；失败消息带响应体
    assert.equal(created.status, 201, `创建房型失败：${JSON.stringify(created.body)}`)
    // 返回房型对象
    return created.body
  }

  // 辅助函数 createRoom：在指定门店的指定房型下建一间启用房间
  async function createRoom(hotelId: string, roomTypeId: string): Promise<Room> {
    // 房号自增，避免唯一约束冲突
    counter += 1
    // POST /admin/rooms
    const created = await ops.request<Room>('POST', '/admin/rooms', {
      // 请求体
      body: {
        // 房号
        roomNumber: `${counter}`,
        // 归属房型
        roomTypeId,
        // 楼层 9
        floor: '9',
        // 启用
        enabled: true,
        // 归属门店
        hotelId,
      },
    })
    // 断言 201；失败消息带响应体
    assert.equal(created.status, 201, `创建房间失败：${JSON.stringify(created.body)}`)
    // 返回房间对象（含 id，入住分房时使用）
    return created.body
  }

  // 辅助函数 reserve：创建一条预订（默认 1 位住客、未分房），断言成功并返回预订
  async function reserve(
    hotelId: string,
    roomTypeId: string,
    // 入住日偏移
    checkinOffset: number,
    // 离店日偏移
    checkoutOffset: number,
  ): Promise<Reservation> {
    // POST /admin/reservations 下单
    const response = await ops.request<Reservation>('POST', '/admin/reservations', {
      // 请求体
      body: {
        // 目标房型（门店内）
        roomTypeId,
        // 入住日期
        checkinDate: day(checkinOffset),
        // 离店日期
        checkoutDate: day(checkoutOffset),
        // 1 位住客（库存口径更简单）
        guestCount: 1,
        // 联系人姓名（固定值，便于查数据）
        contactName: '门店生命周期住客',
        // 联系电话
        contactPhone: '13900000022',
        // 门店作用域（多酒店隔离）
        hotelId,
      },
      // 幂等键：每次都是新键（本文件关心生命周期而非幂等回放）
      idempotencyKey: nextIdempotencyKey('hotel-disable-reserve'),
    })
    // 断言 201；失败消息带响应体，便于定位（例如库存/日期校验失败）
    assert.equal(response.status, 201, `创建预订失败：${JSON.stringify(response.body)}`)
    // 返回预订对象
    return response.body
  }

  // 辅助函数 checkIn：办理入住并指定房间（分房），返回结果以便断言成功或失败
  async function checkIn(hotelId: string, reservationId: string, roomId: string): Promise<Result<Reservation>> {
    // POST /admin/reservations/:id/check-in
    return ops.request<Reservation>('POST', `/admin/reservations/${reservationId}/check-in`, {
      // 请求体：房间 id + 门店 id（门店决定作用域，也决定是否允许入住）
      body: { roomId, hotelId },
      // 入住是写操作，带幂等键防止重试重复办理
      idempotencyKey: nextIdempotencyKey('hotel-disable-checkin'),
    })
  }

  // 辅助函数 checkOut：办理退房（结清在住订单），返回结果
  async function checkOut(hotelId: string, reservationId: string): Promise<Result<Reservation>> {
    // POST /admin/reservations/:id/check-out
    return ops.request<Reservation>('POST', `/admin/reservations/${reservationId}/check-out`, {
      // 请求体只需门店 id
      body: { hotelId },
      // 幂等键
      idempotencyKey: nextIdempotencyKey('hotel-disable-checkout'),
    })
  }

  // 辅助函数 cancel：取消预订（结清待入住订单），返回结果
  async function cancel(hotelId: string, reservationId: string): Promise<Result<Reservation>> {
    // POST /admin/reservations/:id/cancel
    return ops.request<Reservation>('POST', `/admin/reservations/${reservationId}/cancel`, {
      // 请求体只需门店 id
      body: { hotelId },
      // 幂等键
      idempotencyKey: nextIdempotencyKey('hotel-disable-cancel'),
    })
  }

  // 辅助函数 patchHotel：修改门店字段（本文件主要用来发 enabled: false），返回结果
  function patchHotel(hotelId: string, body: Record<string, unknown>): Promise<Result<Hotel>> {
    // PATCH /admin/hotels/:id，请求体由调用方给出
    return ops.request<Hotel>('PATCH', `/admin/hotels/${hotelId}`, { body })
  }

  // 辅助函数说明（原文保留）：直接改库模拟历史遗留的停用门店
  /** 直接改库把门店置为停用：模拟「历史遗留」的停用门店，绕过 PATCH 的前置校验。 */
  // 辅助函数 forceDisableHotel：绕过 PATCH 的前置校验，直接把 enabled 置 0（模拟修复前遗留下来的数据）
  async function forceDisableHotel(hotelId: string): Promise<void> {
    // 动态导入数据库模块以取得 getDb
    const { getDb } = await import('../src/db/index.ts')
    // 执行 UPDATE 并把影响行数断言为 1
    assert.equal(
      // 直接把该门店置为停用；.changes 表示实际更新行数
      getDb().prepare('UPDATE hotels SET enabled = 0 WHERE id = ?').run(hotelId).changes,
      // 断言恰好更新 1 行：确保目标门店确实存在且被改到了（否则后续「停用后仍能结清」的验证等于没做）
      1,
    )
  }

  // before：一次性环境准备（迁移 + 种子 + 起服务 + 日期工具 + 运维登录）
  before(async () => {
    // 创建隔离临时目录并注入环境变量
    dir = prepareEnv()
    // 并行动态导入应用、迁移器、种子脚本与日期工具
    const [{ createApp }, { runMigrations }, { seedDemoData }, dates] = await Promise.all([
      // createApp：装配中间件与路由
      import('../src/app.ts'),
      // runMigrations：建表
      import('../src/db/migrate.ts'),
      // seedDemoData：写入 hotel-main 等演示数据与账号
      import('../src/db/seed.ts'),
      // 日期工具：与业务共用同一套时区/加减日期实现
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
    // 保存 addDays 供 day() 使用
    addDays = dates.addDays
    // 取酒店时区下的今天
    today = dates.todayInHotelTimeZone()

    // 运维客户端（唯一的门店管理者，也是本文件所有写操作的执行者）
    ops = createClient(baseUrl)
    // 登录并断言成功
    assert.equal((await login(ops, 'ops', 'OpsAdmin@2026')).status, 200)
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

  // 用例 1：门店里有 checked_in（在住）订单时，停用必须被拒绝，且拒绝不能落库
  test('门店有 checked_in 的入住：停用返回 409，门店仍是启用状态', async () => {
    // 新建独立门店
    const hotel = await createHotel('在住门店')
    // 在该门店下建房型
    const roomType = await createRoomType(hotel.id, '在住房型')
    // 建一间房（用于分房入住）
    const room = await createRoom(hotel.id, roomType.id)
    // 下单（+600 到 +602 天，远离其它用例日期区间）
    const stay = await reserve(hotel.id, roomType.id, 600, 602)
    // 办理入住，使订单进入 checked_in 状态
    const checkedIn = await checkIn(hotel.id, stay.id, room.id)
    // 断言入住成功 200；失败消息带响应体
    assert.equal(checkedIn.status, 200, JSON.stringify(checkedIn.body))
    // 断言状态为 checked_in：这是「未完成订单」的关键状态
    assert.equal(checkedIn.body.status, 'checked_in')

    // 尝试停用该门店
    const blocked = await patchHotel(hotel.id, { enabled: false })
    // 断言 409 Conflict；失败消息带响应体
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body))
    // 断言错误码 INVALID_STATE（状态不变量：有未结订单的门店不能停用）
    assert.equal(blocked.body.code, 'INVALID_STATE')
    // 断言文案与产品约定完全一致：运营人员需要明确的下一步动作（先结清）
    assert.equal(blocked.body.message, '该门店仍有未完成的预订或入住，请先结清后再停用')

    // 从管理端门店列表回读该门店
    const list = await ops.request<{ items: Hotel[] }>('GET', '/admin/hotels')
    // 断言仍为启用：被拒绝的停用请求必须整笔回滚，不能「先改后报错」
    assert.equal(list.body.items.find((item) => item.id === hotel.id)?.enabled, true, '被拒绝的停用不能落库')
  })

  // 用例 2：门店里只有 reserved（待入住未分房）订单时，同样不允许停用
  test('门店有 reserved 的待入住预订：停用返回 409', async () => {
    // 新建独立门店
    const hotel = await createHotel('待入住门店')
    // 建房型
    const roomType = await createRoomType(hotel.id, '待入住房型')
    // 建一间房（reserved 阶段尚未分房，但需要房型有可售库存才能下单）
    await createRoom(hotel.id, roomType.id)
    // 下单
    const reserved = await reserve(hotel.id, roomType.id, 610, 611)
    // 断言状态为 reserved：待入住也算「未完成」，会被停用校验拦住
    assert.equal(reserved.status, 'reserved')

    // 尝试停用
    const blocked = await patchHotel(hotel.id, { enabled: false })
    // 断言 409；失败消息带响应体
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body))
    // 断言错误码 INVALID_STATE
    assert.equal(blocked.body.code, 'INVALID_STATE')
    // 断言文案一致（与 checked_in 场景共用同一条业务规则）
    assert.equal(blocked.body.message, '该门店仍有未完成的预订或入住，请先结清后再停用')
  })

  // 用例 3：先把在途订单全部结清（退房 + 取消），再停用应成功，且停用后不再出现在公开门店列表
  test('先结清（退房 + 取消）再停用：200，且停用后不再出现在公开门店列表', async () => {
    // 新建独立门店
    const hotel = await createHotel('待结清门店')
    // 建房型
    const roomType = await createRoomType(hotel.id, '待结清房型')
    // 建第一间房（用于分房给在住订单）
    const room = await createRoom(hotel.id, roomType.id)
    // 两间房才够同时容纳一条在住与一条待入住（两者日期重叠）
    // 第二间房：两条订单日期重叠（+620 起），必须有两间可售房才不会超卖
    await createRoom(hotel.id, roomType.id)
    // 一条将入住的预订（住 2 晚）
    const staying = await reserve(hotel.id, roomType.id, 620, 622)
    // 一条待入住的预订（住 1 晚，日期与上一条重叠）
    const arriving = await reserve(hotel.id, roomType.id, 620, 621)
    // 把第一条订单办理入住，制造 checked_in 状态
    assert.equal((await checkIn(hotel.id, staying.id, room.id)).status, 200)

    // 还有在途订单时不能停用
    // 还有在途订单时停用必须被拒（先确认前置条件成立）
    assert.equal((await patchHotel(hotel.id, { enabled: false })).status, 409)

    // 退房结清在住订单
    const checkedOut = await checkOut(hotel.id, staying.id)
    // 断言 200；失败消息带响应体
    assert.equal(checkedOut.status, 200, JSON.stringify(checkedOut.body))
    // 断言状态为 checked_out
    assert.equal(checkedOut.body.status, 'checked_out')
    // 取消待入住订单
    const cancelled = await cancel(hotel.id, arriving.id)
    // 断言 200；失败消息带响应体
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body))
    // 断言状态为 cancelled
    assert.equal(cancelled.body.status, 'cancelled')

    // 再次尝试停用：此时已无未完成订单
    const disabled = await patchHotel(hotel.id, { enabled: false })
    // 断言 200；失败消息带响应体，便于看出还剩哪个状态没结清
    assert.equal(disabled.status, 200, `结清后应能停用：${JSON.stringify(disabled.body)}`)
    // 断言 enabled 回显为 false：停用已落库
    assert.equal(disabled.body.enabled, false)

    // 游客客户端（未登录），模拟登录页的门店选择请求
    const anonymous = createClient(baseUrl)
    // GET /public/hotels 读取公开门店列表
    const publicHotels = await anonymous.request<{ items: Array<{ id: string }> }>('GET', '/public/hotels')
    // 断言请求成功
    assert.equal(publicHotels.status, 200)
    // 断言公开列表里不再包含该门店
    assert.equal(
      // 检查是否存在该门店 id
      publicHotels.body.items.some((item) => item.id === hotel.id),
      // 期望不存在（false）
      false,
      // 断言消息说明业务影响：停用门店不能出现在登录页的门店选择里
      '停用门店不能留在登录页的门店选择里',
    )
  })

  // 用例 4：历史遗留场景（门店已被直接改库停用）——在途订单仍必须能退房与取消，且幂等作用域仍按门店隔离
  test('门店已被停用（直接改库）：旧预订仍能退房与取消，且幂等作用域仍按门店隔离', async () => {
    // 新建独立门店
    const hotel = await createHotel('遗留订单门店')
    // 建房型
    const roomType = await createRoomType(hotel.id, '遗留订单房型')
    // 建一间房（用于分房入住）
    const room = await createRoom(hotel.id, roomType.id)
    // 一条将入住的预订
    const staying = await reserve(hotel.id, roomType.id, 630, 632)
    // 一条待入住的预订（日期接在第一条之后，不与之冲突）
    const arriving = await reserve(hotel.id, roomType.id, 633, 634)
    // 把第一条订单办理入住
    assert.equal((await checkIn(hotel.id, staying.id, room.id)).status, 200)

    // 直接改库把门店置为停用，模拟修复前遗留的历史数据（此时门店里还有在途订单）
    await forceDisableHotel(hotel.id)

    // 在已停用的门店上退房：必须仍然成功（这是修复的核心，否则订单永久卡死）
    const checkedOut = await checkOut(hotel.id, staying.id)
    // 断言 200；失败消息说明「停用门店仍必须能退房」
    assert.equal(checkedOut.status, 200, `停用门店仍必须能退房：${JSON.stringify(checkedOut.body)}`)
    // 断言状态变为 checked_out
    assert.equal(checkedOut.body.status, 'checked_out')

    // 在已停用的门店上取消预订：同样必须成功
    const cancelled = await cancel(hotel.id, arriving.id)
    // 断言 200；失败消息说明「停用门店仍必须能取消」
    assert.equal(cancelled.status, 200, `停用门店仍必须能取消：${JSON.stringify(cancelled.body)}`)
    // 断言状态变为 cancelled
    assert.equal(cancelled.body.status, 'cancelled')

    // 结清动作仍按门店隔离：换一家门店的 hotelId 找不到这条预订
    // 结清动作仍受门店作用域限制：换成 hotel-main 的 hotelId 去取消该门店的预订
    const crossScope = await ops.request<ErrorBody>('POST', `/admin/reservations/${arriving.id}/cancel`, {
      // 用错误的门店 id（hotel-main）发起取消
      body: { hotelId: 'hotel-main' },
      // 幂等键
      idempotencyKey: nextIdempotencyKey('hotel-disable-cross-scope'),
    })
    // 断言 404：跨门店找不到该预订，证明放行结清但作用域没有被放宽（不会误伤别家门店的数据）
    assert.equal(crossScope.status, 404, JSON.stringify(crossScope.body))
    // 断言错误码 NOT_FOUND
    assert.equal(crossScope.body.code, 'NOT_FOUND')

    // 读取该门店的预订列表（停用门店的预订仍应可读，供对账使用）
    const list = await ops.request<{ items: Reservation[] }>('GET', '/admin/reservations', {
      // 查询串：限定该门店并一页取 100 条
      query: `hotelId=${hotel.id}&pageSize=100`,
    })
    // 断言读取成功：停用不等于数据不可见，财务仍需要能查看历史订单
    assert.equal(list.status, 200, '停用门店的预订仍可读（对账）')
    // 取出所有状态并排序，便于整体比较
    const statuses = list.body.items.map((item) => item.status).sort()
    // 断言状态集合为 cancelled + checked_out：两条在途订单都已结清，没有残留
    assert.deepEqual(statuses, ['cancelled', 'checked_out'])
  })

  // 用例 5：已停用门店上不能开始新的入住（check-in 404），但该订单仍可被取消
  test('停用门店上不能办理入住：check-in 返回 404，在该订单仍可被取消', async () => {
    // 新建独立门店
    const hotel = await createHotel('禁止入住门店')
    // 建房型
    const roomType = await createRoomType(hotel.id, '禁止入住房型')
    // 建一间房
    const room = await createRoom(hotel.id, roomType.id)
    // 下一条待入住预订
    const reserved = await reserve(hotel.id, roomType.id, 640, 641)

    // 直接改库停用门店（模拟历史遗留）
    await forceDisableHotel(hotel.id)

    // 在停用门店上尝试办理入住
    const blocked = await checkIn(hotel.id, reserved.id, room.id)
    // 断言 404：停用门店视为「不存在」，不能再开始新的入住（避免停用后仍然产生新业务）
    assert.equal(blocked.status, 404, '停用门店不能再开始新的入住')
    // 断言错误码 NOT_FOUND，与产品约定一致
    assert.equal(blocked.body.code, 'NOT_FOUND')

    // 但该预订必须仍能被取消，保证订单不会卡死
    const cancelled = await cancel(hotel.id, reserved.id)
    // 断言 200；失败消息带响应体
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body))
    // 断言状态为 cancelled
    assert.equal(cancelled.body.status, 'cancelled')
  })
})
