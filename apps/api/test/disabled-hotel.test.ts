/*
 * 测试文件：apps/api/test/disabled-hotel.test.ts
 * 测试目标：验证「停用门店不再接单」这条多酒店隔离规则在各入口上的一致实现。
 * 口径（见 API.md「数据范围与酒店参数」）：
 *   - 公开房型查询指向停用门店 -> 404，且 GET /public/hotels 不返回该门店；
 *   - 管理侧 ops_admin 显式指定停用门店时：读接口允许（运维需要对账），写接口 404；
 *   - 普通角色（如前台）所属门店被停用后，写接口一律 404；
 *   - 停用门店前必须结清在途订单（reserved / checked_in），否则 PATCH /admin/hotels/:id 返回 409；
 *   - 已停用门店的在途订单仍可 cancel / check-out（这两个动作不校验门店启用），但不能 check-in；
 *   - PATCH /admin/hotels/:id 本身不受此限制：停用门店必须还能被编辑与重新启用。
 * 覆盖顺序：公开接口 -> 运维写/读对比 -> 预订动作（改期/入住被拒、结清放行）-> 普通员工 -> 编辑 -> 重新启用恢复接单。
 * 约定：本文件仅补充中文注释，未改动任何测试代码、断言值与用例名称。
 */
// 引入 Node 内置断言（strict 变体）
import assert from 'node:assert/strict'
// 引入 node:test 的钩子与用例声明
import { after, before, describe, test } from 'node:test'

// 从测试支撑模块导入工具（多行 import，逐个说明）
import {
  // createClient：创建带独立 Cookie 罐的客户端（游客 / 运维 / 前台各一个）
  createClient,
  // login：封装登录并保存会话与 CSRF 令牌
  login,
  // nextIdempotencyKey：为每次写操作生成唯一幂等键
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
  // code：错误码（NOT_FOUND 等）
  code: string
  // message：提示文案
  message: string
}

// 门店响应体形状（只取本文件用到的字段）
interface Hotel {
  // id：门店主键
  id: string
  // name：门店名称
  name: string
  // currency：本位币
  currency: string
  // enabled：启用状态（本文件的核心开关）
  enabled: boolean
}

// 简化分页响应体形状（本文件只用 items / total）
interface PageBody<T> {
  // items：本页数据
  items: T[]
  // total：总条数
  total: number
}

// 预订响应体形状（只用 id 与状态）
interface Reservation {
  // id：预订主键
  id: string
  // status：预订状态（reserved / cancelled / checked_out）
  status: string
}

// 主门店常量：始终启用的对比参照
const MAIN = 'hotel-main'
// 河畔分店常量：本文件会在 before 里把它停用
const RIVERSIDE = 'hotel-riverside'

// 文件级说明（原文保留）：停用门店的完整行为口径
/**
 * 停用门店不能接单。
 *
 * 口径（见 API.md「数据范围与酒店参数」）：
 * - 公开房型查询指向停用门店 → 404，`GET /public/hotels` 不返回它；
 * - 管理侧 `ops_admin` 显式指定停用门店：**读**接口允许（对账），**写**接口 404；
 * - 普通角色所属门店被停用后，写接口一律 404；
 * - 停用门店前必须结清在途订单（`reserved` / `checked_in`），否则 `PATCH /admin/hotels/:id` 409；
 * - 已停用门店的在途订单仍可被 `cancel` / `check-out` 结清（这两个动作不校验门店启用），
 *   但不能再 `check-in`；
 * - `PATCH /admin/hotels/:id` 不受限制，停用门店必须还能被编辑与重新启用。
 */
