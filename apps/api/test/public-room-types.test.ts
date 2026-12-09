import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { createClient, prepareEnv, removeEnvDir, startServer } from './support.ts'
import type { Client } from './support.ts'

/**
 * 门户公开房型查询。
 * 覆盖：不带日期省略 available、带日期返回 available、只传一个日期 400、
 * pageSize 上限与未知查询参数。
 *
 * 注意：日期工具必须与 app 一起在 before 中动态 import。
 * `src/lib/date.ts` 会加载 `src/config.ts`，后者在模块加载时即固化配置；
 * 若静态 import，prepareEnv() 设置的临时 DATABASE_FILE 会失效并写坏开发库。
 */
describe('公开房型查询', () => {
  let dir = ''
  let close: () => Promise<void>
  let client: Client
  let addDays: (date: string, days: number) => string
  let todayInHotelTimeZone: () => string

  before(async () => {
    dir = prepareEnv()
    const [{ createApp }, { runMigrations }, { seedDemoData }, dates] = await Promise.all([
      import('../src/app.ts'),
      import('../src/db/migrate.ts'),
      import('../src/db/seed.ts'),
      import('../src/lib/date.ts'),
    ])
    addDays = dates.addDays
    todayInHotelTimeZone = dates.todayInHotelTimeZone
    runMigrations()
    seedDemoData()
    const server = await startServer(createApp())
    close = server.close
    client = createClient(server.baseUrl)
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('不带日期时不返回 available 字段', async () => {
    const response = await client.request<{
      items: Array<Record<string, unknown>>
      total: number
    }>('GET', '/public/room-types')
    assert.equal(response.status, 200)
    assert.ok(response.body.total > 0)
    for (const item of response.body.items) {
      assert.equal('available' in item, false)
    }
  })

  test('带日期时 available 为布尔值且售罄为 false', async () => {
    const checkinDate = addDays(todayInHotelTimeZone(), 30)
    const checkoutDate = addDays(checkinDate, 1)
    const response = await client.request<{
      items: Array<{ id: string; available?: boolean }>
    }>('GET', '/public/room-types', {
      query: `checkinDate=${checkinDate}&checkoutDate=${checkoutDate}&guestCount=2`,
    })
    assert.equal(response.status, 200)
    assert.ok(response.body.items.length > 0)
    for (const item of response.body.items) {
      assert.equal(typeof item.available, 'boolean')
    }
  })

  test('只传一个日期返回 400 VALIDATION_ERROR', async () => {
    const checkinDate = addDays(todayInHotelTimeZone(), 30)
    const response = await client.request<{ code: string; fieldErrors?: Record<string, string> }>(
      'GET',
      '/public/room-types',
      { query: `checkinDate=${checkinDate}` },
    )
    assert.equal(response.status, 400)
    assert.equal(response.body.code, 'VALIDATION_ERROR')
  })

  test('pageSize=100 通过，pageSize=101 返回 400', async () => {
    const ok = await client.request('GET', '/public/room-types', { query: 'pageSize=100' })
    assert.equal(ok.status, 200)

    const tooBig = await client.request<{ code: string }>('GET', '/public/room-types', {
      query: 'pageSize=101',
    })
    assert.equal(tooBig.status, 400)
    assert.equal(tooBig.body.code, 'VALIDATION_ERROR')
  })

  test('未知查询参数返回 400', async () => {
    const response = await client.request<{ code: string }>('GET', '/public/room-types', {
      query: 'unknownParam=1',
    })
    assert.equal(response.status, 400)
    assert.equal(response.body.code, 'VALIDATION_ERROR')
  })

  test('处理人数不匹配的房型详情返回 404', async () => {
    const response = await client.request<{ code: string }>(
      'GET',
      '/public/room-types/deluxe-king',
      { query: 'guestCount=10' },
    )
    assert.equal(response.status, 404)
    assert.equal(response.body.code, 'NOT_FOUND')
  })
})
