/*
 * 测试文件：apps/api/test/login-hotel-scope.test.ts
 * 测试目标：多酒店场景下「跨店同名账号」的登录解析规则与登录页门店选择数据（GET /public/hotels）。
 * 业务规则：账号只在门店范围内唯一，同名账号可能存在于多家门店（含已停用门店）。
 *          解析以【密码匹配且启用】的账号集合 M 为准：
 *            |M| = 0        -> 401 INVALID_CREDENTIALS（不泄露账号分布）；
 *            |M| = 1        -> 直接登录该账号，hotelId 只作提示、不覆盖唯一结果
 *                             （运维靠这一点才能在所属门店被停用后仍登进来重新启用它）；
 *            |M| > 1 且 hotelId 命中 M 中恰好一个 -> 登录该门店账号；
 *            否则           -> 400 VALIDATION_ERROR，fieldErrors.hotelId 提示「该账号在多家门店存在，请选择门店」。
 * 前置背景（历史缺陷）：旧口径是「指定门店命中即登录」。当停用门店的运维持有与唯一启用门店前台
 *          相同的用户名与密码时，登录页会自动提交启用门店的 hotelId，于是运维被登录成前台会话，
 *          再也进不了自己的门店去重新启用它（死锁）。文件末尾的嵌套 describe 专门回归这一场景。
 * 门店选择项来自 GET /public/hotels：默认仅启用门店；返回体只含 id / name / enabled 三个字段。
 * 约定：本文件仅补充中文注释，未改动任何测试代码、断言值与用例名称。
 */
// 引入 Node 内置断言（strict 变体：equal 全等、deepEqual 深度比较）
import assert from 'node:assert/strict'
// 引入 node:test 的钩子与用例声明
import { after, before, describe, test } from 'node:test'

// 引入测试支撑工具：客户端工厂、登录封装、隔离环境准备/清理、真实服务启动
import { createClient, login, prepareEnv, removeEnvDir, startServer } from './support.ts'
// 以 type-only 方式引入 Client 类型用于变量标注
import type { Client } from './support.ts'

// 统一错误响应体形状
interface ErrorBody {
  // code：错误码（VALIDATION_ERROR / INVALID_CREDENTIALS）
  code: string
  // message：提示文案
  message: string
  // fieldErrors：字段级错误（本文件重点断言 fieldErrors.hotelId 的文案）
  fieldErrors?: Record<string, string>
}

// 登录成功时的会话响应体形状
interface SessionBody {
  // user：当前会话用户；hotelId 是该账号真实所属门店（用于区分「误传的门店」与「命中集合的门店」）
  user: { id: string; username: string; role: string; hotelId: string }
  // csrfToken：后续写操作需要的双提交令牌
  csrfToken: string
}

// 门店列表项形状（公开接口只暴露 id / name / enabled 三个字段）
interface HotelItem {
  // id：门店主键（作为登录请求的 hotelId）
  id: string
  // name：门店名（登录页展示）
  name: string
  // enabled：启用标记；默认列表中恒为 true，includeDisabled 时才可能出现 false
  enabled?: boolean
}

// 主门店常量（种子数据里的默认门店，始终启用）
const MAIN = 'hotel-main'
// 河畔分店常量（种子数据里的第二家门店）
const RIVERSIDE = 'hotel-riverside'

// 文件级说明（原文保留）：集合 M 判定规则与门店选择项来源
/**
 * 跨店同名账号的登录与门店选择。
 *
 * 账号只在门店内唯一，同名账号可能存在于多家门店。解析规则以**密码匹配的账号集合 M** 为准：
 * 按用户名收集全部门店（含停用门店）的候选并逐个校验密码，得到「密码匹配且启用」的集合。
 * `|M| = 0` → 401；`|M| = 1` → 直接登录该账号（`hotelId` 只作提示，不覆盖唯一结果，
 * 运维靠它从登录页重新启用已停用的门店）；`|M| > 1` 且 `hotelId` 命中其中恰好一个 →
 * 登录它，否则 400 让用户选门店。门店选择项来自公开接口 `GET /public/hotels`
 * （默认仅启用门店，`?includeDisabled=true` 时含停用门店并带 `enabled` 标记）。
 */
