-- 登录与找回密码的持久化限流计数（009_rate_limits.sql）。
--
-- 背景：首版限流计数只存在进程内存，多实例部署或进程重启后计数清零，
-- 爆破者只要触发重启或换一个实例就能绕过限制，限流形同虚设。
--
-- 设计要点：
-- - `scope` 区分限流链路（login / password_reset），两条链路的计数互不干扰；
-- - `key_hash` 存放限流 key（客户端 IP + 账号）的 SHA-256 十六进制摘要，
--   不落原始 IP 或账号，避免把可识别信息带进限流表；
-- - `failures` 为当前窗口内累计的失败次数，`reset_at` 为窗口重置的毫秒时间戳；
-- - 过期记录由限流器在读写时惰性清理（`DELETE ... WHERE reset_at <= now`），
--   不额外引入定时任务；
-- - 主键为 (scope, key_hash)：同一 key 在同一链路内只有一行，
--   写入用单条 UPSERT 原子完成「过期则重开窗口，否则累加」。
CREATE TABLE IF NOT EXISTS rate_limits (
  -- 限流链路：login（登录）/ password_reset（找回密码）
  scope TEXT NOT NULL,
  -- 限流 key 的 SHA-256 摘要，不存原始 IP / 账号
  key_hash TEXT NOT NULL,
  -- 当前窗口内的失败次数（非负）
  failures INTEGER NOT NULL CHECK (failures >= 0),
  -- 窗口重置的绝对时间戳（毫秒），到达后该行失效
  reset_at INTEGER NOT NULL,
  -- 同一链路内同一 key 唯一，保证 UPSERT 可定位
  PRIMARY KEY (scope, key_hash)
);

-- 惰性清理过期记录按 reset_at 扫描
CREATE INDEX IF NOT EXISTS idx_rate_limits_reset_at
  ON rate_limits (reset_at);
