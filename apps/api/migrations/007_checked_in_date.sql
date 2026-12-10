-- migrate:no-transaction
--
-- 记录**实际入住日期**（`checked_in_date`）。
--
-- 背景：`occupancyWindow` 里 `checked_in` 的占用起点原本取 `min(计划入住日, 今天)`，
-- 而「今天」是**查询时**的今天，起点会随日期往后移动：客人 10 日入住、计划 12 日到店，
-- 11 日回查 10 日时起点变成 11 日，10 日就显示成可用 —— 已经被住过的那一晚被放出来重卖。
-- 因此在办理入住时把门店时区的当天写进 `checked_in_date`，占用起点改成
-- `min(计划入住日, checked_in_date ?? 计划入住日)`：同一笔记录不管哪天回查，
-- 起点都是固定值，跨过午夜不会回退。
--
-- 为什么需要 `-- migrate:no-transaction`：
--   与 005 / 006 相同，SQLite 改不了已有列的约束，只能「建新表 → 拷数据 → 删旧表 → 改名」。
--   重建期间必须关闭外键约束（PRAGMA foreign_keys 在事务内不生效），由执行器在本指令下
--   先于事务关闭 FK，再自行开启事务把全部语句与 _migrations 记录包在一起，提交前用
--   PRAGMA foreign_key_check 校验引用完整性，任一步失败整体回滚。文件内不要再写 BEGIN/COMMIT。
--
-- 可重复执行说明：
--   第一步用 `ALTER TABLE ... ADD COLUMN` 补列（SQLite 没有 ADD COLUMN IF NOT EXISTS，
--   由执行器按 pragma_table_info 判断列是否已存在并跳过该语句）；拷贝按显式列名进行，
--   重复执行时读到的是上次重建后（已回填）的真实值，不会把 `checked_in_date` 覆盖成 NULL。
--   回填只处理 `checked_in_date IS NULL` 的在住记录，重跑同样幂等。
--
-- 回填口径：
--   升级前只有 `checked_in_at`（ISO 时间戳，UTC）。用它的日期部分
--   `substr(checked_in_at, 1, 10)` 作为实际入住日期：这正是旧口径下办理入住当天的门店日期
--   （历史数据都在 Asia/Shanghai 部署时区写入）。`checked_in_at` 为空的脏数据保持 NULL，
--   占用窗口随后回落到计划入住日，与升级前行为一致。

ALTER TABLE reservations ADD COLUMN checked_in_date TEXT;

DROP TABLE IF EXISTS reservations_rebuild;
CREATE TABLE reservations_rebuild (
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
  hotel_id TEXT NOT NULL DEFAULT 'hotel-main',
  checked_in_date TEXT,
  CHECK (checkout_date > checkin_date)
);

INSERT INTO reservations_rebuild (
  id, room_type_id, room_id, checkin_date, checkout_date, guest_count,
  contact_name, contact_phone, status, checked_in_at, checked_in_by,
  checked_out_at, checked_out_by, created_at, updated_at, hotel_id, checked_in_date
)
SELECT id, room_type_id, room_id, checkin_date, checkout_date, guest_count,
       contact_name, contact_phone, status, checked_in_at, checked_in_by,
       checked_out_at, checked_out_by, created_at, updated_at, hotel_id, checked_in_date
  FROM reservations;

DROP TABLE reservations;
ALTER TABLE reservations_rebuild RENAME TO reservations;

-- 回填既有记录的实际入住日期（只补空值，重复执行无副作用）：
-- 在住记录是占用计算的输入，必须补上；已退房的历史记录也一并补，
-- 保证「办理入住时写、之后一直保留」的语义对老数据同样成立。
UPDATE reservations
   SET checked_in_date = substr(checked_in_at, 1, 10)
 WHERE checked_in_date IS NULL
   AND checked_in_at IS NOT NULL
   AND length(trim(checked_in_at)) >= 10;

-- 重建会连带删除表上的索引，这里按 002 / 004 的定义补回
CREATE INDEX IF NOT EXISTS idx_reservations_type_dates
  ON reservations (room_type_id, checkin_date, checkout_date);
CREATE INDEX IF NOT EXISTS idx_reservations_room
  ON reservations (room_id, status);
CREATE INDEX IF NOT EXISTS idx_reservations_status_checkin
  ON reservations (status, checkin_date);
CREATE INDEX IF NOT EXISTS idx_reservations_hotel ON reservations (hotel_id);
CREATE INDEX IF NOT EXISTS idx_reservations_hotel_checkin ON reservations (hotel_id, checkin_date);
