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
--
-- 回填口径：
--   升级前只有 `checked_in_at`（ISO 时间戳，UTC）。本文件**不**做回填：
--   回填交给 008 的 data-fix，按**门店时区**把 `checked_in_at` 换算成当地日期。
--   早先这里用 `substr(checked_in_at, 1, 10)`（UTC 日期）回填，跨时区门店会错一天：
--   纽约门店当地 12 月 10 日 22:30 办入住写下 `checked_in_at = 2026-12-11T03:30Z`，
--   被回填成 12-11，占用起点从 12-11 起算，12-10 那一晚被放回可售、重新卖出去。
--   SQLite 无法做 IANA 时区换算，所以回填只能由执行器在迁移过程中调用 JS 完成。
--   `checked_in_date` 为空的记录在 008 跑完前保持 NULL，占用窗口暂时回落到计划入住日，
--   与升级前行为一致；008 会在同一次迁移里紧接着纠正。

-- 先给现有表补列：SQLite 无 IF NOT EXISTS，由执行器判断列存在性后跳过
ALTER TABLE reservations ADD COLUMN checked_in_date TEXT;

-- 清理上次中断留下的临时表
DROP TABLE IF EXISTS reservations_rebuild;
-- 建新表：结构与旧表一致，追加 hotel_id（004 已加）与 checked_in_date 两列
CREATE TABLE reservations_rebuild (
  -- 主键：预订 ID
  id TEXT PRIMARY KEY,
  -- 预订房型外键
  room_type_id TEXT NOT NULL REFERENCES room_types (id),
  -- 分配的房间外键，可为空
  room_id TEXT REFERENCES rooms (id),
  -- 计划入住日（酒店时区 YYYY-MM-DD）
  checkin_date TEXT NOT NULL,
  -- 计划离店日（酒店时区 YYYY-MM-DD）
  checkout_date TEXT NOT NULL,
  -- 入住人数，必须为正
  guest_count INTEGER NOT NULL CHECK (guest_count > 0),
  -- 联系人姓名
  contact_name TEXT NOT NULL,
  -- 联系人电话
  contact_phone TEXT NOT NULL,
  -- 预订状态：reserved / checked_in / checked_out / cancelled
  status TEXT NOT NULL CHECK (status IN ('reserved', 'checked_in', 'checked_out', 'cancelled')),
  -- 实际入住时间戳（UTC ISO）
  checked_in_at TEXT,
  -- 办理入住的操作员工 ID
  checked_in_by TEXT,
  -- 实际退房时间戳（UTC ISO）
  checked_out_at TEXT,
  -- 办理退房的操作员工 ID
  checked_out_by TEXT,
  -- 创建时间
  created_at TEXT NOT NULL,
  -- 更新时间
  updated_at TEXT NOT NULL,
  -- 门店归属：004 补的列，重建时保留
  hotel_id TEXT NOT NULL DEFAULT 'hotel-main',
  -- 实际入住日期（酒店时区 YYYY-MM-DD），本次新增，用于固定占用起点
  checked_in_date TEXT,
  -- 离店日必须晚于入住日
  CHECK (checkout_date > checkin_date)
);

-- 按显式列名拷贝旧数据，checked_in_date 先原样带入（NULL 待 008 回填）
INSERT INTO reservations_rebuild (
  id, room_type_id, room_id, checkin_date, checkout_date, guest_count,
  contact_name, contact_phone, status, checked_in_at, checked_in_by,
  checked_out_at, checked_out_by, created_at, updated_at, hotel_id, checked_in_date
)
SELECT id, room_type_id, room_id, checkin_date, checkout_date, guest_count,
       contact_name, contact_phone, status, checked_in_at, checked_in_by,
       checked_out_at, checked_out_by, created_at, updated_at, hotel_id, checked_in_date
  FROM reservations;

-- 删除旧预订表（执行器已关闭 FK，不会级联影响其它表）
DROP TABLE reservations;
-- 临时表改名为正式表名
ALTER TABLE reservations_rebuild RENAME TO reservations;

-- 注意：这里**没有** SQL 回填。实际入住日要按门店时区换算，SQLite 做不到，
-- 由 008 的 `-- migrate:data-fix checked-in-date-timezone` 在 JS 里回填并纠正。
-- 已经应用过本文件的库不会再跑 007，升级时正是靠 008 重算到正确值。

-- 重建会连带删除表上的索引，这里按 002 / 004 的定义补回
-- 补回「房型 + 日期区间」索引，供可售库存计算使用
CREATE INDEX IF NOT EXISTS idx_reservations_type_dates
  ON reservations (room_type_id, checkin_date, checkout_date);
-- 补回「房间 + 状态」索引，供房态看板使用
CREATE INDEX IF NOT EXISTS idx_reservations_room
  ON reservations (room_id, status);
-- 补回「状态 + 入住日」索引，供入住列表使用
CREATE INDEX IF NOT EXISTS idx_reservations_status_checkin
  ON reservations (status, checkin_date);
-- 补回门店索引
CREATE INDEX IF NOT EXISTS idx_reservations_hotel ON reservations (hotel_id);
-- 补回「门店 + 入住日」索引，供报表统计使用
CREATE INDEX IF NOT EXISTS idx_reservations_hotel_checkin ON reservations (hotel_id, checkin_date);
