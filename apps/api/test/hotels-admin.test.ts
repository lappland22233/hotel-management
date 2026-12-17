/*
 * 测试文件：apps/api/test/hotels-admin.test.ts
 * 测试目标：验证门店（酒店）主数据的新建与编辑能力，权限点为 hotel:manage，仅 ops_admin（运维管理员）持有。
 * 覆盖场景：
 *   1) 新建：201，id 由服务端生成（不接受客户端指定），各字段原样回显，新门店立刻出现在运维门店列表；
 *   2) 编辑：PATCH 200，只更新请求体中提供的字段，未提供的字段（地址、时区、启用状态）保持原值；
 *   3) 严格字段校验：非法时区（IANA 不存在）、小写币种、纯空白名称、携带未知字段 id -> 400 VALIDATION_ERROR 并指出字段，
 *      POST 与 PATCH 两条路径都要被校验覆盖；
 *   4) 鉴权：经理无 hotel:manage -> 403 FORBIDDEN；未登录 -> 401；
 *   5) 编辑不存在的门店 -> 404 NOT_FOUND；
 *   6) 业务不变量：不允许停用「最后一家启用门店」-> 409 INVALID_STATE，且失败后该门店仍启用、公开门户仍有门店可订。
 * 约定：本文件仅补充中文注释，未改动任何测试代码、断言值与用例名称。
 */
// 引入 Node 内置断言（strict 变体）
import assert from 'node:assert/strict'
// 引入 node:test 的钩子与用例声明
import { after, before, describe, test } from 'node:test'

// 引入测试支撑工具：客户端工厂、登录、幂等键生成、隔离环境准备/清理、真实服务启动
import { createClient, login, nextIdempotencyKey, prepareEnv, removeEnvDir, startServer } from './support.ts'
// 以 type-only 方式引入 Client 类型用于变量标注
import type { Client } from './support.ts'

// 统一错误响应体形状
interface ErrorBody {
  // code：错误码（VALIDATION_ERROR / FORBIDDEN / NOT_FOUND / INVALID_STATE）
  code: string
  // message：提示文案
  message: string
  // fieldErrors：字段级错误映射，用于断言「是哪个字段校验失败」
  fieldErrors?: Record<string, string>
}

// 门店响应体形状
interface Hotel {
  // id：门店主键，新建时由服务端生成（长度 >= 16，通常是带前缀的随机 id）
  id: string
  // name：门店名称，必须非空白
  name: string
  // address：地址，可为空串
  address: string
  // timeZone：IANA 时区名（如 Asia/Shanghai），决定该门店的「今天」与入住/离店日期口径
  timeZone: string
  // currency：门店本位币（ISO 三位大写），用于报表折算
  currency: string
  // enabled：是否启用；停用后不再出现在公开门户，也无法被选择下订
  enabled: boolean
}

// 主门店常量（种子数据）
const MAIN = 'hotel-main'
// 河畔分店常量（种子数据）
const RIVERSIDE = 'hotel-riverside'

// 文件级说明（原文保留）：权限点与覆盖范围
/**
 * 门店新建与编辑（`hotel:manage`，仅运维管理员）。
 *
 * 覆盖：201/200 的字段回显与服务端生成 id、严格字段校验（时区/币种/非空/未知字段）、
 * 经理 403、PATCH 不存在 404，以及「不能停用最后一家启用门店」的 409。
 */
