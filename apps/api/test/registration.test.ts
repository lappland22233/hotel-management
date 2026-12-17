/*
 * 注册、员工邀请与找回密码的端到端测试。
 *
 * 测试目标：
 *   覆盖「没有公开自助注册」这一安全前提下的新人入职链路：
 *   经理/运维签发邀请码 → 受邀人凭码注册（角色与门店由邀请码决定）→ 立即建立会话；
 *   以及找回密码的令牌一次性、会话失效与限流保护。
 *
 * 覆盖场景：
 *   1. 经理签发邀请的边界：码随机且 24 小时有效、缺省归属签发人本店；
 *   2. 提权与越界防护：经理不能签发 ops_admin（403）、不能签发到其它门店（404）、
 *      非法角色名 400；运维可用 hotelId 为任意门店签发；
 *   3. 邀请列表过滤：只返回未使用且未过期的记录，经理看不到 ops_admin 邀请与他店邀请；
 *      未登录访问 401；
 *   4. 邀请码注册：201 + Session，Cookie 可直接访问 /auth/session，
 *      角色与门店强制取自邀请码（防止客户端伪造）；
 *   5. 邀请码一次性：复用、无效、过期都返回 400 且 fieldErrors.inviteCode 有值；
 *   6. 账号唯一性作用域：同店重复 409 DUPLICATE_RESOURCE，跨店同名允许；
 *      密码只校验非空（策略由此处最小化，强度要求交给前端/后续策略）；
 *   7. 找回密码 request：202 恒定响应、调试通道返回 delivery=dev-token、
 *      账号不存在也不泄露（响应形状与令牌长度一致）；
 *   8. 找回密码 confirm：204 改密成功 → 旧会话全部失效 → 旧密码 401、新密码可登录；
 *   9. 错误令牌/已用令牌/用户名不匹配均返回统一 400（不区分失败原因，防枚举）；
 *  10. 同一 IP + 账号连续 6 次 request 触发 429 并带 Retry-After；
 *  11. 跨源写请求（伪造 Origin）被 CSRF_INVALID 拦截，白名单来源可通过。
 */
// 严格断言
import assert from 'node:assert/strict'
// 测试钩子与用例
import { after, before, describe, test } from 'node:test'

// 测试基础设施：客户端/登录/环境/服务
import {
  createClient,
  login,
  prepareEnv,
  removeEnvDir,
  startServer,
} from './support.ts'
// 仅类型引入
import type { Client } from './support.ts'

// 统一错误响应体：code 为稳定契约，fieldErrors 用于表单字段级提示
interface ErrorBody {
  code: string
  message: string
  fieldErrors?: Record<string, string>
}

// 邀请码资源：code 即注册凭据，role/hotelId 决定新账号的权限归属
interface Invite {
  code: string
  role: string
  hotelId: string
  expiresAt: string
  createdAt: string
}

// 会话响应体：user 为账号快照，csrfToken 供后续写操作使用
interface SessionBody {
  user: {
    id: string
    username: string
    displayName: string
    role: string
    hotelId: string
  }
  csrfToken: string
}

// 找回密码 request 的响应信封：
// delivery 表示令牌交付方式（dev-token 仅调试开启；unavailable 表示不返回）
interface SessionEnvelope {
  delivery?: 'dev-token' | 'unavailable'
  devToken?: string
}

// 演示数据中的两家门店 id，用例里频繁使用故提取为常量
const MAIN = 'hotel-main'
const RIVERSIDE = 'hotel-riverside'
// 一天毫秒数，用于断言邀请有效期恰为 24 小时
const DAY_MS = 24 * 60 * 60 * 1000

/**
 * 邀请、邀请注册与找回密码。
 *
 * 覆盖：经理签发边界（不能签发 ops_admin、不能跨店）、邀请列表的可用性过滤、
 * 邀请码注册（角色/门店来自邀请码）、邀请码与账号的唯一性，以及找回密码的
 * 令牌一次性、会话失效与限流。
 */
