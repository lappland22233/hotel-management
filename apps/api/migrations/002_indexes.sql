-- 查询索引：房态看板、库存计算与列表筛选。

CREATE INDEX IF NOT EXISTS idx_reservations_type_dates
  ON reservations (room_type_id, checkin_date, checkout_date);

CREATE INDEX IF NOT EXISTS idx_reservations_room
  ON reservations (room_id, status);

CREATE INDEX IF NOT EXISTS idx_reservations_status_checkin
  ON reservations (status, checkin_date);

CREATE INDEX IF NOT EXISTS idx_rooms_type
  ON rooms (room_type_id, enabled);

CREATE INDEX IF NOT EXISTS idx_sessions_staff
  ON sessions (staff_id);
