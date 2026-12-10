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
}

interface Room {
  id: string
  roomNumber: string
  roomTypeId: string
}

interface RoomStatusItem {
  roomId: string
  roomNumber: string
}

interface ReservationSummary {
  id: string
  roomTypeId: string
  status: string
}

interface StaffItem {
  id: string
  username: string
  role: string
  hotelId: string
}

interface AuditLogItem {
  id: string
  hotelId: string
  resourceId: string | null
  path: string
}

interface SessionBody {
  user: { id: string; role: string; hotelId: string }
  csrfToken: string
}

interface PublicRoomType {
  id: string
  available?: boolean
}

const MAIN = 'hotel-main'
const RIVERSIDE = 'hotel-riverside'

/**
 * 多门店数据隔离。
 * 覆盖：普通角色只看本店、跨店资源 404、运维按 hotelId 切换与缺省回本店、
 * 普通角色传入的 hotelId 被忽略、跨店入住拒绝、库存不跨店串用、
 * 会话返回 hotelId 与公开查询的门店缺省值。
 */
describe('多门店数据隔离', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let today = ''
  let addDays: (date: string, days: number) => string
  let manager: Client
  let frontDesk: Client
  let housekeeping: Client
  let ops: Client
  let anonymous: Client

  function day(offset: number): string {
    return addDays(today, offset)
  }

  async function signIn(username: string, password: string): Promise<Client> {
    const client = createClient(baseUrl)
    const response = await login(client, username, password)
    assert.equal(response.status, 200, `${username} 登录失败`)
    return client
  }

  async function listAll<T>(
    client: Client,
    path: string,
    query = 'pageSize=100',
  ): Promise<PageBody<T>> {
    const response = await client.request<PageBody<T>>('GET', path, { query })
    assert.equal(response.status, 200, `${path} 查询失败`)
    return response.body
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
    addDays = dates.addDays
    today = dates.todayInHotelTimeZone()

    manager = await signIn('manager', 'Manager@2026')
    frontDesk = await signIn('frontdesk', 'FrontDesk@2026')
    housekeeping = await signIn('housekeeping', 'HouseKeeping@2026')
    ops = await signIn('ops', 'OpsAdmin@2026')
    anonymous = createClient(baseUrl)
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('前台只能看到本店房型、房间、预订与房态', async () => {
    const roomTypes = await listAll<AdminRoomType>(frontDesk, '/admin/room-types')
    assert.ok(roomTypes.total > 0)
    assert.equal(
      roomTypes.items.some((item) => item.id === 'riverside-queen'),
      false,
      '前台不应看到河畔分店的房型',
    )

    const rooms = await listAll<Room>(frontDesk, '/admin/rooms')
    assert.ok(rooms.total > 0)
    assert.equal(
      rooms.items.some((item) => item.id.startsWith('room-riverside-')),
      false,
      '前台不应看到河畔分店的房间',
    )

    const reservations = await listAll<ReservationSummary>(frontDesk, '/admin/reservations')
    assert.ok(reservations.total > 0)
    assert.equal(
      reservations.items.some((item) => item.id === 'reservation-riverside-reserved'),
      false,
      '前台不应看到河畔分店的预订',
    )

    const board = await listAll<RoomStatusItem>(
      frontDesk,
      '/admin/room-status',
      `date=${today}&pageSize=100`,
    )
    assert.ok(board.total > 0)
    assert.equal(
      board.items.some((item) => item.roomNumber === '501' || item.roomNumber === '601'),
      false,
      '房态看板不应包含河畔分店的房间',
    )
  })

  test('按 id 访问他店资源返回 404（不泄露存在性）', async () => {
    const patchRoom = await manager.request<ErrorBody>('PATCH', '/admin/rooms/room-riverside-501', {
      body: { floor: '9' },
    })
    assert.equal(patchRoom.status, 404)
    assert.equal(patchRoom.body.code, 'NOT_FOUND')

    const markClean = await manager.request<ErrorBody>(
      'POST',
      '/admin/rooms/room-riverside-501/mark-clean',
    )
    assert.equal(markClean.status, 404)

    const patchRoomType = await manager.request<ErrorBody>(
      'PATCH',
      '/admin/room-types/riverside-queen',
      { body: { capacity: 3 } },
    )
    assert.equal(patchRoomType.status, 404)

    const reservation = await manager.request<ErrorBody>(
      'GET',
      '/admin/reservations/reservation-riverside-reserved',
    )
    assert.equal(reservation.status, 404)
    assert.equal(reservation.body.code, 'NOT_FOUND')

    const cancel = await manager.request<ErrorBody>(
      'POST',
      '/admin/reservations/reservation-riverside-reserved/cancel',
      { idempotencyKey: nextIdempotencyKey('cross-hotel-cancel') },
    )
    assert.equal(cancel.status, 404)
  })

  test('运维通过 hotelId 切换可见他店数据', async () => {
    const roomTypes = await listAll<AdminRoomType>(
      ops,
      '/admin/room-types',
      `hotelId=${RIVERSIDE}&pageSize=100`,
    )
    assert.equal(roomTypes.total, 2)
    assert.deepEqual(
      roomTypes.items.map((item) => item.id).sort(),
      ['riverside-queen', 'riverside-twin'],
    )

    const rooms = await listAll<Room>(ops, '/admin/rooms', `hotelId=${RIVERSIDE}&pageSize=100`)
    assert.equal(rooms.total, 4)
    assert.ok(rooms.items.every((item) => item.id.startsWith('room-riverside-')))

    const reservations = await listAll<ReservationSummary>(
      ops,
      '/admin/reservations',
      `hotelId=${RIVERSIDE}&pageSize=100`,
    )
    assert.equal(reservations.total, 1)
    assert.equal(reservations.items[0]?.id, 'reservation-riverside-reserved')

    const board = await listAll<RoomStatusItem>(
      ops,
      '/admin/room-status',
      `date=${today}&hotelId=${RIVERSIDE}&pageSize=100`,
    )
    assert.equal(board.total, 4)

    const detail = await ops.request<ReservationSummary>(
      'GET',
      '/admin/reservations/reservation-riverside-reserved',
      { query: `hotelId=${RIVERSIDE}` },
    )
    assert.equal(detail.status, 200)
    assert.equal(detail.body.id, 'reservation-riverside-reserved')
  })

  test('运维不传 hotelId 时按本店（hotel-main）处理', async () => {
    const roomTypes = await listAll<AdminRoomType>(ops, '/admin/room-types')
    assert.ok(roomTypes.total >= 4)
    assert.equal(
      roomTypes.items.some((item) => item.id.startsWith('riverside-')),
      false,
    )

    const rooms = await listAll<Room>(ops, '/admin/rooms')
    assert.ok(rooms.total >= 12)
    assert.equal(
      rooms.items.some((item) => item.id.startsWith('room-riverside-')),
      false,
    )

    // 不存在的门店返回 404，而不是静默返回空列表
    const missing = await ops.request<ErrorBody>('GET', '/admin/rooms', {
      query: 'hotelId=hotel-missing',
    })
    assert.equal(missing.status, 404)
    assert.equal(missing.body.code, 'NOT_FOUND')
  })

  test('普通角色传入的 hotelId 被忽略，仍只看本店', async () => {
    const roomTypes = await listAll<AdminRoomType>(
      manager,
      '/admin/room-types',
      `hotelId=${RIVERSIDE}&pageSize=100`,
    )
    assert.equal(
      roomTypes.items.some((item) => item.id.startsWith('riverside-')),
      false,
      '经理传入 hotelId 不应切到别家门店',
    )

    const rooms = await listAll<Room>(housekeeping, '/admin/rooms', `hotelId=${RIVERSIDE}`)
    assert.equal(
      rooms.items.some((item) => item.id.startsWith('room-riverside-')),
      false,
    )

    // 即使传入别家门店，本店资源仍可正常访问
    const mainReservation = await manager.request<ReservationSummary>(
      'GET',
      '/admin/reservations/reservation-arriving',
      { query: `hotelId=${RIVERSIDE}` },
    )
    assert.equal(mainReservation.status, 200)
  })

  test('跨店入住（房间属于他店）返回 404', async () => {
    const created = await manager.request<{ id: string }>('POST', '/admin/reservations', {
      body: {
        roomTypeId: 'deluxe-king',
        checkinDate: day(70),
        checkoutDate: day(71),
        guestCount: 2,
        contactName: '跨店测试',
        contactPhone: '13800000009',
      },
      idempotencyKey: nextIdempotencyKey('cross-hotel-checkin'),
    })
    assert.equal(created.status, 201)

    const checkIn = await manager.request<ErrorBody>(
      'POST',
      `/admin/reservations/${created.body.id}/check-in`,
      {
        body: { roomId: 'room-riverside-501' },
        idempotencyKey: nextIdempotencyKey('cross-hotel-checkin-action'),
      },
    )
    assert.equal(checkIn.status, 404)
    assert.equal(checkIn.body.code, 'NOT_FOUND')
  })

  test('库存不跨店串用：hotel-main 售罄不影响 hotel-riverside', async () => {
    const checkinDate = day(80)
    const checkoutDate = day(81)

    // 高级大床房在 hotel-main 只有 3 间，订满 3 条后第 4 条应冲突
    for (let index = 0; index < 3; index += 1) {
      const created = await manager.request<{ id: string }>('POST', '/admin/reservations', {
        body: {
          roomTypeId: 'deluxe-king',
          checkinDate,
          checkoutDate,
          guestCount: 2,
          contactName: `售罄测试${index}`,
          contactPhone: '13800000010',
        },
        idempotencyKey: nextIdempotencyKey('sold-out'),
      })
      assert.equal(created.status, 201)
    }

    const soldOut = await manager.request<ErrorBody>('POST', '/admin/reservations', {
      body: {
        roomTypeId: 'deluxe-king',
        checkinDate,
        checkoutDate,
        guestCount: 2,
        contactName: '售罄测试超额',
        contactPhone: '13800000010',
      },
      idempotencyKey: nextIdempotencyKey('sold-out'),
    })
    assert.equal(soldOut.status, 409)
    assert.equal(soldOut.body.code, 'INVENTORY_CONFLICT')

    // hotel-main 的门户列表：该房型不可售
    const mainList = await anonymous.request<PageBody<PublicRoomType>>('GET', '/public/room-types', {
      query: `checkinDate=${checkinDate}&checkoutDate=${checkoutDate}`,
    })
    assert.equal(mainList.status, 200)
    const mainKing = mainList.body.items.find((item) => item.id === 'deluxe-king')
    assert.equal(mainKing?.available, false)

    // hotel-riverside 的房型不受影响
    const riversideList = await anonymous.request<PageBody<PublicRoomType>>(
      'GET',
      '/public/room-types',
      { query: `checkinDate=${checkinDate}&checkoutDate=${checkoutDate}&hotelId=${RIVERSIDE}` },
    )
    assert.equal(riversideList.status, 200)
    assert.equal(riversideList.body.total, 2)
    for (const item of riversideList.body.items) {
      assert.equal(item.available, true, `${item.id} 不应受别家门店售罄影响`)
    }

    // 河畔分店自己也能正常下单，证明库存按门店独立统计
    const riversideReservation = await ops.request<{ id: string }>('POST', '/admin/reservations', {
      body: {
        roomTypeId: 'riverside-queen',
        checkinDate,
        checkoutDate,
        guestCount: 2,
        contactName: '河畔住客',
        contactPhone: '13800000011',
        hotelId: RIVERSIDE,
      },
      idempotencyKey: nextIdempotencyKey('riverside-create'),
    })
    assert.equal(riversideReservation.status, 201)
  })

  test('会话响应带所属门店 hotelId', async () => {
    const client = createClient(baseUrl)
    const response = await login(client, 'manager', 'Manager@2026')
    assert.equal(response.status, 200)
    assert.equal(response.body.user.hotelId, MAIN)

    const session = await client.request<SessionBody>('GET', '/auth/session')
    assert.equal(session.status, 200)
    assert.equal(session.body.user.hotelId, MAIN)

    const opsSession = await ops.request<SessionBody>('GET', '/auth/session')
    assert.equal(opsSession.status, 200)
    assert.equal(opsSession.body.user.hotelId, MAIN)
  })

  test('公开房型查询缺省使用首家启用门店，可按 hotelId 指定门店', async () => {
    const defaultList = await anonymous.request<PageBody<PublicRoomType>>(
      'GET',
      '/public/room-types',
      { query: 'pageSize=100' },
    )
    assert.equal(defaultList.status, 200)
    assert.ok(defaultList.body.total >= 4)
    assert.equal(
      defaultList.body.items.some((item) => item.id.startsWith('riverside-')),
      false,
      '缺省门店应为 hotel-main',
    )

    const riversideList = await anonymous.request<PageBody<PublicRoomType>>(
      'GET',
      '/public/room-types',
      { query: `hotelId=${RIVERSIDE}&pageSize=100` },
    )
    assert.equal(riversideList.status, 200)
    assert.equal(riversideList.body.total, 2)

    // 本店房型在他店查询时视作不存在
    const crossDetail = await anonymous.request<ErrorBody>(
      'GET',
      '/public/room-types/deluxe-king',
      { query: `hotelId=${RIVERSIDE}` },
    )
    assert.equal(crossDetail.status, 404)

    const ownDetail = await anonymous.request<PublicRoomType>(
      'GET',
      '/public/room-types/riverside-queen',
      { query: `hotelId=${RIVERSIDE}` },
    )
    assert.equal(ownDetail.status, 200)
    assert.equal(ownDetail.body.id, 'riverside-queen')
  })

  test('员工读写按门店隔离，经理看不到也改不了他店员工', async () => {
    const created = await ops.request<StaffItem>('POST', '/admin/staff', {
      body: {
        username: `riverside-staff-${Date.now()}`,
        displayName: '河畔前台',
        role: 'front_desk',
        enabled: true,
        password: 'Riverside@2026',
        hotelId: RIVERSIDE,
      },
    })
    assert.equal(created.status, 201)
    assert.equal(created.body.hotelId, RIVERSIDE)

    // 经理名单只含本店员工
    const managerList = await listAll<StaffItem>(manager, '/admin/staff')
    assert.ok(
      managerList.items.every((item) => item.hotelId === MAIN),
      '经理不应看到其它门店的员工',
    )
    assert.equal(
      managerList.items.some((item) => item.id === created.body.id),
      false,
    )

    // 按 id 改他店员工返回 404
    const patch = await manager.request<ErrorBody>('PATCH', `/admin/staff/${created.body.id}`, {
      body: { displayName: '越权改名' },
    })
    assert.equal(patch.status, 404)
    assert.equal(patch.body.code, 'NOT_FOUND')

    // 经理新建员工自动落在本店
    const ownCreated = await manager.request<StaffItem>('POST', '/admin/staff', {
      body: {
        username: `main-staff-${Date.now()}`,
        displayName: '本店前台',
        role: 'front_desk',
        enabled: true,
        password: 'MainHotel@2026',
      },
    })
    assert.equal(ownCreated.status, 201)
    assert.equal(ownCreated.body.hotelId, MAIN)

    // 运维在河畔分店范围内能看到该门店员工
    const opsRiverside = await listAll<StaffItem>(
      ops,
      '/admin/staff',
      `hotelId=${RIVERSIDE}&pageSize=100`,
    )
    assert.equal(opsRiverside.total, 1)
    assert.equal(opsRiverside.items[0]?.id, created.body.id)
  })

  test('审计日志按门店隔离：经理只看本店，运维可按 hotelId 查看他店', async () => {
    const room = await ops.request<Room>('POST', '/admin/rooms', {
      body: {
        roomNumber: '701',
        roomTypeId: 'riverside-twin',
        floor: '7',
        enabled: true,
        hotelId: RIVERSIDE,
      },
    })
    assert.equal(room.status, 201)

    // 路径带资源 ID 的写操作会记录 resourceId，便于精确定位这条审计
    const markClean = await ops.request<Room>(
      'POST',
      `/admin/rooms/${room.body.id}/mark-clean`,
      { query: `hotelId=${RIVERSIDE}` },
    )
    assert.equal(markClean.status, 200)

    const opsLogs = await listAll<AuditLogItem>(
      ops,
      '/admin/audit-logs',
      `hotelId=${RIVERSIDE}&pageSize=100`,
    )
    assert.ok(opsLogs.total >= 1)
    assert.ok(
      opsLogs.items.some((item) => item.resourceId === room.body.id),
      '运维应能看到河畔分店的写操作记录',
    )
    assert.ok(opsLogs.items.every((item) => item.hotelId === RIVERSIDE))

    const managerLogs = await listAll<AuditLogItem>(manager, '/admin/audit-logs')
    assert.ok(managerLogs.total >= 1)
    assert.ok(
      managerLogs.items.every((item) => item.hotelId === MAIN),
      '经理不应看到其它门店的审计记录',
    )
    assert.equal(
      managerLogs.items.some((item) => item.resourceId === room.body.id),
      false,
    )
  })

  test('房型名、房号与账号只在店内唯一：跨店同名成功，同店重复 409', async () => {
    const roomTypeBody = {
      name: '高级大床房',
      bedType: '1 张 1.8 米大床',
      capacity: 2,
      nightlyRateCents: 60_000,
      currency: 'CNY',
      enabled: true,
    }

    // 河畔分店可以有一条与主店同名的房型
    const riversideType = await ops.request<AdminRoomType>('POST', '/admin/room-types', {
      body: { ...roomTypeBody, hotelId: RIVERSIDE },
    })
    assert.equal(riversideType.status, 201)
    assert.equal(riversideType.body.name, '高级大床房')

    // 同店重名仍是 409
    const duplicateType = await ops.request<ErrorBody>('POST', '/admin/room-types', {
      body: { ...roomTypeBody, hotelId: RIVERSIDE },
    })
    assert.equal(duplicateType.status, 409)
    assert.equal(duplicateType.body.code, 'DUPLICATE_RESOURCE')

    const mainDuplicateType = await manager.request<ErrorBody>('POST', '/admin/room-types', {
      body: roomTypeBody,
    })
    assert.equal(mainDuplicateType.status, 409)
    assert.equal(mainDuplicateType.body.code, 'DUPLICATE_RESOURCE')

    // PATCH 改名同样按本店判重
    const mainType = await manager.request<AdminRoomType>('POST', '/admin/room-types', {
      body: { ...roomTypeBody, name: '跨店测试房型' },
    })
    assert.equal(mainType.status, 201)
    const renameToDuplicate = await manager.request<ErrorBody>(
      'PATCH',
      `/admin/room-types/${mainType.body.id}`,
      { body: { name: '高级大床房' } },
    )
    assert.equal(renameToDuplicate.status, 409)
    assert.equal(renameToDuplicate.body.code, 'DUPLICATE_RESOURCE')

    // 房间号：河畔分店可以也有 201 房
    const riversideRoom = await ops.request<Room>('POST', '/admin/rooms', {
      body: {
        roomNumber: '201',
        roomTypeId: riversideType.body.id,
        floor: '2',
        enabled: true,
        hotelId: RIVERSIDE,
      },
    })
    assert.equal(riversideRoom.status, 201)
    assert.equal(riversideRoom.body.roomNumber, '201')

    const duplicateNumberSameHotel = await ops.request<ErrorBody>('POST', '/admin/rooms', {
      body: {
        roomNumber: '201',
        roomTypeId: riversideType.body.id,
        floor: '2',
        enabled: true,
        hotelId: RIVERSIDE,
      },
    })
    assert.equal(duplicateNumberSameHotel.status, 409)
    assert.equal(duplicateNumberSameHotel.body.code, 'DUPLICATE_RESOURCE')

    // 主店已有 201，再建同号返回 409
    const mainDuplicateNumber = await manager.request<ErrorBody>('POST', '/admin/rooms', {
      body: { roomNumber: '201', roomTypeId: 'deluxe-king', floor: '2', enabled: true },
    })
    assert.equal(mainDuplicateNumber.status, 409)

    // 同店改房号重名也 409
    const renameRoom = await manager.request<ErrorBody>('PATCH', '/admin/rooms/room-205', {
      body: { roomNumber: '201' },
    })
    assert.equal(renameRoom.status, 409)
    assert.equal(renameRoom.body.code, 'DUPLICATE_RESOURCE')

    // 账号：河畔分店可以有一条与主店同名的账号
    const riversideStaff = await ops.request<StaffItem>('POST', '/admin/staff', {
      body: {
        username: 'manager',
        displayName: '河畔经理',
        role: 'front_desk',
        enabled: true,
        password: 'RiversideManager@2026',
        hotelId: RIVERSIDE,
      },
    })
    assert.equal(riversideStaff.status, 201)
    assert.equal(riversideStaff.body.username, 'manager')
    assert.equal(riversideStaff.body.hotelId, RIVERSIDE)

    const duplicateStaffSameHotel = await ops.request<ErrorBody>('POST', '/admin/staff', {
      body: {
        username: 'manager',
        displayName: '河畔经理二',
        role: 'front_desk',
        enabled: true,
        password: 'RiversideManager@2026',
        hotelId: RIVERSIDE,
      },
    })
    assert.equal(duplicateStaffSameHotel.status, 409)
    assert.equal(duplicateStaffSameHotel.body.code, 'DUPLICATE_RESOURCE')

    const duplicateStaffMain = await manager.request<ErrorBody>('POST', '/admin/staff', {
      body: {
        username: 'manager',
        displayName: '重名经理',
        role: 'front_desk',
        enabled: true,
        password: 'AnotherManager@2026',
      },
    })
    assert.equal(duplicateStaffMain.status, 409)
    assert.equal(duplicateStaffMain.body.code, 'DUPLICATE_RESOURCE')

    // 同名账号跨店存在：登录以「密码匹配的账号」为准 —— 两家密码不同，凭据即可定位门店
    const mainByPassword = await createClient(baseUrl).request<SessionBody & ErrorBody>(
      'POST',
      '/auth/login',
      {
        body: { username: 'manager', password: 'Manager@2026' },
        csrf: false,
      },
    )
    assert.equal(mainByPassword.status, 200, JSON.stringify(mainByPassword.body))
    assert.equal(mainByPassword.body.user.hotelId, MAIN, '只有主店的密码匹配，返回主店')

    const riversideByPassword = await createClient(baseUrl).request<SessionBody & ErrorBody>(
      'POST',
      '/auth/login',
      {
        body: { username: 'manager', password: 'RiversideManager@2026' },
        csrf: false,
      },
    )
    assert.equal(riversideByPassword.status, 200, JSON.stringify(riversideByPassword.body))
    assert.equal(riversideByPassword.body.user.hotelId, RIVERSIDE, '只有河畔的密码匹配，返回河畔')

    // 指定门店后只在该店校验并命中本店账号
    const relogin = createClient(baseUrl)
    const session = await relogin.request<SessionBody>('POST', '/auth/login', {
      body: { username: 'manager', password: 'Manager@2026', hotelId: MAIN },
      csrf: false,
    })
    assert.equal(session.status, 200)
    assert.equal(session.body.user.hotelId, MAIN)
  })
})
