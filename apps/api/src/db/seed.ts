import { withTransaction } from './index.ts'
import { runMigrations } from './migrate.ts'
import { addDays, nowIso, todayInHotelTimeZone } from '../lib/date.ts'
import { isMainModule } from '../lib/is-main.ts'
import { hashPassword } from '../lib/password.ts'

/**
 * 本地演示数据。
 * 不动已有记录（ON CONFLICT DO NOTHING），可重复执行；
 * 账号密码只从环境变量读取，示例值见 .env.example。
 */
interface RoomTypeSeed {
  id: string
  name: string
  description: string
  bedType: string
  capacity: number
  amenities: string[]
  nightlyRateCents: number
}

const roomTypes: RoomTypeSeed[] = [
  {
    id: 'deluxe-king',
    name: '高级大床房',
    description: '28 平方米，配备一张 1.8 米大床，可容纳 2 位成人入住。',
    bedType: '1 张 1.8 米大床',
    capacity: 2,
    amenities: ['免费无线网络', '独立卫浴', '空调', '迷你吧', '电热水壶', '吹风机'],
    nightlyRateCents: 68_000,
  },
  {
    id: 'deluxe-twin',
    name: '豪华双床房',
    description: '32 平方米，配备两张 1.2 米单人床，适合同行出差或结伴出行。',
    bedType: '2 张 1.2 米单人床',
    capacity: 2,
    amenities: ['免费无线网络', '独立卫浴', '空调', '迷你吧', '电热水壶', '吹风机', '书桌'],
    nightlyRateCents: 78_000,
  },
  {
    id: 'executive-suite',
    name: '行政套房',
    description: '56 平方米，由卧室与独立客厅组成，可使用行政酒廊。',
    bedType: '1 张 2.0 米大床',
    capacity: 2,
    amenities: ['免费无线网络', '独立卫浴', '空调', '迷你吧', '行政酒廊', '免费早餐', '浴缸', '书桌'],
    nightlyRateCents: 138_000,
  },
  {
    id: 'family-room',
    name: '家庭房',
    description: '45 平方米，配备一张 1.8 米大床与两张 1.2 米单人床，可容纳 4 位成人入住。',
    bedType: '1 张 1.8 米大床 + 2 张 1.2 米单人床',
    capacity: 4,
    amenities: ['免费无线网络', '独立卫浴', '空调', '迷你吧', '儿童洗漱用品', '电热水壶', '吹风机'],
    nightlyRateCents: 98_000,
  },
]

const roomSeeds: Array<{ roomNumber: string; roomTypeId: string; floor: string }> = [
  { roomNumber: '201', roomTypeId: 'deluxe-king', floor: '2' },
  { roomNumber: '202', roomTypeId: 'deluxe-king', floor: '2' },
  { roomNumber: '203', roomTypeId: 'deluxe-king', floor: '2' },
  { roomNumber: '205', roomTypeId: 'deluxe-twin', floor: '2' },
  { roomNumber: '206', roomTypeId: 'deluxe-twin', floor: '2' },
  { roomNumber: '207', roomTypeId: 'deluxe-twin', floor: '2' },
  { roomNumber: '301', roomTypeId: 'executive-suite', floor: '3' },
  { roomNumber: '302', roomTypeId: 'executive-suite', floor: '3' },
  { roomNumber: '303', roomTypeId: 'family-room', floor: '3' },
  { roomNumber: '305', roomTypeId: 'family-room', floor: '3' },
  { roomNumber: '306', roomTypeId: 'family-room', floor: '3' },
  { roomNumber: '307', roomTypeId: 'family-room', floor: '3' },
]

function requireEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) {
    throw new Error(`缺少环境变量 ${name}，请复制 .env.example 为 .env 后再执行种子脚本`)
  }
  return value
}

interface StaffSeed {
  id: string
  username: string
  displayName: string
  role: 'housekeeping' | 'room_attendant' | 'front_desk' | 'manager' | 'ops_admin'
  password: string
}

