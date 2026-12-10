import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { createClient, login, nextIdempotencyKey, prepareEnv, removeEnvDir, startServer } from './support.ts'
import type { Client } from './support.ts'

interface ErrorBody {
  code: string
  message: string
  fieldErrors?: Record<string, string>
}

interface Hotel {
  id: string
  name: string
  address: string
  timeZone: string
  currency: string
  enabled: boolean
}

const MAIN = 'hotel-main'
const RIVERSIDE = 'hotel-riverside'

/**
 * 门店新建与编辑（`hotel:manage`，仅运维管理员）。
 *
 * 覆盖：201/200 的字段回显与服务端生成 id、严格字段校验（时区/币种/非空/未知字段）、
 * 经理 403、PATCH 不存在 404，以及「不能停用最后一家启用门店」的 409。
 */
describe('门店新建与编辑', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let ops: Client
  let manager: Client
  let anonymous: Client
  let createdId = ''

  const stamp = `${Date.now()}`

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
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('运维新建门店：201，id 由服务端生成，字段原样回显', async () => {
    const response = await ops.request<Hotel>('POST', '/admin/hotels', {
      body: {
        name: `新建门店-${stamp}`,
        address: '测试大道 88 号',
        timeZone: 'Asia/Shanghai',
        currency: 'CNY',
        enabled: true,
      },
    })
    assert.equal(response.status, 201, JSON.stringify(response.body))
    assert.ok(response.body.id.length >= 16, 'id 由服务端生成')
    assert.equal(response.body.name, `新建门店-${stamp}`)
    assert.equal(response.body.address, '测试大道 88 号')
    assert.equal(response.body.timeZone, 'Asia/Shanghai')
    assert.equal(response.body.currency, 'CNY')
    assert.equal(response.body.enabled, true)
    createdId = response.body.id

    // 新门店立刻出现在运维的门店列表里
    const list = await ops.request<{ items: Hotel[] }>('GET', '/admin/hotels')
    assert.equal(list.status, 200)
    assert.ok(list.body.items.some((item) => item.id === createdId))
  })

  test('运维编辑门店：200，只改提供的字段', async () => {
    const response = await ops.request<Hotel>('PATCH', `/admin/hotels/${createdId}`, {
      body: { name: `改名门店-${stamp}`, currency: 'JPY' },
    })
    assert.equal(response.status, 200, JSON.stringify(response.body))
    assert.equal(response.body.id, createdId)
    assert.equal(response.body.name, `改名门店-${stamp}`)
    assert.equal(response.body.currency, 'JPY')
    assert.equal(response.body.address, '测试大道 88 号', '未提供的字段保持原值')
    assert.equal(response.body.timeZone, 'Asia/Shanghai')
    assert.equal(response.body.enabled, true)
  })

  test('字段校验：非法时区、小写币种、空名称与未知字段都返回 400', async () => {
    const badTimeZone = await ops.request<ErrorBody>('POST', '/admin/hotels', {
      body: {
        name: '非法时区门店',
        address: '',
        timeZone: 'Mars/Olympus',
        currency: 'CNY',
        enabled: true,
      },
    })
    assert.equal(badTimeZone.status, 400)
    assert.equal(badTimeZone.body.code, 'VALIDATION_ERROR')
    assert.ok(badTimeZone.body.fieldErrors?.timeZone)

    const patchBadTimeZone = await ops.request<ErrorBody>('PATCH', `/admin/hotels/${createdId}`, {
      body: { timeZone: 'Not/AZone' },
    })
    assert.equal(patchBadTimeZone.status, 400)
    assert.ok(patchBadTimeZone.body.fieldErrors?.timeZone)

    const lowerCurrency = await ops.request<ErrorBody>('POST', '/admin/hotels', {
      body: {
        name: '小写币种门店',
        address: '',
        timeZone: 'Asia/Shanghai',
        currency: 'cny',
        enabled: true,
      },
    })
    assert.equal(lowerCurrency.status, 400)
    assert.ok(lowerCurrency.body.fieldErrors?.currency)

    const emptyName = await ops.request<ErrorBody>('POST', '/admin/hotels', {
      body: {
        name: '   ',
        address: '',
        timeZone: 'Asia/Shanghai',
        currency: 'CNY',
        enabled: true,
      },
    })
    assert.equal(emptyName.status, 400)
    assert.ok(emptyName.body.fieldErrors?.name)

    const unknownField = await ops.request<ErrorBody>('POST', '/admin/hotels', {
      body: {
        name: '未知字段门店',
        address: '',
        timeZone: 'Asia/Shanghai',
        currency: 'CNY',
        enabled: true,
        id: 'self-chosen-id',
      },
    })
    assert.equal(unknownField.status, 400, 'id 由服务端生成，不接受客户端指定')
    assert.equal(unknownField.body.code, 'VALIDATION_ERROR')
  })

  test('经理没有 hotel:manage：新建与编辑都返回 403', async () => {
    const created = await manager.request<ErrorBody>('POST', '/admin/hotels', {
      body: {
        name: '经理尝试新建',
        address: '',
        timeZone: 'Asia/Shanghai',
        currency: 'CNY',
        enabled: true,
      },
    })
    assert.equal(created.status, 403)
    assert.equal(created.body.code, 'FORBIDDEN')

    const patched = await manager.request<ErrorBody>('PATCH', `/admin/hotels/${MAIN}`, {
      body: { name: '经理尝试改名' },
    })
    assert.equal(patched.status, 403)
    assert.equal(patched.body.code, 'FORBIDDEN')

    const unauthenticated = await anonymous.request<ErrorBody>('POST', '/admin/hotels', {
      body: {
        name: '未登录尝试新建',
        address: '',
        timeZone: 'Asia/Shanghai',
        currency: 'CNY',
        enabled: true,
      },
    })
    assert.equal(unauthenticated.status, 401)
  })

  test('编辑不存在的门店返回 404', async () => {
    const response = await ops.request<ErrorBody>('PATCH', '/admin/hotels/hotel-missing', {
      body: { name: '不存在' },
    })
    assert.equal(response.status, 404)
    assert.equal(response.body.code, 'NOT_FOUND')
  })

  test('停用最后一家启用门店返回 409 INVALID_STATE', async () => {
    // 河畔分店还有一条演示用的待入住预订：按新语义必须先结清（取消）才能停用
    const settled = await ops.request('POST', '/admin/reservations/reservation-riverside-reserved/cancel', {
      body: { hotelId: RIVERSIDE },
      idempotencyKey: nextIdempotencyKey('hotels-admin-settle'),
    })
    assert.equal(settled.status, 200, `结清河畔分店预订失败：${JSON.stringify(settled.body)}`)

    // 先把新建的门店与河畔分店停用，只留 hotel-main 一家启用
    for (const id of [createdId, RIVERSIDE]) {
      const disabled = await ops.request<Hotel>('PATCH', `/admin/hotels/${id}`, {
        body: { enabled: false },
      })
      assert.equal(disabled.status, 200, `停用 ${id} 失败：${JSON.stringify(disabled.body)}`)
      assert.equal(disabled.body.enabled, false)
    }

    const lastOne = await ops.request<ErrorBody>('PATCH', `/admin/hotels/${MAIN}`, {
      body: { enabled: false },
    })
    assert.equal(lastOne.status, 409)
    assert.equal(lastOne.body.code, 'INVALID_STATE')

    // 失败后该门店仍是启用状态，门户仍有可用门店
    const list = await ops.request<{ items: Hotel[] }>('GET', '/admin/hotels')
    assert.equal(list.body.items.find((item) => item.id === MAIN)?.enabled, true)
    const publicList = await anonymous.request<{ items: Array<{ id: string }> }>(
      'GET',
      '/public/hotels',
    )
    assert.deepEqual(
      publicList.body.items.map((item) => item.id),
      [MAIN],
    )
  })
})
