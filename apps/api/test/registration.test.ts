import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import {
  createClient,
  login,
  prepareEnv,
  removeEnvDir,
  startServer,
} from './support.ts'
import type { Client } from './support.ts'

interface ErrorBody {
  code: string
  message: string
  fieldErrors?: Record<string, string>
}

interface Invite {
  code: string
  role: string
  hotelId: string
  expiresAt: string
  createdAt: string
}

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

interface SessionEnvelope {
  delivery?: 'dev-token' | 'unavailable'
  devToken?: string
}

const MAIN = 'hotel-main'
const RIVERSIDE = 'hotel-riverside'
const DAY_MS = 24 * 60 * 60 * 1000

/**
 * 邀请、邀请注册与找回密码。
 *
 * 覆盖：经理签发边界（不能签发 ops_admin、不能跨店）、邀请列表的可用性过滤、
 * 邀请码注册（角色/门店来自邀请码）、邀请码与账号的唯一性，以及找回密码的
 * 令牌一次性、会话失效与限流。
 */
describe('注册、邀请与找回密码', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let manager: Client
  let ops: Client
  let anonymous: Client
  let getDb: () => { prepare: (sql: string) => { run: (...args: unknown[]) => { changes: number } } }

  async function signIn(username: string, password: string): Promise<Client> {
    const client = createClient(baseUrl)
    const response = await login(client, username, password)
    assert.equal(response.status, 200, `${username} 登录失败：${JSON.stringify(response.body)}`)
    return client
  }

  async function createInvite(
    client: Client,
    role: string,
    hotelId?: string,
  ): Promise<Invite> {
    const response = await client.request<Invite>('POST', '/admin/staff/invites', {
      body: { role, ...(hotelId === undefined ? {} : { hotelId }) },
    })
    assert.equal(response.status, 201, `签发邀请失败：${JSON.stringify(response.body)}`)
    return response.body
  }

  async function listInvites(client: Client): Promise<Invite[]> {
    const response = await client.request<Invite[]>('GET', '/admin/staff/invites')
    assert.equal(response.status, 200, `查询邀请失败：${JSON.stringify(response.body)}`)
    assert.ok(Array.isArray(response.body), '邀请列表是不分页的数组')
    return response.body
  }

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

  before(async () => {
    dir = prepareEnv()
    // 找回密码的 devToken 通道默认关闭（见 config.passwordResetDevToken），
    // 这里显式开启，用于验证令牌从获取到改密的完整流程；默认配置的行为见
    // password-reset-policy.test.ts。
    process.env.PASSWORD_RESET_DEV_TOKEN = 'true'
    const [{ createApp }, { runMigrations }, { seedDemoData }, db] = await Promise.all([
      import('../src/app.ts'),
      import('../src/db/migrate.ts'),
      import('../src/db/seed.ts'),
      import('../src/db/index.ts'),
    ])
    runMigrations()
    seedDemoData()
    getDb = db.getDb as unknown as typeof getDb
    const server = await startServer(createApp())
    close = server.close
    baseUrl = server.baseUrl

    manager = await signIn('manager', 'Manager@2026')
    ops = await signIn('ops', 'OpsAdmin@2026')
    anonymous = createClient(baseUrl)
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('经理签发业务角色邀请：201，码随机、24 小时有效、归属本店', async () => {
    const invite = await createInvite(manager, 'front_desk')

    assert.equal(invite.role, 'front_desk')
    assert.equal(invite.hotelId, MAIN, '缺省签发给签发人本店')
    assert.ok(invite.code.length >= 32, '码应为 24 字节 base64url（32 字符）')
    assert.match(invite.code, /^[A-Za-z0-9_-]+$/)
    const ttl = Date.parse(invite.expiresAt) - Date.parse(invite.createdAt)
    assert.equal(ttl, DAY_MS, '有效期 24 小时')
    assert.ok(Math.abs(Date.parse(invite.createdAt) - Date.now()) < 60_000)

    const other = await createInvite(manager, 'housekeeping')
    assert.notEqual(other.code, invite.code, '每次签发的码都不同')
  })

  test('经理不能签发 ops_admin（403），也不能签发到其它门店（404）', async () => {
    const forbidden = await manager.request<ErrorBody>('POST', '/admin/staff/invites', {
      body: { role: 'ops_admin' },
    })
    assert.equal(forbidden.status, 403)
    assert.equal(forbidden.body.code, 'FORBIDDEN')

    const crossHotel = await manager.request<ErrorBody>('POST', '/admin/staff/invites', {
      body: { role: 'front_desk', hotelId: RIVERSIDE },
    })
    assert.equal(crossHotel.status, 404, '跨店签发按「本店内不存在该门店」处理')
    assert.equal(crossHotel.body.code, 'NOT_FOUND')

    const badRole = await manager.request<ErrorBody>('POST', '/admin/staff/invites', {
      body: { role: 'owner' },
    })
    assert.equal(badRole.status, 400)
    assert.equal(badRole.body.code, 'VALIDATION_ERROR')

    // 运维可用 hotelId 给任意门店签发
    const riverside = await createInvite(ops, 'manager', RIVERSIDE)
    assert.equal(riverside.hotelId, RIVERSIDE)
  })

  test('邀请列表只含未使用且未过期的记录，经理看不到 ops_admin 邀请', async () => {
    const usable = await createInvite(manager, 'room_attendant')
    const expiring = await createInvite(manager, 'front_desk')
    const consumed = await createInvite(manager, 'housekeeping')
    const opsInvite = await createInvite(ops, 'ops_admin', MAIN)

    // 直接改库制造「已过期」「已使用」两种状态
    const db = getDb()
    db.prepare('UPDATE staff_invites SET expires_at = ? WHERE code = ?').run(
      new Date(Date.now() - 60_000).toISOString(),
      expiring.code,
    )
    db.prepare('UPDATE staff_invites SET used_at = ? WHERE code = ?').run(
      new Date().toISOString(),
      consumed.code,
    )

    const codes = (await listInvites(manager)).map((invite) => invite.code)
    assert.ok(codes.includes(usable.code), '可用邀请在列表中')
    assert.equal(codes.includes(expiring.code), false, '过期邀请不在列表中')
    assert.equal(codes.includes(consumed.code), false, '已使用邀请不在列表中')
    assert.equal(codes.includes(opsInvite.code), false, '经理看不到 ops_admin 邀请')

    const mine = await listInvites(manager)
    assert.ok(mine.every((invite) => invite.hotelId === MAIN), '经理只看到本店邀请')
    assert.ok(
      mine.every((invite) => invite.role !== 'ops_admin'),
      '经理看不到 ops_admin 邀请',
    )

    // 运维能看到本地店的 ops_admin 邀请，也能看另一家门店
    const opsCodes = (await listInvites(ops)).map((invite) => invite.code)
    assert.ok(opsCodes.includes(opsInvite.code))

    const forbidden = await anonymous.request<ErrorBody>('GET', '/admin/staff/invites')
    assert.equal(forbidden.status, 401)
  })

  test('邀请码注册：201 返回 Session，Cookie 可直接用于 /auth/session，角色与门店取自邀请码', async () => {
    const invite = await createInvite(manager, 'front_desk')
    const client = createClient(baseUrl)
    const response = await register(client, invite.code, 'invited-front', 'Pass@2026', '受邀前台')

    assert.equal(response.status, 201, JSON.stringify(response.body))
    assert.equal(response.body.user.role, 'front_desk')
    assert.equal(response.body.user.hotelId, MAIN)
    assert.equal(response.body.user.username, 'invited-front')
    assert.equal(response.body.user.displayName, '受邀前台')
    assert.ok(response.body.csrfToken.length >= 32, '注册即建立会话并返回 csrfToken')

    client.csrfToken = response.body.csrfToken
    const session = await client.request<SessionBody>('GET', '/auth/session')
    assert.equal(session.status, 200)
    assert.equal(session.body.user.role, 'front_desk')
    assert.equal(session.body.user.hotelId, MAIN)
    assert.equal(session.body.csrfToken, response.body.csrfToken)

    // 注册后原邀请从列表消失
    const codes = (await listInvites(manager)).map((entry) => entry.code)
    assert.equal(codes.includes(invite.code), false, '邀请码已被消费')
  })

  test('邀请码复用、无效邀请码都返回 400 VALIDATION_ERROR（fieldErrors.inviteCode）', async () => {
    const invite = await createInvite(manager, 'front_desk')
    const client = createClient(baseUrl)
    const first = await register(client, invite.code, 'reuse-front', 'Pass@2026')
    assert.equal(first.status, 201)

    const reused = await register(createClient(baseUrl), invite.code, 'reuse-second', 'Pass@2026')
    assert.equal(reused.status, 400)
    assert.equal(reused.body.code, 'VALIDATION_ERROR')
    assert.ok(reused.body.fieldErrors?.inviteCode)

    const unknown = await register(createClient(baseUrl), 'not-a-real-code', 'ghost-user', 'Pass@2026')
    assert.equal(unknown.status, 400)
    assert.equal(unknown.body.code, 'VALIDATION_ERROR')
    assert.ok(unknown.body.fieldErrors?.inviteCode)

    // 过期的邀请码同样不可用
    const expired = await createInvite(manager, 'front_desk')
    getDb()
      .prepare('UPDATE staff_invites SET expires_at = ? WHERE code = ?')
      .run(new Date(Date.now() - 1000).toISOString(), expired.code)
    const tooLate = await register(createClient(baseUrl), expired.code, 'late-user', 'Pass@2026')
    assert.equal(tooLate.status, 400)
  })

  test('账号同店唯一：同店重复 409，跨店同名允许', async () => {
    const mainInvite = await createInvite(manager, 'front_desk')
    const created = await register(createClient(baseUrl), mainInvite.code, 'shared-name', 'Pass@2026')
    assert.equal(created.status, 201)

    const anotherInvite = await createInvite(manager, 'housekeeping')
    const duplicate = await register(createClient(baseUrl), anotherInvite.code, 'shared-name', 'Pass@2026')
    assert.equal(duplicate.status, 409)
    assert.equal(duplicate.body.code, 'DUPLICATE_RESOURCE')

    const riversideInvite = await createInvite(ops, 'front_desk', RIVERSIDE)
    const crossHotel = await register(
      createClient(baseUrl),
      riversideInvite.code,
      'shared-name',
      'Pass@2026',
    )
    assert.equal(crossHotel.status, 201, '不同门店可以有同名账号')
    assert.equal(crossHotel.body.user.hotelId, RIVERSIDE)

    // 密码只要求非空：一个字符也允许注册
    const simpleInvite = await createInvite(manager, 'front_desk')
    const simple = await register(createClient(baseUrl), simpleInvite.code, 'simple-pass', 'x')
    assert.equal(simple.status, 201)

    const emptyPassword = await createInvite(manager, 'front_desk')
    const rejected = await register(createClient(baseUrl), emptyPassword.code, 'empty-pass', '')
    assert.equal(rejected.status, 400)
    assert.equal(rejected.body.code, 'VALIDATION_ERROR')
  })

  test('找回密码 request：202，显式开启调试通道时返回 delivery=dev-token，账号不存在也不枚举', async () => {
    const invite = await createInvite(manager, 'front_desk')
    const created = await register(createClient(baseUrl), invite.code, 'reset-user', 'OldPass@1')
    assert.equal(created.status, 201)

    const response = await anonymous.request<SessionEnvelope>('POST', '/auth/password-reset/request', {
      csrf: false,
      body: { username: 'reset-user' },
    })
    assert.equal(response.status, 202)
    assert.equal(response.body.delivery, 'dev-token', '显式开启调试通道时才回令牌')
    assert.ok(response.body.devToken, '调试通道返回 devToken')
    assert.equal(response.body.devToken?.length, 43, '32 字节 base64url')

    const ghost = await anonymous.request<SessionEnvelope>('POST', '/auth/password-reset/request', {
      csrf: false,
      body: { username: 'no-such-user' },
    })
    assert.equal(ghost.status, 202, '账号不存在返回同样的状态码')
    assert.equal(ghost.body.delivery, 'dev-token', '账号不存在也返回同样的交付方式')
    assert.deepEqual(
      Object.keys(ghost.body).sort(),
      Object.keys(response.body).sort(),
      '不存在的账号与存在的账号响应形状一致',
    )
    assert.equal(ghost.body.devToken?.length, 43, '账号不存在时给一个随机无效令牌')
    assert.notEqual(ghost.body.devToken, response.body.devToken, '随机令牌不应与真实令牌相同')

    const ghostConfirm = await anonymous.request<ErrorBody>('POST', '/auth/password-reset/confirm', {
      csrf: false,
      body: { username: 'no-such-user', token: ghost.body.devToken, password: 'Ghost@2026' },
    })
    assert.equal(ghostConfirm.status, 400, '随机令牌必然无法用于改密')

    const missing = await anonymous.request<ErrorBody>('POST', '/auth/password-reset/request', {
      csrf: false,
      body: {},
    })
    assert.equal(missing.status, 400)
    assert.equal(missing.body.code, 'VALIDATION_ERROR')
  })

  test('devToken 确认改密：204 → 旧会话 401 → 新密码登录 200', async () => {
    const invite = await createInvite(manager, 'front_desk')
    const victim = createClient(baseUrl)
    const created = await register(victim, invite.code, 'confirm-user', 'OldPass@1')
    assert.equal(created.status, 201)
    victim.csrfToken = created.body.csrfToken
    assert.equal((await victim.request<SessionBody>('GET', '/auth/session')).status, 200)

    const requested = await anonymous.request<SessionEnvelope>(
      'POST',
      '/auth/password-reset/request',
      { csrf: false, body: { username: 'confirm-user' } },
    )
    assert.equal(requested.status, 202)
    const token = requested.body.devToken ?? ''

    const confirmed = await anonymous.request<undefined>('POST', '/auth/password-reset/confirm', {
      csrf: false,
      body: { username: 'confirm-user', token, password: 'NewPass@2' },
    })
    assert.equal(confirmed.status, 204)
    assert.equal(confirmed.body, undefined, '204 无正文')

    const stale = await victim.request<ErrorBody>('GET', '/auth/session')
    assert.equal(stale.status, 401, '改密后该员工的全部会话失效')
    assert.equal(stale.body.code, 'UNAUTHENTICATED')

    const oldPassword = await login(createClient(baseUrl), 'confirm-user', 'OldPass@1')
    assert.equal(oldPassword.status, 401)

    const fresh = await login(createClient(baseUrl), 'confirm-user', 'NewPass@2')
    assert.equal(fresh.status, 200)
    assert.equal(fresh.body.user.role, 'front_desk')
  })

  test('错误令牌与已用令牌都返回统一 400，不区分原因', async () => {
    const requested = await anonymous.request<SessionEnvelope>(
      'POST',
      '/auth/password-reset/request',
      { csrf: false, body: { username: 'confirm-user' } },
    )
    const token = requested.body.devToken ?? ''
    assert.ok(token)

    const wrong = await anonymous.request<ErrorBody>('POST', '/auth/password-reset/confirm', {
      csrf: false,
      body: { username: 'confirm-user', token: 'wrong-token', password: 'Another@3' },
    })
    assert.equal(wrong.status, 400)
    assert.equal(wrong.body.code, 'VALIDATION_ERROR')

    // 用户名与令牌不匹配同样失败
    const mismatched = await anonymous.request<ErrorBody>('POST', '/auth/password-reset/confirm', {
      csrf: false,
      body: { username: 'reset-user', token, password: 'Another@3' },
    })
    assert.equal(mismatched.status, 400)
    assert.equal(mismatched.body.code, 'VALIDATION_ERROR')

    const ok = await anonymous.request<undefined>('POST', '/auth/password-reset/confirm', {
      csrf: false,
      body: { username: 'confirm-user', token, password: 'Another@3' },
    })
    assert.equal(ok.status, 204)

    const reused = await anonymous.request<ErrorBody>('POST', '/auth/password-reset/confirm', {
      csrf: false,
      body: { username: 'confirm-user', token, password: 'Whatever@4' },
    })
    assert.equal(reused.status, 400, '令牌一次性')
    assert.equal(reused.body.code, 'VALIDATION_ERROR')
    assert.equal(reused.body.message, wrong.body.message, '失败原因不做区分')
  })

  test('同一 IP + 账号连续 6 次 request 触发 429，并返回 Retry-After', async () => {
    const statuses: number[] = []
    let lastResponse: { status: number; headers: Headers } | undefined
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      const response = await anonymous.request<ErrorBody & SessionEnvelope>(
        'POST',
        '/auth/password-reset/request',
        { csrf: false, body: { username: 'throttled-user' } },
      )
      statuses.push(response.status)
      lastResponse = response
    }

    assert.deepEqual(statuses, [202, 202, 202, 202, 202, 429], '第 6 次触发限流')
    assert.equal(lastResponse?.status, 429)
    const retryAfter = Number(lastResponse?.headers.get('Retry-After') ?? '')
    assert.ok(Number.isInteger(retryAfter) && retryAfter > 0, '带 Retry-After 秒数')

    // 换个账号不受影响（按 IP + 账号计数）
    const other = await anonymous.request<SessionEnvelope>('POST', '/auth/password-reset/request', {
      csrf: false,
      body: { username: 'another-throttled-user' },
    })
    assert.equal(other.status, 202)
  })

  test('注册与找回密码都校验请求来源（跨源写请求 403 CSRF_INVALID）', async () => {
    const invite = await createInvite(manager, 'front_desk')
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

    const resetCrossOrigin = await createClient(baseUrl).request<ErrorBody>(
      'POST',
      '/auth/password-reset/request',
      { csrf: false, origin: 'http://evil.example.com', body: { username: 'reset-user' } },
    )
    assert.equal(resetCrossOrigin.status, 403)
    assert.equal(resetCrossOrigin.body.code, 'CSRF_INVALID')

    // 允许的来源白名单（开发代理）可以通过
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
