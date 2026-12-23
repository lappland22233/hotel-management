/*
 * 角色权限矩阵测试（RBAC）。
 *
 * 测试目标：
 *   通过真实 HTTP 服务，逐个角色验证「能做什么 / 不能做什么」，确保后端权限
 *   中间件与 docs/roles-and-permissions.md 描述一致，且未被越权绕过。
 *
 * 覆盖场景（5 个业务角色 + 匿名）：
 *   1. housekeeping（保洁）：可看房态/房间/房型、可确认清洁；不可访问预订、员工、审计，
 *      也不可新建房间（写操作越权 → 403 FORBIDDEN）。
 *   2. room_attendant（客房服务员）：权限与保洁同级，可确认清洁，不可看预订。
 *   3. front_desk（前台）：可访问预订；不可访问员工，不可维护房型。
 *   4. manager（经理）：员工列表只能看到业务角色（看不到 ops_admin），
 *      且不能创建 ops_admin（否则经理可自提权，属严重越权）。
 *   5. ops_admin（运维）：可看全量员工（含 ops_admin）、可创建运维账号、可查审计，
 *      且返回体不得泄露任何密码字段。
 *   6. 匿名：所有管理接口一律 401 UNAUTHENTICATED（先认证再鉴权）。
 */
// 严格断言：equal 会比较类型，避免 403 与 '403' 这类问题蒙混
import assert from 'node:assert/strict'
// 测试钩子与用例定义
import { after, before, describe, test } from 'node:test'

// 测试基础设施：客户端、登录、环境准备、服务启动
import { createClient, login, prepareEnv, removeEnvDir, startServer } from './support.ts'
// 仅作为类型引入 Client，避免运行期额外依赖
import type { Client } from './support.ts'

// 分页响应体结构：管理端列表接口统一返回 items/total/page/pageSize
interface PageBody<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

// 员工列表项：只声明断言会用到的字段
interface StaffItem {
  id: string
  username: string
  displayName: string
  role: string
  enabled: boolean
}

// 统一错误响应体：code 是稳定契约（前端据此做提示与埋点），message 面向人
interface ErrorBody {
  code: string
  message: string
}

// 房态看板单条记录：只包含最小数据集（房间 ID、房号、房型 ID、楼层、状态）
interface RoomStatusItem {
  roomId: string
  roomNumber: string
  roomTypeId: string
  floor: string
  status: string
}

// 房态看板分页响应：items/total/page/pageSize
interface RoomStatusPage {
  items: RoomStatusItem[]
  total: number
  page: number
  pageSize: number
}

/** 经理可查看与维护的业务角色，与 docs/roles-and-permissions.md 一致。 */
// 该白名单用于断言"经理视野内不应出现白名单外的角色"（尤其是 ops_admin）
const BUSINESS_ROLES = ['housekeeping', 'room_attendant', 'front_desk', 'manager']

/**
 * 角色权限矩阵。
 * 保洁与客房服务员只有 room:* / roomType:view 权限；前台增加预订；
 * 经理增加员工与审计但不含 ops_admin；运维管理员为兜底的全权限角色。
 */