// 主测试组：先停用河畔分店，再逐个入口验证「停用后应拒/应放」的具体行为
describe('停用门店不再接单', () => {
  // dir：本次测试的隔离临时目录
  let dir = ''
  // close：HTTP 服务关闭函数
  let close: () => Promise<void>
  // baseUrl：随机端口服务根地址
  let baseUrl = ''
  // addDays：日期加减工具（来自 src/lib/date.ts，与业务同一实现）
  let addDays: (date: string, days: number) => string
  // today：酒店时区下的今天
  let today = ''
  // ops：运维客户端（可跨店、可管理门店与员工）
  let ops: Client
  // riversideFrontDesk：河畔分店的前台客户端（用于验证「所属门店停用后写接口 404」）
  let riversideFrontDesk: Client
  // anonymous：游客客户端（读取公开门户接口）
  let anonymous: Client

  // 运行时间戳后缀：用于生成唯一的员工用户名与房型名称
  const stamp = `${Date.now()}`
  // 动态创建的前台账号用户名（带时间戳，避免与种子账号/多次运行冲突）
  const staffUsername = `riverside-fd-${stamp}`
  // 该前台账号的初始密码
  const staffPassword = 'River@2026'
  // 本文件统一使用的日期偏移（+500 天），远离种子数据与其它用例，避免库存/日期冲突
  const W_OFFSET = 500

  // 辅助函数 day：今天 + offset 天的日期字符串
  function day(offset: number): string {
    // 复用业务同一套日期加减，保证时区口径一致
    return addDays(today, offset)
  }

  // 辅助函数 reservationBody：构造河畔分店的下单请求体（默认不带 hotelId，靠会话的所属门店推断）
  function reservationBody(hotelId?: string): Record<string, unknown> {
    // 请求体对象
    return {
      // 河畔分店专有房型（可作为「门店作用域正确性」的指纹）
      roomTypeId: 'riverside-queen',
      // 入住日期
      checkinDate: day(W_OFFSET),
      // 离店日期（次日，住 1 晚）
      checkoutDate: day(W_OFFSET + 1),
      // 1 位住客
      guestCount: 1,
      // 联系人姓名
      contactName: '停用门店测试',
      // 联系电话
      contactPhone: '13800000099',
      // 可选地追加 hotelId：undefined 时不写该字段，让服务端按会话所属门店推断（更贴近真实前端调用）
      ...(hotelId === undefined ? {} : { hotelId }),
    }
  }

  // 辅助函数 publicHotelIds：读取公开门店列表并只返回 id 数组
  async function publicHotelIds(): Promise<string[]> {
    // GET /public/hotels（公开接口，无需登录；只返回启用门店）
    const response = await anonymous.request<{ items: Array<{ id: string }> }>('GET', '/public/hotels')
    // 断言请求成功
    assert.equal(response.status, 200)
    // 映射成 id 数组，便于用 includes 断言
    return response.body.items.map((item) => item.id)
  }

  // before：准备环境并把河畔分店置为停用（后续所有用例都基于这个前置状态）
  before(async () => {
    // 创建隔离临时目录并注入环境变量
    dir = prepareEnv()
    // 并行动态导入应用、迁移器与种子脚本
    const [{ createApp }, { runMigrations }, { seedDemoData }] = await Promise.all([
      // createApp：装配中间件与路由
      import('../src/app.ts'),
      // runMigrations：建表
      import('../src/db/migrate.ts'),
      // seedDemoData：写入 hotel-main / hotel-riverside、各自房型房间与一条河畔分店的待入住预订
      import('../src/db/seed.ts'),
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
    // 动态导入日期工具（因为要等环境变量就绪后才能加载业务模块）
    const dates = await import('../src/lib/date.ts')
    // 保存 addDays
    addDays = dates.addDays
    // 取酒店时区下的今天
    today = dates.todayInHotelTimeZone()

    // 游客客户端
    anonymous = createClient(baseUrl)
    // 运维客户端
    ops = createClient(baseUrl)
    // 登录运维并断言成功
    assert.equal((await login(ops, 'ops', 'OpsAdmin@2026')).status, 200)

    // 河畔分店的前台账号：用来验证「所属门店被停用后写接口 404」
    // 在河畔分店下新建一名前台员工，用于验证「所属门店停用后写接口 404」
    const createdStaff = await ops.request('POST', '/admin/staff', {
      // 请求体
      body: {
        // 用户名（带时间戳唯一）
        username: staffUsername,
        // 中文显示名
        displayName: '河畔前台',
        // 角色：前台
        role: 'front_desk',
        // 启用
        enabled: true,
        // 初始密码
        password: staffPassword,
        // 所属门店：河畔分店（这是「普通角色门店作用域」的关键字段）
        hotelId: RIVERSIDE,
      },
    })
    // 断言员工创建成功 201；失败消息带响应体
    assert.equal(createdStaff.status, 201, JSON.stringify(createdStaff.body))

    // 前台客户端
    riversideFrontDesk = createClient(baseUrl)
    // 用刚创建的账号登录
    const signedIn = await login(riversideFrontDesk, staffUsername, staffPassword)
    // 断言登录成功
    assert.equal(signedIn.status, 200)
    // 断言会话中的 hotelId 为河畔分店：证明账号的门店绑定生效，后续「本店」判定以此为准
    assert.equal(signedIn.body.user.hotelId, RIVERSIDE)

    // 停用河畔分店前先结清它的在途订单：新语义下门店还有 reserved/checked_in 时 409
    // 停用河畔分店前先结清其在途订单：新语义下门店还有 reserved/checked_in 时会 409
    const settled = await ops.request<Reservation>(
      // 取消种子数据里那条待入住预订（reservation-riverside-reserved）
      'POST',
      // 路径指向该预订的 cancel 动作
      '/admin/reservations/reservation-riverside-reserved/cancel',
      // 请求体指定 hotelId 锁定作用域；带幂等键防止重试重复取消
      { body: { hotelId: RIVERSIDE }, idempotencyKey: nextIdempotencyKey('disabled-hotel-settle') },
    )
    // 断言结清成功 200；失败消息带响应体，便于定位是哪条规则拦住了
    assert.equal(settled.status, 200, `结清河畔分店预订失败：${JSON.stringify(settled.body)}`)

    // 停用河畔分店
    // 停用河畔分店（PATCH enabled: false）
    const disabled = await ops.request<Hotel>('PATCH', `/admin/hotels/${RIVERSIDE}`, {
      // 只提交启用状态
      body: { enabled: false },
    })
    // 断言停用成功 200；失败消息带响应体
    assert.equal(disabled.status, 200, JSON.stringify(disabled.body))
    // 断言回显 enabled 为 false，确认前置状态真的建立起来了
    assert.equal(disabled.body.enabled, false)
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

  // 用例 1：公开接口层面，停用门店必须视为不存在（列表与详情都 404，公开门店列表里也不出现）
  test('公开接口不再暴露停用门店：房型查询 404，门店列表不含它', async () => {
    // 游客查询停用门店的房型列表（显式 hotelId=河畔分店）
    const list = await anonymous.request<ErrorBody>('GET', '/public/room-types', {
      // 查询串：指定停用门店
      query: `hotelId=${RIVERSIDE}`,
    })
    // 断言 404：对外部访客不暴露停用门店的任何内容
    assert.equal(list.status, 404)
    // 断言错误码 NOT_FOUND（而不是 403，避免泄露「该门店存在但已停用」的信息）
    assert.equal(list.body.code, 'NOT_FOUND')

    // 游客查询停用门店的某个房型详情
    const detail = await anonymous.request<ErrorBody>('GET', '/public/room-types/riverside-queen', {
      // 查询串：指定停用门店
      query: `hotelId=${RIVERSIDE}`,
    })
    // 断言 404：详情接口口径与列表一致
    assert.equal(detail.status, 404)
    // 断言错误码 NOT_FOUND
    assert.equal(detail.body.code, 'NOT_FOUND')

    // 读取公开门店列表
    const hotels = await publicHotelIds()
    // 断言不包含河畔分店：登录页的门店选择只能展示启用门店
    assert.equal(hotels.includes(RIVERSIDE), false, '停用门店不能出现在登录页的门店选择里')
    // 断言仍包含 hotel-main：停用一家门店不能影响其它启用门店
    assert.ok(hotels.includes(MAIN), '启用门店不受影响')

    // 缺省门店仍取首家启用门店，门户原有调用不受影响
    // 不带 hotelId 查询房型列表：应回落到首家启用门店，不影响门户原有调用
    const fallback = await anonymous.request<PageBody<{ id: string }>>('GET', '/public/room-types')
    // 断言 200：缺省门店的兜底逻辑仍可用
    assert.equal(fallback.status, 200)
  })

  // 用例 2：ops 显式指定停用门店时——所有写接口 404，但读接口仍放行（对账需要）
  test('ops 指定停用门店：写接口 404，读接口仍可对账', async () => {
    // 写 1：在停用门店下创建预订
    const reservation = await ops.request<ErrorBody>('POST', '/admin/reservations', {
      // 请求体显式带 hotelId=河畔分店
      body: reservationBody(RIVERSIDE),
      // 幂等键
      idempotencyKey: nextIdempotencyKey('disabled-hotel'),
    })
    // 断言 404：停用门店不能接单
    assert.equal(reservation.status, 404)
    // 断言错误码 NOT_FOUND
    assert.equal(reservation.body.code, 'NOT_FOUND')

    // 写 2：在停用门店下创建房型
    const roomType = await ops.request<ErrorBody>('POST', '/admin/room-types', {
      // 请求体
      body: {
        // 房型名称（带时间戳）
        name: `停用门店房型-${stamp}`,
        // 床型
        bedType: '1 张 1.8 米大床',
        // 可住 2 人
        capacity: 2,
        // 每晚 500.00 元
        nightlyRateCents: 50_000,
        // 币种
        currency: 'CNY',
        // 启用
        enabled: true,
        // 归属停用门店
        hotelId: RIVERSIDE,
      },
    })
    // 断言 404：停用门店的房型不能被新增
    assert.equal(roomType.status, 404)
    // 断言错误码 NOT_FOUND
    assert.equal(roomType.body.code, 'NOT_FOUND')

    // 写 3：在停用门店下创建房间
    const room = await ops.request<ErrorBody>('POST', '/admin/rooms', {
      // 请求体
      body: {
        // 房号（带时间戳，前缀 R 表示 riverside）
        roomNumber: `R${stamp}`,
        // 归属房型
        roomTypeId: 'riverside-queen',
        // 楼层
        floor: '9',
        // 启用
        enabled: true,
        // 归属停用门店
        hotelId: RIVERSIDE,
      },
    })
    // 断言 404：停用门店的房间不能被新增
    assert.equal(room.status, 404)

    // 写 4：在停用门店下创建员工
    const staff = await ops.request<ErrorBody>('POST', '/admin/staff', {
      // 请求体
      body: {
        // 用户名（带时间戳）
        username: `blocked-${stamp}`,
        // 显示名
        displayName: '停用门店新员工',
        // 角色：前台
        role: 'front_desk',
        // 启用
        enabled: true,
        // 初始密码
        password: 'Blocked@2026',
        // 归属停用门店
        hotelId: RIVERSIDE,
      },
    })
    // 断言 404：停用门店不能再增加员工（避免把人员挂到一个已经不营业的门店上）
    assert.equal(staff.status, 404)

    // 读接口允许：运维需要查停用门店的历史数据做对账
    // 读 1：读取停用门店的房型列表
    const roomTypes = await ops.request<PageBody<{ id: string }>>('GET', '/admin/room-types', {
      // 查询串：停用门店 + 一页 100 条
      query: `hotelId=${RIVERSIDE}&pageSize=100`,
    })
    // 断言 200：读接口不受停用影响（运维/财务需要查历史配置）
    assert.equal(roomTypes.status, 200)
    // 断言至少有 2 个房型：说明确实读到了种子数据里的房型，而不是空结果
    assert.ok(roomTypes.body.items.length >= 2)

    // 读 2：读取停用门店的预订列表
    const reservations = await ops.request<PageBody<{ id: string }>>('GET', '/admin/reservations', {
      // 查询串：停用门店 + 一页 100 条
      query: `hotelId=${RIVERSIDE}&pageSize=100`,
    })
    // 断言 200：历史订单必须可查，用于对账与客服追溯
    assert.equal(reservations.status, 200)

    // 读 3：读取停用门店的营收报表
    const report = await ops.request('GET', '/admin/reports/revenue', {
      // 查询串：门店 + 时间范围（用本文件统一的 W_OFFSET 区间）
      query: `hotelId=${RIVERSIDE}&from=${day(W_OFFSET)}&to=${day(W_OFFSET + 1)}`,
    })
    // 断言 200：财务口径的报表同样不被门店停用阻断
    assert.equal(report.status, 200)
  })

  // 用例 3：停用门店上的预订动作——改期/入住被拒，结清（取消/退房）放行，详情仍可读
  test('停用门店的预订动作：改期/入住仍 404，结清动作不再被门店启用卡住，详情仍可读', async () => {
    // 先取一条河畔分店的预订作为操作对象
    const list = await ops.request<PageBody<{ id: string }>>('GET', '/admin/reservations', {
      // 查询串：停用门店 + 一页 100 条
      query: `hotelId=${RIVERSIDE}&pageSize=100`,
    })
    // 断言读取成功
    assert.equal(list.status, 200)
    // 取第一条作为目标
    const target = list.body.items[0]
    // 断言确实存在预订：否则后续所有断言都会因为 targetId 为空而失真
    assert.ok(target, '演示数据里河畔分店应有历史预订')
    // 记住目标预订 id
    const targetId = target.id

    // 尝试改期/修改预订（属于写操作）
    const patched = await ops.request<ErrorBody>('PATCH', `/admin/reservations/${targetId}`, {
      // 请求体：改住客数，并显式指定停用门店
      body: { guestCount: 1, hotelId: RIVERSIDE },
    })
    // 断言 404：停用门店的预订不能再被修改
    assert.equal(patched.status, 404)
    // 断言错误码 NOT_FOUND
    assert.equal(patched.body.code, 'NOT_FOUND')

    // 不能开始新入住：门店停用后 check-in 仍按写接口校验门店启用
    // 尝试办理入住（写操作）：门店停用后不能开始新的入住
    const checkInBlocked = await ops.request<ErrorBody>(
      // 方法：POST
      'POST',
      // 路径：该预订的 check-in 动作
      `/admin/reservations/${targetId}/check-in`,
      {
        // 请求体：指定房间与停用门店
        body: { roomId: 'room-riverside-501', hotelId: RIVERSIDE },
        // 幂等键
        idempotencyKey: nextIdempotencyKey('disabled-hotel-checkin'),
      },
    )
    // 断言 404：停用门店不能办理入住（避免停用后还产生新业务）
    assert.equal(checkInBlocked.status, 404, '停用门店不能办理入住')
    // 断言错误码 NOT_FOUND
    assert.equal(checkInBlocked.body.code, 'NOT_FOUND')

    // 结清动作（取消 / 退房）不校验门店启用：先在库里放回一条在途订单，再逐个结清
    // 取数据库连接：为了构造「在途订单」这一前置状态（种子里的订单已被取消）
    const { getDb } = await import('../src/db/index.ts')
    // 把目标预订改回 reserved 并清空分房，制造一条待入住订单
    getDb()
      // UPDATE 语句：状态改为 reserved，room_id 置空（未分房）
      .prepare(`UPDATE reservations SET status = 'reserved', room_id = NULL WHERE id = ?`)
      // 执行并绑定目标 id
      .run(targetId)
    // 在停用门店上取消这条在途订单
    const cancelled = await ops.request<Reservation>(
      // 方法：POST
      'POST',
      // 路径：cancel
      `/admin/reservations/${targetId}/cancel`,
      // 请求体指定门店 + 幂等键
      { body: { hotelId: RIVERSIDE }, idempotencyKey: nextIdempotencyKey('disabled-hotel-cancel') },
    )
    // 断言 200：结清动作不校验门店启用，否则订单会永久卡死（这正是要防的缺陷）
    assert.equal(cancelled.status, 200, `停用门店仍必须能取消在途订单：${JSON.stringify(cancelled.body)}`)
    // 断言状态为 cancelled
    assert.equal(cancelled.body.status, 'cancelled')

    // 再把该预订改成 checked_in（并分房），制造一条在住订单，用于验证退房
    getDb()
      // UPDATE 语句：状态改为 checked_in 并指定房间
      .prepare(`UPDATE reservations SET status = 'checked_in', room_id = ? WHERE id = ?`)
      // 执行并绑定房间 id 与预订 id
      .run('room-riverside-501', targetId)
    // 在停用门店上办理退房
    const checkedOut = await ops.request<Reservation>(
      // 方法：POST
      'POST',
      // 路径：check-out
      `/admin/reservations/${targetId}/check-out`,
      {
        // 请求体指定门店 + 幂等键
        body: { hotelId: RIVERSIDE },
        idempotencyKey: nextIdempotencyKey('disabled-hotel-checkout'),
      },
    )
    // 断言 200：停用门店仍必须能退房（与取消同理，保证订单能走完生命周期）
    assert.equal(checkedOut.status, 200, `停用门店仍必须能退房：${JSON.stringify(checkedOut.body)}`)
    // 断言状态为 checked_out
    assert.equal(checkedOut.body.status, 'checked_out')

    // 详情属于读接口，运维仍可用于对账
    // 读取该预订详情（读接口）
    const detail = await ops.request('GET', `/admin/reservations/${targetId}`, {
      // 查询串指定停用门店
      query: `hotelId=${RIVERSIDE}`,
    })
    // 断言 200：详情可读，运维据此核对结清结果
    assert.equal(detail.status, 200)
  })

  // 用例 4：普通角色（前台）所属门店被停用——写接口 404，但读本店数据仍可
  test('所属门店被停用的普通员工：写接口 404，读接口仍可看本店', async () => {
    // 前台尝试在本店（已停用）创建预订
    const blocked = await riversideFrontDesk.request<ErrorBody>('POST', '/admin/reservations', {
      // 请求体不显式带 hotelId，靠会话的所属门店推断
      body: reservationBody(),
      // 幂等键
      idempotencyKey: nextIdempotencyKey('disabled-hotel-staff'),
    })
    // 断言 404：本店已停用，普通角色不能再接单（门店作用域与启用状态共同决定）
    assert.equal(blocked.status, 404, '本店已停用，不能再接单')
    // 断言错误码 NOT_FOUND
    assert.equal(blocked.body.code, 'NOT_FOUND')

    // 前台读取本店预订列表（读接口）
    const readable = await riversideFrontDesk.request<PageBody<{ id: string }>>(
      // 方法：GET
      'GET',
      // 路径：管理端预订列表
      '/admin/reservations',
      // 不指定 hotelId，按会话所属门店自动过滤；一页取 100 条
      { query: 'pageSize=100' },
    )
    // 断言 200：读接口不受停用影响，前台仍能查看本店历史订单
    assert.equal(readable.status, 200, '读接口不受停用影响')
  })

  // 用例 5：停用门店仍必须可被编辑（PATCH /admin/hotels/:id 不做门店启用的写校验）
  test('停用门店仍可被编辑（改名称等），PATCH /admin/hotels/:id 不做写权限断言', async () => {
    // 修改停用门店的名称
    const renamed = await ops.request<Hotel>('PATCH', `/admin/hotels/${RIVERSIDE}`, {
      // 只提交新名称（不含 enabled，避免顺手改变启用状态）
      body: { name: `河畔分店-停用中-${stamp}` },
    })
    // 断言 200：门店主数据管理不能被「门店已停用」阻断，否则无法改名或重新启用
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body))
    // 断言名称已更新
    assert.equal(renamed.body.name, `河畔分店-停用中-${stamp}`)
    // 断言 enabled 仍为 false：改名不能顺带把门店启用（部分更新的语义）
    assert.equal(renamed.body.enabled, false, '改名不会顺手启用门店')
  })

  // 用例 6：重新启用后一切恢复——公开可见、可查房型、运维与前台都能正常接单
  test('重新启用门店后恢复接单：公开查询与写接口都正常', async () => {
    // PATCH 把门店重新启用
    const enabled = await ops.request<Hotel>('PATCH', `/admin/hotels/${RIVERSIDE}`, {
      // 只提交 enabled: true
      body: { enabled: true },
    })
    // 断言 200；失败消息带响应体
    assert.equal(enabled.status, 200, JSON.stringify(enabled.body))
    // 断言回显 enabled 为 true
    assert.equal(enabled.body.enabled, true)

    // 读取公开门店列表
    const hotels = await publicHotelIds()
    // 断言河畔分店重新出现：门户立即恢复可订
    assert.ok(hotels.includes(RIVERSIDE), '启用后重新出现在公开门店列表')

    // 游客查询该门店的房型列表
    const publicRoomTypes = await anonymous.request<PageBody<{ id: string }>>(
      // 方法：GET
      'GET',
      // 路径：公开房型列表
      '/public/room-types',
      // 查询串：指定河畔分店 + 一页 100 条
      { query: `hotelId=${RIVERSIDE}&pageSize=100` },
    )
    // 断言 200：公开查询恢复（不再 404）
    assert.equal(publicRoomTypes.status, 200)

    // 运维在该门店下单，验证写接口恢复
    const created = await ops.request<Reservation>('POST', '/admin/reservations', {
      // 请求体显式带 hotelId=河畔分店
      body: reservationBody(RIVERSIDE),
      // 幂等键
      idempotencyKey: nextIdempotencyKey('disabled-hotel-reenabled'),
    })
    // 断言 201；失败消息带响应体
    assert.equal(created.status, 201, JSON.stringify(created.body))
    // 断言状态为 reserved，说明订单真的创建成功
    assert.equal(created.body.status, 'reserved')

    // 前台用本店身份下单，验证普通角色的写权限也恢复
    const viaStaff = await riversideFrontDesk.request<Reservation>('POST', '/admin/reservations', {
      // 请求体不带 hotelId（按会话所属门店推断）
      body: reservationBody(),
      // 幂等键
      idempotencyKey: nextIdempotencyKey('disabled-hotel-staff-reenabled'),
    })
    // 断言 201：门店重新启用后本店员工可以继续接单
    assert.equal(viaStaff.status, 201, '门店重新启用后本店员工可以继续接单')
  })
})
