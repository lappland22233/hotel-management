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

interface ErrorBody {
  code: string
  message: string
}

interface AdminRoomType {
  id: string
  name: string
  description: string
  bedType: string
  capacity: number
  amenities: string[]
  imageUrls: string[]
  nightlyRateCents: number
  currency: string
  enabled: boolean
}

interface Room {
  id: string
  roomNumber: string
  roomTypeId: string
  floor: string
  enabled: boolean
  maintenance: boolean
  cleaningStatus: 'clean' | 'needs_cleaning'
}

interface RoomStatusItem {
  roomId: string
  roomNumber: string
  roomTypeId: string
  floor: string
  status: string
}

interface StaffItem {
  id: string
  username: string
  displayName: string
  role: string
  enabled: boolean
}

interface AuditLogItem {
  id: string
  actorUsername: string
  action: string
  resourceType: string
  resourceId: string | null
  method: string
  statusCode: number
  detail: Record<string, unknown> | null
  createdAt: string
}

/**
 * 管理后台资源维护：房型、房间、房态看板、员工与审计日志。
 * 覆盖唯一性冲突、字段级更新、状态保护、会话联动与审计去敏。
 */
describe('管理后台资源维护', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let today = ''
  let manager: Client
  let housekeeping: Client

  const stamp = `${Date.now()}`
  let managerId = ''
  let createdRoomTypeId = ''
  let createdRoomTypeName = ''
  let createdRoomType: AdminRoomType | undefined
  let probeStaffId = ''
  let probeStaffUsername = ''
  const probeStaffPassword = 'Probe@2026'
  const auditDisplayName = '临时前台（审计）'

  async function listAll<T>(path: string, query = 'pageSize=100'): Promise<PageBody<T>> {
    const response = await manager.request<PageBody<T>>('GET', path, { query })
    assert.equal(response.status, 200, `${path} 查询失败`)
    return response.body
  }

  /** 审计在响应结束后异步落库，这里短暂重试以免偶发竞态。 */
  async function findAuditLog(
    resourceType: string,
    match: (item: AuditLogItem) => boolean,
  ): Promise<AuditLogItem | undefined> {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const page = await listAll<AuditLogItem>('/admin/audit-logs', `resourceType=${resourceType}`)
      const found = page.items.find(match)
      if (found) {
        return found
      }
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    return undefined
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

    manager = createClient(baseUrl)
    assert.equal((await login(manager, 'manager', 'Manager@2026')).status, 200)
    housekeeping = createClient(baseUrl)
    assert.equal((await login(housekeeping, 'housekeeping', 'HouseKeeping@2026')).status, 200)

    const staffList = await listAll<StaffItem>('/admin/staff')
    const managers = staffList.items.filter((item) => item.role === 'manager' && item.enabled)
    assert.equal(managers.length, 1, '演示数据应只有一个启用中的经理')
    managerId = managers[0]!.id
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('创建房型返回 201，重名返回 409 DUPLICATE_RESOURCE', async () => {
    createdRoomTypeName = `测试房型-${stamp}`
    const input = {
      name: createdRoomTypeName,
      bedType: '1 张 1.8 米大床',
      capacity: 2,
      nightlyRateCents: 52_000,
      currency: 'CNY',
      enabled: true,
      description: '自动化测试创建',
      amenities: ['免费无线网络', '独立卫浴'],
      imageUrls: [],
    }

    const created = await manager.request<AdminRoomType>('POST', '/admin/room-types', {
      body: input,
    })
    assert.equal(created.status, 201)
    assert.equal(created.body.name, input.name)
    assert.equal(created.body.description, input.description)
    assert.equal(created.body.bedType, input.bedType)
    assert.equal(created.body.capacity, 2)
    assert.equal(created.body.nightlyRateCents, 52_000)
    assert.equal(created.body.currency, 'CNY')
    assert.equal(created.body.enabled, true)
    assert.deepEqual(created.body.amenities, input.amenities)
    assert.deepEqual(created.body.imageUrls, [])

    createdRoomTypeId = created.body.id
    createdRoomType = created.body

    const duplicate = await manager.request<ErrorBody>('POST', '/admin/room-types', {
      body: input,
    })
    assert.equal(duplicate.status, 409)
    assert.equal(duplicate.body.code, 'DUPLICATE_RESOURCE')
  })

  test('房型 PATCH 只改金额，其余字段保持不变', async () => {
    assert.ok(createdRoomType !== undefined, '依赖房型创建用例')
    assert.ok(createdRoomTypeId !== '')

    const patched = await manager.request<AdminRoomType>(
      'PATCH',
      `/admin/room-types/${createdRoomTypeId}`,
      { body: { nightlyRateCents: 61_500 } },
    )
    assert.equal(patched.status, 200)
    assert.equal(patched.body.nightlyRateCents, 61_500)
    assert.equal(patched.body.id, createdRoomType.id)
    assert.equal(patched.body.name, createdRoomType.name)
    assert.equal(patched.body.description, createdRoomType.description)
    assert.equal(patched.body.bedType, createdRoomType.bedType)
    assert.equal(patched.body.capacity, createdRoomType.capacity)
    assert.equal(patched.body.currency, createdRoomType.currency)
    assert.equal(patched.body.enabled, createdRoomType.enabled)
    assert.deepEqual(patched.body.amenities, createdRoomType.amenities)
    assert.deepEqual(patched.body.imageUrls, createdRoomType.imageUrls)
  })

  test('停用有在住预订的房型返回 409 INVALID_STATE', async () => {
    const disabled = await manager.request<ErrorBody>('PATCH', '/admin/room-types/deluxe-king', {
      body: { enabled: false },
    })
    assert.equal(disabled.status, 409)
    assert.equal(disabled.body.code, 'INVALID_STATE')

    // 停用失败，房型仍为启用状态
    const page = await listAll<AdminRoomType>('/admin/room-types')
    assert.equal(page.items.find((item) => item.id === 'deluxe-king')?.enabled, true)
  })

  test('房间重复房号返回 409，停用有未完成预订的房间返回 409', async () => {
    const duplicate = await manager.request<ErrorBody>('POST', '/admin/rooms', {
      body: { roomNumber: '201', roomTypeId: 'deluxe-king', floor: '2', enabled: true },
    })
    assert.equal(duplicate.status, 409)
    assert.equal(duplicate.body.code, 'DUPLICATE_RESOURCE')

    const disabled = await manager.request<ErrorBody>('PATCH', '/admin/rooms/room-201', {
      body: { enabled: false },
    })
    assert.equal(disabled.status, 409)
    assert.equal(disabled.body.code, 'INVALID_STATE')

    const rooms = await listAll<Room>('/admin/rooms')
    assert.equal(rooms.items.find((item) => item.id === 'room-201')?.enabled, true)
  })

  test('确认清洁对已清洁房间幂等返回 200', async () => {
    const first = await manager.request<Room>('POST', '/admin/rooms/room-202/mark-clean')
    assert.equal(first.status, 200)
    assert.equal(first.body.cleaningStatus, 'clean')

    const second = await manager.request<Room>('POST', '/admin/rooms/room-202/mark-clean')
    assert.equal(second.status, 200)
    assert.equal(second.body.cleaningStatus, 'clean')
    assert.equal(second.body.id, first.body.id)
  })

  test('创建房间返回 201，默认清洁未维修且在看板中为可用', async () => {
    const created = await manager.request<Room>('POST', '/admin/rooms', {
      body: { roomNumber: '999', roomTypeId: 'deluxe-king', floor: '9', enabled: true },
    })
    assert.equal(created.status, 201)
    assert.equal(created.body.roomNumber, '999')
    assert.equal(created.body.floor, '9')
    assert.equal(created.body.enabled, true)
    assert.equal(created.body.maintenance, false)
    assert.equal(created.body.cleaningStatus, 'clean')

    const board = await listAll<RoomStatusItem>('/admin/room-status', `date=${today}&floor=9`)
    const item = board.items.find((entry) => entry.roomId === created.body.id)
    assert.ok(item, '新房间应出现在房态看板')
    assert.equal(item.status, 'available')
  })

  test('房态看板校验必填 date、拒绝未知参数，并支持状态与楼层过滤', async () => {
    const missingDate = await manager.request<ErrorBody>('GET', '/admin/room-status')
    assert.equal(missingDate.status, 400)
    assert.equal(missingDate.body.code, 'VALIDATION_ERROR')

    const unknownParam = await manager.request<ErrorBody>('GET', '/admin/room-status', {
      query: `date=${today}&unknownParam=1`,
    })
    assert.equal(unknownParam.status, 400)
    assert.equal(unknownParam.body.code, 'VALIDATION_ERROR')

    const occupied = await listAll<RoomStatusItem>('/admin/room-status', `date=${today}&status=occupied`)
    assert.ok(occupied.items.length > 0)
    for (const item of occupied.items) {
      assert.equal(item.status, 'occupied')
    }
    assert.ok(occupied.items.some((item) => item.roomId === 'room-201'))
    assert.equal(occupied.total, occupied.items.length)

    const floorThree = await listAll<RoomStatusItem>('/admin/room-status', `date=${today}&floor=3`)
    assert.ok(floorThree.items.length > 0)
    for (const item of floorThree.items) {
      assert.equal(item.floor, '3')
    }
    const floorTwo = await listAll<RoomStatusItem>('/admin/room-status', `date=${today}&floor=2`)
    assert.ok(floorTwo.items.length > 0)
    for (const item of floorTwo.items) {
      assert.equal(item.floor, '2')
    }
    assert.equal(
      floorThree.items.some((item) => floorTwo.items.some((other) => other.roomId === item.roomId)),
      false,
      '楼层过滤结果应互不重叠',
    )
  })

  test('经理停用唯一启用中的经理返回 409', async () => {
    const disabled = await manager.request<ErrorBody>('PATCH', `/admin/staff/${managerId}`, {
      body: { enabled: false },
    })
    assert.equal(disabled.status, 409)
    assert.equal(disabled.body.code, 'INVALID_STATE')

    const page = await listAll<StaffItem>('/admin/staff')
    assert.equal(page.items.find((item) => item.id === managerId)?.enabled, true)
  })

  test('停用前台后其已有会话立即失效', async () => {
    probeStaffUsername = `fd-probe-${stamp}`
    const created = await manager.request<StaffItem>('POST', '/admin/staff', {
      body: {
        username: probeStaffUsername,
        displayName: '临时前台',
        role: 'front_desk',
        enabled: true,
        password: probeStaffPassword,
      },
    })
    assert.equal(created.status, 201)
    assert.equal(created.body.role, 'front_desk')
    probeStaffId = created.body.id

    const probeClient = createClient(baseUrl)
    assert.equal((await login(probeClient, probeStaffUsername, probeStaffPassword)).status, 200)
    assert.equal((await probeClient.request('GET', '/auth/session')).status, 200)

    const disabled = await manager.request<StaffItem>('PATCH', `/admin/staff/${probeStaffId}`, {
      body: { enabled: false },
    })
    assert.equal(disabled.status, 200)
    assert.equal(disabled.body.enabled, false)

    const afterDisable = await probeClient.request<ErrorBody>('GET', '/auth/session')
    assert.equal(afterDisable.status, 401)
    assert.equal(afterDisable.body.code, 'UNAUTHENTICATED')
  })

  test('修改自己的密码后当前会话仍然可用', async () => {
    const changed = await manager.request<StaffItem>('PATCH', `/admin/staff/${managerId}`, {
      body: { password: 'Manager@2027' },
    })
    assert.equal(changed.status, 200)

    const session = await manager.request('GET', '/auth/session')
    assert.equal(session.status, 200)

    // 还原演示密码，避免影响后续用例与演示数据
    const restored = await manager.request<StaffItem>('PATCH', `/admin/staff/${managerId}`, {
      body: { password: 'Manager@2026' },
    })
    assert.equal(restored.status, 200)
    assert.equal((await manager.request('GET', '/auth/session')).status, 200)
  })

  test('PATCH 携带单字符密码返回 200（密码不强制复杂度）', async () => {
    const patched = await manager.request<StaffItem>('PATCH', `/admin/staff/${probeStaffId}`, {
      body: { password: 'x' },
    })
    assert.equal(patched.status, 200)
    assert.equal(patched.body.id, probeStaffId)
    assert.equal('password' in (patched.body as unknown as Record<string, unknown>), false)
  })

  test('审计日志记录房型创建，明细不含密码字段', async () => {
    assert.ok(createdRoomTypeName !== '')
    const entry = await findAuditLog('room-types', (item) => item.method === 'POST')
    assert.ok(entry, '未查到房型创建的审计记录')
    assert.equal(entry.resourceType, 'room-types')
    assert.equal(entry.statusCode, 201)
    assert.equal(entry.actorUsername, 'manager')
    assert.match(entry.action, /\/admin\/room-types$/)
    assert.equal(JSON.stringify(entry.detail ?? {}).toLowerCase().includes('password'), false)
    assert.equal(entry.detail?.['name'], createdRoomTypeName)

    const listed = await housekeeping.request<ErrorBody>('GET', '/admin/audit-logs')
    assert.equal(listed.status, 403)
    assert.equal(listed.body.code, 'FORBIDDEN')
  })

  test('员工改密的审计明细不含 password 键', async () => {
    const patched = await manager.request<StaffItem>('PATCH', `/admin/staff/${probeStaffId}`, {
      body: { password: 'Audit@2026', displayName: auditDisplayName },
    })
    assert.equal(patched.status, 200)
    assert.equal(patched.body.displayName, auditDisplayName)

    const entry = await findAuditLog(
      'staff',
      (item) =>
        item.method === 'PATCH' &&
        item.resourceId === probeStaffId &&
        item.detail?.['displayName'] === auditDisplayName,
    )
    assert.ok(entry, '未查到员工修改的审计记录')
    assert.equal(entry.statusCode, 200)
    assert.ok(entry.detail !== null)
    assert.equal('password' in entry.detail, false)
    assert.equal('passwordHash' in entry.detail, false)
    assert.equal(JSON.stringify(entry.detail).toLowerCase().includes('password'), false)
    assert.equal(entry.detail['displayName'], auditDisplayName)
  })
})
