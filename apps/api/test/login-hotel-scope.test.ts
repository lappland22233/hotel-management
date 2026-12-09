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
 * 或者在该账号唯一时省略；指定门店后只在该店校验，不泄露账号分布。
 * 门店选择项来自公开接口 `GET /public/hotels`（仅启用门店）。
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

  test('账号不在所选门店：401 INVALID_CREDENTIALS（不泄露账号分布）', async () => {
    const wrongHotel = await loginRequest({
      username: mainOnlyUsername,
      password,
      hotelId: RIVERSIDE,
    })
    assert.equal(wrongHotel.status, 401)
    assert.equal(wrongHotel.body.code, 'INVALID_CREDENTIALS')

    const wrongHotelShared = await loginRequest({
      username: sharedUsername,
      password: 'WrongPassword',
      hotelId: MAIN,
    })
    assert.equal(wrongHotelShared.status, 401)
    assert.equal(wrongHotelShared.body.code, 'INVALID_CREDENTIALS')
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
})
