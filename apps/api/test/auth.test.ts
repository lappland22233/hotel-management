import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { createClient, login, prepareEnv, removeEnvDir, startServer } from './support.ts'

/**
 * 员工认证：失败、成功、会话恢复、CSRF、退出与限流。
 */
describe('员工认证', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''

  before(async () => {
    dir = prepareEnv()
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
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('错误凭据返回 401 INVALID_CREDENTIALS', async () => {
    const client = createClient(baseUrl)
    const response = await client.request<{ code: string; message: string }>(
      'POST',
      '/auth/login',
      { body: { username: 'manager', password: '错误密码' }, csrf: false },
    )
    assert.equal(response.status, 401)
    assert.equal(response.body.code, 'INVALID_CREDENTIALS')
    assert.equal(response.body.message, '账号或密码错误')
  })

  test('登录成功返回 CSRF 令牌且 Cookie 为 HttpOnly', async () => {
    const client = createClient(baseUrl)
    const response = await login(client, 'manager', 'Manager@2026')
    assert.equal(response.status, 200)
    assert.ok(response.body.csrfToken.length > 20)
    assert.equal(response.body.user.role, 'manager')
    assert.equal(response.headers.get('cache-control'), 'no-store')

    const rawCookie = response.headers.getSetCookie().join(';')
    assert.match(rawCookie, /hotel_session=/)
    assert.match(rawCookie, /HttpOnly/i)
    assert.ok(client.cookie?.startsWith('hotel_session='))
  })

  test('携带会话可读取 GET /auth/session', async () => {
    const client = createClient(baseUrl)
    await login(client, 'frontdesk', 'FrontDesk@2026')
    const response = await client.request<{
      user: { username: string; role: string; displayName: string }
      csrfToken: string
    }>('GET', '/auth/session')
    assert.equal(response.status, 200)
    assert.equal(response.body.user.username, 'frontdesk')
    assert.equal(response.body.user.role, 'front_desk')
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.ok(response.body.csrfToken.length > 20)
  })

  test('无 CSRF 令牌的写请求返回 403 CSRF_INVALID', async () => {
    const client = createClient(baseUrl)
    await login(client, 'manager', 'Manager@2026')
    const response = await client.request<{ code: string }>(
      'POST',
      '/admin/rooms/room-201/mark-clean',
      { csrf: false },
    )
    assert.equal(response.status, 403)
    assert.equal(response.body.code, 'CSRF_INVALID')

    const withCsrf = await client.request('POST', '/admin/rooms/room-201/mark-clean')
    assert.equal(withCsrf.status, 200)
  })

  test('不发送 Origin 的登录请求照常放行（回归）', async () => {
    const client = createClient(baseUrl)
    const response = await login(client, 'manager', 'Manager@2026')
    assert.equal(response.status, 200)
  })

  test('Origin 与 Host 严格同源的登录请求放行', async () => {
    const client = createClient(baseUrl)
    const response = await client.request('POST', '/auth/login', {
      body: { username: 'manager', password: 'Manager@2026' },
      csrf: false,
      origin: new URL(baseUrl).origin,
    })
    assert.equal(response.status, 200)
  })

  test('可信白名单 Origin（开发代理）的登录请求放行', async () => {
    const client = createClient(baseUrl)
    const response = await client.request<{ user: { role: string }; csrfToken: string }>(
      'POST',
      '/auth/login',
      {
        body: { username: 'manager', password: 'Manager@2026' },
        csrf: false,
        origin: 'http://localhost:5173',
      },
    )
    assert.equal(response.status, 200)
    assert.equal(response.body.user.role, 'manager')
    assert.ok(response.body.csrfToken.length > 20)
  })

  test('不在白名单的 Origin 登录返回 403 CSRF_INVALID', async () => {
    const client = createClient(baseUrl)
    const response = await client.request<{ code: string }>('POST', '/auth/login', {
      body: { username: 'manager', password: 'Manager@2026' },
      csrf: false,
      origin: 'http://evil.example',
    })
    assert.equal(response.status, 403)
    assert.equal(response.body.code, 'CSRF_INVALID')
  })

  test('退出返回 204，之后读取会话为 401', async () => {
    const client = createClient(baseUrl)
    await login(client, 'housekeeping', 'HouseKeeping@2026')

    const logout = await client.request('POST', '/auth/logout')
    assert.equal(logout.status, 204)
    assert.equal(logout.body, undefined)

    const after = await client.request<{ code: string }>('GET', '/auth/session')
    assert.equal(after.status, 401)
    assert.equal(after.body.code, 'UNAUTHENTICATED')
  })

  test('连续失败 6 次触发 429 且带 Retry-After', async () => {
    const { loginRateLimiter } = await import('../src/http/rate-limit.ts')
    loginRateLimiter.clear()

    const client = createClient(baseUrl)
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const response = await client.request<{ code: string }>('POST', '/auth/login', {
        body: { username: 'attendant', password: `错误${attempt}` },
        csrf: false,
      })
      assert.equal(response.status, 401)
      assert.equal(response.body.code, 'INVALID_CREDENTIALS')
    }

    const limited = await client.request<{ code: string }>('POST', '/auth/login', {
      body: { username: 'attendant', password: '再来一次' },
      csrf: false,
    })
    assert.equal(limited.status, 429)
    assert.equal(limited.body.code, 'RATE_LIMITED')
    const retryAfter = limited.headers.get('retry-after')
    assert.ok(retryAfter !== null)
    assert.ok(Number(retryAfter) > 0)

    // 超限期间即使凭据正确也不放行
    const correctButLimited = await client.request('POST', '/auth/login', {
      body: { username: 'attendant', password: 'Attendant@2026' },
      csrf: false,
    })
    assert.equal(correctButLimited.status, 429)

    loginRateLimiter.clear()
    const afterReset = await login(client, 'attendant', 'Attendant@2026')
    assert.equal(afterReset.status, 200)
  })
})
