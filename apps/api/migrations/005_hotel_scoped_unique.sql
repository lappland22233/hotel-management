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
-- 清理上次中断留下的临时表，保证可重复执行
DROP TABLE IF EXISTS room_types_rebuild;
-- 建新表：结构与旧表一致，只把 name 的全局唯一改为 (hotel_id, name) 组合唯一
CREATE TABLE room_types_rebuild (
  -- 主键：房型 ID，原样保留
  id TEXT PRIMARY KEY,
  -- 房型名称：去掉单独 UNIQUE，改由末尾组合唯一约束保证门店内不重名
  name TEXT NOT NULL,
  -- 描述文案，保持原默认值
  description TEXT NOT NULL DEFAULT '',
  -- 床型展示字段
  bed_type TEXT NOT NULL,
  -- 可住人数上限，保持正数约束
  capacity INTEGER NOT NULL CHECK (capacity > 0),
  -- 设施 JSON 数组，默认空数组
  amenities TEXT NOT NULL DEFAULT '[]',
  -- 图片地址 JSON 数组，默认空数组
  image_urls TEXT NOT NULL DEFAULT '[]',
  -- 每晚价格（整数分），非负
  nightly_rate_cents INTEGER NOT NULL CHECK (nightly_rate_cents >= 0),
  -- 币种三位字母
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  -- 在售标记 0/1
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  -- 创建时间
  created_at TEXT NOT NULL,
  -- 更新时间
  updated_at TEXT NOT NULL,
  -- 门店归属：由 004 补上的列，重建时一并保留，默认回填默认门店
  hotel_id TEXT NOT NULL DEFAULT 'hotel-main',
  -- 组合唯一：同一门店内房型名不可重复，不同门店可以同名
  UNIQUE (hotel_id, name)
);

-- 把旧表数据按显式列名拷入新表（显式列名可避免列顺序变化导致错位）
INSERT INTO room_types_rebuild (
  id, name, description, bed_type, capacity, amenities, image_urls,
  nightly_rate_cents, currency, enabled, created_at, updated_at, hotel_id
)
SELECT id, name, description, bed_type, capacity, amenities, image_urls,
       nightly_rate_cents, currency, enabled, created_at, updated_at, hotel_id
  FROM room_types;

-- 删除旧表（此时 FK 已被执行器关闭，不会级联清空子表）
DROP TABLE room_types;
-- 临时表改名为正式表名，完成约束替换
ALTER TABLE room_types_rebuild RENAME TO room_types;

-- ---------------------------------------------------------------------------
-- rooms：room_number 改为门店内唯一，保留对 room_types 的外键
-- ---------------------------------------------------------------------------
-- 清理上次中断留下的临时表
DROP TABLE IF EXISTS rooms_rebuild;
-- 建新表：room_number 去掉全局唯一，改为 (hotel_id, room_number) 组合唯一
CREATE TABLE rooms_rebuild (
  -- 主键：房间 ID
  id TEXT PRIMARY KEY,
  -- 房号：不再全局唯一，由末尾组合唯一约束保证门店内不重复
  room_number TEXT NOT NULL,
  -- 所属房型外键：重建后仍指向 room_types，保证引用完整
  room_type_id TEXT NOT NULL REFERENCES room_types (id),
  -- 楼层
  floor TEXT NOT NULL,
  -- 启用标记 0/1
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  -- 维修标记 0/1
  maintenance INTEGER NOT NULL DEFAULT 0 CHECK (maintenance IN (0, 1)),
  -- 清洁状态：clean / needs_cleaning
  cleaning_status TEXT NOT NULL DEFAULT 'clean' CHECK (cleaning_status IN ('clean', 'needs_cleaning')),
  -- 创建时间
  created_at TEXT NOT NULL,
  -- 更新时间
  updated_at TEXT NOT NULL,
  -- 门店归属：由 004 补上的列
  hotel_id TEXT NOT NULL DEFAULT 'hotel-main',
  -- 组合唯一：同一门店内房号不可重复
  UNIQUE (hotel_id, room_number)
);

-- 按显式列名拷贝旧数据，避免列序错位
INSERT INTO rooms_rebuild (
  id, room_number, room_type_id, floor, enabled, maintenance,
  cleaning_status, created_at, updated_at, hotel_id
)
SELECT id, room_number, room_type_id, floor, enabled, maintenance,
       cleaning_status, created_at, updated_at, hotel_id
  FROM rooms;

-- 删除旧房间表
DROP TABLE rooms;
-- 临时表改名为正式表名
ALTER TABLE rooms_rebuild RENAME TO rooms;

-- ---------------------------------------------------------------------------
-- staff：username 改为门店内唯一（登录仍按全局账号名匹配，见 auth.service.ts）
-- ---------------------------------------------------------------------------
-- 清理上次中断留下的临时表
DROP TABLE IF EXISTS staff_rebuild;
-- 建新表：username 去掉全局唯一，改为 (hotel_id, username) 组合唯一
CREATE TABLE staff_rebuild (
  -- 主键：员工 ID
  id TEXT PRIMARY KEY,
  -- 登录名：不再全局唯一，改由组合唯一约束保证门店内不重名
  username TEXT NOT NULL,
  -- 展示名
  display_name TEXT NOT NULL,
  -- 角色取值集合，与 001 保持一致
  role TEXT NOT NULL CHECK (
    role IN ('housekeeping', 'room_attendant', 'front_desk', 'manager', 'ops_admin')
  ),
  -- 密码哈希
  password_hash TEXT NOT NULL,
  -- 启用标记 0/1
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  -- 创建时间
  created_at TEXT NOT NULL,
  -- 更新时间
  updated_at TEXT NOT NULL,
  -- 门店归属：由 004 补上的列
  hotel_id TEXT NOT NULL DEFAULT 'hotel-main',
  -- 组合唯一：同一门店内账号名不可重复
  UNIQUE (hotel_id, username)
);

-- 按显式列名拷贝员工数据
INSERT INTO staff_rebuild (
  id, username, display_name, role, password_hash, enabled,
  created_at, updated_at, hotel_id
)
SELECT id, username, display_name, role, password_hash, enabled,
       created_at, updated_at, hotel_id
  FROM staff;

-- 删除旧员工表（执行器已关闭 FK，sessions/password_resets 不会被级联清空）
DROP TABLE staff;
-- 临时表改名为正式表名
ALTER TABLE staff_rebuild RENAME TO staff;

-- ---------------------------------------------------------------------------
-- 重建会连带删除表上的索引，这里按 002 / 004 的定义补回
-- ---------------------------------------------------------------------------
-- 补回房型门店索引
CREATE INDEX IF NOT EXISTS idx_room_types_hotel ON room_types (hotel_id);
-- 补回房间门店索引
CREATE INDEX IF NOT EXISTS idx_rooms_hotel ON rooms (hotel_id);
-- 补回房间「房型 + 启用」索引，供库存计算使用
CREATE INDEX IF NOT EXISTS idx_rooms_type ON rooms (room_type_id, enabled);
-- 补回员工门店索引
CREATE INDEX IF NOT EXISTS idx_staff_hotel ON staff (hotel_id);
