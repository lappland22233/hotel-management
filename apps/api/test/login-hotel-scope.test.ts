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
  enabled?: boolean
}

const MAIN = 'hotel-main'
const RIVERSIDE = 'hotel-riverside'

/**
 * 跨店同名账号的登录与门店选择。
 *
 * 账号只在门店内唯一，同名账号可能存在于多家门店。解析规则以**密码匹配的账号集合 M** 为准：
 * 按用户名收集全部门店（含停用门店）的候选并逐个校验密码，得到「密码匹配且启用」的集合。
 * `|M| = 0` → 401；`|M| = 1` → 直接登录该账号（`hotelId` 只作提示，不覆盖唯一结果，
 * 运维靠它从登录页重新启用已停用的门店）；`|M| > 1` 且 `hotelId` 命中其中恰好一个 →
 * 登录它，否则 400 让用户选门店。门店选择项来自公开接口 `GET /public/hotels`
 * （默认仅启用门店，`?includeDisabled=true` 时含停用门店并带 `enabled` 标记）。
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

  test('传了正确 hotelId：集合内有多个匹配时按门店唯一命中，返回该店的 user.hotelId', async () => {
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

  test('账号不在所选门店：集合唯一匹配时登录该账号并返回真实门店；密码错误仍 401', async () => {
    // 该门店没有这个账号，但「密码匹配且启用」的账号全库只有 1 个 → 直接登录它
    // （运维所属门店被停用后前端只能拿到别的门店 hotelId，否则永远登不进来）
    const fallback = await loginRequest({
      username: mainOnlyUsername,
      password,
      hotelId: RIVERSIDE,
    })
    assert.equal(fallback.status, 200, JSON.stringify(fallback.body))
    assert.equal(fallback.body.user.hotelId, MAIN, 'hotelId 只作提示，不覆盖唯一匹配的账号')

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

  test('GET /public/hotels 只返回启用门店的 id / name / enabled，且无需登录', async () => {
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
      assert.deepEqual(
        Object.keys(item).sort(),
        ['enabled', 'id', 'name'],
        '只暴露 id、name 与 enabled（地址、币种、时区不公开）',
      )
      assert.equal(item.enabled, true, '默认只返回启用门店，enabled 恒为 true')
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

    // 传一个不含该账号的启用门店（MAIN）：两家门店的密码都匹配，集合 M 有 2 个元素，
    // 而 MAIN 不在 M 里，无法判断该登哪一家，交给前端选门店（旧口径是 401）
    const ambiguous = await loginRequest({ username: duplicate, password, hotelId: MAIN })
    assert.equal(ambiguous.status, 400, JSON.stringify(ambiguous.body))
    assert.equal(ambiguous.body.code, 'VALIDATION_ERROR')
    assert.equal(ambiguous.body.fieldErrors?.hotelId, '该账号在多家门店存在，请选择门店')
    assert.equal('user' in ambiguous.body, false, '不返回任何会话信息')

    // 带上 M 内的门店时唯一命中该门店
    const scoped = await loginRequest({ username: duplicate, password, hotelId: first.id })
    assert.equal(scoped.status, 200, JSON.stringify(scoped.body))
    assert.equal(scoped.body.user.hotelId, first.id)

    // 不传 hotelId 且同名两家：维持 400 让用户选门店
    const noHotel = await loginRequest({ username: duplicate, password })
    assert.equal(noHotel.status, 400)
    assert.ok(noHotel.body.fieldErrors?.hotelId)
  })

  /** 建员工时可指定密码、启用状态与角色：同名跨店、密码不同、运维身份等场景需要。 */
  async function createStaffWith(input: {
    username: string
    password?: string
    enabled?: boolean
    role?: 'front_desk' | 'manager' | 'ops_admin'
    hotelId?: string
  }): Promise<void> {
    const response = await ops.request<ErrorBody>('POST', '/admin/staff', {
      body: {
        username: input.username,
        displayName: `员工 ${input.username}`,
        role: input.role ?? 'front_desk',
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

  /**
   * 历史缺陷：旧口径是「指定门店命中即登录」。
   * 停用门店的运维持有与唯一启用门店前台相同的用户名与密码时，登录页会
   * 自动提交启用门店的 `hotelId`，于是运维被登录成前台会话，
   * 再也进不了自己的门店去重新启用它（死锁）。
   *
   * 修复后先算出「密码匹配且 `enabled=1`」的集合 M，再按 |M| 决定：
   * 0 → 401；1 → 直接登录；>1 → 只有 `hotelId` 命中 M 中恰好一个才登录，否则 400。
   */
  describe('同名同密码的集合判定（运维不能登进别人门店的会话）', () => {
    /** 造一对同名同密码的账号：停用门店的运维 + 启用门店（MAIN）的前台。 */
    let setAccountCounter = 0
    async function duplicatedOpsAccount(label: string): Promise<{
      hotel: HotelItem
      username: string
      password: string
    }> {
      const hotel = await createDisabledHotel(label)
      setAccountCounter += 1
      // 账号只允许字母、数字、点、下划线与连字符，因此不用中文 label 拼账号
      const username = `same-set-${stamp}-${setAccountCounter}`
      const accountPassword = `SetPassword@${stamp}`
      // 员工必须趁门店还启用时建档，之后才能停用门店
      await createStaffWith({
        username,
        password: accountPassword,
        role: 'ops_admin',
        hotelId: hotel.id,
      })
      await createStaffWith({
        username,
        password: accountPassword,
        role: 'front_desk',
        hotelId: MAIN,
      })
      await disableHotel(hotel.id)
      return { hotel, username, password: accountPassword }
    }

    test('不传 hotelId：|M| = 2 → 400 VALIDATION_ERROR，不替用户猜门店', async () => {
      const { username, password: accountPassword } = await duplicatedOpsAccount('集合门店I')

      const response = await loginRequest({ username, password: accountPassword })
      assert.equal(response.status, 400, JSON.stringify(response.body))
      assert.equal(response.body.code, 'VALIDATION_ERROR')
      assert.equal(response.body.fieldErrors?.hotelId, '该账号在多家门店存在，请选择门店')
      assert.equal('user' in response.body, false, '集合有多个匹配时不建立任何会话')
    })

    test('传停用门店 hotelId：200 且是运维会话，能重新启用自己的门店', async () => {
      const { hotel, username, password: accountPassword } = await duplicatedOpsAccount(
        '集合门店J',
      )

      const response = await loginRequest({
        username,
        password: accountPassword,
        hotelId: hotel.id,
      })
      assert.equal(response.status, 200, JSON.stringify(response.body))
      assert.equal(response.body.user.hotelId, hotel.id, '登录的是停用门店的运维自己')
      assert.equal(response.body.user.role, 'ops_admin')
      assert.ok(response.body.csrfToken.length > 20)

      // 会话可用：能看到全部门店，并能把自己那家重新启用（旧缺陷下这里会是前台会话被拒）
      anonymous.csrfToken = response.body.csrfToken
      const hotels = await anonymous.request<{ items: HotelItem[] }>('GET', '/admin/hotels')
      assert.equal(hotels.status, 200, JSON.stringify(hotels.body))
      assert.ok(hotels.body.items.some((item) => item.id === hotel.id))

      const reenabled = await anonymous.request<HotelItem>('PATCH', `/admin/hotels/${hotel.id}`, {
        body: { enabled: true },
      })
      assert.equal(reenabled.status, 200, `运维必须能重新启用门店：${JSON.stringify(reenabled.body)}`)
      assert.equal(reenabled.body.enabled, true)
    })

    test('传启用门店 hotelId：200 且登录的是该门店同名前台（集合内唯一命中）', async () => {
      const { username, password: accountPassword } = await duplicatedOpsAccount('集合门店K')

      const response = await loginRequest({
        username,
        password: accountPassword,
        hotelId: MAIN,
      })
      assert.equal(response.status, 200, JSON.stringify(response.body))
      assert.equal(response.body.user.hotelId, MAIN, 'hotelId 命中集合里的启用门店前台')
      assert.equal(response.body.user.role, 'front_desk')
      assert.equal(response.body.user.username, username)
    })

    test('同名不同密码：传任意门店（含不含该账号的门店）都登录到密码所属账号', async () => {
      const hotel = await createDisabledHotel('集合门店L')
      const username = `diff-set-l-${stamp}`
      await createStaffWith({
        username,
        password: `OpsL-${stamp}`,
        role: 'ops_admin',
        hotelId: hotel.id,
      })
      await createStaffWith({ username, password: `DeskL-${stamp}`, hotelId: MAIN })
      await disableHotel(hotel.id)

      // 传启用门店（密码不匹配）→ 集合只有一个元素，登录停用门店的运维
      const wrongScope = await loginRequest({
        username,
        password: `OpsL-${stamp}`,
        hotelId: MAIN,
      })
      assert.equal(wrongScope.status, 200, JSON.stringify(wrongScope.body))
      assert.equal(wrongScope.body.user.hotelId, hotel.id)

      // 传第三家门店（根本不含该账号）→ 同样按集合唯一匹配登录
      const thirdScope = await loginRequest({
        username,
        password: `OpsL-${stamp}`,
        hotelId: RIVERSIDE,
      })
      assert.equal(thirdScope.status, 200, JSON.stringify(thirdScope.body))
      assert.equal(thirdScope.body.user.hotelId, hotel.id)

      // 反过来：传停用门店但用前台的密码 → 登录到启用门店的前台
      const frontDesk = await loginRequest({
        username,
        password: `DeskL-${stamp}`,
        hotelId: hotel.id,
      })
      assert.equal(frontDesk.status, 200, JSON.stringify(frontDesk.body))
      assert.equal(frontDesk.body.user.hotelId, MAIN)
      assert.equal(frontDesk.body.user.role, 'front_desk')
    })

    test('停用账号（enabled=0）同名同密码不计入集合：|M| = 1 仍可直接登录', async () => {
      const hotel = await createDisabledHotel('集合门店M')
      const username = `disabled-same-m-${stamp}`
      const accountPassword = `DisabledSet@${stamp}`
      await createStaffWith({
        username,
        password: accountPassword,
        role: 'ops_admin',
        hotelId: hotel.id,
      })
      // 启用门店里同名同密码但已被停用的账号：参与密码校验，但不进入集合 M
      await createStaffWith({
        username,
        password: accountPassword,
        enabled: false,
        hotelId: MAIN,
      })
      await disableHotel(hotel.id)

      const response = await loginRequest({ username, password: accountPassword })
      assert.equal(response.status, 200, JSON.stringify(response.body))
      assert.equal(response.body.user.hotelId, hotel.id, '停用账号不参与集合判定')
      assert.equal(response.body.user.role, 'ops_admin')
    })
  })
})
