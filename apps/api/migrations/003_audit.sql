-- 审计日志：记录管理后台的成功写操作，用于交叉审计与故障追溯。
-- 只记录 res 状态码 < 400 的写请求，登录与凭据不在此表。
-- actor_id 不设外键：审计记录需在员工被调整后仍可追溯。

-- 审计日志表：每条成功写操作的不可变快照
CREATE TABLE IF NOT EXISTS audit_logs (
  -- 主键：日志 ID
  id TEXT PRIMARY KEY,
  -- 操作者员工 ID：故意不加外键，员工被删除后日志仍需保留
  actor_id TEXT NOT NULL,
  -- 操作者账号名：冗余存储，方便直接阅读日志而不必回查 staff 表
  actor_username TEXT NOT NULL,
  -- 操作者角色：记录当时角色，便于判断权限是否被滥用
  actor_role TEXT NOT NULL,
  -- 动作标识：如 create/update/delete/check_in，供审计筛选
  action TEXT NOT NULL,
  -- 资源类型：如 reservation/room/room_type/staff
  resource_type TEXT NOT NULL,
  -- 资源 ID：具体被操作对象，删除类操作可据此定位
  resource_id TEXT,
  -- HTTP 方法：补充说明操作性质（POST/PATCH/DELETE）
  method TEXT NOT NULL,
  -- 请求路径：还原调用入口
  path TEXT NOT NULL,
  -- 响应状态码：只记录小于 400 的成功写请求
  status_code INTEGER NOT NULL,
  -- 详情：变更摘要 JSON，便于追溯具体改了哪些字段
  detail TEXT,
  -- 创建时间：审计时间线排序依据
  created_at TEXT NOT NULL
);

-- 按时间查询索引：审计页默认按时间倒序分页
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at
  ON audit_logs (created_at);

-- 按操作者查询索引：核查某个员工的历史操作
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor
  ON audit_logs (actor_id);
