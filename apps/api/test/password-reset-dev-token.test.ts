/*
 * 测试文件：apps/api/test/password-reset-dev-token.test.ts
 * 测试目标：验证「找回密码调试通道」在显式开启（PASSWORD_RESET_DEV_TOKEN=true 且非生产环境）后的完整闭环，
 *          同时确认即使开启通道也不破坏「账号存在性不可枚举」这一安全前提。
 * 覆盖场景：
 *   1) 配置生效：config.passwordResetDevToken 为 true；
 *   2) 申请后返回 delivery='dev-token' 与长度 43 的 base64url 令牌（32 字节熵）；
 *   3) 用该令牌 confirm 成功 -> 204 且无正文；改密后该员工所有旧会话立即失效（401）；新密码可登录；
 *   4) 账号不存在时同样返回 dev-token 形状与等长随机令牌（但该令牌对真实账号无效），字段集合一致无法枚举。
 * 关联文件：默认关闭时的行为见 password-reset-policy.test.ts。
 * 约定：本文件仅补充中文注释，未改动任何测试代码、断言值与用例名称。
 */
// 引入 Node 内置断言（strict 变体）
import assert from 'node:assert/strict'
// 引入 node:test 的生命周期钩子与用例声明
import { after, before, describe, test } from 'node:test'

// 引入测试支撑工具：客户端工厂、登录封装、隔离环境准备与清理、真实服务启动
import { createClient, login, prepareEnv, removeEnvDir, startServer } from './support.ts'
// 以 type-only 方式引入 Client 类型，仅用于变量类型标注
import type { Client } from './support.ts'

// 找回密码申请接口的响应体形状（只声明本用例关心的两个字段）
interface ResetRequestBody {
  // delivery：交付渠道标识；调试通道开启时为 'dev-token'
  delivery?: string
  // devToken：调试通道下直接下发的可用令牌（生产环境不会有此字段）
  devToken?: string
}

// 统一错误响应体形状
interface ErrorBody {
  // code：机器可读错误码，例如 VALIDATION_ERROR
  code: string
  // message：提示文案
  message: string
}

// 文件级说明（原文保留）：说明触发条件与「账号不存在时也返回同形状随机令牌」的设计
/**
 * 找回密码的本地调试通道：`PASSWORD_RESET_DEV_TOKEN=true` 且非生产环境时，
 * `POST /auth/password-reset/request` 返回 `delivery: 'dev-token'` 与可直接使用的 `devToken`。
 *
 * 账号不存在时同样返回 `dev-token` 形状，但令牌是随机生成的（必然无法用于 confirm），
 * 两个分支的字段集合一致，保持不可枚举。
 */
