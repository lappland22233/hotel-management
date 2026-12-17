/*
 * 测试文件：apps/api/test/early-checkin-inventory.test.ts
 * 测试目标：「提前入住」不能把当天已售出的库存悄悄占掉 —— 入住校验必须按【实际占用窗口】而不是计划日期。
 * 历史缺陷：checkIn 只用计划日期校验。房型只有 1 间房、当天与次日各有一笔 reserved 时，
 *          把【次日】的客人提前安排入住会返回 200：当天客人还没分房，房间维度查不到占用；
 *          但它实际上新增了「今天」这一晚的占用，库存却没跟着扣，随后当天客人办理入住才 409，两笔订单必有一笔无房。
 * 修复后：入住按实际占用窗口 [min(计划入住, 今天), max(计划离店, 今天+1)) 校验。
 *   - 房型维度逐晚比较「本次入住 1 间 + 其他活跃预订覆盖该晚的数量」与「可入住房间数（enabled && !maintenance）」，
 *     任一晚需求 > 供给即 409 ROOM_UNAVAILABLE；
 *   - 房间维度用双方的实际占用窗口判断重叠（同房间还有在住客人时也要拦）。
 * 覆盖场景：1 间房被拒 / 2 间房放行 / 被拒后数据库与接口均无变化（回滚） / 同房间在住校验不回归 / 正常当天入住不受影响。
 * 每段用例自建房型与房间（名称/房号带时间戳），互不影响库存。
 * 约定：本文件仅补充中文注释，未改动任何测试代码、断言值与用例名称。
 */
// 引入 Node 内置断言（strict 变体）
import assert from 'node:assert/strict'
// 引入 node:test 的钩子与用例声明
import { after, before, describe, test } from 'node:test'

// 从测试支撑模块导入工具（多行 import，逐个说明）
import {
  // createClient：创建带独立 Cookie 罐的客户端
  createClient,
  // login：封装登录并保存会话与 CSRF 令牌
  login,
  // nextIdempotencyKey：为下单与入住生成唯一幂等键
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
  // code：错误码（本文件重点断言 ROOM_UNAVAILABLE）
  code: string
  // message：提示文案（用例会正则匹配其中的原因说明）
  message: string
}

// 管理端房型响应体形状
interface AdminRoomType {
  // id：房型主键
  id: string
  // name：房型名称（带时间戳保证唯一）
  name: string
}

// 房间响应体形状（含可用性与清洁状态，用于确认新建房间默认可用）
interface Room {
  // id：房间主键（入住分房用）
  id: string
  // roomNumber：房号
  roomNumber: string
  // roomTypeId：所属房型
  roomTypeId: string
  // floor：楼层
  floor: string
  // enabled：是否启用；停用房不计入可入住房间数
  enabled: boolean
  // maintenance：是否维修中；维修房同样不计入可入住房间数
  maintenance: boolean
  // cleaningStatus：清洁状态（clean / needs_cleaning），与库存无关但属于房间主数据
  cleaningStatus: 'clean' | 'needs_cleaning'
}

// 预订响应体形状（本文件最关键的几个字段）
interface Reservation {
  // id：预订主键
  id: string
  // status：状态（reserved / checked_in）
  status: string
  // roomId：已分房则记录房间；被拒的入住必须保持 null
  roomId: string | null
  // checkinDate：计划入住日（提前入住时不应被修改）
  checkinDate: string
  // checkoutDate：计划离店日
  checkoutDate: string
  // checkedInDate：实际入住日（按门店时区记录，提前入住时应为今天）
  checkedInDate: string | null
}

// 文件级说明（原文保留）：缺陷、修复口径与用例独立性说明
/**
 * 「提前入住把当天已售出的库存占掉」的回归。
 *
 * 历史缺陷：`checkIn` 只用计划日期校验。房型只有 1 间房、当天与次日各有一笔
 * `reserved` 时，把**次日**的客人提前安排入住会返回 200 —— 当天的客人还没分房，
 * 房间维度查不到占用；但它实际上新增了「今天」这一晚的占用，库存却没跟着扣，
 * 随后当天客人办理入住才 409，两笔订单必然有一笔无房。
 *
 * 修复后入住按**实际占用窗口** `[min(计划入住, 今天), max(计划离店, 今天+1))` 校验：
 * 房型维度逐晚比较「本次入住 1 间 + 其他活跃预订覆盖该晚的数量」与
 * 「可入住房间数（enabled && !maintenance）」，任一晚需求 > 供给即 409
 * `ROOM_UNAVAILABLE`；房间维度用双方的实际占用窗口判断重叠。
 *
 * 每段用例自建房型与房间（名称/房号带时间戳），互不影响库存。
 */
