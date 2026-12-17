/*
 * 测试文件：apps/api/test/hotel-timezone.test.ts
 * 测试目标：维修校验（PATCH /admin/rooms/:id 的逐晚库存校验）必须用【门店时区】的「今天」，
 *          而不能用部署时区，否则跨时区门店会被误判而放出超卖。
 * 历史缺陷：校验用了 todayInHotelTimeZone()（实际是部署时区）。跨时区门店的今天与部署时区的今天可能差一天，
 *          于是「按门店时区昨天应退的在住记录」被当成已退房，把备用房置维修就放行了，
 *          等给「今天」待入住的客人办入住时才发现没有房。
 * 修复后统一走 hotelToday(hotelId)：读 hotels.time_zone 计算今天，门店缺失或时区非法时回落部署时区。
 * 测试构造：部署时区设为 America/Los_Angeles，门店时区设为 Pacific/Kiritimati（UTC+14，比洛杉矶快 21~22 小时）。
 * 覆盖场景：
 *   1) hotelToday 的取值与回落（门店不存在、时区非法、恢复后正常），并证明它读的是门店行而非全局配置；
 *   2) 跨时区场景复现缺陷：逾期未退 + 今天待入住，把备用房置维修必须 409，且 message 指出门店时区的今天；
 *      同时用重写的「旧口径（部署时区）」函数证明按旧逻辑会放行（两者同日运行时两口径一致，均由断言覆盖）；
 *   3) 对照场景：门店时区与部署时区一致时，供给够则 200、供给不足则 409。
 * 约定：本文件仅补充中文注释，未改动任何测试代码、断言值与用例名称。
 */
// 引入 Node 内置断言（strict 变体）
import assert from 'node:assert/strict'
// 引入 node:test 的钩子与用例声明
import { after, before, describe, test } from 'node:test'

// 从测试支撑模块导入工具（多行 import，逐个说明）
import {
  // createClient：创建带独立 Cookie 罐的客户端（运维与各门店经理各一个）
  createClient,
  // login：封装登录并保存会话与 CSRF 令牌
  login,
  // nextIdempotencyKey：为下单/入住生成唯一幂等键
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
  // code：错误码
  code: string
  // message：提示文案（本文件会匹配其中的门店日期与关键词）
  message: string
}

// 门店响应体形状
interface Hotel {
  // id：门店主键（hotelToday 的参数）
  id: string
  // name：门店名称
  name: string
  // enabled：启用状态
  enabled: boolean
}

// 管理端房型响应体形状
interface AdminRoomType {
  // id：房型主键
  id: string
  // name：房型名称
  name: string
}

// 房间响应体形状
interface Room {
  // id：房间主键（入住分房与置维修都用它）
  id: string
  // roomNumber：房号
  roomNumber: string
  // roomTypeId：所属房型
  roomTypeId: string
}

// 预订响应体形状
interface Reservation {
  // id：预订主键
  id: string
  // status：预订状态
  status: string
  // checkinDate：入住日（用于构造旧口径函数入参）
  checkinDate: string
  // checkoutDate：离店日（用于构造旧口径函数入参）
  checkoutDate: string
}

/** 部署时区（`HOTEL_TIME_ZONE`）：与门店时区不同，模拟跨时区部署。 */
// 部署时区常量（对应环境变量 HOTEL_TIME_ZONE）：故意与门店时区不同，才能复现「跨时区部署」的场景
const DEPLOY_TIME_ZONE = 'America/Los_Angeles'
/** 门店时区：UTC+14，比洛杉矶快 21~22 小时，日期通常比部署时区早一天。 */
// 门店时区常量：UTC+14，日期通常比洛杉矶早一天，制造两个「今天」的差异
const STORE_TIME_ZONE = 'Pacific/Kiritimati'

// 文件级说明（原文保留）：缺陷描述与修复口径
/**
 * 维修校验必须用**门店时区**的「今天」，不能用部署时区。
 *
 * 历史缺陷：`PATCH /admin/rooms/:id` 的逐晚库存校验用 `todayInHotelTimeZone()`（部署时区）。
 * 跨时区门店的今天与部署时区的今天可能差一天，于是「按门店时区昨天应退的在住记录」
 * 被当成已退房，把备用房置维修就放行了，等给今天待入住的客人办入住才发现无房。
 *
 * 修复后统一走 `hotelToday(hotelId)`（读 `hotels.time_zone`，缺失/非法时回落部署时区）。
 * 本文件把部署时区设为 `America/Los_Angeles`，再用一家 `Pacific/Kiritimati` 的门店复现。
 */