// 主测试组：调试通道显式开启后的行为（仅限本地开发/自动化测试，生产必须关闭）
describe('找回密码调试通道（显式开启）', () => {
  // dir：本次测试的隔离临时目录路径
  let dir = ''
  // close：HTTP 服务关闭函数
  let close: () => Promise<void>
  // baseUrl：随机端口服务根地址
  let baseUrl = ''
  // anonymous：复用型匿名客户端，用于调用无需登录的找回密码接口
  let anonymous: Client

  // before：先把环境变量设成「开启调试通道」，再加载应用模块并起服务
  before(async () => {
    // 创建隔离临时目录并写入数据库等环境变量
    dir = prepareEnv()
    // 原文注释：必须在动态 import 应用模块之前设置——config 在模块首次加载时读取 env 并固化，之后再改无效
    // 必须在动态 import 应用模块之前设置：config 在模块加载时固化
    // 显式开启调试通道：这是本文件与 password-reset-policy.test.ts 的唯一关键差异
    process.env.PASSWORD_RESET_DEV_TOKEN = 'true'
    // 固定非生产环境：调试通道的开关条件是「显式开启 + NODE_ENV 非 production」
    process.env.NODE_ENV = 'test'
    // 并行动态导入应用、迁移器与种子脚本（必须在设置完环境变量之后）
    const [{ createApp }, { runMigrations }, { seedDemoData }] = await Promise.all([
      // createApp：装配中间件与路由的应用工厂
      import('../src/app.ts'),
      // runMigrations：建表，含密码重置令牌表
      import('../src/db/migrate.ts'),
      // seedDemoData：写入 frontdesk / housekeeping 等预置账号
      import('../src/db/seed.ts'),
    ])
    // 执行迁移建表
    runMigrations()
    // 灌入种子数据
    seedDemoData()
    // 启动真实 HTTP 服务
    const server = await startServer(createApp())
    // 记录关闭函数
    close = server.close
    // 记录根地址
    baseUrl = server.baseUrl
    // 创建匿名客户端，供两个用例复用
    anonymous = createClient(baseUrl)
  })

  // after：释放服务与数据库连接，删除临时目录
  after(async () => {
    // 关闭 HTTP 服务
    await close()
    // 动态导入数据库模块以取得 closeDb
    const { closeDb } = await import('../src/db/index.ts')
    // 关闭 SQLite 连接句柄
    closeDb()
    // 删除临时数据目录
    removeEnvDir(dir)
  })

  // 用例 1：完整闭环——申请拿到可用令牌 -> confirm 改密成功 -> 旧会话全部失效 -> 新密码可登录
  test('开启后返回 delivery=dev-token 与可用令牌，confirm 能改密并让旧会话失效', async () => {
    // 动态导入配置，确认开关确实被读到（防止「测试通过但其实通道没开」的假阳性）
    const { config } = await import('../src/config.ts')
    // 断言配置为 true：环境变量在 import 之前已生效
    assert.equal(config.passwordResetDevToken, true)

    // 先建一个会话，用于验证改密后旧会话失效
    // 创建「受害者」客户端：先用旧密码登录，留作验证改密后会话失效
    const victim = createClient(baseUrl)
    // 用旧密码 FrontDesk@2026 登录 frontdesk 账号
    const signedIn = await login(victim, 'frontdesk', 'FrontDesk@2026')
    // 断言登录成功，确保后续 401 是「改密导致」而非「本来就没登录」
    assert.equal(signedIn.status, 200)

    // 匿名申请找回密码令牌（真实存在的 frontdesk 账号）
    const requested = await anonymous.request<ResetRequestBody>(
      // 方法：POST
      'POST',
      // 路径：找回密码申请
      '/auth/password-reset/request',
      // 请求体只带用户名；匿名入口无 CSRF 令牌
      { csrf: false, body: { username: 'frontdesk' } },
    )
    // 断言 202：仍走统一受理语义，不因通道开启而改状态码
    assert.equal(requested.status, 202)
    // 断言 delivery 为 'dev-token'：说明调试通道生效，令牌改为在响应体里直接交付
    assert.equal(requested.body.delivery, 'dev-token')
    // 取出令牌（用 ?? '' 兜底，避免 undefined 在后续断言里报类型/运行错误）
    const token = requested.body.devToken ?? ''
    // 断言令牌长度为 43：32 字节随机数做 base64url 编码正好 43 字符，长度不达标意味着熵不足，可被暴力枚举
    assert.equal(token.length, 43, '32 字节 base64url')

    // 用刚拿到的令牌确认重置密码；泛型声明为 undefined，因为成功时返回 204 无正文
    const confirmed = await anonymous.request<undefined>('POST', '/auth/password-reset/confirm', {
      // 方法：POST
      csrf: false,
      // 请求体：账号 + 令牌 + 新密码（FrontDesk@2027）
      body: { username: 'frontdesk', token, password: 'FrontDesk@2027' },
    })
    // 断言 204：确认成功且按约定不返回正文
    assert.equal(confirmed.status, 204)
    // 断言正文确为 undefined：204 不应带 body，否则前端解析会出错
    assert.equal(confirmed.body, undefined, '204 无正文')

    // 用改密前建立的旧会话访问会话接口
    const stale = await victim.request<ErrorBody>('GET', '/auth/session')
    // 断言 401：改密必须吊销该员工的所有既有会话，否则被盗会话在改密后仍然有效（这是找回密码的安全底线）
    assert.equal(stale.status, 401, '改密后该员工的会话全部失效')

    // 用新密码登录（新客户端，不带旧 Cookie）
    const fresh = await login(createClient(baseUrl), 'frontdesk', 'FrontDesk@2027')
    // 断言 200：新密码生效，说明改密真正写入数据库而不是只作废了令牌
    assert.equal(fresh.status, 200, '新密码可以登录')
  })

  // 用例 2：调试通道下账号不存在也要「看起来一样」，否则通道本身会成为账号枚举工具
  test('账号不存在时形状一致，但拿到的是随机无效令牌', async () => {
    // 分支 A：为真实存在的 housekeeping 账号申请
    const existing = await anonymous.request<ResetRequestBody>(
      // 方法：POST
      'POST',
      // 路径：找回密码申请
      '/auth/password-reset/request',
      // 请求体：真实账号名
      { csrf: false, body: { username: 'housekeeping' } },
    )
    // 分支 B：为不存在的账号申请
    const ghost = await anonymous.request<ResetRequestBody>(
      // 方法：POST
      'POST',
      // 路径：找回密码申请
      '/auth/password-reset/request',
      // 请求体：不存在的用户名
      { csrf: false, body: { username: 'ghost-account' } },
    )

    // 断言状态码一致（都应 202）：差异会直接暴露账号是否存在
    assert.equal(ghost.status, existing.status, '状态码一致')
    // 断言不存在账号也返回 delivery='dev-token'：保持与真实账号一致的交付语义
    assert.equal(ghost.body.delivery, 'dev-token')
    // 比较两分支的字段集合（排序后比较，避免键顺序差异造成误判）
    assert.deepEqual(
      // 分支 B（不存在账号）的字段名
      Object.keys(ghost.body).sort(),
      // 分支 A（存在账号）的字段名
      Object.keys(existing.body).sort(),
      // 断言理由：字段集合一致，攻击者无法通过「有没有 devToken」区分账号是否存在
      '字段集合一致，无法据此枚举账号',
    )
    // 断言随机令牌长度同样是 43：长度不同也会成为枚举线索
    assert.equal(ghost.body.devToken?.length, 43, '随机令牌长度与真实令牌相同')
    // 断言两个令牌不相等：不存在账号返回的必须是随机值，不能复用真实令牌
    assert.notEqual(ghost.body.devToken, existing.body.devToken)

    // 随机令牌对真实账号也无效，且不会因为账号不存在而报不同的错误
    // 用「随机令牌」去重置真实账号的密码，验证它必然失败（且错误与「账号不存在」无法区分）
    const ghostConfirm = await anonymous.request<ErrorBody>('POST', '/auth/password-reset/confirm', {
      // 方法：POST
      csrf: false,
      // 请求体：真实账号 + 伪造令牌 + 攻击者期望的新密码
      body: { username: 'housekeeping', token: ghost.body.devToken, password: 'Another@2026' },
    })
    // 断言 400：令牌与账号不匹配，属于校验失败
    assert.equal(ghostConfirm.status, 400)
    // 断言错误码 VALIDATION_ERROR：与「账号不存在」分支返回同一错误码，保持不可枚举
    assert.equal(ghostConfirm.body.code, 'VALIDATION_ERROR')
  })
})