// 主测试组：入住校验按「实际占用窗口」判断，提前入住不得侵占当天已售库存
describe('提前入住按实际占用窗口径校验库存', () => {
  // dir：本次测试的隔离临时目录
  let dir = ''
  // close：HTTP 服务关闭函数
  let close: () => Promise<void>
  // baseUrl：随机端口服务根地址
  let baseUrl = ''
  // manager：经理客户端（建房型/房间、下单、入住都用它）
  let manager: Client
  // day：把「酒店时区下的今天 + offset 天」格式化为日期字符串
  let day: (offset: number) => string

  // 运行时间戳后缀：拼进房型名称保证唯一
  const stamp = `${Date.now()}`
  // 房号计数器：从 9000 起自增，避免与其它用例/种子房号冲突
  let roomNumberCounter = 9000

  // 辅助函数 createRoomType：建房型并断言成功（返回带 id 的房型）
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
        // 每晚 460.00 元（分）
        nightlyRateCents: 46_000,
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

  // 辅助函数 createRoom：在指定房型下建一间启用房间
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
        // 启用（默认非维修，因此计入可入住房间数）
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
  // 辅助函数 reserve：在相对日期区间创建一条预订并断言成功
  async function reserve(
    roomTypeId: string,
    checkinOffset: number,
    checkoutOffset: number,
  ): Promise<Reservation> {
    // POST /admin/reservations
    const response = await manager.request<Reservation>('POST', '/admin/reservations', {
      // 请求体
      body: {
        // 目标房型
        roomTypeId,
        // 入住日 = 今天 + checkinOffset（0 表示今天，1 表示明天）
        checkinDate: day(checkinOffset),
        // 离店日 = 今天 + checkoutOffset
        checkoutDate: day(checkoutOffset),
        // 1 位住客
        guestCount: 1,
        // 联系人姓名
        contactName: '提前入住库存住客',
        // 联系电话
        contactPhone: '13900000041',
      },
      // 幂等键
      idempotencyKey: nextIdempotencyKey('early-inv-create'),
    })
    // 断言 201；失败消息带响应体（库存不足时会在此暴露）
    assert.equal(response.status, 201, `创建预订失败：${JSON.stringify(response.body)}`)
    // 返回预订对象
    return response.body
  }

  // 辅助函数 requestCheckIn：办理入住但不预设结果，返回状态码 + 响应体供用例断言 200/409
  function requestCheckIn(
    // 预订 id
    reservationId: string,
    // 分房房间 id
    roomId: string,
  ): Promise<{ status: number; body: Reservation & Partial<ErrorBody> }> {
    // POST /admin/reservations/:id/check-in，泛型用交叉类型表达「成功体或错误体」
    return manager.request<Reservation & Partial<ErrorBody>>(
      // 方法：POST
      'POST',
      // 路径：带预订 id
      `/admin/reservations/${reservationId}/check-in`,
      // 请求体只带房间 id；带幂等键防止重试重复办理
      { body: { roomId }, idempotencyKey: nextIdempotencyKey('early-inv-checkin') },
    )
  }

  // 辅助函数 checkIn：办理入住并断言成功（用于正常路径）
  async function checkIn(reservationId: string, roomId: string): Promise<Reservation> {
    // 调用不预设结果的版本
    const response = await requestCheckIn(reservationId, roomId)
    // 断言 200；失败消息带响应体便于定位
    assert.equal(response.status, 200, `办理入住失败：${JSON.stringify(response.body)}`)
    // 断言状态已变为 checked_in
    assert.equal(response.body.status, 'checked_in')
    // 返回预订对象
    return response.body
  }

  // 辅助函数 loadReservation：读取预订详情（用于验证接口回读与数据库一致）
  async function loadReservation(id: string): Promise<Reservation> {
    // GET /admin/reservations/:id
    const response = await manager.request<Reservation>('GET', `/admin/reservations/${id}`)
    // 断言 200；失败消息带响应体
    assert.equal(response.status, 200, JSON.stringify(response.body))
    // 返回详情
    return response.body
  }

  // before：一次性环境准备（迁移 + 种子 + 起服务 + 日期工具 + 经理登录）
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
    // 取酒店时区下的今天（「提前入住」的今天必须是门店时区的今天）
    const today = dates.todayInHotelTimeZone()
    // 生成偏移日期字符串
    day = (offset: number) => dates.addDays(today, offset)

    // 经理客户端
    manager = createClient(baseUrl)
    // 登录并断言成功
    assert.equal((await login(manager, 'manager', 'Manager@2026')).status, 200)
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

  // 用例 1（核心回归）：只有 1 间房、当天已售出时，次日客人提前入住必须 409；当天客人随后仍能入住
  test('1 间房：当天已售出时，次日客人提前入住 409；当天客人随后仍可入住', async () => {
    // 建房型
    const roomType = await createRoomType('提前入住拦截房型')
    // 建唯一一间房（当天与次日的需求只能靠它满足）
    const roomA = await createRoom(roomType.id)

    // 当天的客人（尚未分房）与次日的客人各一笔
    // 当天的客人（今天入住、未分房）
    const todayGuest = await reserve(roomType.id, 0, 1)
    // 次日的客人（明天入住、未分房）
    const tomorrowGuest = await reserve(roomType.id, 1, 2)

    // 把次日的客人提前安排到今天入住（历史上这里会错误返回 200）
    const blocked = await requestCheckIn(tomorrowGuest.id, roomA.id)
    // 断言 409：提前入住会新增「今天」这一晚的占用，而今天唯一的房已售给 todayGuest
    assert.equal(
      // 期望状态码
      blocked.status,
      // 状态码
      409,
      // 断言消息：说明业务后果（当天最后一间房已售出）
      `当天最后一间房已售出，提前入住必须被拒：${JSON.stringify(blocked.body)}`,
    )
    // 断言错误码 ROOM_UNAVAILABLE，前端据此提示「该日期无可住房间」
    assert.equal(blocked.body.code, 'ROOM_UNAVAILABLE')
    // 断言错误文案用正则匹配
    assert.match(
      // 把 message 转成字符串（类型上是 string | undefined）
      String(blocked.body.message),
      // 正则：文案需点明「提前入住会占用当天已售出的库存」，让前台明白被拒原因
      /提前入住会占用当天已售出的库存/,
      // 断言消息（消息文案的说明）
      '文案要说明提前入住新增了今天这一晚的占用',
    )

    // 当天客人（计划入住日就是今天）不受影响
    // 当天客人（计划入住日就是今天）应不受影响，仍能正常入住
    const checkedIn = await checkIn(todayGuest.id, roomA.id)
    // 断言状态为 checked_in
    assert.equal(checkedIn.status, 'checked_in')
    // 断言分到的是唯一那间房
    assert.equal(checkedIn.roomId, roomA.id)
    // 断言实际入住日记录为门店时区的今天（不是计划日期的机械复制）
    assert.equal(checkedIn.checkedInDate, day(0), '实际入住日期按门店时区记录')
  })

  // 用例 2：2 间房同场景——供给 2、需求 2，提前入住放行，当天客人仍可入住
  test('2 间房同场景：提前入住放行，当天客人仍可入住（供给够）', async () => {
    // 建房型
    const roomType = await createRoomType('提前入住放行房型')
    // 建第 1 间房
    const roomA = await createRoom(roomType.id)
    // 建第 2 间房（多出的这间是关键差异）
    const roomB = await createRoom(roomType.id)

    // 当天的客人
    const todayGuest = await reserve(roomType.id, 0, 1)
    // 次日的客人
    const tomorrowGuest = await reserve(roomType.id, 1, 2)

    // 供给 2、需求 2（本次入住 + 当天那笔）→ 允许
    // 提前入住：供给 2 >= 需求 2，应放行
    const early = await checkIn(tomorrowGuest.id, roomA.id)
    // 断言实际入住日为今天：说明确实按「提前入住」处理，而不是改计划日期
    assert.equal(early.checkedInDate, day(0))

    // 当天客人随后入住到另一间房
    const sameDay = await checkIn(todayGuest.id, roomB.id)
    // 断言状态为 checked_in
    assert.equal(sameDay.status, 'checked_in')
    // 断言分到的是 roomB（不能与提前入住的客人撞房）
    assert.equal(sameDay.roomId, roomB.id)
  })

  // 用例 3：被拒的入住必须整笔回滚——数据库与接口读回都不能有任何变化
  test('提前入住被拒后数据库无变化：两笔仍 reserved、房间无绑定', async () => {
    // 建房型
    const roomType = await createRoomType('提前入住回滚房型')
    // 建唯一一间房
    const roomA = await createRoom(roomType.id)

    // 当天的客人
    const todayGuest = await reserve(roomType.id, 0, 1)
    // 次日的客人
    const tomorrowGuest = await reserve(roomType.id, 1, 2)

    // 尝试把次日客人提前入住（应被拒）
    const blocked = await requestCheckIn(tomorrowGuest.id, roomA.id)
    // 断言 409；失败消息带响应体
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body))

    // 取数据库连接，直接查库验证「没有半成品数据」
    const { getDb } = await import('../src/db/index.ts')
    // 查询两条预订的关键字段
    const rows = getDb()
      // 预编译查询语句
      .prepare(
        // SQL：状态、分房、入住时间/操作人/入住日期全部取出来检查
        `SELECT id, status, room_id, checked_in_at, checked_in_by, checked_in_date
           FROM reservations WHERE id IN (?, ?) ORDER BY id`,
      )
      // all() 执行并按类型断言为行数组
      .all(todayGuest.id, tomorrowGuest.id) as unknown as Array<{
      id: string
      status: string
      room_id: string | null
      checked_in_at: string | null
      checked_in_by: string | null
      checked_in_date: string | null
    }>
    // 断言恰好查到 2 条记录（确认查询条件正确）
    assert.equal(rows.length, 2)
    // 逐行检查：两条都必须保持「未入住」的原始状态
    for (const row of rows) {
      // 断言状态仍为 reserved：被拒的入住不能落库
      assert.equal(row.status, 'reserved', '被拒的入住不能落库')
      // 断言 room_id 仍为 null：房间不得被绑定（否则房间会被错误占用）
      assert.equal(row.room_id, null, '房间不得被绑定')
      // 断言 checked_in_at 为空：没有写入入住时间
      assert.equal(row.checked_in_at, null)
      // 断言 checked_in_by 为空：没有记录入住操作人
      assert.equal(row.checked_in_by, null)
      // 断言 checked_in_date 为空：没有写入实际入住日期
      assert.equal(row.checked_in_date, null)
    }

    // 接口读回来的状态同样没变
    // 接口读回的状态同样没变（防止数据库对了但接口返回缓存/错误的投影）
    assert.equal((await loadReservation(tomorrowGuest.id)).status, 'reserved')
    // 断言读回的 roomId 为 null
    assert.equal((await loadReservation(tomorrowGuest.id)).roomId, null)
    // 断言读回的 checkedInDate 为 null
    assert.equal((await loadReservation(tomorrowGuest.id)).checkedInDate, null)
  })

  // 用例 4：既有的「同房间已有在住客人」校验不能回归——即使库存够也不能把人塞进有人住的房间
  test('同房间已有在住客人时提前入住 409（既有在住校验不回归）', async () => {
    // 建房型
    const roomType = await createRoomType('同房间在住房型')
    // 建 roomA（第一位客人的房间）
    const roomA = await createRoom(roomType.id)
    // 再建一间房，保证房型库存充足，从而把校验点隔离到「房间维度重叠」上
    await createRoom(roomType.id)

    // 第一位客人今天入住并占住 roomA
    // 第一位客人今天入住
    const first = await reserve(roomType.id, 0, 1)
    // 分到 roomA，该房间进入在住占用
    await checkIn(first.id, roomA.id)

    // 第二位客人计划明天入住（库存够），但被安排到同一间房 → 前一位还没退房
    // 第二位客人计划明天入住（库存足够），但被安排到同一间房
    const second = await reserve(roomType.id, 1, 2)
    // 尝试把第二位客人分到 roomA（前一位还没退房）
    const blocked = await requestCheckIn(second.id, roomA.id)
    // 断言 409：房间维度的实际占用窗口重叠必须被拦
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body))
    // 断言错误码 ROOM_UNAVAILABLE
    assert.equal(blocked.body.code, 'ROOM_UNAVAILABLE')
    // 断言文案含「未退房」，明确指出冲突原因是前一位客人尚未退房
    assert.match(String(blocked.body.message), /未退房/)
  })

  // 用例 5（正向基线）：正常当天入住不受影响，库存够则 200 并写入 checkedInDate
  test('正常当天入住不受影响：库存够则 200，并写入 checkedInDate', async () => {
    // 建房型
    const roomType = await createRoomType('正常当天入住房型')
    // 建一间房
    const roomA = await createRoom(roomType.id)

    // 一条今天入住、住 2 晚的预订
    const guest = await reserve(roomType.id, 0, 2)
    // 正常办理入住
    const checkedIn = await checkIn(guest.id, roomA.id)

    // 断言状态为 checked_in
    assert.equal(checkedIn.status, 'checked_in')
    // 断言实际入住日为今天
    assert.equal(checkedIn.checkedInDate, day(0))
    // 断言计划入住日不被改写（实际入住日是独立字段，不能覆盖计划日期）
    assert.equal(checkedIn.checkinDate, day(0), '计划入住日不变')
    // 断言分房到 roomA
    assert.equal(checkedIn.roomId, roomA.id)

    // 从详情接口回读该预订
    const stored = await loadReservation(guest.id)
    // 断言回读的 checkedInDate 同样是今天：证明字段真正落库并可查询
    assert.equal(stored.checkedInDate, day(0), '详情回读实际入住日期')
  })
})
