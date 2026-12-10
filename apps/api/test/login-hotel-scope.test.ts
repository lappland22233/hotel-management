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
 * 账号只在门店内唯一，同名账号可能存在于多家门店。解析规则以**密码匹配的账号数**为准：
 * 先在该用户名下收集候选（含停用门店），传了 `hotelId` 时该门店优先命中就登录，
 * 否则在其余门店的候选中匹配；恰好 1 个账号密码匹配 → 登录并返回它真实的门店
 * （运维靠它从登录页重新启用已停用的门店），多个 → 400 让用户选门店，
 * 没有 → 401 且不泄露账号分布。门店选择项来自公开接口 `GET /public/hotels`（仅启用门店）。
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

  test('同名账号存在于两家门店（其中一家已停用）且传了第三家门店：400 要求选择门店', async () => {
    const first = await createDisabledHotel('同名门店甲')
    const second = await createDisabledHotel('同名门店乙')
    const duplicate = `dup-login-${stamp}`
    await createStaff(ops, duplicate, first.id)
    await createStaff(ops, duplicate, second.id)
    await disableHotel(second.id)

    // 传一个不含该账号的启用门店（MAIN）：两家门店的密码都匹配，无法判断该登哪一家，
    // 按「密码匹配数」口径交给前端选门店（旧口径是 401）
    const ambiguous = await loginRequest({ username: duplicate, password, hotelId: MAIN })
    assert.equal(ambiguous.status, 400, JSON.stringify(ambiguous.body))
    assert.equal(ambiguous.body.code, 'VALIDATION_ERROR')
    assert.equal(ambiguous.body.fieldErrors?.hotelId, '该账号在多家门店存在，请选择门店')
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

  /** 建员工时可指定密码与启用状态：同名跨店、密码不同等场景需要。 */
  async function createStaffWith(input: {
    username: string
    password?: string
    enabled?: boolean
    hotelId?: string
  }): Promise<void> {
    const response = await ops.request<ErrorBody>('POST', '/admin/staff', {
      body: {
        username: input.username,
        displayName: `员工 ${input.username}`,
        role: 'front_desk',
        enabled: input.enabled ?? true,
        password: input.password ?? password,
        ...(input.hotelId === undefined ? {} : { hotelId: input.hotelId }),
      },
    })
    assert.equal(response.status, 201, `创建员工失败：${JSON.stringify(response.body)}`)
  }

  test('运维所属门店停用 + 启用门店有同名员工（密码不同）：传启用门店 hotelId 仍登录停用门店', async () => {
    const hotel = await createDisabledHotel('同名停用门店D')
    const username = `ops-shadowed-d-${stamp}`
    const opsPassword = 'DisabledOps@2026'
    // 停用门店的运维本人（稍后门店会被停用）
    await createStaffWith({ username, password: opsPassword, hotelId: hotel.id })
    // 唯一启用门店里恰好有同名、密码不同的员工：登录页自动提交的正是这家
    await createStaffWith({ username, password: 'MainDesk@2026', hotelId: MAIN })
    await disableHotel(hotel.id)

    const response = await loginRequest({ username, password: opsPassword, hotelId: MAIN })
    assert.equal(
      response.status,
      200,
      `同名但不匹配密码的启用门店不能挡住停用门店的运维：${JSON.stringify(response.body)}`,
    )
    assert.equal(response.body.user.hotelId, hotel.id, '返回账号真实所属门店（停用门店）')
    assert.equal(response.body.user.username, username)
    assert.ok(response.body.csrfToken.length > 20, '会话仍要有 CSRF 令牌')
  })

  test('同上但省略 hotelId：200（不再因为同名多家一律 400）', async () => {
    const hotel = await createDisabledHotel('同名停用门店E')
    const username = `ops-shadowed-e-${stamp}`
    const opsPassword = 'DisabledOps2@2026'
    await createStaffWith({ username, password: opsPassword, hotelId: hotel.id })
    await createStaffWith({ username, password: 'MainDesk2@2026', hotelId: MAIN })
    await disableHotel(hotel.id)

    const response = await loginRequest({ username, password: opsPassword })
    assert.equal(response.status, 200, JSON.stringify(response.body))
    assert.equal(response.body.user.hotelId, hotel.id, '只有一家门店的密码匹配，无需选店')
    assert.ok(response.body.csrfToken.length > 20)
  })

  test('同名两家（一家停用）且密码相同：省略 hotelId 仍 400 要求选择门店', async () => {
    const hotel = await createDisabledHotel('同名同密码门店F')
    const username = `same-password-f-${stamp}`
    await createStaffWith({ username, password: 'SamePassword@2026', hotelId: hotel.id })
    await createStaffWith({ username, password: 'SamePassword@2026', hotelId: MAIN })
    await disableHotel(hotel.id)

    // 停用门店的账号也计入候选：不能因为「只有一家门店」就替用户猜
    const response = await loginRequest({ username, password: 'SamePassword@2026' })
    assert.equal(response.status, 400, JSON.stringify(response.body))
    assert.equal(response.body.code, 'VALIDATION_ERROR')
    assert.equal(response.body.fieldErrors?.hotelId, '该账号在多家门店存在，请选择门店')

    // 指定门店即可登录该店的账号
    const scoped = await loginRequest({
      username,
      password: 'SamePassword@2026',
      hotelId: hotel.id,
    })
    assert.equal(scoped.status, 200, JSON.stringify(scoped.body))
    assert.equal(scoped.body.user.hotelId, hotel.id)
  })

  test('同名两家、密码只匹配其中一家：200（不需要选门店）', async () => {
    const hotel = await createDisabledHotel('同名异密码门店G')
    const username = `diff-password-g-${stamp}`
    await createStaffWith({ username, password: 'FrontDeskG@2026', hotelId: MAIN })
    await createStaffWith({ username, password: 'RiversideG@2026', hotelId: hotel.id })
    await disableHotel(hotel.id)

    // 编造不出重复密码就能唯一定位：登录的是停用门店的运维
    const response = await loginRequest({ username, password: 'RiversideG@2026' })
    assert.equal(response.status, 200, JSON.stringify(response.body))
    assert.equal(response.body.user.hotelId, hotel.id, '密码唯一匹配的账号就是答案')
    assert.equal(response.body.user.username, username)
  })

  test('同名账号密码全不匹配：401 INVALID_CREDENTIALS（不泄露账号分布）', async () => {
    const hotel = await createDisabledHotel('同名错密码门店H')
    const username = `wrong-password-h-${stamp}`
    await createStaffWith({ username, password: 'FirstH@2026', hotelId: MAIN })
    await createStaffWith({ username, password: 'SecondH@2026', hotelId: hotel.id })
    await disableHotel(hotel.id)

    const wrong = await loginRequest({ username, password: 'NotThePassword@2026' })
    assert.equal(wrong.status, 401, JSON.stringify(wrong.body))
    assert.equal(wrong.body.code, 'INVALID_CREDENTIALS')
    assert.equal('user' in wrong.body, false, '不返回任何会话信息')

    // 指定门店也一样：该门店候选密码不匹配后不再另判品牌，全部门店都不匹配即 401
    const scopedWrong = await loginRequest({
      username,
      password: 'NotThePassword@2026',
      hotelId: MAIN,
    })
    assert.equal(scopedWrong.status, 401, JSON.stringify(scopedWrong.body))
    assert.equal(scopedWrong.body.code, 'INVALID_CREDENTIALS')
  })

  test('停用账号（enabled=0）即使密码正确：401（回归）', async () => {
    const username = `disabled-staff-${stamp}`
    await createStaffWith({ username, password: 'DisabledStaff@2026', enabled: false, hotelId: MAIN })

    const response = await loginRequest({ username, password: 'DisabledStaff@2026' })
    assert.equal(response.status, 401, JSON.stringify(response.body))
    assert.equal(response.body.code, 'INVALID_CREDENTIALS')
    assert.equal('user' in response.body, false, '停用账号不能建立会话')

    const scoped = await loginRequest({
      username,
      password: 'DisabledStaff@2026',
      hotelId: MAIN,
    })
    assert.equal(scoped.status, 401, '指定门店同样不放行')
    assert.equal(scoped.body.code, 'INVALID_CREDENTIALS')
  })
})
