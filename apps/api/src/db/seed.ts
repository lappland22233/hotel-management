import type { DatabaseSync } from 'node:sqlite'

import { withTransaction } from './index.ts'
import { runMigrations } from './migrate.ts'
import { localDateInTimeZone, resolveHotelTimeZone } from './data-fixes.ts'
import { addDays, nowIso, todayInHotelTimeZone } from '../lib/date.ts'
import { isMainModule } from '../lib/is-main.ts'
import { hashPassword } from '../lib/password.ts'

/**
 * 本地演示数据。
 * 不动已有记录（ON CONFLICT DO NOTHING），可重复执行；
 * 账号密码只从环境变量读取，示例值见 .env.example。
 *
 * 两家门店：`hotel-main`（示例酒店，主体演示数据）与 `hotel-riverside`（河畔分店），
 * 用于验证多门店的数据隔离与库存互不影响。
 */
interface HotelSeed {
  id: string
  name: string
  address: string
  timeZone: string
  currency: string
}

const hotelSeeds: HotelSeed[] = [
  {
    id: 'hotel-main',
    name: '示例酒店',
    address: '',
    timeZone: 'Asia/Shanghai',
    currency: 'CNY',
  },
  {
    id: 'hotel-riverside',
    name: '河畔分店',
    address: '',
    timeZone: 'Asia/Shanghai',
    currency: 'CNY',
  },
]

interface RoomTypeSeed {
  id: string
  hotelId: string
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
    hotelId: 'hotel-main',
    name: '高级大床房',
    description: '28 平方米，配备一张 1.8 米大床，可容纳 2 位成人入住。',
    bedType: '1 张 1.8 米大床',
    capacity: 2,
    amenities: ['免费无线网络', '独立卫浴', '空调', '迷你吧', '电热水壶', '吹风机'],
    nightlyRateCents: 68_000,
  },
  {
    id: 'deluxe-twin',
    hotelId: 'hotel-main',
    name: '豪华双床房',
    description: '32 平方米，配备两张 1.2 米单人床，适合同行出差或结伴出行。',
    bedType: '2 张 1.2 米单人床',
    capacity: 2,
    amenities: ['免费无线网络', '独立卫浴', '空调', '迷你吧', '电热水壶', '吹风机', '书桌'],
    nightlyRateCents: 78_000,
  },
  {
    id: 'executive-suite',
    hotelId: 'hotel-main',
    name: '行政套房',
    description: '56 平方米，由卧室与独立客厅组成，可使用行政酒廊。',
    bedType: '1 张 2.0 米大床',
    capacity: 2,
    amenities: ['免费无线网络', '独立卫浴', '空调', '迷你吧', '行政酒廊', '免费早餐', '浴缸', '书桌'],
    nightlyRateCents: 138_000,
  },
  {
    id: 'family-room',
    hotelId: 'hotel-main',
    name: '家庭房',
    description: '45 平方米，配备一张 1.8 米大床与两张 1.2 米单人床，可容纳 4 位成人入住。',
    bedType: '1 张 1.8 米大床 + 2 张 1.2 米单人床',
    capacity: 4,
    amenities: ['免费无线网络', '独立卫浴', '空调', '迷你吧', '儿童洗漱用品', '电热水壶', '吹风机'],
    nightlyRateCents: 98_000,
  },
  {
    id: 'riverside-queen',
    hotelId: 'hotel-riverside',
    name: '河畔大床房',
    description: '26 平方米，临江一侧，配备一张 1.8 米大床。',
    bedType: '1 张 1.8 米大床',
    capacity: 2,
    amenities: ['免费无线网络', '独立卫浴', '空调', '电热水壶', '吹风机', '江景'],
    nightlyRateCents: 58_000,
  },
  {
    id: 'riverside-twin',
    hotelId: 'hotel-riverside',
    name: '河畔双床房',
    description: '30 平方米，临江一侧，配备两张 1.2 米单人床。',
    bedType: '2 张 1.2 米单人床',
    capacity: 2,
    amenities: ['免费无线网络', '独立卫浴', '空调', '电热水壶', '吹风机', '江景', '书桌'],
    nightlyRateCents: 62_000,
  },
]

