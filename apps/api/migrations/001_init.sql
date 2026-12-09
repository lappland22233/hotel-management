-- 首版数据结构：员工、会话、房型、房间、预订与幂等键。
-- 金额使用整数分，日期使用酒店时区的 YYYY-MM-DD。

CREATE TABLE IF NOT EXISTS staff (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (
    role IN ('housekeeping', 'room_attendant', 'front_desk', 'manager', 'ops_admin')
  ),
  password_hash TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  staff_id TEXT NOT NULL REFERENCES staff (id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS room_types (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  bed_type TEXT NOT NULL,
  capacity INTEGER NOT NULL CHECK (capacity > 0),
  amenities TEXT NOT NULL DEFAULT '[]',
  image_urls TEXT NOT NULL DEFAULT '[]',
  nightly_rate_cents INTEGER NOT NULL CHECK (nightly_rate_cents >= 0),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  room_number TEXT NOT NULL UNIQUE,
  room_type_id TEXT NOT NULL REFERENCES room_types (id),
  floor TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  maintenance INTEGER NOT NULL DEFAULT 0 CHECK (maintenance IN (0, 1)),
  cleaning_status TEXT NOT NULL DEFAULT 'clean' CHECK (cleaning_status IN ('clean', 'needs_cleaning')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reservations (
  id TEXT PRIMARY KEY,
  room_type_id TEXT NOT NULL REFERENCES room_types (id),
  room_id TEXT REFERENCES rooms (id),
  checkin_date TEXT NOT NULL,
  checkout_date TEXT NOT NULL,
  guest_count INTEGER NOT NULL CHECK (guest_count > 0),
  contact_name TEXT NOT NULL,
  contact_phone TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('reserved', 'checked_in', 'checked_out', 'cancelled')),
  checked_in_at TEXT,
  checked_in_by TEXT,
  checked_out_at TEXT,
  checked_out_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (checkout_date > checkin_date)
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  staff_id TEXT NOT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response_body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (staff_id, method, path, key)
);
