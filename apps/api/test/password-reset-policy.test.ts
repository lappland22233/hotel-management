/*
 * 测试文件：apps/api/test/password-reset-policy.test.ts
 * 测试目标：锁定「找回密码」功能在生产默认配置下的上线口径——没有令牌交付渠道（不发邮件/短信），
 *          因此默认 delivery 必须是 'unavailable'，响应体绝对不能返回任何令牌。
 * 覆盖场景：
 *   1) 配置默认关闭：config.passwordResetDevToken 为 false；请求返回 202 且 body 恰好只有 { delivery: 'unavailable' }；
 *   2) 账号不存在与账号存在两条分支返回完全相同的状态码与响应体（防账号枚举）；
 *   3) 由于从未签发令牌，任何 confirm 请求都统一 400 VALIDATION_ERROR，且原密码仍然可登录（密码未被改动）。
 * 关联文件：显式开启调试通道后的行为见 password-reset-dev-token.test.ts。
 * 约定：本文件仅补充中文注释，未改动任何测试代码、断言值与用例名称。
 */
// 引入 Node 内置断言（strict 变体：equal 做全等比较）
import assert from 'node:assert/strict'
// 引入 node:test 的生命周期钩子与用例声明
import { after, before, describe, test } from 'node:test'

// 引入测试支撑工具：createClient 创建带 Cookie 罐的客户端，login 走登录流程，prepareEnv/removeEnvDir 管理隔离临时目录，startServer 起真实服务
import { createClient, login, prepareEnv, removeEnvDir, startServer } from './support.ts'
// 单独以类型方式引入 Client 类型（type-only import，编译后不产生运行时依赖），用于给匿名客户端变量标注类型
import type { Client } from './support.ts'

// 找回密码申请接口的响应体形状（只声明本用例关心的字段，其余字段不参与断言）
interface ResetRequestBody {
  // delivery：令牌交付渠道，默认关闭时为 'unavailable'，调试开启时为 'dev-token'
  delivery?: string
  // devToken：仅当显式开启调试通道时才可能下发，默认配置下必须不出现
  devToken?: string
}

// 统一错误响应体形状：业务错误码 + 人类可读信息
interface ErrorBody {
  // code：机器可读错误码（如 VALIDATION_ERROR），前端据此做分支提示
  code: string
  // message：可直接展示的提示文案
  message: string
}

// 文件级说明（原文保留）：默认配置必须「无交付渠道、无令牌、账号存在性不可分辨」
/**
 * 找回密码的上线口径（默认配置）。
 *
 * 生产环境没有令牌交付渠道（不发邮件/短信），因此默认必须是
 * `delivery: 'unavailable'`，响应体里不能出现任何令牌，前端也不应提示「已发送」。
 * 账号是否存在响应形状一致，避免账号枚举。
 *
 * 注意：本文件刻意**不**设置 `PASSWORD_RESET_DEV_TOKEN`，验证的就是默认关闭；
 * 显式开启后的行为见 password-reset-dev-token.test.ts。
 */
