import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { createClient, login, nextIdempotencyKey, prepareEnv, removeEnvDir, startServer } from './support.ts'
import type { Client } from './support.ts'

interface PageBody<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

interface ErrorBody {
  code: string
  message: string
}

interface Reservation {
  id: string
  status: string
  checkinDate: string
  checkoutDate: string
}

/**
 * 幂等记录必须与业务写入同事务提交。
 *
 * 旧实现先执行 handler（内部事务已提交预订）再单独写 idempotency_keys：
 * 幂等记录写失败时接口 500，但预订已经落库，同键重试会再下一单。
 *
 * 这里用 SQLite 临时触发器让 idempotency_keys 插入失败来模拟该场景，
 * 并顺带验证 withTransaction 的嵌套语义（内层不 BEGIN、深层抛错由最外层回滚）。
 */
describe('幂等记录与业务写入同事务', () => {
  let dir = ''
  let close: () => Promise<void>
  let manager: Client
  let day: (offset: number) => string

  const stamp = `${Date.now()}`

  async function listAll<T>(path: string, query = 'pageSize=100'): Promise<PageBody<T>> {
    const response = await manager.request<PageBody<T>>('GET', path, { query })
    assert.equal(response.status, 200, `${path} 查询失败`)
    return response.body
  }

  function reservationBody(checkinOffset: number): Record<string, unknown> {
    return {
      roomTypeId: 'deluxe-twin',
      checkinDate: day(checkinOffset),
      checkoutDate: day(checkinOffset + 2),
      guestCount: 2,
      contactName: '幂等测试住客',
      contactPhone: '13911112222',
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
    const today = dates.todayInHotelTimeZone()
    day = (offset: number) => dates.addDays(today, offset)

    manager = createClient(server.baseUrl)
    assert.equal((await login(manager, 'manager', 'Manager@2026')).status, 200)
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('withTransaction 嵌套：内层抛错时最外层整体回滚', async () => {
    const { getDb, withTransaction } = await import('../src/db/index.ts')
    const db = getDb()
    const outerId = `nested-outer-${stamp}`
    const innerId = `nested-inner-${stamp}`
    const insertHotel = (id: string): void => {
      db.prepare(
        `INSERT INTO hotels (id, name, address, time_zone, currency, enabled, created_at, updated_at)
         VALUES (?, '嵌套事务测试店', '', 'Asia/Shanghai', 'CNY', 1, ?, ?)`,
      ).run(id, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
    }

    assert.throws(
      () =>
        withTransaction(() => {
          insertHotel(outerId)
          withTransaction(() => {
            insertHotel(innerId)
            throw new Error('内层失败')
          })
        }),
      /内层失败/,
    )

    const row = db
      .prepare('SELECT COUNT(*) AS count FROM hotels WHERE id IN (?, ?)')
      .get(outerId, innerId) as { count: number }
    assert.equal(row.count, 0, '内层与外层的写入都应被最外层回滚')

    // 回滚后嵌套深度已复位，后续事务仍能正常提交
    withTransaction(() => {
      insertHotel(outerId)
    })
    const committed = db
      .prepare('SELECT COUNT(*) AS count FROM hotels WHERE id = ?')
      .get(outerId) as { count: number }
    assert.equal(committed.count, 1)
    db.prepare('DELETE FROM hotels WHERE id = ?').run(outerId)
  })

  test('幂等记录写入失败时整体回滚：请求 500，预订总数不变', async () => {
    const { getDb } = await import('../src/db/index.ts')
    const db = getDb()
    const totalBefore = (await listAll('/admin/reservations')).total
    const key = nextIdempotencyKey('idempotency-failure')
    const body = reservationBody(70)

    db.exec(
      `CREATE TRIGGER fail_idempotency_insert BEFORE INSERT ON idempotency_keys
       BEGIN SELECT RAISE(ABORT, 'boom'); END;`,
    )
    let failed: { status: number; body: ErrorBody }
    try {
      failed = await manager.request<ErrorBody>('POST', '/admin/reservations', {
        body,
        idempotencyKey: key,
      })
    } finally {
      db.exec('DROP TRIGGER fail_idempotency_insert')
    }

    assert.equal(failed.status, 500, '幂等记录写失败应整体失败')
    assert.equal(failed.body.code, 'INTERNAL_ERROR')

    const totalAfterFailure = (await listAll<Reservation>('/admin/reservations')).total
    assert.equal(totalAfterFailure, totalBefore, '预订写入必须随幂等记录一起回滚')
  })

  test('删除触发器后同键重试返回 201，且只新增一单', async () => {
    const totalBefore = (await listAll('/admin/reservations')).total
    const key = nextIdempotencyKey('idempotency-retry')
    const body = reservationBody(75)

    const retry = await manager.request<Reservation>('POST', '/admin/reservations', {
      body,
      idempotencyKey: key,
    })
    assert.equal(retry.status, 201)
    assert.equal(retry.body.status, 'reserved')

    const totalAfterRetry = (await listAll<Reservation>('/admin/reservations')).total
    assert.equal(totalAfterRetry, totalBefore + 1)

    // 再重试同键只回放原结果，不再新增
    const replay = await manager.request<Reservation>('POST', '/admin/reservations', {
      body,
      idempotencyKey: key,
    })
    assert.equal(replay.status, 201)
    assert.equal(replay.body.id, retry.body.id)

    const totalAfterReplay = (await listAll<Reservation>('/admin/reservations')).total
    assert.equal(totalAfterReplay, totalBefore + 1)
  })

  test('同键重试跨过失败后仍只保留一条预订：失败键在回滚后可用', async () => {
    const { getDb } = await import('../src/db/index.ts')
    const db = getDb()
    const key = nextIdempotencyKey('idempotency-rollback-key')
    const body = reservationBody(80)
    const totalBefore = (await listAll<Reservation>('/admin/reservations')).total

    db.exec(
      `CREATE TRIGGER fail_idempotency_insert BEFORE INSERT ON idempotency_keys
       BEGIN SELECT RAISE(ABORT, 'boom'); END;`,
    )
    try {
      const failed = await manager.request<ErrorBody>('POST', '/admin/reservations', {
        body,
        idempotencyKey: key,
      })
      assert.equal(failed.status, 500)
    } finally {
      db.exec('DROP TRIGGER fail_idempotency_insert')
    }
    assert.equal((await listAll<Reservation>('/admin/reservations')).total, totalBefore)

    const retry = await manager.request<Reservation>('POST', '/admin/reservations', {
      body,
      idempotencyKey: key,
    })
    assert.equal(retry.status, 201)

    // 幂等键已落库：同键第三次请求直接回放，不再产生新单
    const replay = await manager.request<Reservation>('POST', '/admin/reservations', {
      body,
      idempotencyKey: key,
    })
    assert.equal(replay.status, 201)
    assert.equal(replay.body.id, retry.body.id)
    assert.equal((await listAll<Reservation>('/admin/reservations')).total, totalBefore + 1)
  })
})
