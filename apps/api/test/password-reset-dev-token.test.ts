import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { createClient, login, prepareEnv, removeEnvDir, startServer } from './support.ts'
import type { Client } from './support.ts'

interface ResetRequestBody {
  delivery?: string
  devToken?: string
}

interface ErrorBody {
  code: string
  message: string
}

/**
 * 找回密码的本地调试通道：`PASSWORD_RESET_DEV_TOKEN=true` 且非生产环境时，
 * `POST /auth/password-reset/request` 返回 `delivery: 'dev-token'` 与可直接使用的 `devToken`。
 *
 * 账号不存在时同样返回 `dev-token` 形状，但令牌是随机生成的（必然无法用于 confirm），
 * 两个分支的字段集合一致，保持不可枚举。
 */
describe('找回密码调试通道（显式开启）', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let anonymous: Client

  before(async () => {
    dir = prepareEnv()
    // 必须在动态 import 应用模块之前设置：config 在模块加载时固化
    process.env.PASSWORD_RESET_DEV_TOKEN = 'true'
    process.env.NODE_ENV = 'test'
    const [{ createApp }, { runMigrations }, { seedDemoData }] = await Promise.all([
      import('../src/app.ts'),
      import('../src/db/migrate.ts'),
      import('../src/db/seed.ts'),
    ])
    runMigrations()
    seedDemoData()
    const server = await startServer(createApp())
    close = server.close
    baseUrl = server.baseUrl
    anonymous = createClient(baseUrl)
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('开启后返回 delivery=dev-token 与可用令牌，confirm 能改密并让旧会话失效', async () => {
    const { config } = await import('../src/config.ts')
    assert.equal(config.passwordResetDevToken, true)

    // 先建一个会话，用于验证改密后旧会话失效
    const victim = createClient(baseUrl)
    const signedIn = await login(victim, 'frontdesk', 'FrontDesk@2026')
    assert.equal(signedIn.status, 200)

    const requested = await anonymous.request<ResetRequestBody>(
      'POST',
      '/auth/password-reset/request',
      { csrf: false, body: { username: 'frontdesk' } },
    )
    assert.equal(requested.status, 202)
    assert.equal(requested.body.delivery, 'dev-token')
    const token = requested.body.devToken ?? ''
    assert.equal(token.length, 43, '32 字节 base64url')

    const confirmed = await anonymous.request<undefined>('POST', '/auth/password-reset/confirm', {
      csrf: false,
      body: { username: 'frontdesk', token, password: 'FrontDesk@2027' },
    })
    assert.equal(confirmed.status, 204)
    assert.equal(confirmed.body, undefined, '204 无正文')

    const stale = await victim.request<ErrorBody>('GET', '/auth/session')
    assert.equal(stale.status, 401, '改密后该员工的会话全部失效')

    const fresh = await login(createClient(baseUrl), 'frontdesk', 'FrontDesk@2027')
    assert.equal(fresh.status, 200, '新密码可以登录')
  })

  test('账号不存在时形状一致，但拿到的是随机无效令牌', async () => {
    const existing = await anonymous.request<ResetRequestBody>(
      'POST',
      '/auth/password-reset/request',
      { csrf: false, body: { username: 'housekeeping' } },
    )
    const ghost = await anonymous.request<ResetRequestBody>(
      'POST',
      '/auth/password-reset/request',
      { csrf: false, body: { username: 'ghost-account' } },
    )

    assert.equal(ghost.status, existing.status, '状态码一致')
    assert.equal(ghost.body.delivery, 'dev-token')
    assert.deepEqual(
      Object.keys(ghost.body).sort(),
      Object.keys(existing.body).sort(),
      '字段集合一致，无法据此枚举账号',
    )
    assert.equal(ghost.body.devToken?.length, 43, '随机令牌长度与真实令牌相同')
    assert.notEqual(ghost.body.devToken, existing.body.devToken)

    // 随机令牌对真实账号也无效，且不会因为账号不存在而报不同的错误
    const ghostConfirm = await anonymous.request<ErrorBody>('POST', '/auth/password-reset/confirm', {
      csrf: false,
      body: { username: 'housekeeping', token: ghost.body.devToken, password: 'Another@2026' },
    })
    assert.equal(ghostConfirm.status, 400)
    assert.equal(ghostConfirm.body.code, 'VALIDATION_ERROR')
  })
})