describe('角色权限矩阵', () => {
  // 临时数据目录，收尾时整体删除
  let dir = ''
  // 服务关闭函数，after 中必须 await，否则端口/句柄泄漏会让进程挂住
  let close: () => Promise<void>
  // 服务基地址（已含 /api/v1 前缀）
  let baseUrl = ''
  // 业务"今天"（门店时区）：房态查询必须带日期参数
  let today = ''
  // 五种角色的已登录客户端，before 阶段一次性创建，供各用例复用
  let housekeeping: Client
  let attendant: Client
  let frontDesk: Client
  let manager: Client
  let ops: Client

  // 用凭据登录并返回已带会话的客户端；
  // 断言 200 是为了让"播种失败/密码不匹配"这类环境问题在准备阶段就暴露，
  // 而不是在后续用例里表现为莫名其妙的 401/403
  async function signIn(username: string, password: string): Promise<Client> {
    const client = createClient(baseUrl)
    const response = await login(client, username, password)
    assert.equal(response.status, 200, `${username} 登录失败`)
    return client
  }

  // 全量准备：隔离库 → 迁移 → 播种演示数据 → 起服务 → 五个角色登录
  before(async () => {
    // 注入临时库路径与 SEED_* 凭据（必须在动态 import 应用模块之前）
    dir = prepareEnv()
    // 并行加载应用工厂、迁移执行器、种子数据与日期工具，减少启动耗时
    const [{ createApp }, { runMigrations }, { seedDemoData }, dates] = await Promise.all([
      import('../src/app.ts'),
      import('../src/db/migrate.ts'),
      import('../src/db/seed.ts'),
      import('../src/lib/date.ts'),
    ])
    // 建表并升级到最新版本（权限相关表结构依赖最新迁移）
    runMigrations()
    // 播种演示数据：房型、房间（含 room-202/room-203 等固定 id，用例直接引用）
    seedDemoData()
    // 启动真实 HTTP 服务，覆盖认证/CSRF/鉴权中间件
    const server = await startServer(createApp())
    close = server.close
    baseUrl = server.baseUrl
    // 用门店时区的"今天"作为房态查询日期，避免 UTC 跨日导致 400
    today = dates.todayInHotelTimeZone()

    // 依次登录五种角色：任何一个失败都会在 before 阶段直接报错
    housekeeping = await signIn('housekeeping', 'HouseKeeping@2026')
    attendant = await signIn('attendant', 'Attendant@2026')
    frontDesk = await signIn('frontdesk', 'FrontDesk@2026')
    manager = await signIn('manager', 'Manager@2026')
    ops = await signIn('ops', 'OpsAdmin@2026')
  })

  // 收尾：关服务 → 关数据库单例 → 删临时目录（顺序不能反，否则 Windows 上文件被占用）
  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  // 用例 1：保洁的"能做"与"不能做"边界
  test('保洁可查看房态、房间、房型并确认清洁，但无权访问预订、员工与审计', async () => {
    // 房态看板：保洁日常入口，必须带 date 查询参数，期望 200
    const board = await housekeeping.request('GET', '/admin/room-status', {
      query: `date=${today}`,
    })
    assert.equal(board.status, 200)

    // 房间列表：保洁需要知道房间号与楼层，读取权限开放
    const rooms = await housekeeping.request('GET', '/admin/rooms')
    assert.equal(rooms.status, 200)

    // 房型列表：用于在房态页展示房型名称，故允许只读
    const roomTypes = await housekeeping.request('GET', '/admin/room-types')
    assert.equal(roomTypes.status, 200)

    // 确认清洁：保洁的核心写操作，room-202 来自种子数据
    // 期望 200 而不是 403，证明 room:update（清洁状态）权限已正确授予
    const markClean = await housekeeping.request('POST', '/admin/rooms/room-202/mark-clean')
    assert.equal(markClean.status, 200)

    // 预订列表：涉及客人隐私（姓名/电话），保洁无权查看 → 403
    const reservations = await housekeeping.request<ErrorBody>('GET', '/admin/reservations')
    assert.equal(reservations.status, 403)
    // 同时校验错误码契约，前端依赖 FORBIDDEN 区分"未登录"与"无权限"
    assert.equal(reservations.body.code, 'FORBIDDEN')

    // 员工列表：无权限 → 403（不可窥探同事账号信息）
    const staff = await housekeeping.request<ErrorBody>('GET', '/admin/staff')
    assert.equal(staff.status, 403)
    assert.equal(staff.body.code, 'FORBIDDEN')

    // 审计日志：仅经理/运维可见，保洁 403
    const auditLogs = await housekeeping.request<ErrorBody>('GET', '/admin/audit-logs')
    assert.equal(auditLogs.status, 403)
    assert.equal(auditLogs.body.code, 'FORBIDDEN')

    // 新建房间：属于房型/房间维护，超出保洁权限 → 403
    // 注意这里用 POST + body，验证的是"写操作也被拦住"，
    // 而不只是读接口鉴权生效
    const createRoom = await housekeeping.request<ErrorBody>('POST', '/admin/rooms', {
      body: { roomNumber: '901', roomTypeId: 'deluxe-king', floor: '9', enabled: true },
    })
    assert.equal(createRoom.status, 403)
    assert.equal(createRoom.body.code, 'FORBIDDEN')
  })

  // 用例 2：客房服务员与保洁同权（避免两个清洁岗位出现权限漂移）
  test('客房服务员与保洁同样只有房态与房间权限', async () => {
    // 房态看板可读
    const board = await attendant.request('GET', '/admin/room-status', { query: `date=${today}` })
    assert.equal(board.status, 200)

    // 房间列表可读
    const rooms = await attendant.request('GET', '/admin/rooms')
    assert.equal(rooms.status, 200)

    // 房型列表可读（房态页需要显示房型名）
    const roomTypes = await attendant.request('GET', '/admin/room-types')
    assert.equal(roomTypes.status, 200)

    // 确认清洁同样允许，room-203 为种子数据中的另一间房
    // 与用例 1 使用不同房间，避免"上一步已清过"导致状态机拒绝
    const markClean = await attendant.request('POST', '/admin/rooms/room-203/mark-clean')
    assert.equal(markClean.status, 200)

    // 预订列表仍应 403：客房服务员与保洁在隐私数据上同权
    const reservations = await attendant.request<ErrorBody>('GET', '/admin/reservations')
    assert.equal(reservations.status, 403)
    assert.equal(reservations.body.code, 'FORBIDDEN')
  })

  // 用例 2.5：房态看板的筛选参数按角色收窄，越权筛选必须 403 而不是静默忽略
  test('房态看板按角色限制筛选参数，越权筛选返回 403 FORBIDDEN', async () => {
    // 保洁：允许 date / floor / 分页
    const hkAllowed = await housekeeping.request<RoomStatusPage>('GET', '/admin/room-status', {
      query: `date=${today}&floor=2&page=1&pageSize=50`,
    })
    assert.equal(hkAllowed.status, 200)
    // 楼层筛选确实生效
    for (const item of hkAllowed.body.items) {
      assert.equal(item.floor, '2')
    }
    // 响应只含最小数据集字段，不含客人、价格或员工字段
    for (const item of hkAllowed.body.items) {
      assert.deepEqual(Object.keys(item).sort(), [
        'floor',
        'roomId',
        'roomNumber',
        'roomTypeId',
        'status',
      ])
    }

    // 保洁：禁止按状态筛选 → 403 与可读中文文案
    const hkStatus = await housekeeping.request<ErrorBody>('GET', '/admin/room-status', {
      query: `date=${today}&status=occupied`,
    })
    assert.equal(hkStatus.status, 403)
    assert.equal(hkStatus.body.code, 'FORBIDDEN')
    assert.equal(
      hkStatus.body.message,
      '当前角色（保洁）无权按状态筛选房态，仅支持按楼层筛选',
    )

    // 保洁：禁止按房型筛选 → 403
    const hkRoomType = await housekeeping.request<ErrorBody>('GET', '/admin/room-status', {
      query: `date=${today}&roomTypeId=deluxe-king`,
    })
    assert.equal(hkRoomType.status, 403)
    assert.equal(hkRoomType.body.code, 'FORBIDDEN')
    assert.equal(
      hkRoomType.body.message,
      '当前角色（保洁）无权按房型筛选房态，仅支持按楼层筛选',
    )

    // 同时传多个越权参数：按固定顺序先报 roomTypeId，提示稳定可断言
    const hkBoth = await housekeeping.request<ErrorBody>('GET', '/admin/room-status', {
      query: `date=${today}&floor=2&roomTypeId=deluxe-king&status=occupied`,
    })
    assert.equal(hkBoth.status, 403)
    assert.equal(
      hkBoth.body.message,
      '当前角色（保洁）无权按房型筛选房态，仅支持按楼层筛选',
    )

    // 客房服务员：允许 date / floor / status / 分页（种子数据 3 层 301 待清洁）
    const attendantAllowed = await attendant.request<RoomStatusPage>('GET', '/admin/room-status', {
      query: `date=${today}&floor=3&status=needs_cleaning&pageSize=50`,
    })
    assert.equal(attendantAllowed.status, 200)
    assert.ok(attendantAllowed.body.items.length > 0)
    for (const item of attendantAllowed.body.items) {
      assert.equal(item.floor, '3')
      assert.equal(item.status, 'needs_cleaning')
    }

    // 客房服务员：禁止按房型筛选 → 403
    const attendantRoomType = await attendant.request<ErrorBody>('GET', '/admin/room-status', {
      query: `date=${today}&roomTypeId=deluxe-king`,
    })
    assert.equal(attendantRoomType.status, 403)
    assert.equal(attendantRoomType.body.code, 'FORBIDDEN')
    assert.equal(
      attendantRoomType.body.message,
      '当前角色（客房服务员）无权按房型筛选房态，仅支持按楼层、状态筛选',
    )

    // 前台、经理、运维：允许全部筛选组合（种子数据 room-201：deluxe-king / 2 层 / 今天入住中）
    const fullFilterQuery = `date=${today}&roomTypeId=deluxe-king&floor=2&status=occupied&pageSize=50`
    for (const client of [frontDesk, manager, ops]) {
      const allowed = await client.request<RoomStatusPage>('GET', '/admin/room-status', {
        query: fullFilterQuery,
      })
      assert.equal(allowed.status, 200)
      assert.ok(allowed.body.items.length > 0)
      for (const item of allowed.body.items) {
        assert.equal(item.roomTypeId, 'deluxe-king')
        assert.equal(item.floor, '2')
        assert.equal(item.status, 'occupied')
      }
    }
  })

  // 用例 3：前台的权限边界（有预订、无员工、无房型维护）
  test('前台可访问预订，但无权访问员工与房型维护', async () => {
    // 前台核心职责：处理预订，故预订列表 200
    const reservations = await frontDesk.request('GET', '/admin/reservations')
    assert.equal(reservations.status, 200)

    // 员工列表 403：前台不能查看/管理同事账号
    const staff = await frontDesk.request<ErrorBody>('GET', '/admin/staff')
    assert.equal(staff.status, 403)
    assert.equal(staff.body.code, 'FORBIDDEN')

    // 新建房型 403：房型与价格体系由经理维护，前台只能使用
    // 名称带 Date.now() 避免与既有房型重名而先触发 409（那样就测不出 403 了）
    const createRoomType = await frontDesk.request<ErrorBody>('POST', '/admin/room-types', {
      body: {
        name: `前台越权房型-${Date.now()}`,
        bedType: '1 张大床',
        capacity: 2,
        nightlyRateCents: 10_000,
        currency: 'CNY',
        enabled: true,
      },
    })
    assert.equal(createRoomType.status, 403)
    assert.equal(createRoomType.body.code, 'FORBIDDEN')
  })

  // 用例 4：经理的权限天花板——不可见也不可创建 ops_admin
  test('经理只能看到业务角色，且不能创建运维管理员', async () => {
    // 拉取员工列表（pageSize=100 尽量一次取全，便于断言"不存在 ops_admin"）
    const list = await manager.request<PageBody<StaffItem>>('GET', '/admin/staff', {
      query: 'pageSize=100',
    })
    assert.equal(list.status, 200)
    // total > 0 确保确实取到了数据，否则下面的循环会空转、断言形同虚设
    assert.ok(list.body.total > 0)
    // 逐个员工校验角色都在业务角色白名单内
    for (const item of list.body.items) {
      assert.ok(
        BUSINESS_ROLES.includes(item.role),
        `经理不应看到角色 ${item.role}`,
      )
      // 额外显式断言：即使白名单被误改，也不能出现 ops_admin
      assert.notEqual(item.role, 'ops_admin')
    }
    // 更进一步：运维账号 ops 本身不应出现在经理可见的列表里
    // 这验证的是查询层的行级过滤，而不只是前端不展示
    assert.equal(
      list.body.items.some((item) => item.username === 'ops'),
      false,
    )

    // 越权尝试：经理直接构造 role=ops_admin 请求创建员工
    // 期望 403（而非 400），说明是权限层拦下而不是参数校验偶然拦下；
    // 若返回 201，则经理可自建超级管理员，属严重提权漏洞
    const forbidden = await manager.request<ErrorBody>('POST', '/admin/staff', {
      body: {
        username: `manager-made-ops-${Date.now()}`,
        displayName: '越权运维',
        role: 'ops_admin',
        enabled: true,
        password: 'Probe@2026',
      },
    })
    assert.equal(forbidden.status, 403)
    assert.equal(forbidden.body.code, 'FORBIDDEN')
  })

  // 用例 5：运维管理员的全量权限
  test('运维管理员可查看含 ops_admin 的员工列表、创建运维账号并查询审计', async () => {
    // 运维可见含 ops_admin 的完整员工列表
    const list = await ops.request<PageBody<StaffItem>>('GET', '/admin/staff', {
      query: 'pageSize=100',
    })
    assert.equal(list.status, 200)
    // 与经理用例形成对照：同一接口，运维能看到 ops_admin 角色
    assert.ok(list.body.items.some((item) => item.role === 'ops_admin'))
    // 也能看到播种的运维账号 ops
    assert.ok(list.body.items.some((item) => item.username === 'ops'))

    // 运维可创建运维账号：这是经理被禁止的操作，验证权限确实按角色分流
    const created = await ops.request<StaffItem & Record<string, unknown>>('POST', '/admin/staff', {
      body: {
        username: `ops-probe-${Date.now()}`,
        displayName: '运维备岗',
        role: 'ops_admin',
        enabled: true,
        password: 'Probe@2026',
      },
    })
    // 201 Created：员工资源已创建
    assert.equal(created.status, 201)
    // 落库角色正确（防止后端把 ops_admin 悄悄降级成 manager）
    assert.equal(created.body.role, 'ops_admin')
    // enabled 为真，账号可直接登录
    assert.equal(created.body.enabled, true)
    // 安全断言：响应体不得回显任何形式的密码/哈希字段，
    // 三种命名都检查，防止序列化层漏掉某个别名
    assert.equal('password' in created.body, false)
    assert.equal('passwordHash' in created.body, false)
    assert.equal('password_hash' in created.body, false)

    // 审计日志：运维可查（含刚才创建员工的操作），total > 0 说明确有记录落库
    const auditLogs = await ops.request<PageBody<unknown>>('GET', '/admin/audit-logs')
    assert.equal(auditLogs.status, 200)
    assert.ok(auditLogs.body.total > 0)
  })

  // 用例 6：匿名访问必须先被认证拦截（401），而不是直接 403
  test('未登录访问任一管理接口返回 401 UNAUTHENTICATED', async () => {
    // 全新客户端，不带任何 Cookie，模拟未登录
    const anonymous = createClient(baseUrl)
    // 覆盖全部管理端读接口，确保没有一个漏掉认证中间件
    const requests: Array<{ path: string; query?: string }> = [
      { path: '/admin/rooms' },
      { path: '/admin/room-types' },
      { path: '/admin/room-status', query: `date=${today}` },
      { path: '/admin/reservations' },
      { path: '/admin/staff' },
      { path: '/admin/audit-logs' },
    ]
    // 逐条断言：状态码必须是 401 且错误码为 UNAUTHENTICATED
    // （403 代表已认证但无权限，若这里出现 403，说明认证中间件被绕过）
    for (const request of requests) {
      const response = await anonymous.request<ErrorBody>('GET', request.path, {
        query: request.query,
      })
      assert.equal(response.status, 401, `${request.path} 应要求登录`)
      assert.equal(response.body.code, 'UNAUTHENTICATED')
    }
  })
})
