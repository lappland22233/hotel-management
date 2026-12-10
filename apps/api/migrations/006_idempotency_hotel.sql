-- migrate:no-transaction
--
-- 幂等记录增加门店维度。
--
-- 背景：`ops_admin` 可以在多家门店之间切换，而幂等键的作用域原本只有
-- (staff_id, method, path, key)。同一个人切店后用同一个键重试，会回放到另一家
-- 门店的旧响应（例如把 A 店的预订当成 B 店的重试结果），导致跨店串单。
-- 主键改为 (staff_id, hotel_id, method, path, key)：切换门店后同键属于新作用域。
--
-- 为什么需要 `-- migrate:no-transaction`：
--   与 005 相同，SQLite 改不了已有主键，只能「建新表 → 拷数据 → 删旧表 → 改名」。
--   重建期间需要关闭外键约束（PRAGMA foreign_keys 在事务内不生效），由执行器在本
--   指令下先于事务关闭 FK，再自行开启事务把全部语句与 _migrations 记录包在一起，
--   提交前用 PRAGMA foreign_key_check 校验引用完整性，任一步失败整体回滚。
--   文件内不要再写 BEGIN/COMMIT。
--
-- 可重复执行说明：
--   第一步用 `ALTER TABLE ... ADD COLUMN` 补列，执行器按 pragma_table_info 判断
--   列是否已存在并跳过该语句；拷贝语句随后按显式列名读取真实列值。
--   这样首次执行时历史记录被默认值 'hotel-main' 回填（升级前的幂等记录只可能来自
--   单店部署，归入默认门店不会回放到其它门店），重复执行时也不会把已有的
--   hotel_id 覆盖成默认值。重建前先 DROP TABLE IF EXISTS *_rebuild。
--
-- 索引说明：
--   001 里的 idempotency_keys 只有复合主键、没有额外索引，重建时主键随新表定义
--   一并建立，无需像 005 那样补回业务索引；这里不新增多余索引。

ALTER TABLE idempotency_keys ADD COLUMN hotel_id TEXT NOT NULL DEFAULT 'hotel-main';

DROP TABLE IF EXISTS idempotency_keys_rebuild;
CREATE TABLE idempotency_keys_rebuild (
  staff_id TEXT NOT NULL,
  hotel_id TEXT NOT NULL DEFAULT 'hotel-main',
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response_body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (staff_id, hotel_id, method, path, key)
);

INSERT INTO idempotency_keys_rebuild (
  staff_id, hotel_id, method, path, key, request_hash, status_code, response_body, created_at
)
SELECT staff_id, hotel_id, method, path, key, request_hash, status_code, response_body, created_at
  FROM idempotency_keys;

DROP TABLE idempotency_keys;
ALTER TABLE idempotency_keys_rebuild RENAME TO idempotency_keys;