// 主测试组：新建/编辑/校验/鉴权/业务不变量，全部通过真实 HTTP 接口验证
describe('门店新建与编辑', () => {
  // dir：本次测试的隔离临时目录
  let dir = ''
  // close：HTTP 服务关闭函数
  let close: () => Promise<void>
  // baseUrl：随机端口服务根地址
  let baseUrl = ''
  // ops：运维管理员客户端（唯一拥有 hotel:manage 的角色）
  let ops: Client
  // manager：酒店经理客户端（有日常运营权限，但没有门店主数据管理权限）
  let manager: Client
  // anonymous：未登录客户端，用于验证 401
  let anonymous: Client
  // createdId：用例 1 新建门店的 id，后续用例复用它做编辑/停用（跨用例传递的状态）
  let createdId = ''

  // 运行时间戳后缀：拼进门店名称，避免多次运行/并行测试时名称重复
  const stamp = `${Date.now()}`

  // before：一次性环境准备 + 三种身份客户端
  before(async () => {
    // 创建隔离临时目录并注入数据库等环境变量
    dir = prepareEnv()
    // 并行动态导入应用、迁移器与种子脚本（须在环境变量设置后执行）
    const [{ createApp }, { runMigrations }, { seedDemoData }] = await Promise.all([
      // createApp：装配中间件（鉴权/CSRF/校验）与路由
      import('../src/app.ts'),
      // runMigrations：建表，含 hotels 表与其约束
      import('../src/db/migrate.ts'),
      // seedDemoData：写入 hotel-main（启用）、hotel-riverside（启用，带一条待入住预订）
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

    // 运维客户端（可管理门店主数据）
    ops = createClient(baseUrl)
    // 登录运维并断言成功，否则后续 403/201 的对比失去意义
    assert.equal((await login(ops, 'ops', 'OpsAdmin@2026')).status, 200)
    // 经理客户端（用于验证缺权限时被拒）
    manager = createClient(baseUrl)
    // 登录经理并断言成功（401 与 403 的区分依赖「已登录」这个前提）
    assert.equal((await login(manager, 'manager', 'Manager@2026')).status, 200)
    // 未登录客户端（无会话，用于验证鉴权前置）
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

  // 用例 1：运维新建门店 -> 201，id 服务端生成，字段原样回显，并立即出现在门店列表
  test('运维新建门店：201，id 由服务端生成，字段原样回显', async () => {
    // 以运维身份 POST /admin/hotels 新建门店
    const response = await ops.request<Hotel>('POST', '/admin/hotels', {
      // 请求体：门店主数据（不含 id，id 由服务端生成）
      body: {
        // 名称带时间戳保证唯一
        name: `新建门店-${stamp}`,
        // 地址
        address: '测试大道 88 号',
        // 合法 IANA 时区（中国大陆门店）
        timeZone: 'Asia/Shanghai',
        // 本位币：人民币
        currency: 'CNY',
        // 新建即启用，才能出现在公开门户
        enabled: true,
      },
    })
    // 断言 201 Created；断言消息带响应体 JSON，失败时可直接看到校验错误详情
    assert.equal(response.status, 201, JSON.stringify(response.body))
    // 断言 id 长度 >= 16：证明 id 由服务端生成且足够随机，避免短 id 可被猜测或撞号
    assert.ok(response.body.id.length >= 16, 'id 由服务端生成')
    // 断言名称原样回显（没有被裁剪或改写）
    assert.equal(response.body.name, `新建门店-${stamp}`)
    // 断言地址原样回显
    assert.equal(response.body.address, '测试大道 88 号')
    // 断言时区原样回显（大小写与写法都不能被规范化破坏）
    assert.equal(response.body.timeZone, 'Asia/Shanghai')
    // 断言币种原样回显（大写 ISO 代码）
    assert.equal(response.body.currency, 'CNY')
    // 断言启用状态为 true
    assert.equal(response.body.enabled, true)
    // 记住新门店 id，供后续编辑/停用用例使用
    createdId = response.body.id

    // 新门店立刻出现在运维的门店列表里
    // 读取运维的门店列表，验证新门店已持久化并可被管理端看到
    const list = await ops.request<{ items: Hotel[] }>('GET', '/admin/hotels')
    // 断言列表请求成功
    assert.equal(list.status, 200)
    // 断言列表中存在刚创建的 id：若列表走了缓存或过滤条件错误，这里会失败
    assert.ok(list.body.items.some((item) => item.id === createdId))
  })

  // 用例 2：PATCH 是部分更新——只改提供的字段，未提供的必须保持原值
  test('运维编辑门店：200，只改提供的字段', async () => {
    // 只提交 name 与 currency 两个字段
    const response = await ops.request<Hotel>('PATCH', `/admin/hotels/${createdId}`, {
      // 改名 + 换成日元（故意同时改两个字段）
      body: { name: `改名门店-${stamp}`, currency: 'JPY' },
    })
    // 断言 200；断言消息带响应体便于排查校验失败
    assert.equal(response.status, 200, JSON.stringify(response.body))
    // 断言 id 不变：PATCH 不能因为更新而重建资源
    assert.equal(response.body.id, createdId)
    // 断言名称已更新
    assert.equal(response.body.name, `改名门店-${stamp}`)
    // 断言币种已更新
    assert.equal(response.body.currency, 'JPY')
    // 断言未提供的 address 保持原值：若被写成空串/undefined，说明实现是「整体替换」而非部分更新
    assert.equal(response.body.address, '测试大道 88 号', '未提供的字段保持原值')
    // 断言未提供的 timeZone 未被清空（时区被清空会导致该门店日期口径崩坏）
    assert.equal(response.body.timeZone, 'Asia/Shanghai')
    // 断言 enabled 仍为 true，未因部分更新被重置
    assert.equal(response.body.enabled, true)
  })

  // 用例 3：严格字段校验——提交路径与更新路径都要拒绝非法值，并精确指出字段
  test('字段校验：非法时区、小写币种、空名称与未知字段都返回 400', async () => {
    // 子场景 3.1：不存在的 IANA 时区（POST）
    const badTimeZone = await ops.request<ErrorBody>('POST', '/admin/hotels', {
      // 请求体
      body: {
        // 名称合法，把问题隔离到时区上
        name: '非法时区门店',
        // 地址允许为空串（不是必填强校验点）
        address: '',
        // 火星时区：IANA 数据库不存在，必须拒绝
        timeZone: 'Mars/Olympus',
        // 币种合法
        currency: 'CNY',
        // 启用
        enabled: true,
      },
    })
    // 断言 400：非法时区不能落库，否则该门店的所有日期计算都会出错
    assert.equal(badTimeZone.status, 400)
    // 断言错误码 VALIDATION_ERROR
    assert.equal(badTimeZone.body.code, 'VALIDATION_ERROR')
    // 断言错误定位到 timeZone 字段
    assert.ok(badTimeZone.body.fieldErrors?.timeZone)

    // 子场景 3.2：PATCH 路径同样要校验时区（避免「新建时校验、更新时绕过」的漏洞）
    const patchBadTimeZone = await ops.request<ErrorBody>('PATCH', `/admin/hotels/${createdId}`, {
      // 只提交非法时区
      body: { timeZone: 'Not/AZone' },
    })
    // 断言 400
    assert.equal(patchBadTimeZone.status, 400)
    // 断言错误指向 timeZone 字段
    assert.ok(patchBadTimeZone.body.fieldErrors?.timeZone)

    // 子场景 3.3：币种必须是大写 ISO 代码，小写 cny 应被拒（否则同一币种会出现多种写法，报表聚合出错）
    const lowerCurrency = await ops.request<ErrorBody>('POST', '/admin/hotels', {
      // 请求体
      body: {
        // 名称合法
        name: '小写币种门店',
        // 地址空串
        address: '',
        // 时区合法
        timeZone: 'Asia/Shanghai',
        // 故意用小写币种
        currency: 'cny',
        // 启用
        enabled: true,
      },
    })
    // 断言 400
    assert.equal(lowerCurrency.status, 400)
    // 断言错误指向 currency 字段
    assert.ok(lowerCurrency.body.fieldErrors?.currency)

    // 子场景 3.4：名称不能是纯空白（trim 后为空应视为未填）
    const emptyName = await ops.request<ErrorBody>('POST', '/admin/hotels', {
      // 请求体
      body: {
        // 三个空格：视觉上「填了」，实际是空名称
        name: '   ',
        // 地址空串
        address: '',
        // 时区合法
        timeZone: 'Asia/Shanghai',
        // 币种合法
        currency: 'CNY',
        // 启用
        enabled: true,
      },
    })
    // 断言 400
    assert.equal(emptyName.status, 400)
    // 断言错误指向 name 字段（说明服务端做了 trim 后判空）
    assert.ok(emptyName.body.fieldErrors?.name)

    // 子场景 3.5：携带未知字段 id 应被拒绝（严格 schema，防止客户端伪造主键或注入未定义字段）
    const unknownField = await ops.request<ErrorBody>('POST', '/admin/hotels', {
      // 请求体
      body: {
        // 名称合法
        name: '未知字段门店',
        // 地址空串
        address: '',
        // 时区合法
        timeZone: 'Asia/Shanghai',
        // 币种合法
        currency: 'CNY',
        // 启用
        enabled: true,
        // 关键：尝试自带 id（若被接受，攻击者可覆盖/预测主键）
        id: 'self-chosen-id',
      },
    })
    // 断言 400：id 必须由服务端生成，不接受客户端指定
    assert.equal(unknownField.status, 400, 'id 由服务端生成，不接受客户端指定')
    // 断言错误码 VALIDATION_ERROR（未知字段属严格校验失败）
    assert.equal(unknownField.body.code, 'VALIDATION_ERROR')
  })

  // 用例 4：权限边界——经理缺 hotel:manage 应 403；未登录应 401（先鉴认身份，再判权限）
  test('经理没有 hotel:manage：新建与编辑都返回 403', async () => {
    // 经理尝试新建门店
    const created = await manager.request<ErrorBody>('POST', '/admin/hotels', {
      // 请求体本身完全合法，确保被拒原因只能是权限
      body: {
        // 名称
        name: '经理尝试新建',
        // 地址空串
        address: '',
        // 合法时区
        timeZone: 'Asia/Shanghai',
        // 合法币种
        currency: 'CNY',
        // 启用
        enabled: true,
      },
    })
    // 断言 403：身份已认证但缺少 hotel:manage 权限点
    assert.equal(created.status, 403)
    // 断言错误码 FORBIDDEN
    assert.equal(created.body.code, 'FORBIDDEN')

    // 经理尝试修改主门店名称（写接口同样受权限约束）
    const patched = await manager.request<ErrorBody>('PATCH', `/admin/hotels/${MAIN}`, {
      // 只提交名称
      body: { name: '经理尝试改名' },
    })
    // 断言 403
    assert.equal(patched.status, 403)
    // 断言错误码 FORBIDDEN
    assert.equal(patched.body.code, 'FORBIDDEN')

    // 未登录客户端尝试新建门店
    const unauthenticated = await anonymous.request<ErrorBody>('POST', '/admin/hotels', {
      // 请求体同样合法，确保拒绝原因只能是「没有会话」
      body: {
        // 名称
        name: '未登录尝试新建',
        // 地址空串
        address: '',
        // 合法时区
        timeZone: 'Asia/Shanghai',
        // 合法币种
        currency: 'CNY',
        // 启用
        enabled: true,
      },
    })
    // 断言 401：未认证用 401，与「已认证但无权限」的 403 严格区分
    assert.equal(unauthenticated.status, 401)
  })

  // 用例 5：编辑不存在的门店 -> 404 NOT_FOUND（不能静默成功或创建新记录）
  test('编辑不存在的门店返回 404', async () => {
    // 用一个不存在的门店 id 发 PATCH
    const response = await ops.request<ErrorBody>('PATCH', '/admin/hotels/hotel-missing', {
      // 随便提交一个合法字段
      body: { name: '不存在' },
    })
    // 断言 404：资源不存在应明确告知，前端据此提示「门店已被删除」
    assert.equal(response.status, 404)
    // 断言错误码 NOT_FOUND，便于前端做差异化处理
    assert.equal(response.body.code, 'NOT_FOUND')
  })

  // 用例 6：业务不变量——系统必须始终保留至少一家启用门店，否则公开门户无店可订
  test('停用最后一家启用门店返回 409 INVALID_STATE', async () => {
    // 河畔分店还有一条演示用的待入住预订：按新语义必须先结清（取消）才能停用
    // 前置：河畔分店还有待入住预订，按新语义必须先结清（取消）才能停用
    const settled = await ops.request('POST', '/admin/reservations/reservation-riverside-reserved/cancel', {
      // 取消该预订时通过 body 指定 hotelId，把操作作用域锁到河畔分店
      body: { hotelId: RIVERSIDE },
      // 取消属写操作，带幂等键防止网络重试造成重复取消
      idempotencyKey: nextIdempotencyKey('hotels-admin-settle'),
    })
    // 断言结清成功 200；失败时把响应体打出来，便于定位是哪条业务规则拦住了
    assert.equal(settled.status, 200, `结清河畔分店预订失败：${JSON.stringify(settled.body)}`)

    // 先把新建的门店与河畔分店停用，只留 hotel-main 一家启用
    // 依次停用「新建门店」与「河畔分店」，此时只剩 hotel-main 一家启用
    for (const id of [createdId, RIVERSIDE]) {
      // PATCH 把 enabled 置为 false
      const disabled = await ops.request<Hotel>('PATCH', `/admin/hotels/${id}`, {
        // 只提交启用状态这一个字段
        body: { enabled: false },
      })
      // 断言停用成功 200；消息带上 id 与响应体便于排查
      assert.equal(disabled.status, 200, `停用 ${id} 失败：${JSON.stringify(disabled.body)}`)
      // 断言回显 enabled 为 false，确认状态真的改了（后续 409 才有意义）
      assert.equal(disabled.body.enabled, false)
    }

    // 尝试停用当前唯一启用的 hotel-main：应被业务不变量拦下
    const lastOne = await ops.request<ErrorBody>('PATCH', `/admin/hotels/${MAIN}`, {
      // 只提交 enabled: false
      body: { enabled: false },
    })
    // 断言 409 Conflict：请求本身合法，但与当前系统状态冲突（这是状态类错误，不是参数错误）
    assert.equal(lastOne.status, 409)
    // 断言错误码 INVALID_STATE，前端可提示「至少需保留一家启用门店」
    assert.equal(lastOne.body.code, 'INVALID_STATE')

    // 失败后该门店仍是启用状态，门户仍有可用门店
    // 再从管理端列表确认 hotel-main 仍为启用（证明被拒的请求没有产生副作用）
    const list = await ops.request<{ items: Hotel[] }>('GET', '/admin/hotels')
    // 断言管理端看到 hotel-main 的 enabled 仍为 true
    assert.equal(list.body.items.find((item) => item.id === MAIN)?.enabled, true)
    // 以未登录身份读取公开门店列表：这是游客实际看到的门户数据
    const publicList = await anonymous.request<{ items: Array<{ id: string }> }>(
      // 公开接口路径：只返回启用门店，不需要登录
      'GET',
      // 路径字符串（GET /public/hotels）
      '/public/hotels',
    )
    // 比较公开列表的门店 id 序列
    assert.deepEqual(
      // 提取 id 数组
      publicList.body.items.map((item) => item.id),
      // 断言只剩 hotel-main：既验证了停用门店被公开门户过滤，也验证了最后一家启用门店确实保留下来了
      [MAIN],
    )
  })
})
