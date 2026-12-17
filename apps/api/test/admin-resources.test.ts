/*
 * 测试文件：apps/api/test/admin-resources.test.ts
 * 测试目标：覆盖管理后台各类资源的维护行为——房型、房间、房态看板、员工与审计日志。
 * 覆盖重点：
 *   1) 唯一性冲突：房型重名、房间重号 -> 409 DUPLICATE_RESOURCE（依赖数据库层面的门店范围唯一约束）；
 *   2) 字段级更新：PATCH 只改请求中给出的字段，其余字段原样保留；
 *   3) 状态保护：有在住预订的房型不能停用、有未完成预订的房间不能停用、唯一启用中的经理不能停用（409 INVALID_STATE），
 *      且拒绝后原状态不变；
 *   4) 幂等操作：对已清洁房间再次确认清洁仍返回 200（重复点击不报错）；
 *   5) 房态看板：必填 date 校验、拒绝未知参数、支持 status/floor 过滤且分页 total 与 items 一致；
 *   6) 会话联动：停用员工后其已建立的会话立即 401（不能靠旧 Cookie 继续操作）；改自己密码后当前会话仍可用；
 *   7) 审计：写操作产生审计记录（动作、操作人、状态码、明细），且明细必须去敏（不含 password / passwordHash）；
 *      保洁角色无权读取审计日志（403 FORBIDDEN）。
 * 约定：本文件仅补充中文注释，未改动任何测试代码、断言值与用例名称。
 */
// 引入 Node 内置断言（strict 变体）
import assert from 'node:assert/strict'
// 引入 node:test 的钩子与用例声明
import { after, before, describe, test } from 'node:test'

// 引入测试支撑工具：客户端工厂、登录、隔离环境准备/清理、真实服务启动
import { createClient, login, prepareEnv, removeEnvDir, startServer } from './support.ts'
// 以 type-only 方式引入 Client 类型用于变量标注
import type { Client } from './support.ts'

// 分页响应体形状（泛型 T 为条目类型）
interface PageBody<T> {
  // items：本页数据
  items: T[]
  // total：满足条件的总条数（本文件用它校验过滤后 total 与 items 一致）
  total: number
  // page：当前页码
  page: number
  // pageSize：每页条数
  pageSize: number
}

// 统一错误响应体形状
interface ErrorBody {
  // code：错误码（DUPLICATE_RESOURCE / INVALID_STATE / VALIDATION_ERROR / FORBIDDEN）
  code: string
  // message：提示文案
  message: string
}

// 管理端房型响应体完整形状（PATCH 用例会逐字段比对「未改动」）
interface AdminRoomType {
  // id：房型主键
  id: string
  // name：房型名称（门店范围内唯一）
  name: string
  // description：描述
  description: string
  // bedType：床型
  bedType: string
  // capacity：可住人数
  capacity: number
  // amenities：设施标签数组
  amenities: string[]
  // imageUrls：图片地址数组
  imageUrls: string[]
  // nightlyRateCents：每晚价格（以分为单位，避免浮点误差）
  nightlyRateCents: number
  // currency：币种
  currency: string
  // enabled：是否售卖中
  enabled: boolean
}

// 房间响应体形状
interface Room {
  // id：房间主键
  id: string
  // roomNumber：房号（门店范围内唯一）
  roomNumber: string
  // roomTypeId：所属房型
  roomTypeId: string
  // floor：楼层（看板按楼层过滤）
  floor: string
  // enabled：是否启用
  enabled: boolean
  // maintenance：是否维修中
  maintenance: boolean
  // cleaningStatus：清洁状态（clean / needs_cleaning）
  cleaningStatus: 'clean' | 'needs_cleaning'
}

// 房态看板单条记录形状
interface RoomStatusItem {
  // roomId：房间 id
  roomId: string
  // roomNumber：房号（展示用）
  roomNumber: string
  // roomTypeId：所属房型
  roomTypeId: string
  // floor：楼层
  floor: string
  // status：该日期下的房态（available / occupied 等）
  status: string
}