// 主测试组：验证「今天」的取值来源（门店时区 vs 部署时区）以及它如何影响维修校验
describe('维修校验按门店时区判断今天', () => {
  // dir：本次测试的隔离临时目录
  let dir = ''
  // close：HTTP 服务关闭函数
  let close: () => Promise<void>
  // baseUrl：随机端口服务根地址
  let baseUrl = ''
  // ops：运维客户端（跨店建门店/员工，是本文件的初始化工具人）
  let ops: Client
  // storeHotel：跨时区门店（Pacific/Kiritimati），本文件的主角
  let storeHotel: Hotel
  // storeManager：该跨时区门店的经理客户端（所有业务操作都以本店身份执行）
  let storeManager: Client
  /** 门店时区（Kiritimati）的今天。 */
  // storeToday：门店时区下的今天（由 before 计算，用于构造相对日期）
  let storeToday = ''
  /** 部署时区（Los Angeles）的今天：用于对照「旧口径会误判」。 */
  // deployToday：部署时区下的今天，作为「旧口径会误判」的对照基准
  let deployToday = ''
  // addDays：日期加减工具（与业务同一实现）
  let addDays: (date: string, days: number) => string
  // nightDates：把 [入住, 离店) 展开成逐晚日期数组（旧口径函数要用）
  let nightDates: (checkin: string, checkout: string) => string[]
  // todayInTimeZone：按指定 IANA 时区求今天
  let todayInTimeZone: (timeZone: string) => string
  // config：应用配置对象（含 hotelTimeZone）
  let config: { hotelTimeZone: string }
  // hotelToday：被测函数——按门店 id 求「今天」（修复后的正确入口）
  let hotelToday: (hotelId: string) => string

  // 运行时间戳后缀：用于生成唯一门店名/房型名/用户名
  const stamp = `${Date.now()}`
  // 房号计数器：从 3000 起自增，避开种子房号
  let roomNumberCounter = 3000

  // 辅助函数 createHotel：以运维身份新建门店并可指定时区（时区是本文件唯一的关键变量）
  async function createHotel(label: string, timeZone: string): Promise<Hotel> {
    // POST /admin/hotels
    const created = await ops.request<Hotel>('POST', '/admin/hotels', {
      // 请求体
      body: {
        // 名称：标签 + 时间戳
        name: `${label}-${stamp}`,
        // 地址
        address: '时区测试路 1 号',
        // 时区：调用方指定（决定该门店的「今天」）
        timeZone,
        // 本位币
        currency: 'CNY',
        // 启用
        enabled: true,
      },
    })
    // 断言 201；失败消息带响应体
    assert.equal(created.status, 201, `创建门店失败：${JSON.stringify(created.body)}`)
    // 返回门店对象
    return created.body
  }

  // 辅助函数说明（原文保留）：建经理账号并登录，返回该门店视角的客户端
  /** 在指定门店建一个经理账号并登录，返回该门店视角的客户端。 */
  // 辅助函数 managerFor：在指定门店创建经理账号、登录并返回客户端
  async function managerFor(hotelId: string, label: string): Promise<Client> {
    // 用户名带时间戳保证唯一（同一进程内可能多次调用）
    const username = `tz-${label}-${stamp}`
    // 密码同样带时间戳，避免与种子密码相同而被干拢判断
    const password = `TzManager@${stamp}`
    // 以运维身份创建员工账号
    const created = await ops.request<ErrorBody>('POST', '/admin/staff', {
      // 请求体
      body: {
        // 用户名
        username,
        // 显示名
        displayName: `时区经理 ${label}`,
        // 角色：经理（本店的日常运营权限齐全）
        role: 'manager',
        // 启用
        enabled: true,
        // 初始密码
        password,
        // 所属门店：决定该经理能操作哪家门店的数据
        hotelId,
      },
    })
    // 断言员工创建成功 201；失败消息带响应体
    assert.equal(created.status, 201, `创建员工失败：${JSON.stringify(created.body)}`)
    // 新客户端（独立 Cookie 罐，避免与运维会话混淆）
    const client = createClient(baseUrl)
    // 用新账号登录并断言成功
    assert.equal((await login(client, username, password)).status, 200)
    // 返回该门店视角的客户端
    return client
  }

  // 辅助函数 createRoomType：以给定客户端在其所属门店下建房型
  async function createRoomType(client: Client, name: string): Promise<AdminRoomType> {
    // POST /admin/room-types（门店由会话所属门店推断）
    const created = await client.request<AdminRoomType>('POST', '/admin/room-types', {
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

  // 辅助函数 createRoom：在指定房型下建一间启用房间
  async function createRoom(client: Client, roomTypeId: string): Promise<Room> {
    // 房号自增，避免唯一约束冲突
    roomNumberCounter += 1
    // POST /admin/rooms
    const created = await client.request<Room>('POST', '/admin/rooms', {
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

  // 辅助函数 reserve：在指定日期区间创建一条预订（1 位住客、未分房），断言成功并返回
  async function reserve(
    client: Client,
    roomTypeId: string,
    checkinDate: string,
    checkoutDate: string,
  ): Promise<Reservation> {
    // POST /admin/reservations
    const response = await client.request<Reservation>('POST', '/admin/reservations', {
      // 请求体
      body: {
        // 目标房型
        roomTypeId,
        // 入住日期（由调用方给出，可能是门店时区的今天/昨天）
        checkinDate,
        // 离店日期
        checkoutDate,
        // 1 位住客
        guestCount: 1,
        // 联系人姓名
        contactName: '时区住客',
        // 联系电话
        contactPhone: '13900000031',
      },
      // 幂等键
      idempotencyKey: nextIdempotencyKey('timezone'),
    })
    // 断言 201；失败消息带响应体（日期校验失败时会在这里暴露）
    assert.equal(response.status, 201, `创建预订失败：${JSON.stringify(response.body)}`)
    // 返回预订对象
    return response.body
  }

  // 辅助函数 checkIn：办理入住并分房，断言成功（前置条件不成立时直接失败，便于定位）
  async function checkIn(client: Client, reservationId: string, roomId: string): Promise<void> {
    // POST /admin/reservations/:id/check-in
    const response = await client.request<Reservation>(
      // 方法：POST
      'POST',
      // 路径：带预订 id
      `/admin/reservations/${reservationId}/check-in`,
      // 请求体只带房间 id（门店由会话推断）+ 幂等键
      { body: { roomId }, idempotencyKey: nextIdempotencyKey('timezone-checkin') },
    )
    // 断言 200；失败消息带响应体
    assert.equal(response.status, 200, `办理入住失败：${JSON.stringify(response.body)}`)
  }

  // 辅助函数 setMaintenance：把指定房间置为维修中（本文件的核心被测动作）
  function setMaintenance(
    client: Client,
    roomId: string,
  ): Promise<{ status: number; body: Room & Partial<ErrorBody> }> {
    // PATCH 房间，只改 maintenance 字段；返回结果交由用例断言 200/409
    return client.request<Room & Partial<ErrorBody>>('PATCH', `/admin/rooms/${roomId}`, {
      // 请求体：置维修
      body: { maintenance: true },
    })
  }

  // 旧口径函数说明（原文保留）：重写历史实现以证明旧逻辑会放行
  /**
   * 旧口径（部署时区）对同一批数据会给出的结论。
   *
   * 这里刻意重写一遍历史实现：`checked_in` 的占用右端 = `max(离店日, 部署今天 + 1)`，
   * 逐晚比较需求与变更后供给。用来证明「按部署时区算会放行，实际按门店时区拦下了」。
   */
  // 旧口径函数：用部署时区重演历史实现，返回 'block' 或 'allow'（仅用于对照，不参与业务）
  function legacyDeployTimeZoneVerdict(args: {
    overdue: { checkin: string; checkout: string }
    arrival: { checkin: string; checkout: string }
    supply: number
  }): 'block' | 'allow' {
    // 计算某条占用的「右端点」：历史实现里 checked_in 的占用会延伸到 max(离店日, 部署今天 + 1)，
    const endOf = (row: { checkout: string }): string =>
      // 因此逾期未退的记录在旧口径下会被视为已结束（这正是误判的根源）
      row.checkout > deployToday ? row.checkout : addDays(deployToday, 1)
    // 计算两条记录占用的整体起点（取较早的入住日）
    const from =
      // 三元表达式：取 overdue 与 arrival 中更早的入住日
      args.overdue.checkin < args.arrival.checkin ? args.overdue.checkin : args.arrival.checkin
    // 计算整体终点（取两个右端点中较晚者）
    const to = endOf(args.overdue) > endOf(args.arrival) ? endOf(args.overdue) : endOf(args.arrival)
    // 逐晚遍历，统计每晚需求并与供给比较
    for (const night of nightDates(from, to)) {
      // 每晚需求计数
      let demand = 0
      // 逾期记录在该晚是否占用（左闭右开区间）
      if (args.overdue.checkin <= night && night < endOf(args.overdue)) {
        // 需求 +1
        demand += 1
      }
      // 待入住记录在该晚是否占用
      if (args.arrival.checkin <= night && night < endOf(args.arrival)) {
        // 需求 +1
        demand += 1
      }
      // 任一晚需求超过变更后的供给即判定拦截
      if (demand > args.supply) {
        // 返回拦截
        return 'block'
      }
    }
    // 所有晚上都够住则放行
    return 'allow'
  }

  // before：设置部署时区（必须早于业务模块 import，因为 config 在加载时固化）并准备环境
  before(async () => {
    // 创建隔离临时目录并注入数据库等环境变量
    dir = prepareEnv()
    // 部署时区与门店时区故意设成不同的两片大陆
    // 关键前置：把部署时区设为与门店时区不同的洛杉矶（模拟跨时区部署）
    process.env.HOTEL_TIME_ZONE = DEPLOY_TIME_ZONE
    // 并行导入应用、迁移器、种子脚本、日期工具、配置与可用性模块（后者导出 hotelToday）
    const [{ createApp }, { runMigrations }, { seedDemoData }, dates, configModule, availability] =
      await Promise.all([
        // createApp：装配中间件与路由
        import('../src/app.ts'),
        // runMigrations：建表
        import('../src/db/migrate.ts'),
        // seedDemoData：写入演示数据与账号
        import('../src/db/seed.ts'),
        // 日期工具：addDays / nightDates / todayInTimeZone
        import('../src/lib/date.ts'),
        // 配置模块：读取 HOTEL_TIME_ZONE 后的最终配置
        import('../src/config.ts'),
        // 可用性模块：其中 hotelToday 是被测函数
        import('../src/modules/shared/availability.ts'),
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

    // 保存配置对象
    config = configModule.config
    // 保存日期加减函数
    addDays = dates.addDays
    // 保存逐晚展开函数
    nightDates = dates.nightDates
    // 保存按时区求今天的函数
    todayInTimeZone = dates.todayInTimeZone
    // 保存被测函数 hotelToday
    hotelToday = availability.hotelToday
    // 用部署时区算出 deployToday（对照基准）
    deployToday = dates.todayInTimeZone(config.hotelTimeZone)
    // 用门店时区算出 storeToday（本文件大部分日期都基于它）
    storeToday = dates.todayInTimeZone(STORE_TIME_ZONE)

    // 运维客户端（用于跨店建门店与员工）
    ops = createClient(baseUrl)
    // 登录运维并断言成功
    assert.equal((await login(ops, 'ops', 'OpsAdmin@2026')).status, 200)
    // 新建一家门店，时区设为 UTC+14 的 Kiritimati（跨时区主角）
    storeHotel = await createHotel('跨时区门店', STORE_TIME_ZONE)
    // 为该门店创建经理账号并登录，得到「本店视角」的客户端
    storeManager = await managerFor(storeHotel.id, 'store')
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

  // 用例 1：hotelToday 必须读 hotels.time_zone；门店不存在或时区非法时回落部署时区
  test('hotelToday 读门店时区；门店缺失或时区非法时回落部署时区', async () => {
    // 断言部署时区确实按用例设定生效（环境变量在 import 前设置 → config 固化正确）
    assert.equal(config.hotelTimeZone, DEPLOY_TIME_ZONE, '部署时区按用例设定生效')
    // 断言门店的「今天」取自门店时区（与部署时区的今天未必相同，这正是关键）
    assert.equal(hotelToday(storeHotel.id), storeToday, '取的是门店时区的今天')
    // 断言门店不存在时回落部署时区：避免 500 或无意义值
    assert.equal(hotelToday('hotel-not-exists'), deployToday, '门店缺失时回落部署时区')

    // 动态导入数据库模块，准备构造「时区非法」的脏数据
    const { getDb } = await import('../src/db/index.ts')
    // 把该门店的时区改成不存在的 IANA 名
    getDb()
      // UPDATE 语句：替换 time_zone
      .prepare('UPDATE hotels SET time_zone = ? WHERE id = ?')
      // 执行并绑定非法时区与门店 id
      .run('Not/AZone', storeHotel.id)
    // 断言非法时区回落部署时区：时区数据脏掉时不能让整个门店不可用
    assert.equal(hotelToday(storeHotel.id), deployToday, '时区非法时回落部署时区')
    // 恢复门店时区为合法值（后续用例依赖它）
    getDb()
      // UPDATE 语句：改回合法时区
      .prepare('UPDATE hotels SET time_zone = ? WHERE id = ?')
      // 执行并绑定门店 id
      .run(STORE_TIME_ZONE, storeHotel.id)
    // 断言恢复后又取回门店时区的今天
    assert.equal(hotelToday(storeHotel.id), storeToday, '恢复门店时区')

    // 无论何时运行，总能找到一家「今天」与部署时区不同日的门店
    // （UTC 偏移最多相差 26 小时，不可能全世界的日期都一样）：
    // 用它断言 hotelToday 读的是门店行而不是 config.hotelTimeZone。
    // 找一个「今天与部署时区不同日」的门店时区（Kiritimati 或 UTC-11 的 Midway 至少有一个满足）
    const differingZone = [STORE_TIME_ZONE, 'Pacific/Midway'].find(
      // 逐个候选时区比较其今天与 deployToday
      (timeZone) => todayInTimeZone(timeZone) !== deployToday,
    )
    // 断言确实找到了这样的时区：全局时区偏移最大相差 26 小时，不可能全世界同一天
    assert.ok(differingZone, '总有一个门店时区与部署时区不同日')
    // 用该时区新建一家门店
    const differingHotel = await createHotel('异日门店', differingZone)
    // 断言 hotelToday 返回该时区的今天：证明确实读了门店行，而不是直接用 config.hotelTimeZone
    assert.equal(hotelToday(differingHotel.id), todayInTimeZone(differingZone))
    // 断言结果与部署时区的今天不同：这是「读门店时区」最直接的证据
    assert.notEqual(hotelToday(differingHotel.id), deployToday, '没有使用部署时区的今天')
  })

  // 用例 2：跨时区复现缺陷——门店时区「昨天应退 + 今天待入住」时，把备用房置维修必须被拦下
  test('按门店时区「昨天应退 + 今天待入住」：把备用房置维修 409，且日期指向门店的今天', async () => {
    // 在跨时区门店下建房型
    const roomType = await createRoomType(storeManager, '跨时区房型')
    // 房间 A：给逾期未退的在住订单分房
    const roomA = await createRoom(storeManager, roomType.id)
    // 房间 B：备用房，用例要把它置维修
    const roomB = await createRoom(storeManager, roomType.id)

    // 逾期订单的离店日 = 门店今天 - 1（按门店时区本应昨天退房，但状态仍是 checked_in）
    const overdueCheckout = addDays(storeToday, -1)
    // 创建逾期订单：门店今天 -2 入住、门店今天 -1 离店
    const overdue = await reserve(
      // 客户端
      storeManager,
      // 房型
      roomType.id,
      // 入住日
      addDays(storeToday, -2),
      // 离店日
      overdueCheckout,
    )
    // 办理入住并分到房间 A，使该记录成为「逾期但仍在住」
    await checkIn(storeManager, overdue.id, roomA.id)
    // 创建今天待入住的订单（门店今天入住、明天离店）
    const arrival = await reserve(storeManager, roomType.id, storeToday, addDays(storeToday, 1))

    // 尝试把备用房 B 置维修（按门店时区，B 是今天唯一能安置待入住客人的房）
    const blocked = await setMaintenance(storeManager, roomB.id)
    // 断言 409：若按部署时区误判为「逾期已退」，就会错误放行 → 超卖
    assert.equal(
      // 期望的状态码
      blocked.status,
      // 状态码
      409,
      // 断言消息：解释业务后果（减掉 B 会让今天的客人无房）
      `逾期未退仍占住门店的今天，减掉 B 会让今天的客人无房：${JSON.stringify(blocked.body)}`,
    )
    // 断言错误码 INVALID_STATE（库存不变量被破坏）
    assert.equal(blocked.body.code, 'INVALID_STATE')
    // 断言 message 中包含「门店时区的今天」：错误提示要用门店口径的日期，运营才能对上账
    assert.match(blocked.body.message ?? '', new RegExp(storeToday), 'message 要指出门店时区的今天')
    // 断言 message 包含「库存」或「入住」关键词，让运营看懂拒绝原因
    assert.match(blocked.body.message ?? '', /库存|入住/)

    // 同一批数据若按部署时区解释：部署时区还停在「门店的昨天」，
    // 逾期记录会被当作已退房（窗口在门店今天之前结束），需求只剩今天那笔，
    // 供给 1 间也够 → 旧口径会放行。实际返回 409，说明用的是门店时区。
    // 用重写的旧口径函数验证：同一批数据若按部署时区解释，结论会是「放行」
    const legacy = legacyDeployTimeZoneVerdict({
      // 传入逾期订单的真实区间（基于门店时区构造）
      overdue: { checkin: addDays(storeToday, -2), checkout: overdueCheckout },
      // 传入今天待入住订单的实际区间
      arrival: { checkin: arrival.checkinDate, checkout: arrival.checkoutDate },
      // 变更后供给为 1 间（A 被占用，只剩 B）
      supply: 1,
    })
    // 仅在两个「今天」不同日时才有对照意义（同日时两口径必然一致）
    if (storeToday !== deployToday) {
      // 断言旧口径结论为 'allow'
      assert.equal(
        // 实际计算值（旧口径函数的结论）
        legacy,
        // 期望值：旧口径应放行
        'allow',
        // 断言消息带上两个日期，便于一眼看出差异来自时区
        `按部署时区算会把这次置维修误判为可放行（门店今天 ${storeToday}，部署今天 ${deployToday}）`,
      )
    // 同日情况：两个口径必然一致
    } else {
      // 说明：Kiritimati（UTC+14）与洛杉矶（UTC-8）每天有约 2~3 小时落在同一天，
      // Kiritimati（UTC+14）与洛杉矶（UTC-8）相差 21~22 小时，
      // 那时构造不出差异，改由用例 1 的「异日门店」断言证明 hotelToday 读的是门店时区
      // 每天有约 2~3 小时两者落在同一天（Kiritimati 21:00 之后）。此时两种口径的
      // 占用窗口必然完全相同，构造不出差异 —— 那种时刻由上一个用例的
      // 「异日门店」断言负责证明 hotelToday 读的是门店时区。
      // 断言同日时旧口径也会拦截（两口径一致）
      assert.equal(legacy, 'block', '同日时两种口径一致，都该拦下')
    }
    // 再次断言实际接口返回 409：最终结论仍然是「按门店时区拦截」
    assert.equal(blocked.status, 409, '实际按门店时区拦截')
  })

  // 用例 3（对照）：门店时区与部署时区一致时，供给够 200、供给不足 409，证明校验本身没错
  test('对照：门店时区与部署时区一致时，200 / 409 判断正确', async () => {
    // 新建一家与部署时区相同的门店
    const alignedHotel = await createHotel('同时区门店', DEPLOY_TIME_ZONE)
    // 为其创建经理并登录
    const client = await managerFor(alignedHotel.id, 'aligned')
    // 同时区场景下「今天」就等于 deployToday
    const today = deployToday

    // 建房型
    const roomType = await createRoomType(client, '同时区房型')
    // 房间 A：逾期在住订单占用
    const roomA = await createRoom(client, roomType.id)
    // 房间 B：稍后置维修
    const roomB = await createRoom(client, roomType.id)
    // 房间 C：先置维修（此供给仍够）
    const roomC = await createRoom(client, roomType.id)

    // 逾期订单：今天 -2 入住、今天 -1 离店（在同时区口径下与部署时区一致）
    const overdue = await reserve(client, roomType.id, addDays(today, -2), addDays(today, -1))
    // 办理入住并分到房间 A
    await checkIn(client, overdue.id, roomA.id)
    // 今天待入住订单
    await reserve(client, roomType.id, today, addDays(today, 1))

    // 需求 2（逾期占用 + 今天待入住），变更后供给 2（A、B）→ 允许
    // 把房间 C 置维修：需求 2（逾期占用 + 今天待入住），变更后供给 2（A、B）→ 应放行
    const allowed = await setMaintenance(client, roomC.id)
    // 断言 200：供给仍够时不能误拒（防止修复时把校验做得过严）
    assert.equal(allowed.status, 200, `供给仍够时不该误拒：${JSON.stringify(allowed.body)}`)

    // 再减一间后供给只剩 1，今天的 2 条需求安置不下 → 409
    // 再把房间 B 置维修：供给只剩 1，今天的 2 条需求安置不下 → 应被拦
    const blocked = await setMaintenance(client, roomB.id)
    // 断言 409；失败消息带响应体
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body))
    // 断言错误码 INVALID_STATE
    assert.equal(blocked.body.code, 'INVALID_STATE')
    // 断言 message 中出现同时区的今天，确认日期口径正确
    assert.match(blocked.body.message ?? '', new RegExp(today))
  })
})
