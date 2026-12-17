-- 查询索引：房态看板、库存计算与列表筛选。

-- 预订按「房型 + 入住日 + 离店日」查询：可售库存计算要按日期区间统计占用
CREATE INDEX IF NOT EXISTS idx_reservations_type_dates
  ON reservations (room_type_id, checkin_date, checkout_date);

-- 预订按「房间 + 状态」查询：房态看板需要快速找出某房间当前的住客
CREATE INDEX IF NOT EXISTS idx_reservations_room
  ON reservations (room_id, status);

-- 预订按「状态 + 入住日」查询：入住/在住列表与今日到店筛选使用
CREATE INDEX IF NOT EXISTS idx_reservations_status_checkin
  ON reservations (status, checkin_date);

-- 房间按「房型 + 启用」查询：计算某房型下有多少启用房间作为库存上限
CREATE INDEX IF NOT EXISTS idx_rooms_type
  ON rooms (room_type_id, enabled);

-- 会话按员工查询：禁用员工或强制下线时需要按 staff_id 批量清理会话
CREATE INDEX IF NOT EXISTS idx_sessions_staff
  ON sessions (staff_id);
