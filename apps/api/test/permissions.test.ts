import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { createClient, login, prepareEnv, removeEnvDir, startServer } from './support.ts'
import type { Client } from './support.ts'

interface PageBody<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

interface StaffItem {
  id: string
  username: string
  displayName: string
  role: string
  enabled: boolean
}

interface ErrorBody {
  code: string
  message: string
}

/** 经理可查看与维护的业务角色，与 docs/roles-and-permissions.md 一致。 */
const BUSINESS_ROLES = ['housekeeping', 'room_attendant', 'front_desk', 'manager']

/**
 * 角色权限矩阵。
 * 保洁与客房服务员只有 room:* / roomType:view 权限；前台增加预订；
 * 经理增加员工与审计但不含 ops_admin；运维管理员为兜底的全权限角色。
 */
describe('角色权限矩阵', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let today = ''
  let housekeeping: Client
  let attendant: Client
  let frontDesk: Client
  let manager: Client
  let ops: Client

  async function signIn(username: string, password: string): Promise<Client> {
    const client = createClient(baseUrl)
    const response = await login(client, username, password)
    assert.equal(response.status, 200, `${username} 登录失败`)
    return client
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
    today = dates.todayInHotelTimeZone()

    housekeeping = await signIn('housekeeping', 'HouseKeeping@2026')
    attendant = await signIn('attendant', 'Attendant@2026')
    frontDesk = await signIn('frontdesk', 'FrontDesk@2026')
    manager = await signIn('manager', 'Manager@2026')
    ops = await signIn('ops', 'OpsAdmin@2026')
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('保洁可查看房态、房间、房型并确认清洁，但无权访问预订、员工与审计', async () => {
    const board = await housekeeping.request('GET', '/admin/room-status', {
      query: `date=${today}`,
    })
    assert.equal(board.status, 200)

    const rooms = await housekeeping.request('GET', '/admin/rooms')
    assert.equal(rooms.status, 200)

    const roomTypes = await housekeeping.request('GET', '/admin/room-types')
    assert.equal(roomTypes.status, 200)

    const markClean = await housekeeping.request('POST', '/admin/rooms/room-202/mark-clean')
    assert.equal(markClean.status, 200)

    const reservations = await housekeeping.request<ErrorBody>('GET', '/admin/reservations')
    assert.equal(reservations.status, 403)
    assert.equal(reservations.body.code, 'FORBIDDEN')

    const staff = await housekeeping.request<ErrorBody>('GET', '/admin/staff')
    assert.equal(staff.status, 403)
    assert.equal(staff.body.code, 'FORBIDDEN')

    const auditLogs = await housekeeping.request<ErrorBody>('GET', '/admin/audit-logs')
    assert.equal(auditLogs.status, 403)
    assert.equal(auditLogs.body.code, 'FORBIDDEN')

    const createRoom = await housekeeping.request<ErrorBody>('POST', '/admin/rooms', {
      body: { roomNumber: '901', roomTypeId: 'deluxe-king', floor: '9', enabled: true },
    })
    assert.equal(createRoom.status, 403)
    assert.equal(createRoom.body.code, 'FORBIDDEN')
  })

  test('客房服务员与保洁同样只有房态与房间权限', async () => {
    const board = await attendant.request('GET', '/admin/room-status', { query: `date=${today}` })
    assert.equal(board.status, 200)

    const rooms = await attendant.request('GET', '/admin/rooms')
    assert.equal(rooms.status, 200)

    const roomTypes = await attendant.request('GET', '/admin/room-types')
    assert.equal(roomTypes.status, 200)

    const markClean = await attendant.request('POST', '/admin/rooms/room-203/mark-clean')
    assert.equal(markClean.status, 200)

    const reservations = await attendant.request<ErrorBody>('GET', '/admin/reservations')
    assert.equal(reservations.status, 403)
    assert.equal(reservations.body.code, 'FORBIDDEN')
  })

  test('前台可访问预订，但无权访问员工与房型维护', async () => {
    const reservations = await frontDesk.request('GET', '/admin/reservations')
    assert.equal(reservations.status, 200)

    const staff = await frontDesk.request<ErrorBody>('GET', '/admin/staff')
    assert.equal(staff.status, 403)
    assert.equal(staff.body.code, 'FORBIDDEN')

    const createRoomType = await frontDesk.request<ErrorBody>('POST', '/admin/room-types', {
      body: {
        name: `前台越权房型-${Date.now()}`,
        bedType: '1 张大床',
        capacity: 2,
        nightlyRateCents: 10_000,
        currency: 'CNY',
        enabled: true,
      },
    })
    assert.equal(createRoomType.status, 403)
    assert.equal(createRoomType.body.code, 'FORBIDDEN')
  })

  test('经理只能看到业务角色，且不能创建运维管理员', async () => {
    const list = await manager.request<PageBody<StaffItem>>('GET', '/admin/staff', {
      query: 'pageSize=100',
    })
    assert.equal(list.status, 200)
    assert.ok(list.body.total > 0)
    for (const item of list.body.items) {
      assert.ok(
        BUSINESS_ROLES.includes(item.role),
        `经理不应看到角色 ${item.role}`,
      )
      assert.notEqual(item.role, 'ops_admin')
    }
    assert.equal(
      list.body.items.some((item) => item.username === 'ops'),
      false,
    )

    const forbidden = await manager.request<ErrorBody>('POST', '/admin/staff', {
      body: {
        username: `manager-made-ops-${Date.now()}`,
        displayName: '越权运维',
        role: 'ops_admin',
        enabled: true,
        password: 'Probe@2026',
      },
    })
    assert.equal(forbidden.status, 403)
    assert.equal(forbidden.body.code, 'FORBIDDEN')
  })

  test('运维管理员可查看含 ops_admin 的员工列表、创建运维账号并查询审计', async () => {
    const list = await ops.request<PageBody<StaffItem>>('GET', '/admin/staff', {
      query: 'pageSize=100',
    })
    assert.equal(list.status, 200)
    assert.ok(list.body.items.some((item) => item.role === 'ops_admin'))
    assert.ok(list.body.items.some((item) => item.username === 'ops'))

    const created = await ops.request<StaffItem & Record<string, unknown>>('POST', '/admin/staff', {
      body: {
        username: `ops-probe-${Date.now()}`,
        displayName: '运维备岗',
        role: 'ops_admin',
        enabled: true,
        password: 'Probe@2026',
      },
    })
    assert.equal(created.status, 201)
    assert.equal(created.body.role, 'ops_admin')
    assert.equal(created.body.enabled, true)
    assert.equal('password' in created.body, false)
    assert.equal('passwordHash' in created.body, false)
    assert.equal('password_hash' in created.body, false)

    const auditLogs = await ops.request<PageBody<unknown>>('GET', '/admin/audit-logs')
    assert.equal(auditLogs.status, 200)
    assert.ok(auditLogs.body.total > 0)
  })

  test('未登录访问任一管理接口返回 401 UNAUTHENTICATED', async () => {
    const anonymous = createClient(baseUrl)
    const requests: Array<{ path: string; query?: string }> = [
      { path: '/admin/rooms' },
      { path: '/admin/room-types' },
      { path: '/admin/room-status', query: `date=${today}` },
      { path: '/admin/reservations' },
      { path: '/admin/staff' },
      { path: '/admin/audit-logs' },
    ]
    for (const request of requests) {
      const response = await anonymous.request<ErrorBody>('GET', request.path, {
        query: request.query,
      })
      assert.equal(response.status, 401, `${request.path} 应要求登录`)
      assert.equal(response.body.code, 'UNAUTHENTICATED')
    }
  })
})
