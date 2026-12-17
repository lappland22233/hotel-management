-- 多酒店、汇率、员工邀请与找回密码。
-- 升级目标：把单店数据库平滑升级为「单库多酒店」，既有数据全部归属默认门店 hotel-main。
--
-- 可重复执行说明：
--   CREATE TABLE / CREATE INDEX 使用 IF NOT EXISTS，数据使用 ON CONFLICT DO NOTHING；
--   SQLite 的 ALTER TABLE ADD COLUMN 没有 IF NOT EXISTS 语法，由迁移执行器的
--   「列已存在则跳过该 ALTER 语句」逻辑保证同一文件重复执行不报错。
--   新增列的默认值为 'hotel-main'，升级时既有行会自动回填该值。

-- 门店表：多门店隔离的根实体，房型/房间/预订/员工都通过 hotel_id 归属到门店
CREATE TABLE IF NOT EXISTS hotels (
  -- 主键：门店 ID（固定默认门店为 hotel-main）
  id TEXT PRIMARY KEY,
  -- 门店名称：门户与后台展示用
  name TEXT NOT NULL,
  -- 门店地址：门户展示用，允许为空
  address TEXT NOT NULL DEFAULT '',
  -- 门店时区：IANA 名称（如 Asia/Shanghai），入住日期与报表按该时区换算
  time_zone TEXT NOT NULL,
  -- 门店本位币：ISO 4217 三位字母，报表折算的基准币种
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  -- 启用标记：停用门店后其数据保留但不可访问
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  -- 创建时间（UTC ISO 字符串）
  created_at TEXT NOT NULL,
  -- 更新时间（UTC ISO 字符串）
  updated_at TEXT NOT NULL
);

-- 写入默认门店：让升级前的存量数据有归属，重复执行时因主键冲突而跳过
INSERT INTO hotels (id, name, address, time_zone, currency, enabled, created_at, updated_at)
-- 默认值：示例酒店 / 上海时区 / 人民币，创建与更新时间写死以保证多环境一致
VALUES ('hotel-main', '示例酒店', '', 'Asia/Shanghai', 'CNY', 1,
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
-- 冲突策略：已存在同 ID 门店时不做任何修改，保持幂等
ON CONFLICT (id) DO NOTHING;

-- 房型表补门店列：DEFAULT 会把既有行回填为默认门店
ALTER TABLE room_types ADD COLUMN hotel_id TEXT NOT NULL DEFAULT 'hotel-main';
-- 房间表补门店列：同样默认归属默认门店
ALTER TABLE rooms ADD COLUMN hotel_id TEXT NOT NULL DEFAULT 'hotel-main';
-- 预订表补门店列：保证预订查询可按门店过滤
ALTER TABLE reservations ADD COLUMN hotel_id TEXT NOT NULL DEFAULT 'hotel-main';
-- 员工表补门店列：员工归属于某一家门店
ALTER TABLE staff ADD COLUMN hotel_id TEXT NOT NULL DEFAULT 'hotel-main';
-- 审计日志补门店列：便于按门店查看操作记录
ALTER TABLE audit_logs ADD COLUMN hotel_id TEXT NOT NULL DEFAULT 'hotel-main';

-- 汇率只用于展示与报表折算，rate_micro 为「1 CNY 兑换的目标币数量 × 1,000,000」，
-- 用整数存储避免浮点误差。
CREATE TABLE IF NOT EXISTS exchange_rates (
  -- 主键：目标币种（ISO 4217），每币种只保留一条最新汇率
  currency TEXT PRIMARY KEY,
  -- 汇率微单位：目标币数量 × 1e6 的整数，必须为正
  rate_micro INTEGER NOT NULL CHECK (rate_micro > 0),
  -- 更新时间：展示汇率新鲜度，也用于判断缓存是否过期
  updated_at TEXT NOT NULL
);

-- 一次性员工邀请码：注册成功后置 used_at，角色与门店由邀请码决定。
CREATE TABLE IF NOT EXISTS staff_invites (
  -- 主键：邀请码本身（随机串），注册时作为凭证
  code TEXT PRIMARY KEY,
  -- 邀请授予的角色：注册成功后直接写入 staff.role
  role TEXT NOT NULL CHECK (
    role IN ('housekeeping', 'room_attendant', 'front_desk', 'manager', 'ops_admin')
  ),
  -- 邀请绑定门店：注册出的员工自动归属该门店
  hotel_id TEXT NOT NULL DEFAULT 'hotel-main',
  -- 创建者员工 ID：可为空（如系统预置邀请），用于追溯邀请来源
  created_by TEXT,
  -- 过期时间：超过该时刻邀请码不可用
  expires_at TEXT NOT NULL,
  -- 使用时间：非空表示已被使用，邀请码一次性
  used_at TEXT,
  -- 创建时间（UTC ISO 字符串）
  created_at TEXT NOT NULL
);

-- 找回密码令牌：只存 sha256 哈希，一次性且 15 分钟有效。
CREATE TABLE IF NOT EXISTS password_resets (
  -- 主键：令牌记录 ID
  id TEXT PRIMARY KEY,
  -- 目标员工：员工删除时相关重置令牌级联删除
  staff_id TEXT NOT NULL REFERENCES staff (id) ON DELETE CASCADE,
  -- 令牌哈希：只存哈希不存明文，防止库泄露后被直接使用
  token_hash TEXT NOT NULL,
  -- 过期时间：通常为签发后 15 分钟
  expires_at TEXT NOT NULL,
  -- 使用时间：非空表示已消费，令牌一次性
  used_at TEXT,
  -- 创建时间（UTC ISO 字符串）
  created_at TEXT NOT NULL
);

-- 门店列表索引：启用状态 + 创建时间排序（门户只列启用门店）
CREATE INDEX IF NOT EXISTS idx_hotels_enabled ON hotels (enabled, created_at);
-- 房型按门店过滤索引
CREATE INDEX IF NOT EXISTS idx_room_types_hotel ON room_types (hotel_id);
-- 房间按门店过滤索引
CREATE INDEX IF NOT EXISTS idx_rooms_hotel ON rooms (hotel_id);
-- 预订按门店过滤索引
CREATE INDEX IF NOT EXISTS idx_reservations_hotel ON reservations (hotel_id);
-- 报表按下门店 + 入住日统计索引
CREATE INDEX IF NOT EXISTS idx_reservations_hotel_checkin ON reservations (hotel_id, checkin_date);
-- 员工按门店查询索引
CREATE INDEX IF NOT EXISTS idx_staff_hotel ON staff (hotel_id);
-- 审计日志按门店查询索引
CREATE INDEX IF NOT EXISTS idx_audit_logs_hotel ON audit_logs (hotel_id);
-- 邀请码过期清理索引
CREATE INDEX IF NOT EXISTS idx_staff_invites_expires ON staff_invites (expires_at);
-- 重置令牌按员工查询索引（撤销旧令牌时使用）
CREATE INDEX IF NOT EXISTS idx_password_resets_staff ON password_resets (staff_id);