// 第一组测试：跨店同名账号的登录解析与 /public/hotels 的门店选择数据
describe('跨店同名账号登录与门店选择', () => {
  // dir：本次测试的隔离临时目录
  let dir = ''
  // close：HTTP 服务关闭函数
  let close: () => Promise<void>
  // baseUrl：随机端口服务根地址
  let baseUrl = ''
  // ops：运维客户端（可跨店创建员工与门店）
  let ops: Client
  // manager：主门店经理客户端（只能在本店创建员工，用于验证门店作用域）
  let manager: Client
  // anonymous：未登录客户端，用于发登录请求与读取公开门店列表
  let anonymous: Client

  // 跨店同名账号：会在 hotel-main 与 hotel-riverside 各创建一个
  const sharedUsername = 'login-shared'
  // 仅在主门店存在的账号（验证「单店账号无需选门店」）
  const mainOnlyUsername = 'login-main-only'
  // 这些测试账号的统一密码（同名同密码是集合判定 |M|>1 的前提）
  const password = 'Shared@2026'
  // 原文注释（保留）：新建门店/员工用的唯一后缀，避免与其它用例相撞
  /** 新建门店/员工用唯一后缀，避免与其它用例相撞。 */
  // 运行时间戳后缀
  const stamp = `${Date.now()}`

  // 辅助函数 createStaff：以给定客户端创建前台员工，可指定门店（不指定则由客户端所属门店推断）
  async function createStaff(
    // 发起创建请求的客户端（ops 可跨店，manager 只能本店）
    client: Client,
    // 员工用户名
    username: string,
    // 员工所属门店（可选）
    hotelId?: string,
  ): Promise<void> {
    // POST /admin/staff 创建员工
    const response = await client.request<ErrorBody>('POST', '/admin/staff', {
      // 请求体
      body: {
        // 用户名
        username,
        // 显示名（由用户名拼接，便于识别）
        displayName: `员工 ${username}`,
        // 角色统一为前台：登录解析规则与角色无关，但前台便于构造「同名同密码不同店」的场景
        role: 'front_desk',
        // 启用（enabled 决定是否进入集合 M）
        enabled: true,
        // 密码用统一常量，从而制造「同名同密码」的多个候选
        password,
        // 可选地追加 hotelId：undefined 时不写该字段，让服务端按会话所属门店推断
        ...(hotelId === undefined ? {} : { hotelId }),
      },
    })
    // 断言创建成功 201；失败消息带响应体便于定位（例如越权跨店）
    assert.equal(response.status, 201, `创建员工失败：${JSON.stringify(response.body)}`)
  }

  // 辅助函数 loginRequest：用匿名客户端发起登录（不带 CSRF 令牌）并返回状态码 + 响应体
  function loginRequest(
    // 登录请求体：username / password / 可选 hotelId
    body: Record<string, unknown>,
  ): Promise<{ status: number; body: SessionBody & ErrorBody }> {
    // POST /auth/login，泛型声明为「会话体 & 错误体」以便同时断言成功与失败两种结果
    return anonymous.request<SessionBody & ErrorBody>('POST', '/auth/login', {
      // 请求体
      body,
      // 登录是建立会话的入口，不要求 CSRF 令牌
      csrf: false,
    })
  }

  // before：一次性环境准备，并预置「跨店同名同密码」的账号数据
  before(async () => {
    // 创建隔离临时目录并注入数据库等环境变量
    dir = prepareEnv()
    // 并行动态导入应用、迁移器与种子脚本
    const [{ createApp }, { runMigrations }, { seedDemoData }] = await Promise.all([
      // createApp：装配中间件与路由
      import('../src/app.ts'),
      // runMigrations：建表（含门店范围内账号唯一约束）
      import('../src/db/migrate.ts'),
      // seedDemoData：写入 hotel-main / hotel-riverside 与 ops、manager 等账号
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

    // 运维客户端（可跨店建员工）
    ops = createClient(baseUrl)
    // 登录运维并断言成功
    assert.equal((await login(ops, 'ops', 'OpsAdmin@2026')).status, 200)
    // 主门店经理客户端
    manager = createClient(baseUrl)
    // 登录经理并断言成功
    assert.equal((await login(manager, 'manager', 'Manager@2026')).status, 200)
    // 匿名客户端（登录与公开列表都用它，保证不带任何会话）
    anonymous = createClient(baseUrl)

    // 两家门店各建一个同名、同密码的员工；另一家店只建一个本店独有的账号
    // 在主门店创建同名账号（不传 hotelId，由 ops 的所属门店推断）
    await createStaff(ops, sharedUsername)
    // 在河畔分店创建完全同名同密码的账号，制造跨店同名候选
    await createStaff(ops, sharedUsername, RIVERSIDE)
    // 由经理在本店创建另一个账号（验证单店账号的登录行为不变）
    await createStaff(manager, mainOnlyUsername)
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

  // 用例 1：|M| = 2 且未传 hotelId -> 400 VALIDATION_ERROR，提示选择门店，且不返回任何会话信息
  test('未传 hotelId 且同名账号跨店存在：400 VALIDATION_ERROR 并提示选择门店', async () => {
    // 用同名同密码登录，不指定 hotelId
    const response = await loginRequest({ username: sharedUsername, password })
    // 断言 400：无法唯一确定账号，属于请求参数缺失而非认证失败
    assert.equal(response.status, 400)
    // 断言错误码 VALIDATION_ERROR，前端据此弹出门店选择
    assert.equal(response.body.code, 'VALIDATION_ERROR')
    // 断言 fieldErrors.hotelId 的文案与产品约定完全一致（前端可直接展示）
    assert.equal(response.body.fieldErrors?.hotelId, '该账号在多家门店存在，请选择门店')
    // 断言响应体中不含 user：多候选时绝不建立任何会话
    assert.equal('user' in response.body, false, '不返回任何会话信息')
  })

  // 用例 2：|M| = 2 且 hotelId 命中其中一个 -> 200，返回该门店的账号（两家是不同员工记录）
  test('传了正确 hotelId：集合内有多个匹配时按门店唯一命中，返回该店的 user.hotelId', async () => {
    // 指定河畔分店登录
    const riverside = await loginRequest({ username: sharedUsername, password, hotelId: RIVERSIDE })
    // 断言 200；失败消息带响应体
    assert.equal(riverside.status, 200, JSON.stringify(riverside.body))
    // 断言会话中的 hotelId 为河畔分店
    assert.equal(riverside.body.user.hotelId, RIVERSIDE)
    // 断言用户名一致
    assert.equal(riverside.body.user.username, sharedUsername)
    // 断言签发了 csrfToken（登录后能正常操作）
    assert.ok(riverside.body.csrfToken.length > 20)

    // 指定主门店登录同名账号
    const main = await loginRequest({ username: sharedUsername, password, hotelId: MAIN })
    // 断言 200
    assert.equal(main.status, 200)
    // 断言会话中的 hotelId 为主门店
    assert.equal(main.body.user.hotelId, MAIN)
    // 断言两条账号的 user.id 不同：同名但不同门店是两条独立员工记录，不能互相覆盖
    assert.notEqual(main.body.user.id, riverside.body.user.id, '两家门店是不同的员工记录')
  })

  // 用例 3：账号不在所选门店但集合唯一匹配 -> 直接登录该账号并返回其真实门店；密码错仍 401
  test('账号不在所选门店：集合唯一匹配时登录该账号并返回真实门店；密码错误仍 401', async () => {
    // 该门店没有这个账号，但「密码匹配且启用」的账号全库只有 1 个 → 直接登录它
    // （运维所属门店被停用后前端只能拿到别的门店 hotelId，否则永远登不进来）
    // 用主门店独有的账号 + 误传的河畔分店 hotelId 登录
    const fallback = await loginRequest({
      // 账号只在主门店存在
      username: mainOnlyUsername,
      // 正确密码
      password,
      // 故意指定另一家门店（该门店没有此账号）
      hotelId: RIVERSIDE,
    })
    // 断言 200：|M| = 1 时直接登录，不被 hotelId 干扰
    assert.equal(fallback.status, 200, JSON.stringify(fallback.body))
    // 断言返回的是账号真实所属门店（MAIN），hotelId 只作提示
    assert.equal(fallback.body.user.hotelId, MAIN, 'hotelId 只作提示，不覆盖唯一匹配的账号')

    // 同名账号 + 错误密码 + 合法 hotelId
    const wrongPassword = await loginRequest({
      // 同名账号
      username: sharedUsername,
      // 错误密码：集合 M 为空
      password: 'WrongPassword',
      // 即使 hotelId 合法，也不能凭错误密码登录
      hotelId: MAIN,
    })
    // 断言 401
    assert.equal(wrongPassword.status, 401)
    // 断言错误码 INVALID_CREDENTIALS（与「账号不存在」同码，防枚举）
    assert.equal(wrongPassword.body.code, 'INVALID_CREDENTIALS')
  })

  // 用例 4：hotelId 指向不存在的门店 -> 400 VALIDATION_ERROR 并指出 hotelId 字段
  test('门店不存在：400 VALIDATION_ERROR（fieldErrors.hotelId）', async () => {
    // 用一个不存在的门店 id 登录
    const response = await loginRequest({
      // 正确的用户名
      username: sharedUsername,
      // 正确密码
      password,
      // 不存在的门店 id
      hotelId: 'hotel-missing',
    })
    // 断言 400：非法门店 id 属于参数校验失败
    assert.equal(response.status, 400)
    // 断言错误码 VALIDATION_ERROR
    assert.equal(response.body.code, 'VALIDATION_ERROR')
    // 断言错误定位到 hotelId 字段，前端可高亮该选择项
    assert.ok(response.body.fieldErrors?.hotelId)
  })

  // 用例 5（回归）：账号只在一家门店存在时，无需指定门店即可登录（旧行为保持不变）
  test('同名账号跨店但不带 hotelId 的账号本身唯一时行为不变', async () => {
    // 用单店账号登录，不传 hotelId
    const unique = await loginRequest({ username: mainOnlyUsername, password })
    // 断言 200：单店账号不需要选门店
    assert.equal(unique.status, 200, '账号只在单店存在时无需指定门店')
    // 断言返回的 hotelId 是该账号所属的主门店
    assert.equal(unique.body.user.hotelId, MAIN)
  })

  // 用例 6：GET /public/hotels 的契约——只返回启用门店、只暴露三个字段、无需登录、停用后立即消失
  test('GET /public/hotels 只返回启用门店的 id / name / enabled，且无需登录', async () => {
    // 新建第三家门店后停用它，验证停用门店不出现在列表里
    // 先新建第三家门店（稍后停用它，验证停用门店不出现在列表里）
    const created = await ops.request<HotelItem>('POST', '/admin/hotels', {
      // 请求体
      body: {
        // 名称
        name: '即将停用的门店',
        // 地址
        address: '测试路 1 号',
        // 时区
        timeZone: 'Asia/Shanghai',
        // 币种
        currency: 'CNY',
        // 创建即启用
        enabled: true,
      },
    })
    // 断言创建成功 201；失败消息带响应体
    assert.equal(created.status, 201, JSON.stringify(created.body))

    // 以匿名身份读取公开门店列表
    const listedBefore = await anonymous.request<{ items: HotelItem[] }>('GET', '/public/hotels')
    // 断言 200：公开接口不需要登录
    assert.equal(listedBefore.status, 200, '公开接口不需要登录')
    // 取出所有门店 id
    const idsBefore = listedBefore.body.items.map((item) => item.id)
    // 断言包含主门店
    assert.ok(idsBefore.includes(MAIN))
    // 断言包含河畔分店
    assert.ok(idsBefore.includes(RIVERSIDE))
    // 断言包含刚新建的门店（启用即出现在登录页候选里）
    assert.ok(idsBefore.includes(created.body.id))
    // 逐条校验返回字段集合
    for (const item of listedBefore.body.items) {
      // 比较排序后的字段名数组
      assert.deepEqual(
        // 提取字段名并排序
        Object.keys(item).sort(),
        // 期望字段集合恰好是 enabled / id / name
        ['enabled', 'id', 'name'],
        // 断言消息解释：地址、币种、时区等内部配置不公开（避免信息泄露）
        '只暴露 id、name 与 enabled（地址、币种、时区不公开）',
      )
      // 断言每条都是启用状态：默认列表不返回停用门店，所以 enabled 恒为 true
      assert.equal(item.enabled, true, '默认只返回启用门店，enabled 恒为 true')
    }

    // 停用刚创建的门店
    const disabled = await ops.request<HotelItem>('PATCH', `/admin/hotels/${created.body.id}`, {
      // 只提交 enabled: false
      body: { enabled: false },
    })
    // 断言停用成功 200
    assert.equal(disabled.status, 200)

    // 再次读取公开门店列表
    const listedAfter = await anonymous.request<{ items: HotelItem[] }>('GET', '/public/hotels')
    // 取出 id 数组
    const idsAfter = listedAfter.body.items.map((item) => item.id)
    // 断言停用门店不在登录页候选里
    assert.equal(idsAfter.includes(created.body.id), false, '停用门店不在登录页候选里')
    // 断言启用门店仍在列表中（停用一家不影响其它门店）
    assert.ok(idsAfter.includes(MAIN), '启用门店仍在列表中')

    // 遍历列表里的每一家门店，验证它们都能作为 hotelId 使用
    for (const item of listedAfter.body.items) {
      // 用单店账号 + 列表里的门店 id 登录
      const response = await loginRequest({
        // 用户名（只在主门店存在）
        username: mainOnlyUsername,
        // 正确密码
        password,
        // 该门店 id
        hotelId: item.id,
      })
      // 断言返回 200 或 401 之一：只要不是 400（门店不存在）就说明列表里的 id 都合法
      assert.ok([200, 401].includes(response.status), '列表里的门店都能作为 hotelId 使用')
    }
  })

  // 辅助函数说明（原文保留）：新建门店并立刻停用，用于「停用门店的员工仍能登录」的用例
  /** 新建一家门店并立刻停用：用于「停用门店的运维仍能登录」的全部用例。 */
  // 辅助函数 createDisabledHotel：新建一家门店（随后由调用方停用）
  async function createDisabledHotel(label: string): Promise<HotelItem> {
    // POST /admin/hotels
    const created = await ops.request<HotelItem>('POST', '/admin/hotels', {
      // 请求体
      body: {
        // 名称：标签 + 时间戳
        name: `${label}-${stamp}`,
        // 地址可空
        address: '',
        // 时区
        timeZone: 'Asia/Shanghai',
        // 币种
        currency: 'CNY',
        // 创建时必须是启用状态（停用后再也建不了员工，所以先建后停）
        enabled: true,
      },
    })
    // 断言创建成功 201；失败消息带响应体
    assert.equal(created.status, 201, `创建门店失败：${JSON.stringify(created.body)}`)
    // 返回门店对象
    return created.body
  }

  // 辅助函数 disableHotel：把指定门店停用（停用后写接口会 404）
  async function disableHotel(id: string): Promise<void> {
    // PATCH 门店，只改 enabled
    const disabled = await ops.request<HotelItem>('PATCH', `/admin/hotels/${id}`, {
      // 请求体
      body: { enabled: false },
    })
    // 断言停用成功 200；失败消息带响应体
    assert.equal(disabled.status, 200, `停用门店失败：${JSON.stringify(disabled.body)}`)
  }

  // 用例 7（核心场景）：员工所属门店已停用但账号唯一，前端误传另一家启用门店的 hotelId -> 仍应 200 并返回真实门店
  test('运维所属门店已停用、账号唯一，前端误传另一家启用门店的 hotelId：200 且返回真实门店', async () => {
    // 新建门店（稍后停用）
    const hotel = await createDisabledHotel('停用门店A')
    // 该门店运维账号的唯一用户名
    const username = `ops-disabled-a-${stamp}`
    // 员工必须趁门店还启用时建档（停用后写接口 404），随后再停用门店
    // 趁门店还启用时建档（停用后建员工会 404），随后立即停用门店
    await createStaff(ops, username, hotel.id)
    // 停用该门店
    await disableHotel(hotel.id)

    // 前端从 GET /public/hotels 只能拿到启用门店，于是把 MAIN 当成 hotelId 传了上来
    // 前端从 /public/hotels 只能拿到启用门店，于是把 MAIN 当成 hotelId 传了上来
    const response = await loginRequest({ username, password, hotelId: MAIN })
    // 断言 200：停用门店的员工必须能登录，否则无法重新启用门店（会形成死锁）
    assert.equal(response.status, 200, `停用门店的运维必须能登录：${JSON.stringify(response.body)}`)
    // 断言返回的是账号真实所属门店（停用门店），而不是误传的 MAIN
    assert.equal(response.body.user.hotelId, hotel.id, '返回账号真实所属门店，而不是误传的门店')
    // 断言用户名一致
    assert.equal(response.body.user.username, username)
    // 断言仍签发 CSRF 令牌：登录后必须能做写操作（例如重新启用门店）
    assert.ok(response.body.csrfToken.length > 20, '会话仍要有 CSRF 令牌')
  })

  // 用例 8：同一场景但不传 hotelId -> 200（|M| = 1，无需选门店）
  test('运维所属门店已停用且账号唯一，不传 hotelId：200 并返回真实门店', async () => {
    // 新建门店
    const hotel = await createDisabledHotel('停用门店B')
    // 唯一用户名
    const username = `ops-disabled-b-${stamp}`
    // 建员工
    await createStaff(ops, username, hotel.id)
    // 停用门店
    await disableHotel(hotel.id)

    // 不传 hotelId 登录
    const response = await loginRequest({ username, password })
    // 断言 200；失败消息带响应体
    assert.equal(response.status, 200, JSON.stringify(response.body))
    // 断言返回真实所属门店
    assert.equal(response.body.user.hotelId, hotel.id)
  })

  // 用例 9（回归）：带上正确 hotelId（门店已停用）-> 200，登录不检查门店启用状态
  test('带上正确 hotelId（门店已停用）：200（回归，登录不检查门店启用状态）', async () => {
    // 新建门店
    const hotel = await createDisabledHotel('停用门店C')
    // 唯一用户名
    const username = `ops-disabled-c-${stamp}`
    // 建员工
    await createStaff(ops, username, hotel.id)
    // 停用门店
    await disableHotel(hotel.id)

    // 带上停用门店的 hotelId 登录
    const direct = await loginRequest({ username, password, hotelId: hotel.id })
    // 断言 200；失败消息带响应体
    assert.equal(direct.status, 200, JSON.stringify(direct.body))
    // 断言返回的门店是停用门店自己
    assert.equal(direct.body.user.hotelId, hotel.id)
    // 断言用户名一致
    assert.equal(direct.body.user.username, username)
    // 断言仍签发 CSRF 令牌（否则登录后无法操作，仍然无法启用门店）
    assert.ok(direct.body.csrfToken.length > 20, '仍要签发 CSRF 令牌，否则登录后无法操作')
  })

  // 用例 10：同名账号分布在两家门店（其中一家已停用）且传了第三家不含该账号的门店 -> 400 要求选择门店
  test('同名账号存在于两家门店（其中一家已停用）且传了第三家门店：400 要求选择门店', async () => {
    // 第一家门店（将被停用）
    const first = await createDisabledHotel('同名门店甲')
    // 第二家门店（同样会被停用）
    const second = await createDisabledHotel('同名门店乙')
    // 同名账号的用户名
    const duplicate = `dup-login-${stamp}`
    // 在甲店建账号
    await createStaff(ops, duplicate, first.id)
    // 在乙店建同名同密码账号
    await createStaff(ops, duplicate, second.id)
    // 停用乙店（停用门店的账号仍计入候选）
    await disableHotel(second.id)

    // 传一个不含该账号的启用门店（MAIN）：两家门店的密码都匹配，集合 M 有 2 个元素，
    // 而 MAIN 不在 M 里，无法判断该登哪一家，交给前端选门店（旧口径是 401）
    // 传 MAIN（不含该账号）：两家门店密码都匹配，集合 M 有 2 个元素而 MAIN 不在其中，无法判断该登哪家
    const ambiguous = await loginRequest({ username: duplicate, password, hotelId: MAIN })
    // 断言 400；失败消息带响应体
    assert.equal(ambiguous.status, 400, JSON.stringify(ambiguous.body))
    // 断言错误码 VALIDATION_ERROR
    assert.equal(ambiguous.body.code, 'VALIDATION_ERROR')
    // 断言 fieldErrors.hotelId 给出明确的选店提示
    assert.equal(ambiguous.body.fieldErrors?.hotelId, '该账号在多家门店存在，请选择门店')
    // 断言不返回任何会话信息
    assert.equal('user' in ambiguous.body, false, '不返回任何会话信息')

    // 带上 M 内的门店时唯一命中该门店
    // 带上 M 内的门店时唯一命中该门店
    const scoped = await loginRequest({ username: duplicate, password, hotelId: first.id })
    // 断言 200；失败消息带响应体
    assert.equal(scoped.status, 200, JSON.stringify(scoped.body))
    // 断言会话属于甲店
    assert.equal(scoped.body.user.hotelId, first.id)

    // 不传 hotelId 且同名两家：维持 400 让用户选门店
    // 不传 hotelId 且同名两家：维持 400 让用户选门店
    const noHotel = await loginRequest({ username: duplicate, password })
    // 断言 400
    assert.equal(noHotel.status, 400)
    // 断言错误指向 hotelId 字段
    assert.ok(noHotel.body.fieldErrors?.hotelId)
  })

  // 辅助函数说明（原文保留）：可指定密码、启用状态与角色的建员工工具
  /** 建员工时可指定密码、启用状态与角色：同名跨店、密码不同、运维身份等场景需要。 */
  // 辅助函数 createStaffWith：以运维身份创建员工，字段由入参定制（本文件后面大量复用）
  async function createStaffWith(input: {
    // 用户名（必填）
    username: string
    // 密码（可选，默认用统一 password）
    password?: string
    // 启用状态（可选，默认启用；传 false 用于验证停用账号不进入集合 M）
    enabled?: boolean
    // 角色（可选，默认前台；可传 ops_admin 构造运维账号）
    role?: 'front_desk' | 'manager' | 'ops_admin'
    // 所属门店（可选，默认按 ops 所属门店推断）
    hotelId?: string
  }): Promise<void> {
    // POST /admin/staff
    const response = await ops.request<ErrorBody>('POST', '/admin/staff', {
      // 请求体
      body: {
        // 用户名
        username: input.username,
        // 显示名：由用户名拼接，便于在数据里识别
        displayName: `员工 ${input.username}`,
        // 角色：默认前台（用 ?? 做缺省）
        role: input.role ?? 'front_desk',
        // 启用状态：默认 true
        enabled: input.enabled ?? true,
        // 密码：默认统一常量
        password: input.password ?? password,
        // 可选追加 hotelId
        ...(input.hotelId === undefined ? {} : { hotelId: input.hotelId }),
      },
    })
    // 断言创建成功 201；失败消息带响应体
    assert.equal(response.status, 201, `创建员工失败：${JSON.stringify(response.body)}`)
  }

  // 用例 11：停用门店的运维 + 启用门店有同名但密码不同的员工 -> 传启用门店 hotelId 仍登录停用门店（回归死锁场景）
  test('运维所属门店停用 + 启用门店有同名员工（密码不同）：传启用门店 hotelId 仍登录停用门店', async () => {
    // 新建门店（随后停用）
    const hotel = await createDisabledHotel('同名停用门店D')
    // 两个账号共用的用户名
    const username = `ops-shadowed-d-${stamp}`
    // 停用门店运维的密码
    const opsPassword = 'DisabledOps@2026'
    // 停用门店的运维本人（稍后门店会被停用）
    // 创建停用门店的运维账号（稍后门店会被停用）
    await createStaffWith({ username, password: opsPassword, hotelId: hotel.id })
    // 在唯一启用门店里创建同名、但密码不同的前台——登录页自动提交的正是这家，旧口径会把运维登成前台
    // 唯一启用门店里恰好有同名、密码不同的员工：登录页自动提交的正是这家
    // 门户前台密码（与运维密码不同，因此不进入集合 M）
    await createStaffWith({ username, password: 'MainDesk@2026', hotelId: MAIN })
    // 停用运维所属门店
    await disableHotel(hotel.id)

    // 用运维密码 + 启用门店 hotelId 登录
    const response = await loginRequest({ username, password: opsPassword, hotelId: MAIN })
    // 断言 200
    assert.equal(
      // 期望状态码
      response.status,
      // 实际状态码
      200,
      // 断言消息：同名但密码不匹配的启用门店不能挡住停用门店的运维
      `同名但不匹配密码的启用门店不能挡住停用门店的运维：${JSON.stringify(response.body)}`,
    )
    // 断言返回的是账号真实所属门店（停用门店）
    assert.equal(response.body.user.hotelId, hotel.id, '返回账号真实所属门店（停用门店）')
    // 断言用户名一致
    assert.equal(response.body.user.username, username)
    // 断言仍签发 CSRF 令牌（后续才能重新启用门店）
    assert.ok(response.body.csrfToken.length > 20, '会话仍要有 CSRF 令牌')
  })

  // 用例 12：同一场景但省略 hotelId -> 200（不再因为「同名多家」一律 400）
  test('同上但省略 hotelId：200（不再因为同名多家一律 400）', async () => {
    // 新建门店
    const hotel = await createDisabledHotel('同名停用门店E')
    // 共用用户名
    const username = `ops-shadowed-e-${stamp}`
    // 运维密码
    const opsPassword = 'DisabledOps2@2026'
    // 停用门店的运维账号
    await createStaffWith({ username, password: opsPassword, hotelId: hotel.id })
    // 启用门店的同名但不匹配密码的账号
    await createStaffWith({ username, password: 'MainDesk2@2026', hotelId: MAIN })
    // 停用运维所属门店
    await disableHotel(hotel.id)

    // 不传 hotelId 登录
    const response = await loginRequest({ username, password: opsPassword })
    // 断言 200；失败消息带响应体
    assert.equal(response.status, 200, JSON.stringify(response.body))
    // 断言返回的是密码唯一匹配的那家门店
    assert.equal(response.body.user.hotelId, hotel.id, '只有一家门店的密码匹配，无需选店')
    // 断言仍签发 CSRF 令牌
    assert.ok(response.body.csrfToken.length > 20)
  })

  // 用例 13：同名两家（一家停用）且密码相同、省略 hotelId -> 仍 400 要求选择门店（不能替用户猜）
  test('同名两家（一家停用）且密码相同：省略 hotelId 仍 400 要求选择门店', async () => {
    // 新建门店（将被停用）
    const hotel = await createDisabledHotel('同名同密码门店F')
    // 共用用户名
    const username = `same-password-f-${stamp}`
    // 在停用门店创建同名同密码账号
    await createStaffWith({ username, password: 'SamePassword@2026', hotelId: hotel.id })
    // 在启用门店创建同名同密码账号
    await createStaffWith({ username, password: 'SamePassword@2026', hotelId: MAIN })
    // 停用第一家门店
    await disableHotel(hotel.id)

    // 停用门店的账号也计入候选：不能因为「只有一家门店」就替用户猜
    // 停用门店的账号也计入候选：不能因为「只剩一家启用门店」就替用户猜
    const response = await loginRequest({ username, password: 'SamePassword@2026' })
    // 断言 400；失败消息带响应体
    assert.equal(response.status, 400, JSON.stringify(response.body))
    // 断言错误码 VALIDATION_ERROR
    assert.equal(response.body.code, 'VALIDATION_ERROR')
    // 断言 fieldErrors.hotelId 给出选店提示
    assert.equal(response.body.fieldErrors?.hotelId, '该账号在多家门店存在，请选择门店')

    // 指定门店即可登录该店的账号
    // 指定门店即可登录该店的账号
    const scoped = await loginRequest({
      // 用户名
      username,
      // 相同密码
      password: 'SamePassword@2026',
      // 指定停用门店
      hotelId: hotel.id,
    })
    // 断言 200；失败消息带响应体
    assert.equal(scoped.status, 200, JSON.stringify(scoped.body))
    // 断言会话属于指定的门店
    assert.equal(scoped.body.user.hotelId, hotel.id)
  })

  // 用例 14：同名两家、密码只匹配其中一家 -> 200（集合只有一个元素，无需选门店）
  test('同名两家、密码只匹配其中一家：200（不需要选门店）', async () => {
    // 新建门店（将被停用）
    const hotel = await createDisabledHotel('同名异密码门店G')
    // 共用用户名
    const username = `diff-password-g-${stamp}`
    // 主门店账号：密码 A
    await createStaffWith({ username, password: 'FrontDeskG@2026', hotelId: MAIN })
    // 停用门店账号：密码 B
    await createStaffWith({ username, password: 'RiversideG@2026', hotelId: hotel.id })
    // 停用第二家门店
    await disableHotel(hotel.id)

    // 编造不出重复密码就能唯一定位：登录的是停用门店的运维
    // 用密码 B 登录：只匹配停用门店那一个账号
    const response = await loginRequest({ username, password: 'RiversideG@2026' })
    // 断言 200；失败消息带响应体
    assert.equal(response.status, 200, JSON.stringify(response.body))
    // 断言登录的就是密码唯一匹配的账号（停用门店）
    assert.equal(response.body.user.hotelId, hotel.id, '密码唯一匹配的账号就是答案')
    // 断言用户名一致
    assert.equal(response.body.user.username, username)
  })

  // 用例 15：同名账号密码全不匹配 -> 401 INVALID_CREDENTIALS，且不泄露账号分布
  test('同名账号密码全不匹配：401 INVALID_CREDENTIALS（不泄露账号分布）', async () => {
    // 新建门店（将被停用）
    const hotel = await createDisabledHotel('同名错密码门店H')
    // 共用用户名
    const username = `wrong-password-h-${stamp}`
    // 主门店账号
    await createStaffWith({ username, password: 'FirstH@2026', hotelId: MAIN })
    // 停用门店账号
    await createStaffWith({ username, password: 'SecondH@2026', hotelId: hotel.id })
    // 停用门店
    await disableHotel(hotel.id)

    // 用不匹配任何账号的密码登录
    const wrong = await loginRequest({ username, password: 'NotThePassword@2026' })
    // 断言 401；失败消息带响应体
    assert.equal(wrong.status, 401, JSON.stringify(wrong.body))
    // 断言错误码 INVALID_CREDENTIALS（与「账号不存在」同码，防账号枚举）
    assert.equal(wrong.body.code, 'INVALID_CREDENTIALS')
    // 断言不返回任何会话信息
    assert.equal('user' in wrong.body, false, '不返回任何会话信息')

    // 指定门店也一样：该门店候选密码不匹配后不再另判品牌，全部门店都不匹配即 401
    // 指定门店也一样：该门店候选密码不匹配后不再另判，全部门店都不匹配即 401
    const scopedWrong = await loginRequest({
      // 用户名
      username,
      // 同样错误的密码
      password: 'NotThePassword@2026',
      // 合法门店 id
      hotelId: MAIN,
    })
    // 断言 401；失败消息带响应体
    assert.equal(scopedWrong.status, 401, JSON.stringify(scopedWrong.body))
    // 断言错误码 INVALID_CREDENTIALS
    assert.equal(scopedWrong.body.code, 'INVALID_CREDENTIALS')
  })

  // 用例 16（回归）：停用账号（enabled=0）即使密码正确也 401，且不进入集合 M
  test('停用账号（enabled=0）即使密码正确：401（回归）', async () => {
    // 停用账号的唯一用户名
    const username = `disabled-staff-${stamp}`
    // 创建一个 enabled: false 的账号（密码正确但账号被停用）
    await createStaffWith({ username, password: 'DisabledStaff@2026', enabled: false, hotelId: MAIN })

    // 用正确密码登录
    const response = await loginRequest({ username, password: 'DisabledStaff@2026' })
    // 断言 401；失败消息带响应体
    assert.equal(response.status, 401, JSON.stringify(response.body))
    // 断言错误码 INVALID_CREDENTIALS
    assert.equal(response.body.code, 'INVALID_CREDENTIALS')
    // 断言停用账号不能建立会话（响应里没有 user）
    assert.equal('user' in response.body, false, '停用账号不能建立会话')

    // 指定门店后再试（验证门店参数不会绕过停用校验）
    const scoped = await loginRequest({
      // 用户名
      username,
      // 正确密码
      password: 'DisabledStaff@2026',
      // 正确的门店 id
      hotelId: MAIN,
    })
    // 断言 401：指定门店同样不放行
    assert.equal(scoped.status, 401, '指定门店同样不放行')
    // 断言错误码 INVALID_CREDENTIALS
    assert.equal(scoped.body.code, 'INVALID_CREDENTIALS')
  })

  // 第二组文件级说明（原文保留）：历史死锁缺陷与集合判定的修复口径
  /**
   * 历史缺陷：旧口径是「指定门店命中即登录」。
   * 停用门店的运维持有与唯一启用门店前台相同的用户名与密码时，登录页会
   * 自动提交启用门店的 `hotelId`，于是运维被登录成前台会话，
   * 再也进不了自己的门店去重新启用它（死锁）。
   *
   * 修复后先算出「密码匹配且 `enabled=1`」的集合 M，再按 |M| 决定：
   * 0 → 401；1 → 直接登录；>1 → 只有 `hotelId` 命中 M 中恰好一个才登录，否则 400。
   */
  // 嵌套测试组：同名同密码的集合判定（核心诉求是「运维不能登进别人门店的会话」）
  describe('同名同密码的集合判定（运维不能登进别人门店的会话）', () => {
    /** 造一对同名同密码的账号：停用门店的运维 + 启用门店（MAIN）的前台。 */
    // 集合场景的账号序号计数器：用于生成不重复的用户名
    let setAccountCounter = 0
    // 辅助函数 duplicatedOpsAccount：造一对「同名同密码」的账号——停用门店的 ops_admin + 启用门店 MAIN 的前台
    async function duplicatedOpsAccount(label: string): Promise<{
      // 返回：新建的门店 + 用户名 + 密码（供用例继续操作）
      hotel: HotelItem
      // hotel：被停用的门店（其运维账号归属这里）
      username: string
      // username：两个账号共用的用户名
      password: string
    // password：两个账号共用的密码（同密码是 |M| = 2 的前提）
    }> {
      // 新建门店（随后停用）
      const hotel = await createDisabledHotel(label)
      // 序号自增，保证每次调用用户名不同
      setAccountCounter += 1
      // 账号只允许字母、数字、点、下划线与连字符，因此不用中文 label 拼账号
      // 用户名只允许字母、数字、点、下划线与连字符，因此不用中文 label 拼账号
      const username = `same-set-${stamp}-${setAccountCounter}`
      // 密码带时间戳，避免与其它用例的账号混淆
      const accountPassword = `SetPassword@${stamp}`
      // 员工必须趁门店还启用时建档，之后才能停用门店
      // 员工必须趁门店还启用时建档（停用后再建会 404）
      await createStaffWith({
        // 用户名
        username,
        // 共用密码
        password: accountPassword,
        // 角色：运维管理员（本例中被误登录的受害方）
        role: 'ops_admin',
        // 归属停用门店
        hotelId: hotel.id,
      })
      // 在启用门店创建同名同密码的前台（登录页会优先提交这家）
      await createStaffWith({
        // 同一用户名
        username,
        // 同一密码，因此集合 M 会包含两个元素
        password: accountPassword,
        // 角色：前台
        role: 'front_desk',
        // 归属启用门店 MAIN
        hotelId: MAIN,
      })
      // 停用运维所属门店，制造「运维的门店已停用」这一前提
      await disableHotel(hotel.id)
      // 返回造好的三元组
      return { hotel, username, password: accountPassword }
    }

    // 用例 17：不传 hotelId 且 |M| = 2 -> 400，不替用户猜门店
    test('不传 hotelId：|M| = 2 → 400 VALIDATION_ERROR，不替用户猜门店', async () => {
      // 造一对同名同密码账号
      const { username, password: accountPassword } = await duplicatedOpsAccount('集合门店I')

      // 不传 hotelId 登录
      const response = await loginRequest({ username, password: accountPassword })
      // 断言 400；失败消息带响应体
      assert.equal(response.status, 400, JSON.stringify(response.body))
      // 断言错误码 VALIDATION_ERROR
      assert.equal(response.body.code, 'VALIDATION_ERROR')
      // 断言选店提示文案
      assert.equal(response.body.fieldErrors?.hotelId, '该账号在多家门店存在，请选择门店')
      // 断言集合有多个匹配时不建立任何会话
      assert.equal('user' in response.body, false, '集合有多个匹配时不建立任何会话')
    })

    // 用例 18（核心回归）：传停用门店 hotelId -> 200 且是运维会话，能重新启用自己的门店
    test('传停用门店 hotelId：200 且是运维会话，能重新启用自己的门店', async () => {
      // 造一对同名同密码账号（返回门店、用户名、密码）
      const { hotel, username, password: accountPassword } = await duplicatedOpsAccount(
        // 标签（拼进门店名）
        '集合门店J',
      )

      // 用停用门店的 hotelId 登录
      const response = await loginRequest({
        // 用户名
        username,
        // 密码
        password: accountPassword,
        // hotelId 命中集合里的停用门店账号
        hotelId: hotel.id,
      })
      // 断言 200；失败消息带响应体
      assert.equal(response.status, 200, JSON.stringify(response.body))
      // 断言登录的是停用门店的运维自己
      assert.equal(response.body.user.hotelId, hotel.id, '登录的是停用门店的运维自己')
      // 断言角色为 ops_admin（旧缺陷下这里会变成 front_desk，运维无法启用门店）
      assert.equal(response.body.user.role, 'ops_admin')
      // 断言仍签发 CSRF 令牌
      assert.ok(response.body.csrfToken.length > 20)

      // 会话可用：能看到全部门店，并能把自己那家重新启用（旧缺陷下这里会是前台会话被拒）
      // 断言说明 + 复用 anonymous 客户端：把刚登录得到的 CSRF 令牌注入，模拟继续用这个会话操作
      anonymous.csrfToken = response.body.csrfToken
      // 用该会话读取全部门店列表（运维应当能看到所有门店）
      const hotels = await anonymous.request<{ items: HotelItem[] }>('GET', '/admin/hotels')
      // 断言 200；失败消息带响应体
      assert.equal(hotels.status, 200, JSON.stringify(hotels.body))
      // 断言列表里能看见自己那家（停用的）门店
      assert.ok(hotels.body.items.some((item) => item.id === hotel.id))

      // 用该会话把停用门店重新启用：这是整个修复要保障的闭环
      const reenabled = await anonymous.request<HotelItem>('PATCH', `/admin/hotels/${hotel.id}`, {
        // 只提交 enabled: true
        body: { enabled: true },
      })
      // 断言 200：运维必须能重新启用门店，否则门店被停用后永久无法恢复
      assert.equal(reenabled.status, 200, `运维必须能重新启用门店：${JSON.stringify(reenabled.body)}`)
      // 断言回显 enabled 为 true
      assert.equal(reenabled.body.enabled, true)
    })

    // 用例 19：传启用门店 hotelId -> 200 且登录的是该门店的同名前台（集合内唯一命中）
    test('传启用门店 hotelId：200 且登录的是该门店同名前台（集合内唯一命中）', async () => {
      // 造一对同名同密码账号
      const { username, password: accountPassword } = await duplicatedOpsAccount('集合门店K')

      // 用启用门店 MAIN 的 hotelId 登录
      const response = await loginRequest({
        // 用户名
        username,
        // 密码
        password: accountPassword,
        // hotelId 命中集合里的启用门店账号
        hotelId: MAIN,
      })
      // 断言 200；失败消息带响应体
      assert.equal(response.status, 200, JSON.stringify(response.body))
      // 断言会话门店为 MAIN
      assert.equal(response.body.user.hotelId, MAIN, 'hotelId 命中集合里的启用门店前台')
      // 断言角色为 front_desk：集合内唯一命中的那个账号被选中
      assert.equal(response.body.user.role, 'front_desk')
      // 断言用户名一致
      assert.equal(response.body.user.username, username)
    })

    // 用例 20：同名但密码不同 -> 无论传哪家门店的 hotelId，都登录到密码匹配的那个账号
    test('同名不同密码：传任意门店（含不含该账号的门店）都登录到密码所属账号', async () => {
      // 新建门店（将被停用）
      const hotel = await createDisabledHotel('集合门店L')
      // 共用用户名
      const username = `diff-set-l-${stamp}`
      // 创建停用门店的运维账号（密码 OpsL-...）
      await createStaffWith({
        // 用户名
        username,
        // 运维密码
        password: `OpsL-${stamp}`,
        // 角色：运维
        role: 'ops_admin',
        // 归属停用门店
        hotelId: hotel.id,
      })
      // 创建启用门店的前台账号（密码 DeskL-...，与前一个不同）
      await createStaffWith({ username, password: `DeskL-${stamp}`, hotelId: MAIN })
      // 停用运维所属门店
      await disableHotel(hotel.id)

      // 传启用门店（密码不匹配）→ 集合只有一个元素，登录停用门店的运维
      // 传启用门店（该门店的账号密码不匹配）-> 集合只有一个元素，应登录停用门店的运维
      const wrongScope = await loginRequest({
        // 用户名
        username,
        // 运维密码
        password: `OpsL-${stamp}`,
        // 启用门店的 hotelId
        hotelId: MAIN,
      })
      // 断言 200；失败消息带响应体
      assert.equal(wrongScope.status, 200, JSON.stringify(wrongScope.body))
      // 断言登录的是停用门店的运维
      assert.equal(wrongScope.body.user.hotelId, hotel.id)

      // 传第三家门店（根本不含该账号）→ 同样按集合唯一匹配登录
      // 传第三家门店（根本不含该账号）-> 同样按集合唯一匹配登录
      const thirdScope = await loginRequest({
        // 用户名
        username,
        // 运维密码
        password: `OpsL-${stamp}`,
        // 河畔分店的 hotelId
        hotelId: RIVERSIDE,
      })
      // 断言 200；失败消息带响应体
      assert.equal(thirdScope.status, 200, JSON.stringify(thirdScope.body))
      // 断言仍是停用门店的运维
      assert.equal(thirdScope.body.user.hotelId, hotel.id)

      // 反过来：传停用门店但用前台的密码 → 登录到启用门店的前台
      // 反过来：传停用门店但用前台的密码 -> 登录到启用门店的前台
      const frontDesk = await loginRequest({
        // 用户名
        username,
        // 前台密码
        password: `DeskL-${stamp}`,
        // 停用门店的 hotelId（不影响结果）
        hotelId: hotel.id,
      })
      // 断言 200；失败消息带响应体
      assert.equal(frontDesk.status, 200, JSON.stringify(frontDesk.body))
      // 断言登录的是启用门店的前台（密码决定账号，hotelId 只做消歧）
      assert.equal(frontDesk.body.user.hotelId, MAIN)
      // 断言角色为 front_desk
      assert.equal(frontDesk.body.user.role, 'front_desk')
    })

    // 用例 21：停用账号（enabled=0）即使同名同密码也不计入集合 -> |M| = 1，直接登录
    test('停用账号（enabled=0）同名同密码不计入集合：|M| = 1 仍可直接登录', async () => {
      // 新建门店（将被停用）
      const hotel = await createDisabledHotel('集合门店M')
      // 共用用户名
      const username = `disabled-same-m-${stamp}`
      // 共用密码
      const accountPassword = `DisabledSet@${stamp}`
      // 创建停用门店的运维账号（启用状态，稍后门店被停用）
      await createStaffWith({
        // 用户名
        username,
        // 密码
        password: accountPassword,
        // 角色：运维
        role: 'ops_admin',
        // 归属停用门店
        hotelId: hotel.id,
      })
      // 启用门店里同名同密码但已被停用的账号：参与密码校验，但不进入集合 M
      // 启用门店里同名同密码但被停用的账号：参与密码校验，但不进入集合 M
      await createStaffWith({
        // 同一用户名
        username,
        // 同一密码（密码校验会通过）
        password: accountPassword,
        // 关键：enabled: false，因此不进集合
        enabled: false,
        // 归属启用门店
        hotelId: MAIN,
      })
      // 停用运维所属门店
      await disableHotel(hotel.id)

      // 不传 hotelId 登录：|M| 仍是 1，应直接登录成功
      const response = await loginRequest({ username, password: accountPassword })
      // 断言 200；失败消息带响应体
      assert.equal(response.status, 200, JSON.stringify(response.body))
      // 断言登录的是停用门店的运维（停用账号不参与集合判定，因此不产生歧义）
      assert.equal(response.body.user.hotelId, hotel.id, '停用账号不参与集合判定')
      // 断言角色为 ops_admin
      assert.equal(response.body.user.role, 'ops_admin')
    })
  })
})