interface RoomSeed {
  id: string
  hotelId: string
  roomNumber: string
  roomTypeId: string
  floor: string
}

const roomSeeds: RoomSeed[] = [
  { id: 'room-201', hotelId: 'hotel-main', roomNumber: '201', roomTypeId: 'deluxe-king', floor: '2' },
  { id: 'room-202', hotelId: 'hotel-main', roomNumber: '202', roomTypeId: 'deluxe-king', floor: '2' },
  { id: 'room-203', hotelId: 'hotel-main', roomNumber: '203', roomTypeId: 'deluxe-king', floor: '2' },
  { id: 'room-205', hotelId: 'hotel-main', roomNumber: '205', roomTypeId: 'deluxe-twin', floor: '2' },
  { id: 'room-206', hotelId: 'hotel-main', roomNumber: '206', roomTypeId: 'deluxe-twin', floor: '2' },
  { id: 'room-207', hotelId: 'hotel-main', roomNumber: '207', roomTypeId: 'deluxe-twin', floor: '2' },
  { id: 'room-301', hotelId: 'hotel-main', roomNumber: '301', roomTypeId: 'executive-suite', floor: '3' },
  { id: 'room-302', hotelId: 'hotel-main', roomNumber: '302', roomTypeId: 'executive-suite', floor: '3' },
  { id: 'room-303', hotelId: 'hotel-main', roomNumber: '303', roomTypeId: 'family-room', floor: '3' },
  { id: 'room-305', hotelId: 'hotel-main', roomNumber: '305', roomTypeId: 'family-room', floor: '3' },
  { id: 'room-306', hotelId: 'hotel-main', roomNumber: '306', roomTypeId: 'family-room', floor: '3' },
  { id: 'room-307', hotelId: 'hotel-main', roomNumber: '307', roomTypeId: 'family-room', floor: '3' },
  {
    id: 'room-riverside-501',
    hotelId: 'hotel-riverside',
    roomNumber: '501',
    roomTypeId: 'riverside-queen',
    floor: '5',
  },
  {
    id: 'room-riverside-502',
    hotelId: 'hotel-riverside',
    roomNumber: '502',
    roomTypeId: 'riverside-queen',
    floor: '5',
  },
  {
    id: 'room-riverside-601',
    hotelId: 'hotel-riverside',
    roomNumber: '601',
    roomTypeId: 'riverside-twin',
    floor: '6',
  },
  {
    id: 'room-riverside-602',
    hotelId: 'hotel-riverside',
    roomNumber: '602',
    roomTypeId: 'riverside-twin',
    floor: '6',
  },
]

/** 汇率演示数据：1 CNY 兑换的目标币数量（百万分之一精度）。 */
const exchangeRateSeeds: Array<{ currency: string; rateMicro: number }> = [
  { currency: 'USD', rateMicro: 139_200 },
  { currency: 'EUR', rateMicro: 128_600 },
  { currency: 'JPY', rateMicro: 21_350_000 },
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
  hotelId: string
  username: string
  displayName: string
  role: 'housekeeping' | 'room_attendant' | 'front_desk' | 'manager' | 'ops_admin'
  password: string
}

function readStaffSeeds(): StaffSeed[] {
  return [
    {
      id: 'staff-manager-demo',
      hotelId: 'hotel-main',
      username: requireEnv('SEED_MANAGER_USERNAME'),
      displayName: process.env.SEED_MANAGER_NAME?.trim() || '李经理',
      role: 'manager',
      password: requireEnv('SEED_MANAGER_PASSWORD'),
    },
    {
      id: 'staff-frontdesk-demo',
      hotelId: 'hotel-main',
      username: requireEnv('SEED_FRONT_DESK_USERNAME'),
      displayName: process.env.SEED_FRONT_DESK_NAME?.trim() || '王前台',
      role: 'front_desk',
      password: requireEnv('SEED_FRONT_DESK_PASSWORD'),
    },
    {
      id: 'staff-housekeeping-demo',
      hotelId: 'hotel-main',
      username: requireEnv('SEED_HOUSEKEEPING_USERNAME'),
      displayName: process.env.SEED_HOUSEKEEPING_NAME?.trim() || '张保洁',
      role: 'housekeeping',
      password: requireEnv('SEED_HOUSEKEEPING_PASSWORD'),
    },
    {
      id: 'staff-attendant-demo',
      hotelId: 'hotel-main',
      username: requireEnv('SEED_ATTENDANT_USERNAME'),
      displayName: process.env.SEED_ATTENDANT_NAME?.trim() || '刘楼层',
      role: 'room_attendant',
      password: requireEnv('SEED_ATTENDANT_PASSWORD'),
    },
    {
      id: 'staff-ops-demo',
      hotelId: 'hotel-main',
      username: requireEnv('SEED_OPS_USERNAME'),
      displayName: process.env.SEED_OPS_NAME?.trim() || '运维值班',
      role: 'ops_admin',
      password: requireEnv('SEED_OPS_PASSWORD'),
    },
  ]
}