describe('注册、邀请与找回密码', () => {
  // 临时数据目录
  let dir = ''
  // 服务关闭函数
  let close: () => Promise<void>
  // 服务基地址
  let baseUrl = ''
  // 经理客户端：负责常规邀请签发与列表查询
  let manager: Client
  // 运维客户端：唯一能为任意门店签发邀请的角色
  let ops: Client
  // 匿名客户端：未登录，用于注册/找回密码等公开接口
  let anonymous: Client
  // 直接访问数据库的裁剪类型：本文件只需 prepare().run() 来制造"已过期/已使用"状态，
  // 因此只声明用到的最小接口，避免引入完整 DatabaseSync 类型
  let getDb: () => { prepare: (sql: string) => { run: (...args: unknown[]) => { changes: number } } }

  // 登录辅助：断言 200，把"播种失败/密码错误"这类环境问题在准备阶段暴露
  async function signIn(username: string, password: string): Promise<Client> {
    const client = createClient(baseUrl)
    const response = await login(client, username, password)
    assert.equal(response.status, 200, `${username} 登录失败：${JSON.stringify(response.body)}`)
    return client
  }

  // 签发邀请辅助：hotelId 为 undefined 时不传该字段（走"缺省本店"分支）
  async function createInvite(
    client: Client,
    role: string,
    hotelId?: string,
  ): Promise<Invite> {
    const response = await client.request<Invite>('POST', '/admin/staff/invites', {
      // 用展开运算而非 hotelId: undefined，避免 JSON 序列化出 null 触发校验差异
      body: { role, ...(hotelId === undefined ? {} : { hotelId }) },
    })
    // 201 表示邀请码已落库；失败时打印响应体便于定位权限或校验问题
    assert.equal(response.status, 201, `签发邀请失败：${JSON.stringify(response.body)}`)
    return response.body
  }

  // 列出邀请：断言返回不分页数组（数据量小，前端一次取全）
  async function listInvites(client: Client): Promise<Invite[]> {
    const response = await client.request<Invite[]>('GET', '/admin/staff/invites')
    assert.equal(response.status, 200, `查询邀请失败：${JSON.stringify(response.body)}`)
    assert.ok(Array.isArray(response.body), '邀请列表是不分页的数组')
    return response.body
  }

  // 凭邀请码注册：注册前无会话，故 csrf: false（此时没有令牌可取）
  async function register(
    client: Client,
    inviteCode: string,
    username: string,
    password: string,
    displayName = '新同事',
  ): Promise<{ status: number; body: SessionBody & ErrorBody }> {
    return client.request<SessionBody & ErrorBody>('POST', '/auth/register', {
      csrf: false,
      body: { inviteCode, username, password, displayName },
    })
  }

  // 准备：隔离库 → 开启调试令牌通道 → 迁移 → 播种 → 起服务 → 登录经理/运维
  before(async () => {
    dir = prepareEnv()
    // 找回密码的 devToken 通道默认关闭（见 config.passwordResetDevToken），
    // 这里显式开启，用于验证令牌从获取到改密的完整流程；默认配置的行为见
    // password-reset-policy.test.ts。
    // 说明：调试通道让我们能在测试里拿到明文令牌，生产环境不会返回。
    process.env.PASSWORD_RESET_DEV_TOKEN = 'true'
    const [{ createApp }, { runMigrations }, { seedDemoData }, db] = await Promise.all([
      import('../src/app.ts'),
      import('../src/db/migrate.ts'),
      import('../src/db/seed.ts'),
      import('../src/db/index.ts'),
    ])
    // 建表并升级到最新版本（staff_invites / password_resets 等表依赖迁移）
    runMigrations()
    // 播种演示数据（两家门店、五种角色账号、房型房间）
    seedDemoData()
    // 取出 getDb 并裁成上面声明的最小类型，供直接改库使用
    getDb = db.getDb as unknown as typeof getDb
    const server = await startServer(createApp())
    close = server.close
    baseUrl = server.baseUrl

    // 经理：常规签发场景；运维：跨店签发与 ops_admin 场景
    manager = await signIn('manager', 'Manager@2026')
    ops = await signIn('ops', 'OpsAdmin@2026')
    // 匿名客户端：注册与找回密码都是未登录可访问的接口
    anonymous = createClient(baseUrl)
  })

  // 收尾：关服务 → 关单例 → 删目录
  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  // 用例 1：邀请码的生成质量与默认归属
  test('经理签发业务角色邀请：201，码随机、24 小时有效、归属本店', async () => {
    // 缺省 hotelId：应自动落到签发人所属门店
    const invite = await createInvite(manager, 'front_desk')

    // 角色按请求原样落库（前端选择什么角色就签发什么角色，但仍受权限白名单约束）
    assert.equal(invite.role, 'front_desk')
    // 关键安全点：不能由客户端指定门店，缺省必须是签发人本店 hotel-main
    assert.equal(invite.hotelId, MAIN, '缺省签发给签发人本店')
    // 邀请码长度：24 字节随机数的 base64url 编码正好 32 字符
    // 少于 32 说明熵不足，可被暴力枚举
    assert.ok(invite.code.length >= 32, '码应为 24 字节 base64url（32 字符）')
    // 字符集必须是 URL 安全（可放进邮件链接/二维码而不需转义）
    assert.match(invite.code, /^[A-Za-z0-9_-]+$/)
    // 有效期精确等于 24 小时（用时间戳相减，避免本地时区干扰）
    const ttl = Date.parse(invite.expiresAt) - Date.parse(invite.createdAt)
    assert.equal(ttl, DAY_MS, '有效期 24 小时')
    // createdAt 应接近当前时间（容忍 60s）：
    // 若服务端把时间写成本地时间串，这里会出现数小时偏差而被发现
    assert.ok(Math.abs(Date.parse(invite.createdAt) - Date.now()) < 60_000)

    // 连续签发两次：码必须不同（否则可用同一码批量入职）
    const other = await createInvite(manager, 'housekeeping')
    assert.notEqual(other.code, invite.code, '每次签发的码都不同')
  })

  // 用例 2：签发侧的权限与越界防护
  test('经理不能签发 ops_admin（403），也不能签发到其它门店（404）', async () => {
    // 经理尝试签发超级管理员：403 FORBIDDEN
    // 若这里返回 201，经理就能给自己造一个更高权限的账号（垂直提权）
    const forbidden = await manager.request<ErrorBody>('POST', '/admin/staff/invites', {
      body: { role: 'ops_admin' },
    })
    assert.equal(forbidden.status, 403)
    assert.equal(forbidden.body.code, 'FORBIDDEN')

    // 经理尝试给河畔分店签发：404 而非 403
    // 语义是"我的可见范围内不存在这个门店"，避免暴露其它门店是否存在
    const crossHotel = await manager.request<ErrorBody>('POST', '/admin/staff/invites', {
      body: { role: 'front_desk', hotelId: RIVERSIDE },
    })
    assert.equal(crossHotel.status, 404, '跨店签发按「本店内不存在该门店」处理')
    assert.equal(crossHotel.body.code, 'NOT_FOUND')

    // 角色名不在枚举内（如臆造的 owner）：参数校验层拦下 400
    const badRole = await manager.request<ErrorBody>('POST', '/admin/staff/invites', {
      body: { role: 'owner' },
    })
    assert.equal(badRole.status, 400)
    assert.equal(badRole.body.code, 'VALIDATION_ERROR')

    // 运维可用 hotelId 给任意门店签发
    // 这保证"连锁扩张"场景下运维能为新门店补人，而不需要先切门店登录
    const riverside = await createInvite(ops, 'manager', RIVERSIDE)
    assert.equal(riverside.hotelId, RIVERSIDE)
  })

  // 用例 3：邀请列表的可用性过滤与可见性隔离
  test('邀请列表只含未使用且未过期的记录，经理看不到 ops_admin 邀请', async () => {
    // 造四种样本：可用、将被改成过期、将被改成已使用、运维签发的 ops_admin
    const usable = await createInvite(manager, 'room_attendant')
    const expiring = await createInvite(manager, 'front_desk')
    const consumed = await createInvite(manager, 'housekeeping')
    const opsInvite = await createInvite(ops, 'ops_admin', MAIN)

    // 直接改库制造「已过期」「已使用」两种状态
    // 走接口无法把时间调到过去，也无法伪造"已被消费"，所以只能改库
    const db = getDb()
    // 把 expires_at 改到 1 分钟前 → 过期
    db.prepare('UPDATE staff_invites SET expires_at = ? WHERE code = ?').run(
      new Date(Date.now() - 60_000).toISOString(),
      expiring.code,
    )
    // 把 used_at 设为现在 → 已消费
    db.prepare('UPDATE staff_invites SET used_at = ? WHERE code = ?').run(
      new Date().toISOString(),
      consumed.code,
    )

    // 经理视角的列表
    const codes = (await listInvites(manager)).map((invite) => invite.code)
    // 可用邀请必须在列表里，否则经理无法把它发给新同事
    assert.ok(codes.includes(usable.code), '可用邀请在列表中')
    // 过期邀请不出现：避免发出必然失败的链接
    assert.equal(codes.includes(expiring.code), false, '过期邀请不在列表中')
    // 已使用邀请不出现：一次性凭据不能再次展示
    assert.equal(codes.includes(consumed.code), false, '已使用邀请不在列表中')
    // 经理看不到 ops_admin 邀请：即使同一门店也不能看到超出自己权限的角色
    assert.equal(codes.includes(opsInvite.code), false, '经理看不到 ops_admin 邀请')

    // 二次拉取做行级过滤断言（用 every 覆盖全部条目，而不是只看某一条）
    const mine = await listInvites(manager)
    assert.ok(mine.every((invite) => invite.hotelId === MAIN), '经理只看到本店邀请')
    assert.ok(
      mine.every((invite) => invite.role !== 'ops_admin'),
      '经理看不到 ops_admin 邀请',
    )

    // 运维能看到本地店的 ops_admin 邀请，也能看另一家门店
    const opsCodes = (await listInvites(ops)).map((invite) => invite.code)
    assert.ok(opsCodes.includes(opsInvite.code))

    // 未登录访问邀请列表：认证中间件先拦下 401（而不是 403）
    const forbidden = await anonymous.request<ErrorBody>('GET', '/admin/staff/invites')
    assert.equal(forbidden.status, 401)
  })

  // 用例 4：凭码注册的完整成功路径
  test('邀请码注册：201 返回 Session，Cookie 可直接用于 /auth/session，角色与门店取自邀请码', async () => {
    // 经理签发一个前台邀请
    const invite = await createInvite(manager, 'front_desk')
    // 用全新客户端注册（未登录状态）
    const client = createClient(baseUrl)
    const response = await register(client, invite.code, 'invited-front', 'Pass@2026', '受邀前台')

    // 201 表示账号创建成功，并在同一事务内建立了会话
    assert.equal(response.status, 201, JSON.stringify(response.body))
    // 关键安全断言：角色来自邀请码而不是请求体（请求体根本没传 role）
    assert.equal(response.body.user.role, 'front_desk')
    // 门店同样来自邀请码，防止新账号注册到别的门店
    assert.equal(response.body.user.hotelId, MAIN)
    // 用户名与显示名按请求写入
    assert.equal(response.body.user.username, 'invited-front')
    assert.equal(response.body.user.displayName, '受邀前台')
    // 注册即返回 csrfToken（长度至少 32），前端可直接进入工作台而无需再登录
    assert.ok(response.body.csrfToken.length >= 32, '注册即建立会话并返回 csrfToken')

    // 手工把令牌写回客户端：注册响应建立的会话已被 client 自动接管 Cookie，
    // 但 csrfToken 需要显式赋值（register 不经过 login 辅助）
    client.csrfToken = response.body.csrfToken
    // 立刻用同一 Cookie 访问会话接口，验证会话确实可用（而不是只返回了一个空壳 token）
    const session = await client.request<SessionBody>('GET', '/auth/session')
    assert.equal(session.status, 200)
    assert.equal(session.body.user.role, 'front_desk')
    assert.equal(session.body.user.hotelId, MAIN)
    // csrfToken 必须与注册返回的一致，否则前端后续写请求会 403
    assert.equal(session.body.csrfToken, response.body.csrfToken)

    // 注册后原邀请从列表消失
    // 验证"消费"是服务端落库行为（used_at 被写），而不只是前端过滤
    const codes = (await listInvites(manager)).map((entry) => entry.code)
    assert.equal(codes.includes(invite.code), false, '邀请码已被消费')
  })

  // 用例 5：邀请码一次性 + 字段级错误定位
  test('邀请码复用、无效邀请码都返回 400 VALIDATION_ERROR（fieldErrors.inviteCode）', async () => {
    const invite = await createInvite(manager, 'front_desk')
    // 第一次使用：成功
    const client = createClient(baseUrl)
    const first = await register(client, invite.code, 'reuse-front', 'Pass@2026')
    assert.equal(first.status, 201)

    // 同一码第二次使用（换用户名也不行）：必须失败
    // 若允许复用，一个泄漏的邀请码可被无限次批量注册
    const reused = await register(createClient(baseUrl), invite.code, 'reuse-second', 'Pass@2026')
    assert.equal(reused.status, 400)
    assert.equal(reused.body.code, 'VALIDATION_ERROR')
    // 错误定位到 inviteCode 字段，前端可高亮邀请码输入框
    assert.ok(reused.body.fieldErrors?.inviteCode)

    // 完全不存在的邀请码：同样 400（不区分"格式错"与"不存在"，避免被枚举）
    const unknown = await register(createClient(baseUrl), 'not-a-real-code', 'ghost-user', 'Pass@2026')
    assert.equal(unknown.status, 400)
    assert.equal(unknown.body.code, 'VALIDATION_ERROR')
    assert.ok(unknown.body.fieldErrors?.inviteCode)

    // 过期的邀请码同样不可用
    // 直接把 expires_at 改到 1 秒前，模拟"链接放太久"的真实场景
    const expired = await createInvite(manager, 'front_desk')
    getDb()
      .prepare('UPDATE staff_invites SET expires_at = ? WHERE code = ?')
      .run(new Date(Date.now() - 1000).toISOString(), expired.code)
    const tooLate = await register(createClient(baseUrl), expired.code, 'late-user', 'Pass@2026')
    assert.equal(tooLate.status, 400)
  })

  // 用例 6：账号唯一性作用域与密码最小校验
  test('账号同店唯一：同店重复 409，跨店同名允许', async () => {
    // 在本店注册 shared-name 成功
    const mainInvite = await createInvite(manager, 'front_desk')
    const created = await register(createClient(baseUrl), mainInvite.code, 'shared-name', 'Pass@2026')
    assert.equal(created.status, 201)

    // 同店再注册同名账号：409 DUPLICATE_RESOURCE
    // 用 409 而不是 400，因为这是资源冲突而非参数格式错误，前端可提示"换个用户名"
    const anotherInvite = await createInvite(manager, 'housekeeping')
    const duplicate = await register(createClient(baseUrl), anotherInvite.code, 'shared-name', 'Pass@2026')
    assert.equal(duplicate.status, 409)
    assert.equal(duplicate.body.code, 'DUPLICATE_RESOURCE')

    // 跨店同名：允许。连锁场景下各门店可独立命名员工账号
    const riversideInvite = await createInvite(ops, 'front_desk', RIVERSIDE)
    const crossHotel = await register(
      createClient(baseUrl),
      riversideInvite.code,
      'shared-name',
      'Pass@2026',
    )
    assert.equal(crossHotel.status, 201, '不同门店可以有同名账号')
    // 新账号归属河畔分店，与主店同名账号互不干扰
    assert.equal(crossHotel.body.user.hotelId, RIVERSIDE)

    // 密码只要求非空：一个字符也允许注册
    // 这里锁定当前契约（弱密码策略下放），若将来加策略需同步改这条期望
    const simpleInvite = await createInvite(manager, 'front_desk')
    const simple = await register(createClient(baseUrl), simpleInvite.code, 'simple-pass', 'x')
    assert.equal(simple.status, 201)

    // 空密码：400 VALIDATION_ERROR（"非空"是唯一硬性约束）
    const emptyPassword = await createInvite(manager, 'front_desk')
    const rejected = await register(createClient(baseUrl), emptyPassword.code, 'empty-pass', '')
    assert.equal(rejected.status, 400)
    assert.equal(rejected.body.code, 'VALIDATION_ERROR')
  })

  // 用例 7：找回密码 request 的防枚举设计
  test('找回密码 request：202，显式开启调试通道时返回 delivery=dev-token，账号不存在也不枚举', async () => {
    // 先注册一个真实账号，作为"存在"的对照样本
    const invite = await createInvite(manager, 'front_desk')
    const created = await register(createClient(baseUrl), invite.code, 'reset-user', 'OldPass@1')
    assert.equal(created.status, 201)

    // 请求重置：202 Accepted（异步语义，不保证已发送邮件）
    const response = await anonymous.request<SessionEnvelope>('POST', '/auth/password-reset/request', {
      csrf: false,
      body: { username: 'reset-user' },
    })
    assert.equal(response.status, 202)
    // 调试通道开启时返回 delivery=dev-token，测试才能拿到明文令牌继续走改密流程
    assert.equal(response.body.delivery, 'dev-token', '显式开启调试通道时才回令牌')
    assert.ok(response.body.devToken, '调试通道返回 devToken')
    // 32 字节随机数的 base64url 长度恰为 43，长度不足说明熵不够
    assert.equal(response.body.devToken?.length, 43, '32 字节 base64url')

    // 不存在的账号：状态码必须与存在时完全一致，否则可被用来枚举有效用户名
    const ghost = await anonymous.request<SessionEnvelope>('POST', '/auth/password-reset/request', {
      csrf: false,
      body: { username: 'no-such-user' },
    })
    assert.equal(ghost.status, 202, '账号不存在返回同样的状态码')
    assert.equal(ghost.body.delivery, 'dev-token', '账号不存在也返回同样的交付方式')
    // 响应字段集合必须完全一致（连字段缺失都会成为枚举信号）
    assert.deepEqual(
      Object.keys(ghost.body).sort(),
      Object.keys(response.body).sort(),
      '不存在的账号与存在的账号响应形状一致',
    )
    // 也给一个长度为 43 的随机令牌，使长度也无法区分存在性
    assert.equal(ghost.body.devToken?.length, 43, '账号不存在时给一个随机无效令牌')
    // 且必须与真实令牌不同（否则等于把真实令牌发给攻击者）
    assert.notEqual(ghost.body.devToken, response.body.devToken, '随机令牌不应与真实令牌相同')

    // 用这个假令牌改密：必然失败，证明它只是一个诱饵
    const ghostConfirm = await anonymous.request<ErrorBody>('POST', '/auth/password-reset/confirm', {
      csrf: false,
      body: { username: 'no-such-user', token: ghost.body.devToken, password: 'Ghost@2026' },
    })
    assert.equal(ghostConfirm.status, 400, '随机令牌必然无法用于改密')

    // 缺少 username 字段：参数校验 400
    const missing = await anonymous.request<ErrorBody>('POST', '/auth/password-reset/request', {
      csrf: false,
      body: {},
    })
    assert.equal(missing.status, 400)
    assert.equal(missing.body.code, 'VALIDATION_ERROR')
  })

  // 用例 8：完整改密链路与会话失效
  test('devToken 确认改密：204 → 旧会话 401 → 新密码登录 200', async () => {
    // 注册一个受害者账号，并保留其已登录客户端（稍后验证会话失效）
    const invite = await createInvite(manager, 'front_desk')
    const victim = createClient(baseUrl)
    const created = await register(victim, invite.code, 'confirm-user', 'OldPass@1')
    assert.equal(created.status, 201)
    // 补上 csrfToken，使 victim 客户端处于完整登录态
    victim.csrfToken = created.body.csrfToken
    // 前置确认：当前会话有效
    assert.equal((await victim.request<SessionBody>('GET', '/auth/session')).status, 200)

    // 通过匿名客户端申请重置，拿到调试令牌
    const requested = await anonymous.request<SessionEnvelope>(
      'POST',
      '/auth/password-reset/request',
      { csrf: false, body: { username: 'confirm-user' } },
    )
    assert.equal(requested.status, 202)
    // ?? '' 兜底：若调试通道未开启则得到空串，后续断言自然会失败并提示原因
    const token = requested.body.devToken ?? ''

    // 用令牌改密：204 No Content 表示成功且无正文
    const confirmed = await anonymous.request<undefined>('POST', '/auth/password-reset/confirm', {
      csrf: false,
      body: { username: 'confirm-user', token, password: 'NewPass@2' },
    })
    assert.equal(confirmed.status, 204)
    // 强断言 204 无正文：确认实现没有顺手返回敏感信息
    assert.equal(confirmed.body, undefined, '204 无正文')

    // 改密后旧会话必须立即失效（否则密码泄漏后攻击者仍能维持登录）
    const stale = await victim.request<ErrorBody>('GET', '/auth/session')
    assert.equal(stale.status, 401, '改密后该员工的全部会话失效')
    assert.equal(stale.body.code, 'UNAUTHENTICATED')

    // 旧密码不可再登录
    const oldPassword = await login(createClient(baseUrl), 'confirm-user', 'OldPass@1')
    assert.equal(oldPassword.status, 401)

    // 新密码可登录，且角色保持不变（改密不应影响权限归属）
    const fresh = await login(createClient(baseUrl), 'confirm-user', 'NewPass@2')
    assert.equal(fresh.status, 200)
    assert.equal(fresh.body.user.role, 'front_desk')
  })

  // 用例 9：令牌错误/复用/错配的失败语义统一
  test('错误令牌与已用令牌都返回统一 400，不区分原因', async () => {
    // 先申请一个有效令牌
    const requested = await anonymous.request<SessionEnvelope>(
      'POST',
      '/auth/password-reset/request',
      { csrf: false, body: { username: 'confirm-user' } },
    )
    const token = requested.body.devToken ?? ''
    assert.ok(token)

    // 完全错误的令牌：400
    const wrong = await anonymous.request<ErrorBody>('POST', '/auth/password-reset/confirm', {
      csrf: false,
      body: { username: 'confirm-user', token: 'wrong-token', password: 'Another@3' },
    })
    assert.equal(wrong.status, 400)
    assert.equal(wrong.body.code, 'VALIDATION_ERROR')

    // 用户名与令牌不匹配同样失败
    // 这一步防止"令牌有效即可改任意账号密码"的越权
    const mismatched = await anonymous.request<ErrorBody>('POST', '/auth/password-reset/confirm', {
      csrf: false,
      body: { username: 'reset-user', token, password: 'Another@3' },
    })
    assert.equal(mismatched.status, 400)
    assert.equal(mismatched.body.code, 'VALIDATION_ERROR')

    // 正确的用户名 + 正确令牌：改密成功
    const ok = await anonymous.request<undefined>('POST', '/auth/password-reset/confirm', {
      csrf: false,
      body: { username: 'confirm-user', token, password: 'Another@3' },
    })
    assert.equal(ok.status, 204)

    // 同一令牌再次使用：必须失败（一次性凭据）
    const reused = await anonymous.request<ErrorBody>('POST', '/auth/password-reset/confirm', {
      csrf: false,
      body: { username: 'confirm-user', token, password: 'Whatever@4' },
    })
    assert.equal(reused.status, 400, '令牌一次性')
    assert.equal(reused.body.code, 'VALIDATION_ERROR')
    // 失败文案必须与"错误令牌"完全一致，不泄露"令牌已被使用"这类信息
    assert.equal(reused.body.message, wrong.body.message, '失败原因不做区分')
  })

  // 用例 10：限流保护（防止被用来刷短信/邮件或爆破用户名）
  test('同一 IP + 账号连续 6 次 request 触发 429，并返回 Retry-After', async () => {
    // 收集前 6 次的状态码，用于断言"前 5 次 202、第 6 次 429"
    const statuses: number[] = []
    let lastResponse: { status: number; headers: Headers } | undefined
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      // 全部用同一个（不存在的）用户名，命中"IP + 账号"计数桶
      const response = await anonymous.request<ErrorBody & SessionEnvelope>(
        'POST',
        '/auth/password-reset/request',
        { csrf: false, body: { username: 'throttled-user' } },
      )
      statuses.push(response.status)
      lastResponse = response
    }

    // 精确断言序列：前 5 次放行，第 6 次被限流
    // 若阈值被改动，这条断言会立刻暴露（比只断言"最终 429"更能锁住契约）
    assert.deepEqual(statuses, [202, 202, 202, 202, 202, 429], '第 6 次触发限流')
    assert.equal(lastResponse?.status, 429)
    // Retry-After 必须是正整数秒数，前端据此展示"请 X 秒后重试"
    const retryAfter = Number(lastResponse?.headers.get('Retry-After') ?? '')
    assert.ok(Number.isInteger(retryAfter) && retryAfter > 0, '带 Retry-After 秒数')

    // 换个账号不受影响（按 IP + 账号计数）
    // 这条断言确保限流粒度正确：不能因为同一 IP 就把所有用户都锁死（会导致全站不可用）
    const other = await anonymous.request<SessionEnvelope>('POST', '/auth/password-reset/request', {
      csrf: false,
      body: { username: 'another-throttled-user' },
    })
    assert.equal(other.status, 202)
  })

  // 用例 11：CSRF/来源校验（无 Cookie 会话的公开写接口同样要防跨站）
  test('注册与找回密码都校验请求来源（跨源写请求 403 CSRF_INVALID）', async () => {
    const invite = await createInvite(manager, 'front_desk')
    // 伪造跨站 Origin 调用注册：应被 403 CSRF_INVALID 拦截
    // 这类接口没有会话 Cookie 可做双提交校验，只能靠 Origin/Referer 白名单
    const crossOrigin = await createClient(baseUrl).request<ErrorBody>('POST', '/auth/register', {
      csrf: false,
      origin: 'http://evil.example.com',
      body: {
        inviteCode: invite.code,
        username: 'cross-origin-user',
        password: 'Pass@2026',
        displayName: '跨源',
      },
    })
    assert.equal(crossOrigin.status, 403)
    assert.equal(crossOrigin.body.code, 'CSRF_INVALID')

    // 找回密码同样受保护，防止攻击者用受害者浏览器触发大量重置请求
    const resetCrossOrigin = await createClient(baseUrl).request<ErrorBody>(
      'POST',
      '/auth/password-reset/request',
      { csrf: false, origin: 'http://evil.example.com', body: { username: 'reset-user' } },
    )
    assert.equal(resetCrossOrigin.status, 403)
    assert.equal(resetCrossOrigin.body.code, 'CSRF_INVALID')

    // 允许的来源白名单（开发代理）可以通过
    // 这条正向断言避免"一刀切拒绝所有带 Origin 的请求"式修复
    const trusted = await createClient(baseUrl).request<ErrorBody & SessionBody>(
      'POST',
      '/auth/register',
      {
        csrf: false,
        origin: 'http://localhost:5173',
        body: {
          inviteCode: invite.code,
          username: 'trusted-origin-user',
          password: 'Pass@2026',
          displayName: '可信来源',
        },
      },
    )
    assert.equal(trusted.status, 201, JSON.stringify(trusted.body))
  })
})
