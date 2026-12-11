import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import {
  createClient,
  login,
  nextIdempotencyKey,
  prepareEnv,
  removeEnvDir,
  startServer,
} from './support.ts'
import type { Client } from './support.ts'

interface ErrorBody {
  code: string
  message: string
}

interface Reservation {
  id: string
  hotelId?: string
  roomTypeId: string
  status: string
}

const MAIN = 'hotel-main'
const RIVERSIDE = 'hotel-riverside'

/**
 * 幂等键必须带门店作用域（006 迁移）。
 *
 * `ops_admin` 切店后用同一个键重试时，键属于新门店的新作用域：
 * 既不能回放另一家门店的旧响应，也不能因为别家门店用过该键而报 409。
 * 同一门店内同键同内容仍然回放同一条记录。
 */
describe('幂等记录按门店隔离', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let ops: Client
  let day: (offset: number) => string

  const checkinOffset = 120

  function body(roomTypeId: string): Record<string, unknown> {
    return {
      roomTypeId,
      checkinDate: day(checkinOffset),
      checkoutDate: day(checkinOffset + 1),
      guestCount: 2,
      contactName: '幂等跨店测试',
      contactPhone: '13800000077',
    }
  }

  before(async () => {
    dir = prepareEnv()
    const [{ createApp }, { runMigrations }, { seedDemoData }, dates] = await Promise.all([
      import('../src/app.ts'),
      import('../src/db/migrate.ts'),
      import('../src/db/seed.ts'),
      import('../src/lib/date.ts'),
    ])
    runMigrations()
    seedDemoData()
    const server = await startServer(createApp())
    close = server.close
    baseUrl = server.baseUrl

    const today = dates.todayInHotelTimeZone()
    day = (offset: number) => dates.addDays(today, offset)

    ops = createClient(baseUrl)
    assert.equal((await login(ops, 'ops', 'OpsAdmin@2026')).status, 200)
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('同店同键同内容仍然回放同一条预订（回归）', async () => {
    const key = nextIdempotencyKey('same-hotel')
    const payload = body('deluxe-twin')

    const created = await ops.request<Reservation>('POST', '/admin/reservations', {
      body: payload,
      idempotencyKey: key,
    })
    assert.equal(created.status, 201)

    const replay = await ops.request<Reservation>('POST', '/admin/reservations', {
      body: payload,
      idempotencyKey: key,
    })
    assert.equal(replay.status, 201)
    assert.equal(replay.body.id, created.body.id, '同店同键必须回放同一条')
  })

  test('切店后同键同内容不会回放另一家门店的预订', async () => {
    const key = nextIdempotencyKey('cross-hotel-replay')
    const payload = body('deluxe-twin')

    const inMain = await ops.request<Reservation>('POST', '/admin/reservations', {
      body: payload,
      idempotencyKey: key,
    })
    assert.equal(inMain.status, 201)

    // 切到河畔分店：路径与请求体完全相同（只有 hotelId 查询串不同）
    const inRiverside = await ops.request<Reservation & ErrorBody>('POST', '/admin/reservations', {
      body: payload,
      idempotencyKey: key,
      query: `hotelId=${RIVERSIDE}`,
    })
    assert.notEqual(inRiverside.status, 201, '不得回放 hotel-main 的预订')
    assert.equal('id' in inRiverside.body, false, '响应里不该出现另一家门店的预订 id')
    assert.equal(inRiverside.body.code, 'VALIDATION_ERROR', '河畔分店没有该房型，按业务校验失败')
  })

  test('切店后同键可建立该店自己的新预订：201 且 id 不同', async () => {
    const key = nextIdempotencyKey('cross-hotel-create')

    const inMain = await ops.request<Reservation>('POST', '/admin/reservations', {
      body: body('deluxe-king'),
      idempotencyKey: key,
    })
    assert.equal(inMain.status, 201, JSON.stringify(inMain.body))

    // 同一个键、河畔分店自己的房型：键在新门店作用域内不存在，正常创建
    const riversidePayload = body('riverside-queen')
    const inRiverside = await ops.request<Reservation>('POST', '/admin/reservations', {
      body: riversidePayload,
      idempotencyKey: key,
      query: `hotelId=${RIVERSIDE}`,
    })
    assert.equal(inRiverside.status, 201, '同一键不属于该门店，应作为新请求执行')
    assert.notEqual(inRiverside.body.id, inMain.body.id, '两家门店两条不同的预订')
    assert.equal(inRiverside.body.roomTypeId, 'riverside-queen')

    // 新作用域内的重试照常回放
    const replay = await ops.request<Reservation>('POST', '/admin/reservations', {
      body: riversidePayload,
      idempotencyKey: key,
      query: `hotelId=${RIVERSIDE}`,
    })
    assert.equal(replay.status, 201)
    assert.equal(replay.body.id, inRiverside.body.id)

    // 原来那家门店的键仍然指向自己的记录
    const mainReplay = await ops.request<Reservation>('POST', '/admin/reservations', {
      body: body('deluxe-king'),
      idempotencyKey: key,
    })
    assert.equal(mainReplay.status, 201)
    assert.equal(mainReplay.body.id, inMain.body.id)
  })

  test('幂等记录落库时带上门店 ID', async () => {
    const { getDb } = await import('../src/db/index.ts')
    const rows = getDb()
      .prepare(
        `SELECT DISTINCT hotel_id FROM idempotency_keys ORDER BY hotel_id`,
      )
      .all() as unknown as Array<{ hotel_id: string }>
    assert.deepEqual(
      rows.map((row) => row.hotel_id),
      [MAIN, RIVERSIDE],
      '两个门店各自拥有幂等记录',
    )
  })
})
