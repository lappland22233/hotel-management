/**
 * Playwright E2E 专用数据库夹具：
 * - 每次运行时重建独立 SQLite 文件（由 DATABASE_FILE 指定）；
 * - 执行全部迁移与演示种子（密码来自进程环境变量）；
 * - 额外补齐五种房态、四种预订状态与一条审计记录，供视觉/语义冒烟断言；
 * - 不读写开发库 apps/api/data/hotel.sqlite。
 */
import { rmSync } from 'node:fs'
import { resolve } from 'node:path'

const databaseFile = process.env.DATABASE_FILE
if (!databaseFile) {
  throw new Error('E2E fixture 需要 DATABASE_FILE 指向独立测试库')
}
const absolute = resolve(process.cwd(), databaseFile)
for (const suffix of ['', '-wal', '-shm']) {
  rmSync(`${absolute}${suffix}`, { force: true })
}

const { getDb } = await import('./index.ts')
const { runMigrations } = await import('./migrate.ts')
const { seedDemoData } = await import('./seed.ts')
const { addDays, nowIso, todayInHotelTimeZone } = await import('../lib/date.ts')

runMigrations()
seedDemoData()

const db = getDb()
const timestamp = nowIso()
const today = todayInHotelTimeZone()

// 额外预留一间「已预订」房（默认种子未把预订绑定到具体房间）
db.prepare(
  `INSERT INTO reservations (
     id, hotel_id, room_type_id, room_id, checkin_date, checkout_date, guest_count,
     contact_name, contact_phone, status, checked_in_at, checked_in_by,
     checked_out_at, checked_out_by, created_at, updated_at
   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
).run(
  'reservation-e2e-reserved',
  'hotel-main',
  'deluxe-twin',
  'room-206',
  today,
  addDays(today, 1),
  2,
  '周岚',
  '13800000099',
  'reserved',
  null,
  null,
  null,
  null,
  timestamp,
  timestamp,
)

// 增加一间维修房，使房态看板稳定覆盖五种状态
db.prepare(`UPDATE rooms SET maintenance = 1, updated_at = ? WHERE id = 'room-207'`).run(timestamp)

// 一条已脱敏审计记录，保证审计页有可渲染内容
db.prepare(
  `INSERT INTO audit_logs (
     id, hotel_id, actor_id, actor_username, actor_role, action, resource_type,
     resource_id, method, path, status_code, detail, created_at
   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
).run(
  'audit-e2e-1',
  'hotel-main',
  'staff-ops-demo',
  'ops',
  'ops_admin',
  'room_type.update',
  'room_type',
  'deluxe-king',
  'PATCH',
  '/api/v1/admin/room-types/deluxe-king',
  200,
  JSON.stringify({ before: { nightlyRateCents: 38800 }, after: { nightlyRateCents: 39800 } }),
  timestamp,
)

console.log(
  `[e2e-fixture] ready ${absolute} (today=${today}, reservations=${(db.prepare('SELECT COUNT(*) AS c FROM reservations').get() as { c: number }).c})`,
)