// 主测试组：验证默认（未显式开启）配置下找回密码接口的对外行为
describe('找回密码默认关闭调试通道', () => {
  // dir：本次测试的隔离临时目录路径
  let dir = ''
  // close：HTTP 服务关闭函数，供 after 钩子释放资源
  let close: () => Promise<void>
  // baseUrl：随机端口服务的根地址
  let baseUrl = ''
  // anonymous：全程复用的未登录客户端（找回密码本身就是匿名接口，不需要会话）
  let anonymous: Client

  // before：一次性准备环境——重点是保证调试通道处于「关闭」状态，再起服务
  before(async () => {
    // 创建隔离的临时数据目录并注入环境变量（数据库文件等）
    dir = prepareEnv()
    // 关键前置：显式删除该环境变量，确保配置默认关闭（模拟生产部署）
    delete process.env.PASSWORD_RESET_DEV_TOKEN
    // 打开调试通道需要同时满足「显式开启」与「非生产」，这里顺带固定环境变量
    // 固定 NODE_ENV 为 test：调试通道要求同时满足「显式开启」与「非生产」，此处两者都不满足
    process.env.NODE_ENV = 'test'
    // 并行动态导入应用装配、迁移与种子数据（数据库路径运行时才确定，必须 import 前先设好环境变量）
    const [{ createApp }, { runMigrations }, { seedDemoData }] = await Promise.all([
      // createApp：构造带中间件与路由的应用
      import('../src/app.ts'),
      // runMigrations：建表与约束，保证 password_reset_token 等表存在
      import('../src/db/migrate.ts'),
      // seedDemoData：写入 manager / frontdesk / housekeeping 等预置账号
      import('../src/db/seed.ts'),
    ])
    // 执行迁移建表
    runMigrations()
    // 灌入种子数据，后续用例依赖这些固定账号
    seedDemoData()
    // 启动真实 HTTP 服务，验证真实状态码与响应头
    const server = await startServer(createApp())
    // 记录关闭函数
    close = server.close
    // 记录根地址
    baseUrl = server.baseUrl
    // 创建匿名客户端，供各用例复用（无会话，符合找回密码的匿名语义）
    anonymous = createClient(baseUrl)
  })

  // after：用例结束后释放服务、数据库连接与临时目录
  after(async () => {
    // 关闭 HTTP 服务，停止监听
    await close()
    // 动态导入数据库模块以取得 closeDb
    const { closeDb } = await import('../src/db/index.ts')
    // 关闭 SQLite 连接句柄（Windows 下不关会导致临时目录删除失败）
    closeDb()
    // 递归删除临时目录，保证下次运行干净
    removeEnvDir(dir)
  })

  // 用例 1：默认配置下申请找回密码 -> 202 + delivery=unavailable，且响应体不含任何令牌字段
  test('配置默认关闭：202 且 delivery=unavailable，响应体不含任何令牌', async () => {
    // 动态导入配置对象（配置在模块加载时固化，必须在 before 设好环境变量之后取）
    const { config } = await import('../src/config.ts')
    // 断言配置项默认 false：这是「调试通道默认关闭」的根基，若为 true 则令牌会泄露给任意请求者
    assert.equal(config.passwordResetDevToken, false, 'PASSWORD_RESET_DEV_TOKEN 默认 false')

    // 以匿名身份为真实存在的 manager 申请找回密码，泛型声明响应体形状
    const response = await anonymous.request<ResetRequestBody>(
      // HTTP 方法：POST（会创建一次令牌申请，属写操作）
      'POST',
      // 请求路径：找回密码申请接口
      '/auth/password-reset/request',
      // 请求体只带 username；csrf: false 因为匿名入口没有会话也就没有 CSRF 令牌
      { csrf: false, body: { username: 'manager' } },
    )
    // 断言 202 Accepted：统一接受请求，不因账号是否存在而改变状态码（防枚举第一层）
    assert.equal(response.status, 202, '无论账号是否存在都返回 202')
    // 断言响应体严格等于 { delivery: 'unavailable' }：deepEqual 会连字段多寡一起校验，多一个令牌字段就会失败
    assert.deepEqual(response.body, { delivery: 'unavailable' })
    // 断言响应体中不存在 devToken 键：没有交付渠道时绝不能把令牌塞给调用方，否则等于任意账号可被重置密码
    assert.equal('devToken' in response.body, false, '没有交付渠道时不得返回令牌')
  })

  // 用例 2：不存在的账号与存在的账号，响应状态码与响应体必须完全一致（防账号枚举）
  test('账号不存在时响应形状与存在的账号完全一致（不可枚举）', async () => {
    // 分支 A：为真实存在的 frontdesk 账号申请
    const existing = await anonymous.request<ResetRequestBody>(
      // 方法：POST
      'POST',
      // 路径：找回密码申请
      '/auth/password-reset/request',
      // 请求体：真实账号名
      { csrf: false, body: { username: 'frontdesk' } },
    )
    // 分支 B：为不存在的账号申请（用于对比）
    const ghost = await anonymous.request<ResetRequestBody>(
      // 方法：POST
      'POST',
      // 路径：找回密码申请
      '/auth/password-reset/request',
      // 请求体：故意使用不存在的用户名
      { csrf: false, body: { username: 'ghost-account' } },
    )
    // 断言两分支状态码相同：若存在账号返回 202、不存在返回 404，攻击者即可批量枚举员工账号
    assert.equal(ghost.status, existing.status)
    // 断言两分支响应体深度相等：连 delivery 取值也必须一样，不能出现「存在则 unavailable、不存在则 error」的差异
    assert.deepEqual(ghost.body, existing.body, '两个分支的响应体必须一致')
    // 断言响应体键集合只有 delivery 一个：多出任何键都会成为枚举线索
    assert.deepEqual(Object.keys(ghost.body).sort(), ['delivery'])
  })

  // 用例 3：既然从未签发令牌，任何伪造令牌的 confirm 都必须统一 400，且不得改动密码
  test('没有令牌可用：任何令牌确认都返回统一 400，账号密码不变', async () => {
    // 用随意编造的令牌尝试重置 manager 的密码（模拟攻击者直接猜测/构造令牌）
    const confirmed = await anonymous.request<ErrorBody>('POST', '/auth/password-reset/confirm', {
      // 该方法为 POST
      csrf: false,
      // 请求体：账号 + 编造的令牌 + 攻击者想要的新密码
      body: { username: 'manager', token: 'not-issued-anywhere', password: 'Hacked@2026' },
    })
    // 断言 400：令牌无效属于参数/校验类错误，不是 401 也不是 500
    assert.equal(confirmed.status, 400)
    // 断言错误码 VALIDATION_ERROR：占位符（placeholder）语义的令牌使用非法，不区分「令牌不存在/已过期/不匹配」以免泄露信息
    assert.equal(confirmed.body.code, 'VALIDATION_ERROR')

    // 原密码仍可登录，说明上面的失败没有改动密码
    // 用原密码重新登录：新客户端避免复用任何旧 Cookie
    const session = await login(createClient(baseUrl), 'manager', 'Manager@2026')
    // 断言原密码仍可登录 200：证明上面的 confirm 失败没有产生任何副作用（密码未被改）
    assert.equal(session.status, 200)
  })
})
