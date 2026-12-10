import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { createClient, login, prepareEnv, removeEnvDir, startServer } from './support.ts'
import type { Client } from './support.ts'

interface ErrorBody {
  code: string
  message: string
  fieldErrors?: Record<string, string>
}

interface SessionBody {
  user: { id: string; username: string; role: string; hotelId: string }
  csrfToken: string
}

interface HotelItem {
  id: string
  name: string
}

const MAIN = 'hotel-main'
const RIVERSIDE = 'hotel-riverside'

/**
 * 跨店同名账号的登录与门店选择。
 *
 * 账号只在门店内唯一，同名账号可能存在于多家门店。登录必须显式指定门店，
 * 或者在该账号唯一时省略；指定门店后在**该门店优先**校验，该门店没有此账号时
 * 回退到全部门店（含停用门店）按用户名查找：唯一则登录并返回真实门店（运维靠它
 * 从登录页重新启用已停用的门店），同名多家仍 401，不泄露账号分布。
 * 门店选择项来自公开接口 `GET /public/hotels`（仅启用门店，停用门店需要回退）。
 */
describe('跨店同名账号登录与门店选择', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let ops: Client
  let manager: Client
  let anonymous: Client

  const sharedUsername = 'login-shared'
  const mainOnlyUsername = 'login-main-only'
  const password = 'Shared@2026'
  /** 新建门店/员工用唯一后缀，避免与其它用例相撞。 */
  const stamp = `${Date.now()}`

  async function createStaff(
    client: Client,
    username: string,
    hotelId?: string,
  ): Promise<void> {
    const response = await client.request<ErrorBody>('POST', '/admin/staff', {
      body: {
        username,
        displayName: `员工 ${username}`,
        role: 'front_desk',
        enabled: true,
        password,
        ...(hotelId === undefined ? {} : { hotelId }),
      },
    })
    assert.equal(response.status, 201, `创建员工失败：${JSON.stringify(response.body)}`)
  }

  function loginRequest(
    body: Record<string, unknown>,
  ): Promise<{ status: number; body: SessionBody & ErrorBody }> {
    return anonymous.request<SessionBody & ErrorBody>('POST', '/auth/login', {
      body,
      csrf: false,
    })
  }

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

    ops = createClient(baseUrl)
    assert.equal((await login(ops, 'ops', 'OpsAdmin@2026')).status, 200)
    manager = createClient(baseUrl)
    assert.equal((await login(manager, 'manager', 'Manager@2026')).status, 200)
    anonymous = createClient(baseUrl)

    // 两家门店各建一个同名、同密码的员工；另一家店只建一个本店独有的账号
    await createStaff(ops, sharedUsername)
    await createStaff(ops, sharedUsername, RIVERSIDE)
    await createStaff(manager, mainOnlyUsername)
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('未传 hotelId 且同名账号跨店存在：400 VALIDATION_ERROR 并提示选择门店', async () => {
    const response = await loginRequest({ username: sharedUsername, password })
    assert.equal(response.status, 400)
    assert.equal(response.body.code, 'VALIDATION_ERROR')
    assert.equal(response.body.fieldErrors?.hotelId, '该账号在多家门店存在，请选择门店')
    assert.equal('user' in response.body, false, '不返回任何会话信息')
  })

  test('传了正确 hotelId：只在该店校验并返回该店的 user.hotelId', async () => {
    const riverside = await loginRequest({ username: sharedUsername, password, hotelId: RIVERSIDE })
    assert.equal(riverside.status, 200, JSON.stringify(riverside.body))
    assert.equal(riverside.body.user.hotelId, RIVERSIDE)
    assert.equal(riverside.body.user.username, sharedUsername)
    assert.ok(riverside.body.csrfToken.length > 20)

    const main = await loginRequest({ username: sharedUsername, password, hotelId: MAIN })
    assert.equal(main.status, 200)
    assert.equal(main.body.user.hotelId, MAIN)
    assert.notEqual(main.body.user.id, riverside.body.user.id, '两家门店是不同的员工记录')
  })

  test('账号不在所选门店：用户名全局唯一时回退登录并返回真实门店；密码错误仍 401', async () => {
    // 该门店没有这个账号，但用户名全局唯一 → 回退到该账号所属门店登录
    // （运维所属门店被停用后前端只能拿到别的门店 hotelId，否则永远登不进来）
    const fallback = await loginRequest({
      username: mainOnlyUsername,
      password,
      hotelId: RIVERSIDE,
    })
    assert.equal(fallback.status, 200, JSON.stringify(fallback.body))
    assert.equal(fallback.body.user.hotelId, MAIN, '回退后返回账号真实所属门店')

    const wrongPassword = await loginRequest({
      username: sharedUsername,
      password: 'WrongPassword',
      hotelId: MAIN,
    })
    assert.equal(wrongPassword.status, 401)
    assert.equal(wrongPassword.body.code, 'INVALID_CREDENTIALS')
  })

  test('门店不存在：400 VALIDATION_ERROR（fieldErrors.hotelId）', async () => {
    const response = await loginRequest({
      username: sharedUsername,
      password,
      hotelId: 'hotel-missing',
    })
    assert.equal(response.status, 400)
    assert.equal(response.body.code, 'VALIDATION_ERROR')
    assert.ok(response.body.fieldErrors?.hotelId)
  })

  test('同名账号跨店但不带 hotelId 的账号本身唯一时行为不变', async () => {
    const unique = await loginRequest({ username: mainOnlyUsername, password })
    assert.equal(unique.status, 200, '账号只在单店存在时无需指定门店')
    assert.equal(unique.body.user.hotelId, MAIN)
  })

  test('GET /public/hotels 只返回启用门店的 id 与 name，且无需登录', async () => {
    // 新建第三家门店后停用它，验证停用门店不出现在列表里
    const created = await ops.request<HotelItem>('POST', '/admin/hotels', {
      body: {
        name: '即将停用的门店',
        address: '测试路 1 号',
        timeZone: 'Asia/Shanghai',
        currency: 'CNY',
        enabled: true,
      },
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))

    const listedBefore = await anonymous.request<{ items: HotelItem[] }>('GET', '/public/hotels')
    assert.equal(listedBefore.status, 200, '公开接口不需要登录')
    const idsBefore = listedBefore.body.items.map((item) => item.id)
    assert.ok(idsBefore.includes(MAIN))
    assert.ok(idsBefore.includes(RIVERSIDE))
    assert.ok(idsBefore.includes(created.body.id))
    for (const item of listedBefore.body.items) {
      assert.deepEqual(Object.keys(item).sort(), ['id', 'name'], '只暴露 id 与 name')
    }

    const disabled = await ops.request<HotelItem>('PATCH', `/admin/hotels/${created.body.id}`, {
      body: { enabled: false },
    })
    assert.equal(disabled.status, 200)

    const listedAfter = await anonymous.request<{ items: HotelItem[] }>('GET', '/public/hotels')
    const idsAfter = listedAfter.body.items.map((item) => item.id)
    assert.equal(idsAfter.includes(created.body.id), false, '停用门店不在登录页候选里')
    assert.ok(idsAfter.includes(MAIN), '启用门店仍在列表中')

    for (const item of listedAfter.body.items) {
      const response = await loginRequest({
        username: mainOnlyUsername,
        password,
        hotelId: item.id,
      })
      assert.ok([200, 401].includes(response.status), '列表里的门店都能作为 hotelId 使用')
    }
  })

  /** 新建一家门店并立刻停用：用于「停用门店的运维仍能登录」的全部用例。 */
  async function createDisabledHotel(label: string): Promise<HotelItem> {
    const created = await ops.request<HotelItem>('POST', '/admin/hotels', {
      body: {
        name: `${label}-${stamp}`,
        address: '',
        timeZone: 'Asia/Shanghai',
        currency: 'CNY',
        enabled: true,
      },
    })
    assert.equal(created.status, 201, `创建门店失败：${JSON.stringify(created.body)}`)
    return created.body
  }

  async function disableHotel(id: string): Promise<void> {
    const disabled = await ops.request<HotelItem>('PATCH', `/admin/hotels/${id}`, {
      body: { enabled: false },
    })
    assert.equal(disabled.status, 200, `停用门店失败：${JSON.stringify(disabled.body)}`)
  }

  test('运维所属门店已停用、账号唯一，前端误传另一家启用门店的 hotelId：200 且返回真实门店', async () => {
    const hotel = await createDisabledHotel('停用门店A')
    const username = `ops-disabled-a-${stamp}`
    // 员工必须趁门店还启用时建档（停用后写接口 404），随后再停用门店
    await createStaff(ops, username, hotel.id)
    await disableHotel(hotel.id)

    // 前端从 GET /public/hotels 只能拿到启用门店，于是把 MAIN 当成 hotelId 传了上来
    const response = await loginRequest({ username, password, hotelId: MAIN })
    assert.equal(response.status, 200, `停用门店的运维必须能登录：${JSON.stringify(response.body)}`)
    assert.equal(response.body.user.hotelId, hotel.id, '返回账号真实所属门店，而不是误传的门店')
    assert.equal(response.body.user.username, username)
    assert.ok(response.body.csrfToken.length > 20, '会话仍要有 CSRF 令牌')
  })

  test('运维所属门店已停用且账号唯一，不传 hotelId：200 并返回真实门店', async () => {
    const hotel = await createDisabledHotel('停用门店B')
    const username = `ops-disabled-b-${stamp}`
    await createStaff(ops, username, hotel.id)
    await disableHotel(hotel.id)

    const response = await loginRequest({ username, password })
    assert.equal(response.status, 200, JSON.stringify(response.body))
    assert.equal(response.body.user.hotelId, hotel.id)
  })

  test('带上正确 hotelId（门店已停用）：200（回归，登录不检查门店启用状态）', async () => {
    const hotel = await createDisabledHotel('停用门店C')
    const username = `ops-disabled-c-${stamp}`
    await createStaff(ops, username, hotel.id)
    await disableHotel(hotel.id)

    const direct = await loginRequest({ username, password, hotelId: hotel.id })
    assert.equal(direct.status, 200, JSON.stringify(direct.body))
    assert.equal(direct.body.user.hotelId, hotel.id)
    assert.equal(direct.body.user.username, username)
    assert.ok(direct.body.csrfToken.length > 20, '仍要签发 CSRF 令牌，否则登录后无法操作')
  })

  test('同名账号存在于两家门店（其中一家已停用）且传了第三家门店：401 INVALID_CREDENTIALS', async () => {
    const first = await createDisabledHotel('同名门店甲')
    const second = await createDisabledHotel('同名门店乙')
    const duplicate = `dup-login-${stamp}`
    await createStaff(ops, duplicate, first.id)
    await createStaff(ops, duplicate, second.id)
    await disableHotel(second.id)

    // 传一个不含该账号的启用门店（MAIN）：回退查找发现同名两家，不能猜一家
    const ambiguous = await loginRequest({ username: duplicate, password, hotelId: MAIN })
    assert.equal(ambiguous.status, 401, JSON.stringify(ambiguous.body))
    assert.equal(ambiguous.body.code, 'INVALID_CREDENTIALS')
    assert.equal('user' in ambiguous.body, false, '不返回任何会话信息')

    // 带上正确的 hotelId 时仍是「优先在该门店校验」
    const scoped = await loginRequest({ username: duplicate, password, hotelId: first.id })
    assert.equal(scoped.status, 200, JSON.stringify(scoped.body))
    assert.equal(scoped.body.user.hotelId, first.id)

    // 不传 hotelId 且同名两家：维持 400 让用户选门店
    const noHotel = await loginRequest({ username: duplicate, password })
    assert.equal(noHotel.status, 400)
    assert.ok(noHotel.body.fieldErrors?.hotelId)
  })
})