/** 待回填实际入住日的预订行（含所属门店时区）。 */
interface PendingCheckedInRow {
  id: string
  checked_in_at: string
  hotel_time_zone: string | null
}

/**
 * 给已办理入住的演示预订补上 `checked_in_date`（实际入住日期）。
 *
 * 取值必须按**该预订所属门店的 `time_zone`** 把 `checked_in_at` 换算成当地日历日：
 * `substr(checked_in_at, 1, 10)` 切出来的是 **UTC** 日期，跨时区门店会差一天
 * （当地傍晚办入住，UTC 已是次日），占用窗口的起点随之偏移 ——
 * 那晚被放回可售、重新卖出去，客人到店办理入住才 409。
 *
 * 换算与迁移 008 的回填共用 `data-fixes.ts` 的 `localDateInTimeZone`，
 * 不另写一份时区逻辑：新库种出来的值与老库修出来的值必须同口径。
 * 只补空值，已有值不动（配合插入语句的 ON CONFLICT DO NOTHING 保持幂等）。
 */
function fillCheckedInDates(db: DatabaseSync): void {
  const rows = db
    .prepare(
      `SELECT r.id, r.checked_in_at, h.time_zone AS hotel_time_zone
         FROM reservations r
         LEFT JOIN hotels h ON h.id = r.hotel_id
        WHERE r.checked_in_at IS NOT NULL
          AND r.checked_in_date IS NULL`,
    )
    .all() as unknown as PendingCheckedInRow[]

  const update = db.prepare('UPDATE reservations SET checked_in_date = ? WHERE id = ?')
  for (const row of rows) {
    const localDate = localDateInTimeZone(
      row.checked_in_at,
      resolveHotelTimeZone(row.hotel_time_zone),
    )
    if (localDate === null) {
      // 时间戳无法解析：跳过，保持 NULL，不写坏数据
      continue
    }
    update.run(localDate, row.id)
  }
}

export interface SeedResult {
  hotels: number
  roomTypes: number
  rooms: number
  staff: number
  reservations: number
  exchangeRates: number
}

/**
 * 生产入口：在全局连接的一个写事务里种入演示数据。
 */
export function seedDemoData(): SeedResult {
  return withTransaction(seedInto)
}

/**
 * 在指定连接上种入同一套演示数据（不自己开事务，交给调用方）。
 *
 * 抽出来的原因：`config` 在模块加载时固化库路径，测试无法在进程内换库，
 * 注入连接能让测试在隔离的临时库上跑**真实的**种子逻辑，不必开子进程。
 */