function readStaffSeeds(): StaffSeed[] {
  return [
    {
      id: 'staff-manager-demo',
      username: requireEnv('SEED_MANAGER_USERNAME'),
      displayName: process.env.SEED_MANAGER_NAME?.trim() || '李经理',
      role: 'manager',
      password: requireEnv('SEED_MANAGER_PASSWORD'),
    },
    {
      id: 'staff-frontdesk-demo',
      username: requireEnv('SEED_FRONT_DESK_USERNAME'),
      displayName: process.env.SEED_FRONT_DESK_NAME?.trim() || '王前台',
      role: 'front_desk',
      password: requireEnv('SEED_FRONT_DESK_PASSWORD'),
    },
    {
      id: 'staff-housekeeping-demo',
      username: requireEnv('SEED_HOUSEKEEPING_USERNAME'),
      displayName: process.env.SEED_HOUSEKEEPING_NAME?.trim() || '张保洁',
      role: 'housekeeping',
      password: requireEnv('SEED_HOUSEKEEPING_PASSWORD'),
    },
    {
      id: 'staff-attendant-demo',
      username: requireEnv('SEED_ATTENDANT_USERNAME'),
      displayName: process.env.SEED_ATTENDANT_NAME?.trim() || '刘楼层',
      role: 'room_attendant',
      password: requireEnv('SEED_ATTENDANT_PASSWORD'),
    },
    {
      id: 'staff-ops-demo',
      username: requireEnv('SEED_OPS_USERNAME'),
      displayName: process.env.SEED_OPS_NAME?.trim() || '运维值班',
      role: 'ops_admin',
      password: requireEnv('SEED_OPS_PASSWORD'),
    },
  ]
}

export interface SeedResult {
  roomTypes: number
  rooms: number
  staff: number
  reservations: number
}

