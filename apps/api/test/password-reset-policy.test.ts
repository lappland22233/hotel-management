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
 * 找回密码的上线口径（默认配置）。
 *
 * 生产环境没有令牌交付渠道（不发邮件/短信），因此默认必须是
 * `delivery: 'unavailable'`，响应体里不能出现任何令牌，前端也不应提示「已发送」。
 * 账号是否存在响应形状一致，避免账号枚举。
 *
 * 注意：本文件刻意**不**设置 `PASSWORD_RESET_DEV_TOKEN`，验证的就是默认关闭；
 * 显式开启后的行为见 password-reset-dev-token.test.ts。
 */
describe('找回密码默认关闭调试通道', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let anonymous: Client

  before(async () => {
    dir = prepareEnv()
    delete process.env.PASSWORD_RESET_DEV_TOKEN
    // 打开调试通道需要同时满足「显式开启」与「非生产」，这里顺带固定环境变量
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

  test('配置默认关闭：202 且 delivery=unavailable，响应体不含任何令牌', async () => {
    const { config } = await import('../src/config.ts')
    assert.equal(config.passwordResetDevToken, false, 'PASSWORD_RESET_DEV_TOKEN 默认 false')

    const response = await anonymous.request<ResetRequestBody>(
      'POST',
      '/auth/password-reset/request',
      { csrf: false, body: { username: 'manager' } },
    )
    assert.equal(response.status, 202, '无论账号是否存在都返回 202')
    assert.deepEqual(response.body, { delivery: 'unavailable' })
    assert.equal('devToken' in response.body, false, '没有交付渠道时不得返回令牌')
  })

  test('账号不存在时响应形状与存在的账号完全一致（不可枚举）', async () => {
    const existing = await anonymous.request<ResetRequestBody>(
      'POST',
      '/auth/password-reset/request',
      { csrf: false, body: { username: 'frontdesk' } },
    )
    const ghost = await anonymous.request<ResetRequestBody>(
      'POST',
      '/auth/password-reset/request',
      { csrf: false, body: { username: 'ghost-account' } },
    )
    assert.equal(ghost.status, existing.status)
    assert.deepEqual(ghost.body, existing.body, '两个分支的响应体必须一致')
    assert.deepEqual(Object.keys(ghost.body).sort(), ['delivery'])
  })

  test('没有令牌可用：任何令牌确认都返回统一 400，账号密码不变', async () => {
    const confirmed = await anonymous.request<ErrorBody>('POST', '/auth/password-reset/confirm', {
      csrf: false,
      body: { username: 'manager', token: 'not-issued-anywhere', password: 'Hacked@2026' },
    })
    assert.equal(confirmed.status, 400)
    assert.equal(confirmed.body.code, 'VALIDATION_ERROR')

    // 原密码仍可登录，说明上面的失败没有改动密码
    const session = await login(createClient(baseUrl), 'manager', 'Manager@2026')
    assert.equal(session.status, 200)
  })
})
