-- 多酒店、汇率、员工邀请与找回密码。
-- 升级目标：把单店数据库平滑升级为「单库多酒店」，既有数据全部归属默认门店 hotel-main。
--
-- 可重复执行说明：
--   CREATE TABLE / CREATE INDEX 使用 IF NOT EXISTS，数据使用 ON CONFLICT DO NOTHING；
--   SQLite 的 ALTER TABLE ADD COLUMN 没有 IF NOT EXISTS 语法，由迁移执行器的
--   「列已存在则跳过该 ALTER 语句」逻辑保证同一文件重复执行不报错。
--   新增列的默认值为 'hotel-main'，升级时既有行会自动回填该值。

CREATE TABLE IF NOT EXISTS hotels (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  time_zone TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO hotels (id, name, address, time_zone, currency, enabled, created_at, updated_at)
VALUES ('hotel-main', '示例酒店', '', 'Asia/Shanghai', 'CNY', 1,
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
ON CONFLICT (id) DO NOTHING;

ALTER TABLE room_types ADD COLUMN hotel_id TEXT NOT NULL DEFAULT 'hotel-main';
ALTER TABLE rooms ADD COLUMN hotel_id TEXT NOT NULL DEFAULT 'hotel-main';
ALTER TABLE reservations ADD COLUMN hotel_id TEXT NOT NULL DEFAULT 'hotel-main';
ALTER TABLE staff ADD COLUMN hotel_id TEXT NOT NULL DEFAULT 'hotel-main';
ALTER TABLE audit_logs ADD COLUMN hotel_id TEXT NOT NULL DEFAULT 'hotel-main';

-- 汇率只用于展示与报表折算，rate_micro 为「1 CNY 兑换的目标币数量 × 1,000,000」，
-- 用整数存储避免浮点误差。
CREATE TABLE IF NOT EXISTS exchange_rates (
  currency TEXT PRIMARY KEY,
  rate_micro INTEGER NOT NULL CHECK (rate_micro > 0),
  updated_at TEXT NOT NULL
);

-- 一次性员工邀请码：注册成功后置 used_at，角色与门店由邀请码决定。
CREATE TABLE IF NOT EXISTS staff_invites (
  code TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (
    role IN ('housekeeping', 'room_attendant', 'front_desk', 'manager', 'ops_admin')
  ),
  hotel_id TEXT NOT NULL DEFAULT 'hotel-main',
  created_by TEXT,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

-- 找回密码令牌：只存 sha256 哈希，一次性且 15 分钟有效。
CREATE TABLE IF NOT EXISTS password_resets (
  id TEXT PRIMARY KEY,
  staff_id TEXT NOT NULL REFERENCES staff (id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_hotels_enabled ON hotels (enabled, created_at);
CREATE INDEX IF NOT EXISTS idx_room_types_hotel ON room_types (hotel_id);
CREATE INDEX IF NOT EXISTS idx_rooms_hotel ON rooms (hotel_id);
CREATE INDEX IF NOT EXISTS idx_reservations_hotel ON reservations (hotel_id);
CREATE INDEX IF NOT EXISTS idx_reservations_hotel_checkin ON reservations (hotel_id, checkin_date);
CREATE INDEX IF NOT EXISTS idx_staff_hotel ON staff (hotel_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_hotel ON audit_logs (hotel_id);
CREATE INDEX IF NOT EXISTS idx_staff_invites_expires ON staff_invites (expires_at);
CREATE INDEX IF NOT EXISTS idx_password_resets_staff ON password_resets (staff_id);