export function seedDemoData(): SeedResult {
  const staffSeeds = readStaffSeeds()

  return withTransaction((db) => {
    const timestamp = nowIso()
    let insertedRoomTypes = 0
    let insertedRooms = 0
    let insertedStaff = 0
    let insertedReservations = 0

    const insertRoomType = db.prepare(`
      INSERT INTO room_types (
        id, name, description, bed_type, capacity, amenities, image_urls,
        nightly_rate_cents, currency, enabled, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, '[]', ?, 'CNY', 1, ?, ?)
      ON CONFLICT (id) DO NOTHING
    `)
    for (const roomType of roomTypes) {
      const result = insertRoomType.run(
        roomType.id,
        roomType.name,
        roomType.description,
        roomType.bedType,
        roomType.capacity,
        JSON.stringify(roomType.amenities),
        roomType.nightlyRateCents,
        timestamp,
        timestamp,
      )
      insertedRoomTypes += Number(result.changes)
    }

    const insertRoom = db.prepare(`
      INSERT INTO rooms (
        id, room_number, room_type_id, floor, enabled, maintenance, cleaning_status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 1, 0, 'clean', ?, ?)
      ON CONFLICT (room_number) DO NOTHING
    `)
    for (const room of roomSeeds) {
      const result = insertRoom.run(
        `room-${room.roomNumber}`,
        room.roomNumber,
        room.roomTypeId,
        room.floor,
        timestamp,
        timestamp,
      )
      insertedRooms += Number(result.changes)
    }

    const insertStaff = db.prepare(`
      INSERT INTO staff (id, username, display_name, role, password_hash, enabled, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?)
      ON CONFLICT (username) DO NOTHING
    `)
    for (const staff of staffSeeds) {
      const result = insertStaff.run(
        staff.id,
        staff.username,
        staff.displayName,
        staff.role,
        hashPassword(staff.password),
        timestamp,
        timestamp,
      )
      insertedStaff += Number(result.changes)
    }

    const reservationCount = db.prepare('SELECT COUNT(*) AS count FROM reservations').get() as {
      count: number
    }
    if (reservationCount.count === 0) {
      const today = todayInHotelTimeZone()
      const insertReservation = db.prepare(`
        INSERT INTO reservations (
          id, room_type_id, room_id, checkin_date, checkout_date, guest_count,
          contact_name, contact_phone, status, checked_in_at, checked_in_by,
          checked_out_at, checked_out_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)

      const demoReservations = [
        {
          id: 'reservation-checked-in',
          roomTypeId: 'deluxe-king',
          roomId: 'room-201',
          checkinDate: addDays(today, -1),
          checkoutDate: addDays(today, 2),
          guestCount: 2,
          contactName: '陈晓',
          contactPhone: '13800000001',
          status: 'checked_in',
          checkedInAt: `${addDays(today, -1)}T06:30:00.000Z`,
          checkedOutAt: null,
        },
        {
          id: 'reservation-arriving',
          roomTypeId: 'deluxe-twin',
          roomId: null,
          checkinDate: today,
          checkoutDate: addDays(today, 1),
          guestCount: 2,
          contactName: '林静',
          contactPhone: '13800000002',
          status: 'reserved',
          checkedInAt: null,
          checkedOutAt: null,
        },
        {
          id: 'reservation-checked-out',
          roomTypeId: 'executive-suite',
          roomId: 'room-301',
          checkinDate: addDays(today, -3),
          checkoutDate: addDays(today, -1),
          guestCount: 2,
          contactName: '周航',
          contactPhone: '13800000003',
          status: 'checked_out',
          checkedInAt: `${addDays(today, -3)}T08:00:00.000Z`,
          checkedOutAt: `${addDays(today, -1)}T04:00:00.000Z`,
        },
        {
          id: 'reservation-cancelled',
          roomTypeId: 'family-room',
          roomId: null,
          checkinDate: addDays(today, 3),
          checkoutDate: addDays(today, 5),
          guestCount: 4,
          contactName: '赵敏',
          contactPhone: '13800000004',
          status: 'cancelled',
          checkedInAt: null,
          checkedOutAt: null,
        },
      ] as const

      for (const reservation of demoReservations) {
        insertReservation.run(
          reservation.id,
          reservation.roomTypeId,
          reservation.roomId,
          reservation.checkinDate,
          reservation.checkoutDate,
          reservation.guestCount,
          reservation.contactName,
          reservation.contactPhone,
          reservation.status,
          reservation.checkedInAt,
          reservation.checkedInAt ? 'staff-frontdesk-demo' : null,
          reservation.checkedOutAt,
          reservation.checkedOutAt ? 'staff-frontdesk-demo' : null,
          timestamp,
          timestamp,
        )
        insertedReservations += 1
      }

      // 已退房的房间需要清洁，便于演示「确认清洁」恢复可用
      db.prepare(
        `UPDATE rooms SET cleaning_status = 'needs_cleaning', updated_at = ? WHERE id = 'room-301'`,
      ).run(timestamp)
    }

    return {
      roomTypes: insertedRoomTypes,
      rooms: insertedRooms,
      staff: insertedStaff,
      reservations: insertedReservations,
    }
  })
}

if (isMainModule(import.meta.url)) {
  runMigrations()
  const result = seedDemoData()
  console.log('演示数据已写入：', result)
  console.log(`经理账号：${process.env.SEED_MANAGER_USERNAME}（密码见 .env）`)
  console.log(`前台账号：${process.env.SEED_FRONT_DESK_USERNAME}（密码见 .env）`)
  console.log(`保洁账号：${process.env.SEED_HOUSEKEEPING_USERNAME}（密码见 .env）`)
  console.log(`客房服务员账号：${process.env.SEED_ATTENDANT_USERNAME}（密码见 .env）`)
  console.log(`运维管理员账号：${process.env.SEED_OPS_USERNAME}（密码见 .env）`)
  console.log('若为真实环境，请立即修改演示账号密码。')
}