// 员工列表项形状
interface StaffItem {
  // id：员工主键
  id: string
  // username：登录名
  username: string
  // displayName：显示名
  displayName: string
  // role：角色（manager / front_desk / housekeeping 等）
  role: string
  // enabled：是否启用（停用后会话立即失效）
  enabled: boolean
}

// 审计日志条目形状
interface AuditLogItem {
  // id：审计主键
  id: string
  // actorUsername：操作人登录名
  actorUsername: string
  // action：动作（实际记录为请求路径，如 /admin/room-types）
  action: string
  // resourceType：资源类型（room-types / staff / rooms 等）
  resourceType: string
  // resourceId：目标资源 id，列表类操作可能为 null
  resourceId: string | null
  // method：HTTP 方法
  method: string
  // statusCode：响应状态码（201/200 等）
  statusCode: number
  // detail：请求/响应明细（必须去敏，不能含密码相关字段）
  detail: Record<string, unknown> | null
  // createdAt：记录时间
  createdAt: string
}

// 文件级说明（原文保留）：覆盖范围概述
/**
 * 管理后台资源维护：房型、房间、房态看板、员工与审计日志。
 * 覆盖唯一性冲突、字段级更新、状态保护、会话联动与审计去敏。
 */
// 主测试组：房型/房间/房态看板/员工/审计五类资源的维护行为
describe('管理后台资源维护', () => {
  // dir：本次测试的隔离临时目录
  let dir = ''
  // close：HTTP 服务关闭函数
  let close: () => Promise<void>
  // baseUrl：随机端口服务根地址
  let baseUrl = ''
  // today：酒店时区下的今天（房态看板必填 date 参数）
  let today = ''
  // manager：经理客户端（后台维护的主力角色）
  let manager: Client
  // housekeeping：保洁客户端（用于验证无审计日志权限）
  let housekeeping: Client

  // 运行时间戳后缀：拼进房型名与用户名，避免多次运行冲突
  const stamp = `${Date.now()}`
  // managerId：当前启用中的经理 id（用于验证「不能停用最后一个经理」与改密）
  let managerId = ''
  // createdRoomTypeId：用例 1 创建的房型 id，后续 PATCH 用例复用
  let createdRoomTypeId = ''
  // createdRoomTypeName：该房型名称，审计用例据此核对 detail.name
  let createdRoomTypeName = ''
  // createdRoomType：创建返回的完整房型快照，PATCH 用例据此逐字段比对「未改动」
  let createdRoomType: AdminRoomType | undefined
  // probeStaffId：临时前台员工 id，多个用例复用（停用、改密、审计）
  let probeStaffId = ''
  // probeStaffUsername：临时前台用户名（带时间戳唯一）
  let probeStaffUsername = ''
  // 临时前台的初始密码（常量，便于多次登录）
  const probeStaffPassword = 'Probe@2026'
  // 审计用例专用的显示名，用于在审计列表中唯一定位这次修改
  const auditDisplayName = '临时前台（审计）'

  // 辅助函数 listAll：用经理身份查询列表接口并断言成功（默认一页 100 条）
  async function listAll<T>(path: string, query = 'pageSize=100'): Promise<PageBody<T>> {
    // 发起 GET 请求，query 默认取一页 100 条
    const response = await manager.request<PageBody<T>>('GET', path, { query })
    // 断言查询成功，失败消息带上路径便于定位
    assert.equal(response.status, 200, `${path} 查询失败`)
    // 返回分页体
    return response.body
  }

  // 辅助函数说明（原文保留）：审计在响应结束后异步落库，所以需要短暂重试
  /** 审计在响应结束后异步落库，这里短暂重试以免偶发竞态。 */
  // 辅助函数 findAuditLog：按资源类型拉取审计日志，找到第一条满足 match 的记录
  async function findAuditLog(
    resourceType: string,
    match: (item: AuditLogItem) => boolean,
  ): Promise<AuditLogItem | undefined> {
    // 最多重试 40 次（每次间隔 25ms，约 1 秒），避免与异步落库竞态
    for (let attempt = 0; attempt < 40; attempt += 1) {
      // 拉取指定资源类型的审计日志（一页 100 条足够覆盖本文件的操作量）
      const page = await listAll<AuditLogItem>('/admin/audit-logs', `resourceType=${resourceType}`)
      // 用调用方提供的谓词精确匹配（方法、资源 id、明细字段等）
      const found = page.items.find(match)
      // 找到了就直接返回，避免无谓等待
      if (found) {
        // 返回命中项
        return found
      }
      // 等待 25ms 后重试（给异步审计落库留时间）
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    // 重试耗尽仍未找到：返回 undefined，由调用方断言报错
    return undefined
  }

  // before：一次性环境准备 + 经理/保洁登录 + 找出当前启用中的经理
  before(async () => {
    // 创建隔离临时目录并注入数据库等环境变量
    dir = prepareEnv()
    // 并行动态导入应用、迁移器、种子脚本与日期工具
    const [{ createApp }, { runMigrations }, { seedDemoData }, dates] = await Promise.all([
      // createApp：装配中间件与路由
      import('../src/app.ts'),
      // runMigrations：建表（含门店范围唯一约束与审计表）
      import('../src/db/migrate.ts'),
      // seedDemoData：写入演示酒店、房型、房间、员工与演示预订
      import('../src/db/seed.ts'),
      // 日期工具：取酒店时区的今天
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
    // 计算酒店时区的今天，供房态看板查询使用
    today = dates.todayInHotelTimeZone()

    // 经理客户端
    manager = createClient(baseUrl)
    // 登录经理并断言成功
    assert.equal((await login(manager, 'manager', 'Manager@2026')).status, 200)
    // 保洁客户端（用于验证审计日志的权限边界）
    housekeeping = createClient(baseUrl)
    // 登录保洁并断言成功（403 的前提是「已认证但无权限」）
    assert.equal((await login(housekeeping, 'housekeeping', 'HouseKeeping@2026')).status, 200)

    // 读取员工列表，找出当前启用中的经理
    const staffList = await listAll<StaffItem>('/admin/staff')
    // 过滤出「角色为 manager 且已启用」的员工
    const managers = staffList.items.filter((item) => item.role === 'manager' && item.enabled)
    // 断言恰好只有 1 个启用中的经理：这样「停用唯一经理」的用例才有确定结论
    assert.equal(managers.length, 1, '演示数据应只有一个启用中的经理')
    // 记录该经理 id（非空断言，因为上一行已保证长度为 1）
    managerId = managers[0]!.id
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

  // 用例 1：创建房型成功 201 并原样回显所有字段；同参数再创建应 409 DUPLICATE_RESOURCE
  test('创建房型返回 201，重名返回 409 DUPLICATE_RESOURCE', async () => {
    // 生成唯一房型名并保存，供后续用例与审计断言使用
    createdRoomTypeName = `测试房型-${stamp}`
    // 待提交的房型输入（同一份对象复用两次，确保「重名」判定只差在唯一约束上）
    const input = {
      // 名称
      name: createdRoomTypeName,
      // 床型
      bedType: '1 张 1.8 米大床',
      // 可住 2 人
      capacity: 2,
      // 每晚 520.00 元（分）
      nightlyRateCents: 52_000,
      // 币种
      currency: 'CNY',
      // 售卖中
      enabled: true,
      // 描述
      description: '自动化测试创建',
      // 设施：两项，用于验证数组字段原样回显
      amenities: ['免费无线网络', '独立卫浴'],
      // 图片：空数组，用于验证空数组不会被丢弃或变成 null
      imageUrls: [],
    }

    // POST /admin/room-types 创建房型
    const created = await manager.request<AdminRoomType>('POST', '/admin/room-types', {
      // 请求体
      body: input,
    })
    // 断言 201 Created
    assert.equal(created.status, 201)
    // 断言名称原样回显
    assert.equal(created.body.name, input.name)
    // 断言描述原样回显
    assert.equal(created.body.description, input.description)
    // 断言床型原样回显
    assert.equal(created.body.bedType, input.bedType)
    // 断言人数为 2
    assert.equal(created.body.capacity, 2)
    // 断言价格未被换算或取整（以分为单位，必须逐分精确）
    assert.equal(created.body.nightlyRateCents, 52_000)
    // 断言币种为 CNY
    assert.equal(created.body.currency, 'CNY')
    // 断言创建后即启用
    assert.equal(created.body.enabled, true)
    // 断言设施数组逐项一致（顺序也一致，前端按顺序渲染）
    assert.deepEqual(created.body.amenities, input.amenities)
    // 断言空数组仍是空数组
    assert.deepEqual(created.body.imageUrls, [])

    // 保存新 id 供后续 PATCH 用例使用
    createdRoomTypeId = created.body.id
    // 保存完整快照，供 PATCH 用例逐字段比对
    createdRoomType = created.body

    // 用完全相同的请求体再次创建，触发名称唯一约束
    const duplicate = await manager.request<ErrorBody>('POST', '/admin/room-types', {
      // 同一份 input（名称相同）
      body: input,
    })
    // 断言 409 Conflict：唯一性冲突属于状态冲突，而不是 400 参数错误
    assert.equal(duplicate.status, 409)
    // 断言错误码 DUPLICATE_RESOURCE，前端据此提示「名称已存在」
    assert.equal(duplicate.body.code, 'DUPLICATE_RESOURCE')
  })

  // 用例 2：PATCH 是部分更新——只改金额，其余字段必须与创建时的快照一致
  test('房型 PATCH 只改金额，其余字段保持不变', async () => {
    // 断言前置依赖成立（上一用例创建了房型），否则本用例无意义
    assert.ok(createdRoomType !== undefined, '依赖房型创建用例')
    // 同上：id 非空
    assert.ok(createdRoomTypeId !== '')

    // 只提交 nightlyRateCents 一个字段
    const patched = await manager.request<AdminRoomType>(
      // 方法：PATCH
      'PATCH',
      // 路径：带房型 id
      `/admin/room-types/${createdRoomTypeId}`,
      // 请求体只含价格
      { body: { nightlyRateCents: 61_500 } },
    )
    // 断言 200
    assert.equal(patched.status, 200)
    // 断言价格已更新为 615.00 元
    assert.equal(patched.body.nightlyRateCents, 61_500)
    // 断言 id 不变
    assert.equal(patched.body.id, createdRoomType.id)
    // 断言名称未被改写（部分更新的核心断言）
    assert.equal(patched.body.name, createdRoomType.name)
    // 断言描述未被清空
    assert.equal(patched.body.description, createdRoomType.description)
    // 断言床型未被重置
    assert.equal(patched.body.bedType, createdRoomType.bedType)
    // 断言人数未被重置
    assert.equal(patched.body.capacity, createdRoomType.capacity)
    // 断言币种未被改动（若被重置成默认值，报表折算会出错）
    assert.equal(patched.body.currency, createdRoomType.currency)
    // 断言启用状态未被改动
    assert.equal(patched.body.enabled, createdRoomType.enabled)
    // 断言设施数组未被清空
    assert.deepEqual(patched.body.amenities, createdRoomType.amenities)
    // 断言图片数组未被清空
    assert.deepEqual(patched.body.imageUrls, createdRoomType.imageUrls)
  })

  // 用例 3：有在住预订的房型不能停用（否则在住客人所属房型消失，运营数据不一致）
  test('停用有在住预订的房型返回 409 INVALID_STATE', async () => {
    // 尝试停用种子数据里的 deluxe-king（该房型下有在住预订）
    const disabled = await manager.request<ErrorBody>('PATCH', '/admin/room-types/deluxe-king', {
      // 只提交 enabled: false
      body: { enabled: false },
    })
    // 断言 409 Conflict
    assert.equal(disabled.status, 409)
    // 断言错误码 INVALID_STATE（状态不变量：有在住就不能停售）
    assert.equal(disabled.body.code, 'INVALID_STATE')

    // 停用失败，房型仍为启用状态
    // 回读房型列表，确认被拒的停用没有落库
    const page = await listAll<AdminRoomType>('/admin/room-types')
    // 断言该房型仍为启用
    assert.equal(page.items.find((item) => item.id === 'deluxe-king')?.enabled, true)
  })

  // 用例 4：房间重号 409 DUPLICATE_RESOURCE；有未完成预订的房间不能停用 409 INVALID_STATE
  test('房间重复房号返回 409，停用有未完成预订的房间返回 409', async () => {
    // 用已存在的房号 201 创建房间，触发房号唯一约束
    const duplicate = await manager.request<ErrorBody>('POST', '/admin/rooms', {
      // 请求体：重复房号 + 归属房型 + 楼层 + 启用
      body: { roomNumber: '201', roomTypeId: 'deluxe-king', floor: '2', enabled: true },
    })
    // 断言 409 Conflict
    assert.equal(duplicate.status, 409)
    // 断言错误码 DUPLICATE_RESOURCE
    assert.equal(duplicate.body.code, 'DUPLICATE_RESOURCE')

    // 尝试停用 room-201（该房间有未完成预订/在住）
    const disabled = await manager.request<ErrorBody>('PATCH', '/admin/rooms/room-201', {
      // 只提交 enabled: false
      body: { enabled: false },
    })
    // 断言 409 Conflict
    assert.equal(disabled.status, 409)
    // 断言错误码 INVALID_STATE（与库存维护相关的状态保护）
    assert.equal(disabled.body.code, 'INVALID_STATE')

    // 回读房间列表，确认停用未生效
    const rooms = await listAll<Room>('/admin/rooms')
    // 断言 room-201 仍为启用
    assert.equal(rooms.items.find((item) => item.id === 'room-201')?.enabled, true)
  })

  // 用例 5：确认清洁是幂等的——对已清洁房间再次确认仍应 200，且不产生第二条记录
  test('确认清洁对已清洁房间幂等返回 200', async () => {
    // 第一次确认清洁（room-202 此时为待清洁）
    const first = await manager.request<Room>('POST', '/admin/rooms/room-202/mark-clean')
    // 断言 200
    assert.equal(first.status, 200)
    // 断言状态变为 clean
    assert.equal(first.body.cleaningStatus, 'clean')

    // 第二次确认清洁（此时已是 clean，属于重复操作）
    const second = await manager.request<Room>('POST', '/admin/rooms/room-202/mark-clean')
    // 断言仍为 200：重复点击不应报错，前端可安全重试
    assert.equal(second.status, 200)
    // 断言状态仍是 clean
    assert.equal(second.body.cleaningStatus, 'clean')
    // 断言房间 id 未变：说明是同一房间的状态更新，而不是插入了新记录
    assert.equal(second.body.id, first.body.id)
  })

  // 用例 6：创建房间的默认值——清洁、非维修，并立即出现在房态看板上且为可用
  test('创建房间返回 201，默认清洁未维修且在看板中为可用', async () => {
    // 创建房号 999 的房间
    const created = await manager.request<Room>('POST', '/admin/rooms', {
      // 请求体：新房间 + 归属房型 + 9 层 + 启用
      body: { roomNumber: '999', roomTypeId: 'deluxe-king', floor: '9', enabled: true },
    })
    // 断言 201 Created
    assert.equal(created.status, 201)
    // 断言房号回显
    assert.equal(created.body.roomNumber, '999')
    // 断言楼层回显
    assert.equal(created.body.floor, '9')
    // 断言启用
    assert.equal(created.body.enabled, true)
    // 断言默认非维修：新房间不应带维修标记
    assert.equal(created.body.maintenance, false)
    // 断言默认清洁：新房间默认就是可入住状态
    assert.equal(created.body.cleaningStatus, 'clean')

    // 查询今天、9 层的房态看板
    const board = await listAll<RoomStatusItem>('/admin/room-status', `date=${today}&floor=9`)
    // 在结果中找到新房间
    const item = board.items.find((entry) => entry.roomId === created.body.id)
    // 断言新房间出现在看板里：说明房间创建后立即可用于排房
    assert.ok(item, '新房间应出现在房态看板')
    // 断言今天该房间状态为 available（无预订占用、非维修、清洁）
    assert.equal(item.status, 'available')
  })

  // 用例 7：房态看板的参数校验与过滤能力（必填 date、拒绝未知参数、status/floor 过滤互不重叠）
  test('房态看板校验必填 date、拒绝未知参数，并支持状态与楼层过滤', async () => {
    // 不带 date 请求看板
    const missingDate = await manager.request<ErrorBody>('GET', '/admin/room-status')
    // 断言 400：date 是必填参数，缺省无法确定「哪一天」的房态
    assert.equal(missingDate.status, 400)
    // 断言错误码 VALIDATION_ERROR
    assert.equal(missingDate.body.code, 'VALIDATION_ERROR')

    // 故意带一个未知查询参数
    const unknownParam = await manager.request<ErrorBody>('GET', '/admin/room-status', {
      // 查询串：date 合法，但多一个 unknownParam
      query: `date=${today}&unknownParam=1`,
    })
    // 断言 400：严格 schema 拒绝未知参数，避免拼写错误被静默忽略（例如 status 写错导致过滤失效）
    assert.equal(unknownParam.status, 400)
    // 断言错误码 VALIDATION_ERROR
    assert.equal(unknownParam.body.code, 'VALIDATION_ERROR')

    // 按 status=occupied 过滤（依赖种子数据里今天的在住预订）
    const occupied = await listAll<RoomStatusItem>('/admin/room-status', `date=${today}&status=occupied`)
    // 断言结果非空：否则后续逐条断言等于没测
    assert.ok(occupied.items.length > 0)
    // 逐条校验过滤生效
    for (const item of occupied.items) {
      // 断言每条状态都是 occupied（过滤条件必须被真正应用）
      assert.equal(item.status, 'occupied')
    }
    // 断言 room-201 出现在今天占用列表中（种子数据里它是今天在住的房间）
    assert.ok(occupied.items.some((item) => item.roomId === 'room-201'))
    // 断言 total 等于本页条数：未分页时两者必须一致，否则前端分页器会显示错误总数
    assert.equal(occupied.total, occupied.items.length)

    // 按 floor=3 过滤
    const floorThree = await listAll<RoomStatusItem>('/admin/room-status', `date=${today}&floor=3`)
    // 断言结果非空
    assert.ok(floorThree.items.length > 0)
    // 逐条校验楼层
    for (const item of floorThree.items) {
      // 断言楼层都是 3
      assert.equal(item.floor, '3')
    }
    // 按 floor=2 过滤
    const floorTwo = await listAll<RoomStatusItem>('/admin/room-status', `date=${today}&floor=2`)
    // 断言结果非空
    assert.ok(floorTwo.items.length > 0)
    // 逐条校验楼层
    for (const item of floorTwo.items) {
      // 断言楼层都是 2
      assert.equal(item.floor, '2')
    }
    // 交叉检查两次过滤结果
    assert.equal(
      // 判断是否存在同一房间同时出现在 3 层与 2 层的结果中
      floorThree.items.some((item) => floorTwo.items.some((other) => other.roomId === item.roomId)),
      // 期望值为 false
      false,
      // 断言消息：楼层过滤是互斥的，重叠说明过滤条件没生效
      '楼层过滤结果应互不重叠',
    )
  })

  // 用例 8：不能停用唯一启用中的经理（否则后台无人可运维）
  test('经理停用唯一启用中的经理返回 409', async () => {
    // 尝试停用当前启用的经理
    const disabled = await manager.request<ErrorBody>('PATCH', `/admin/staff/${managerId}`, {
      // 只提交 enabled: false
      body: { enabled: false },
    })
    // 断言 409 Conflict
    assert.equal(disabled.status, 409)
    // 断言错误码 INVALID_STATE
    assert.equal(disabled.body.code, 'INVALID_STATE')

    // 回读员工列表确认状态未变
    const page = await listAll<StaffItem>('/admin/staff')
    // 断言该经理仍为启用
    assert.equal(page.items.find((item) => item.id === managerId)?.enabled, true)
  })

  // 用例 9：停用员工后，其已建立的会话必须立即失效（服务端会话与员工启用状态联动）
  test('停用前台后其已有会话立即失效', async () => {
    // 生成临时前台的唯一用户名
    probeStaffUsername = `fd-probe-${stamp}`
    // 由经理创建一个前台员工
    const created = await manager.request<StaffItem>('POST', '/admin/staff', {
      // 请求体
      body: {
        // 用户名
        username: probeStaffUsername,
        // 显示名
        displayName: '临时前台',
        // 角色：前台
        role: 'front_desk',
        // 创建即启用
        enabled: true,
        // 初始密码
        password: probeStaffPassword,
      },
    })
    // 断言 201
    assert.equal(created.status, 201)
    // 断言角色回显为 front_desk
    assert.equal(created.body.role, 'front_desk')
    // 记录 id，供后续停用与改密用例使用
    probeStaffId = created.body.id

    // 用该员工账号创建独立客户端
    const probeClient = createClient(baseUrl)
    // 登录并断言成功
    assert.equal((await login(probeClient, probeStaffUsername, probeStaffPassword)).status, 200)
    // 断言此时会话可用（作为「停用前可用」的对照）
    assert.equal((await probeClient.request('GET', '/auth/session')).status, 200)

    // 经理停用该员工
    const disabled = await manager.request<StaffItem>('PATCH', `/admin/staff/${probeStaffId}`, {
      // 只提交 enabled: false
      body: { enabled: false },
    })
    // 断言停用成功 200
    assert.equal(disabled.status, 200)
    // 断言回显 enabled 为 false
    assert.equal(disabled.body.enabled, false)

    // 用该员工已经建立的旧会话再次请求会话接口
    const afterDisable = await probeClient.request<ErrorBody>('GET', '/auth/session')
    // 断言 401：停用必须立刻吊销既有会话，不能等会话过期
    assert.equal(afterDisable.status, 401)
    // 断言错误码 UNAUTHENTICATED，前端据此跳回登录页
    assert.equal(afterDisable.body.code, 'UNAUTHENTICATED')
  })

  // 用例 10：修改自己的密码后，当前会话仍然可用（不能把自己踢下线，否则改密流程体验极差）
  test('修改自己的密码后当前会话仍然可用', async () => {
    // 经理修改自己的密码
    const changed = await manager.request<StaffItem>('PATCH', `/admin/staff/${managerId}`, {
      // 只提交 password
      body: { password: 'Manager@2027' },
    })
    // 断言修改成功 200
    assert.equal(changed.status, 200)

    // 用当前会话读取会话信息
    const session = await manager.request('GET', '/auth/session')
    // 断言仍为 200：本人改密不该导致自己掉线
    assert.equal(session.status, 200)

    // 还原演示密码，避免影响后续用例与演示数据
    // 还原演示密码，避免影响后续用例与演示数据
    const restored = await manager.request<StaffItem>('PATCH', `/admin/staff/${managerId}`, {
      // 只提交密码字段
      body: { password: 'Manager@2026' },
    })
    // 断言还原成功
    assert.equal(restored.status, 200)
    // 再次断言会话仍可用（还原动作同样不能踢人）
    assert.equal((await manager.request('GET', '/auth/session')).status, 200)
  })

  // 用例 11：PATCH 允许单字符密码（密码不强制复杂度），且响应不回显密码字段
  test('PATCH 携带单字符密码返回 200（密码不强制复杂度）', async () => {
    // 把临时前台的密码改成单个字符 'x'
    const patched = await manager.request<StaffItem>('PATCH', `/admin/staff/${probeStaffId}`, {
      // 只提交 password
      body: { password: 'x' },
    })
    // 断言 200：schema 不校验密码复杂度（复杂度策略由单独的策略层决定）
    assert.equal(patched.status, 200)
    // 断言返回的是同一个员工
    assert.equal(patched.body.id, probeStaffId)
    // 断言响应体里没有 password 键：任何写接口都不得回显密码（即使已哈希也不行）
    assert.equal('password' in (patched.body as unknown as Record<string, unknown>), false)
  })

  // 用例 12：审计日志记录房型创建，且明细去敏；保洁角色无权读取审计日志
  test('审计日志记录房型创建，明细不含密码字段', async () => {
    // 断言前置依赖（房型名已记录）
    assert.ok(createdRoomTypeName !== '')
    // 查找 resourceType=room-types 且方法为 POST 的审计记录
    const entry = await findAuditLog('room-types', (item) => item.method === 'POST')
    // 断言查到记录：写操作必须留痕，否则无法追责
    assert.ok(entry, '未查到房型创建的审计记录')
    // 断言资源类型为 room-types
    assert.equal(entry.resourceType, 'room-types')
    // 断言记录的是 201 状态码（与真实响应一致）
    assert.equal(entry.statusCode, 201)
    // 断言操作人为 manager：审计必须记录「谁」做的
    assert.equal(entry.actorUsername, 'manager')
    // 断言动作（请求路径）以 /admin/room-types 结尾
    assert.match(entry.action, /\/admin\/room-types$/)
    // 断言明细序列化后不含 password 字样：审计表是最容易被越权读取的地方，必须去敏
    assert.equal(JSON.stringify(entry.detail ?? {}).toLowerCase().includes('password'), false)
    // 断言明细里保留了业务字段 name：去敏不能把有用信息一起丢掉
    assert.equal(entry.detail?.['name'], createdRoomTypeName)

    // 保洁尝试读取审计日志
    const listed = await housekeeping.request<ErrorBody>('GET', '/admin/audit-logs')
    // 断言 403：审计属于管理级敏感数据，低权限角色不得访问
    assert.equal(listed.status, 403)
    // 断言错误码 FORBIDDEN
    assert.equal(listed.body.code, 'FORBIDDEN')
  })

  // 用例 13：员工改密的审计明细不含 password / passwordHash 键（去敏的细化验证）
  test('员工改密的审计明细不含 password 键', async () => {
    // 修改临时前台的密码与显示名（同时改业务字段，便于在审计明细里唯一定位）
    const patched = await manager.request<StaffItem>('PATCH', `/admin/staff/${probeStaffId}`, {
      // 密码 + 显示名
      body: { password: 'Audit@2026', displayName: auditDisplayName },
    })
    // 断言修改成功
    assert.equal(patched.status, 200)
    // 断言显示名已更新（审计断言要用它做匹配）
    assert.equal(patched.body.displayName, auditDisplayName)

    // 在 staff 资源中查找本次修改的审计记录
    const entry = await findAuditLog(
      // 资源类型：staff
      'staff',
      // 谓词：方法为 PATCH
      (item) =>
        // 且资源 id 为临时前台
        item.method === 'PATCH' &&
        // 且明细中的 displayName 等于本次设置的值（精确定位这一次改动）
        item.resourceId === probeStaffId &&
        item.detail?.['displayName'] === auditDisplayName,
    )
    // 断言查到记录
    assert.ok(entry, '未查到员工修改的审计记录')
    // 断言状态码为 200
    assert.equal(entry.statusCode, 200)
    // 断言明细非空：审计需要能看到改了什么
    assert.ok(entry.detail !== null)
    // 断言明细中不存在 password 键（连键名都不能有）
    assert.equal('password' in entry.detail, false)
    // 断言明细中不存在 passwordHash 键（哈希也不能泄露，避免离线爆破）
    assert.equal('passwordHash' in entry.detail, false)
    // 断言序列化后的明细完全不含 password 字样（兜底检查嵌套结构）
    assert.equal(JSON.stringify(entry.detail).toLowerCase().includes('password'), false)
    // 断言业务字段 displayName 被完整记录：去敏只针对敏感字段
    assert.equal(entry.detail['displayName'], auditDisplayName)
  })
})
