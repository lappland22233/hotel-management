-- migrate:no-transaction
--
-- 跨门店唯一约束：把 room_types.name / rooms.room_number / staff.username 的
-- 全局 UNIQUE 改为 (hotel_id, ...) 组合唯一，让两家门店可以各自拥有同名房型、
-- 同号房间与同账号员工。
--
-- 为什么需要 `-- migrate:no-transaction`：
--   SQLite 改不了已有列上的约束，只能「建新表 → 拷数据 → 删旧表 → 改名」。
--   重建期间必须关闭外键约束，否则 DROP TABLE 会按 ON DELETE 规则连带删除子表数据
--   （sessions、password_resets 会因为 staff 被删而清空）。PRAGMA foreign_keys
--   在事务内不生效，所以执行器在本指令下先于事务关闭 FK，再自行开启事务把
--   全部语句与 _migrations 记录包在一起，提交前用 PRAGMA foreign_key_check
--   校验重建后的引用完整性，任一步失败整体回滚。文件内不要再写 BEGIN/COMMIT。
--
-- 可重复执行说明：
--   重建前先 DROP TABLE IF EXISTS *_rebuild，拷贝按显式列名进行，
--   因此同一文件重复执行的结果与首次执行一致（行数不变、约束不变）。

-- ---------------------------------------------------------------------------
-- room_types：name 改为门店内唯一
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS room_types_rebuild;
CREATE TABLE room_types_rebuild (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  bed_type TEXT NOT NULL,
  capacity INTEGER NOT NULL CHECK (capacity > 0),
  amenities TEXT NOT NULL DEFAULT '[]',
  image_urls TEXT NOT NULL DEFAULT '[]',
  nightly_rate_cents INTEGER NOT NULL CHECK (nightly_rate_cents >= 0),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  hotel_id TEXT NOT NULL DEFAULT 'hotel-main',
  UNIQUE (hotel_id, name)
);

INSERT INTO room_types_rebuild (
  id, name, description, bed_type, capacity, amenities, image_urls,
  nightly_rate_cents, currency, enabled, created_at, updated_at, hotel_id
)
SELECT id, name, description, bed_type, capacity, amenities, image_urls,
       nightly_rate_cents, currency, enabled, created_at, updated_at, hotel_id
  FROM room_types;

DROP TABLE room_types;
ALTER TABLE room_types_rebuild RENAME TO room_types;

-- ---------------------------------------------------------------------------
-- rooms：room_number 改为门店内唯一，保留对 room_types 的外键
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS rooms_rebuild;
CREATE TABLE rooms_rebuild (
  id TEXT PRIMARY KEY,
  room_number TEXT NOT NULL,
  room_type_id TEXT NOT NULL REFERENCES room_types (id),
  floor TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  maintenance INTEGER NOT NULL DEFAULT 0 CHECK (maintenance IN (0, 1)),
  cleaning_status TEXT NOT NULL DEFAULT 'clean' CHECK (cleaning_status IN ('clean', 'needs_cleaning')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  hotel_id TEXT NOT NULL DEFAULT 'hotel-main',
  UNIQUE (hotel_id, room_number)
);

INSERT INTO rooms_rebuild (
  id, room_number, room_type_id, floor, enabled, maintenance,
  cleaning_status, created_at, updated_at, hotel_id
)
SELECT id, room_number, room_type_id, floor, enabled, maintenance,
       cleaning_status, created_at, updated_at, hotel_id
  FROM rooms;

DROP TABLE rooms;
ALTER TABLE rooms_rebuild RENAME TO rooms;

-- ---------------------------------------------------------------------------
-- staff：username 改为门店内唯一（登录仍按全局账号名匹配，见 auth.service.ts）
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS staff_rebuild;
CREATE TABLE staff_rebuild (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (
    role IN ('housekeeping', 'room_attendant', 'front_desk', 'manager', 'ops_admin')
  ),
  password_hash TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  hotel_id TEXT NOT NULL DEFAULT 'hotel-main',
  UNIQUE (hotel_id, username)
);

INSERT INTO staff_rebuild (
  id, username, display_name, role, password_hash, enabled,
  created_at, updated_at, hotel_id
)
SELECT id, username, display_name, role, password_hash, enabled,
       created_at, updated_at, hotel_id
  FROM staff;

DROP TABLE staff;
ALTER TABLE staff_rebuild RENAME TO staff;

-- ---------------------------------------------------------------------------
-- 重建会连带删除表上的索引，这里按 002 / 004 的定义补回
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_room_types_hotel ON room_types (hotel_id);
CREATE INDEX IF NOT EXISTS idx_rooms_hotel ON rooms (hotel_id);
CREATE INDEX IF NOT EXISTS idx_rooms_type ON rooms (room_type_id, enabled);
CREATE INDEX IF NOT EXISTS idx_staff_hotel ON staff (hotel_id);