export function seedInto(db: DatabaseSync): SeedResult {
  const staffSeeds = readStaffSeeds()

  const timestamp = nowIso()
  let insertedHotels = 0
  let insertedRoomTypes = 0
  let insertedRooms = 0
  let insertedStaff = 0
  let insertedReservations = 0
  let insertedExchangeRates = 0

  const insertHotel = db.prepare(`
    INSERT INTO hotels (id, name, address, time_zone, currency, enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 1, ?, ?)
    ON CONFLICT (id) DO NOTHING
  `)
  for (const hotel of hotelSeeds) {
    const result = insertHotel.run(
      hotel.id,
      hotel.name,
      hotel.address,
      hotel.timeZone,
      hotel.currency,
      timestamp,
      timestamp,
    )
    insertedHotels += Number(result.changes)
  }

  const insertRoomType = db.prepare(`
    INSERT INTO room_types (
      id, hotel_id, name, description, bed_type, capacity, amenities, image_urls,
      nightly_rate_cents, currency, enabled, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, 'CNY', 1, ?, ?)
    ON CONFLICT (id) DO NOTHING
  `)
  for (const roomType of roomTypes) {
    const result = insertRoomType.run(
      roomType.id,
      roomType.hotelId,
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
      id, hotel_id, room_number, room_type_id, floor, enabled, maintenance,
      cleaning_status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 1, 0, 'clean', ?, ?)
    ON CONFLICT (hotel_id, room_number) DO NOTHING
  `)
  for (const room of roomSeeds) {
    const result = insertRoom.run(
      room.id,
      room.hotelId,
      room.roomNumber,
      room.roomTypeId,
      room.floor,
      timestamp,
      timestamp,
    )
    insertedRooms += Number(result.changes)
  }

  const insertStaff = db.prepare(`
    INSERT INTO staff (
      id, hotel_id, username, display_name, role, password_hash, enabled, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
    ON CONFLICT (hotel_id, username) DO NOTHING
  `)
  for (const staff of staffSeeds) {
    const result = insertStaff.run(
      staff.id,
      staff.hotelId,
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
  const today = todayInHotelTimeZone()
  if (reservationCount.count === 0) {
    const insertReservation = db.prepare(`
      INSERT INTO reservations (
        id, hotel_id, room_type_id, room_id, checkin_date, checkout_date, guest_count,
        contact_name, contact_phone, status, checked_in_at, checked_in_by,
        checked_out_at, checked_out_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)

    const demoReservations = [
      {
        id: 'reservation-checked-in',
        hotelId: 'hotel-main',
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
        hotelId: 'hotel-main',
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
        hotelId: 'hotel-main',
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
        hotelId: 'hotel-main',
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
        reservation.hotelId,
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

    // 演示数据里已办理入住的记录补上实际入住日期（与迁移 008 的回填口径一致）：
    // 按门店时区换算，不切 UTC 字符串；占用窗口的起点以 `checked_in_date` 为准，
    // 缺列值会让提前入住「跨午夜回退」的历史问题重现。
    fillCheckedInDates(db)

    // 已退房的房间需要清洁，便于演示「确认清洁」恢复可用
    db.prepare(
      `UPDATE rooms SET cleaning_status = 'needs_cleaning', updated_at = ? WHERE id = 'room-301'`,
    ).run(timestamp)
  }

  // 河畔分店的一条待入住预订：用于验证跨店隔离与库存互不影响。
  const insertRiversideReservation = db.prepare(`
    INSERT INTO reservations (
      id, hotel_id, room_type_id, room_id, checkin_date, checkout_date, guest_count,
      contact_name, contact_phone, status, checked_in_at, checked_in_by,
      checked_out_at, checked_out_by, created_at, updated_at
    ) VALUES (?, 'hotel-riverside', 'riverside-queen', NULL, ?, ?, 2, '何雨', '13800000005',
              'reserved', NULL, NULL, NULL, NULL, ?, ?)
    ON CONFLICT (id) DO NOTHING
  `)
  const riversideReservation = insertRiversideReservation.run(
    'reservation-riverside-reserved',
    addDays(today, 1),
    addDays(today, 2),
    timestamp,
    timestamp,
  )
  insertedReservations += Number(riversideReservation.changes)

  const insertExchangeRate = db.prepare(`
    INSERT INTO exchange_rates (currency, rate_micro, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT (currency) DO NOTHING
  `)
  for (const rate of exchangeRateSeeds) {
    const result = insertExchangeRate.run(rate.currency, rate.rateMicro, timestamp)
    insertedExchangeRates += Number(result.changes)
  }

  return {
    hotels: insertedHotels,
    roomTypes: insertedRoomTypes,
    rooms: insertedRooms,
    staff: insertedStaff,
    reservations: insertedReservations,
    exchangeRates: insertedExchangeRates,
  }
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
