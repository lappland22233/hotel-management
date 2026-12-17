-- 首版数据结构：员工、会话、房型、房间、预订与幂等键。
-- 金额使用整数分，日期使用酒店时区的 YYYY-MM-DD。

-- 员工表：登录系统的账号主体，后续 004 会补 hotel_id 做多门店隔离。
CREATE TABLE IF NOT EXISTS staff (
  -- 主键：员工 ID（TEXT，由应用层生成，避免自增 ID 在分布式/回放场景下不可控）
  id TEXT PRIMARY KEY,
  -- 登录账号：全局唯一，保证同一账号名不会重复注册
  username TEXT NOT NULL UNIQUE,
  -- 展示名：界面/审计日志里显示的人名，可与登录名不同
  display_name TEXT NOT NULL,
  -- 角色：决定后台可见菜单与可调用的写接口（RBAC 的取值集合写死在 CHECK 里）
  role TEXT NOT NULL CHECK (
    role IN ('housekeeping', 'room_attendant', 'front_desk', 'manager', 'ops_admin')
  ),
  -- 密码哈希：只存哈希不存明文，算法由应用层 password.ts 决定
  password_hash TEXT NOT NULL,
  -- 账号启用标记：0 表示禁用（不能登录且令牌失效），1 表示正常
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  -- 创建时间：ISO 8601 字符串（UTC），用于审计与排序
  created_at TEXT NOT NULL,
  -- 更新时间：每次资料变更时由应用层刷新
  updated_at TEXT NOT NULL
);

-- 会话表：服务端保存的登录态，支持强制下线（删除行即失效）。
CREATE TABLE IF NOT EXISTS sessions (
  -- 主键：会话 ID，写入 HttpOnly Cookie 供后续请求识别身份
  id TEXT PRIMARY KEY,
  -- 所属员工：员工被删除时会话级联删除（ON DELETE CASCADE），避免残留孤儿会话
  staff_id TEXT NOT NULL REFERENCES staff (id) ON DELETE CASCADE,
  -- CSRF 令牌：双提交校验用，防止跨站伪造写请求
  csrf_token TEXT NOT NULL,
  -- 过期时间：超过该时刻的会话视为失效，由应用层校验并清理
  expires_at TEXT NOT NULL,
  -- 创建时间：用于排查异常登录与统计会话寿命
  created_at TEXT NOT NULL
);

-- 房型表：可售产品的最小单位，价格与容量都挂在这里。
CREATE TABLE IF NOT EXISTS room_types (
  -- 主键：房型 ID
  id TEXT PRIMARY KEY,
  -- 房型名称：首版全局唯一，005 会改成「门店内唯一」以支持多门店同名房型
  name TEXT NOT NULL UNIQUE,
  -- 房型描述：门户展示用文案，允许为空字符串
  description TEXT NOT NULL DEFAULT '',
  -- 床型：如大床/双床，纯展示字段
  bed_type TEXT NOT NULL,
  -- 可住人数上限：必须为正数，用于预订校验
  capacity INTEGER NOT NULL CHECK (capacity > 0),
  -- 设施列表：JSON 数组字符串，避免为多值属性单独建表
  amenities TEXT NOT NULL DEFAULT '[]',
  -- 图片地址列表：JSON 数组字符串，门户详情页轮播用
  image_urls TEXT NOT NULL DEFAULT '[]',
  -- 每晚价格：整数分存储，规避浮点误差，且不允许为负
  nightly_rate_cents INTEGER NOT NULL CHECK (nightly_rate_cents >= 0),
  -- 币种：ISO 4217 三位字母，如 CNY/USD
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  -- 上下架标记：0 为停售（不参与门户展示与可售计算），1 为在售
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  -- 创建时间（UTC ISO 字符串）
  created_at TEXT NOT NULL,
  -- 更新时间（UTC ISO 字符串）
  updated_at TEXT NOT NULL
);

-- 房间表：房型下的具体物理房间，承载房号、楼层与清洁/维修状态。
CREATE TABLE IF NOT EXISTS rooms (
  -- 主键：房间 ID
  id TEXT PRIMARY KEY,
  -- 房号：首版全局唯一，005 会改为「门店内唯一」以允许不同门店同号房
  room_number TEXT NOT NULL UNIQUE,
  -- 所属房型：外键约束保证不会挂到不存在的房型上
  room_type_id TEXT NOT NULL REFERENCES room_types (id),
  -- 楼层：TEXT 以兼容「1」「B1」「夹层」等写法
  floor TEXT NOT NULL,
  -- 是否启用：停用的房间不计入库存，也不能被分配
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  -- 是否维修中：维修房间不参与可售库存计算
  maintenance INTEGER NOT NULL DEFAULT 0 CHECK (maintenance IN (0, 1)),
  -- 清洁状态：退房后置为 needs_cleaning，打扫完置回 clean
  cleaning_status TEXT NOT NULL DEFAULT 'clean' CHECK (cleaning_status IN ('clean', 'needs_cleaning')),
  -- 创建时间（UTC ISO 字符串）
  created_at TEXT NOT NULL,
  -- 更新时间（UTC ISO 字符串）
  updated_at TEXT NOT NULL
);

-- 预订表：从下单到入住、退房、取消的完整生命周期记录。
CREATE TABLE IF NOT EXISTS reservations (
  -- 主键：预订 ID
  id TEXT PRIMARY KEY,
  -- 预订房型：下单时锁定房型，后续分配具体房间
  room_type_id TEXT NOT NULL REFERENCES room_types (id),
  -- 分配房间：可为空（下单时可能尚未分配），分配后指向具体房间
  room_id TEXT REFERENCES rooms (id),
  -- 计划入住日：酒店时区的 YYYY-MM-DD
  checkin_date TEXT NOT NULL,
  -- 计划离店日：酒店时区的 YYYY-MM-DD，必须晚于入住日
  checkout_date TEXT NOT NULL,
  -- 入住人数：必须为正数，用于容量校验
  guest_count INTEGER NOT NULL CHECK (guest_count > 0),
  -- 联系人姓名：前台联系与凭证展示用
  contact_name TEXT NOT NULL,
  -- 联系电话：前台联系与凭证展示用
  contact_phone TEXT NOT NULL,
  -- 预订状态：reserved 已预订、checked_in 已入住、checked_out 已退房、cancelled 已取消
  status TEXT NOT NULL CHECK (status IN ('reserved', 'checked_in', 'checked_out', 'cancelled')),
  -- 实际入住时间戳（UTC ISO），为空表示尚未办理入住
  checked_in_at TEXT,
  -- 办理入住的操作员工 ID，用于审计追溯
  checked_in_by TEXT,
  -- 实际退房时间戳（UTC ISO），为空表示尚未退房
  checked_out_at TEXT,
  -- 办理退房的操作员工 ID，用于审计追溯
  checked_out_by TEXT,
  -- 创建时间（UTC ISO 字符串）
  created_at TEXT NOT NULL,
  -- 更新时间（UTC ISO 字符串）
  updated_at TEXT NOT NULL,
  -- 日期区间约束：离店日必须严格晚于入住日，防止零晚/负晚预订
  CHECK (checkout_date > checkin_date)
);

-- 幂等键表：记录写请求的响应快照，同一幂等键重试时直接回放，避免重复下单。
-- 注意：主键顺序在 006 中会加入 hotel_id，修复跨门店回放串单问题。
CREATE TABLE IF NOT EXISTS idempotency_keys (
  -- 发起请求的员工：幂等作用域的第一维，防止不同人的同键互相串用
  staff_id TEXT NOT NULL,
  -- HTTP 方法：与路径、键共同定位一次操作
  method TEXT NOT NULL,
  -- 请求路径：区分同一员工对不同资源的调用
  path TEXT NOT NULL,
  -- 客户端提供的幂等键（如 Idempotency-Key 头），重试时保持不变
  key TEXT NOT NULL,
  -- 请求体哈希：校验同键重试的请求体是否一致，不一致应报冲突
  request_hash TEXT NOT NULL,
  -- 首次请求的响应状态码，用于回放
  status_code INTEGER NOT NULL,
  -- 首次请求的响应体 JSON 字符串，用于回放
  response_body TEXT NOT NULL,
  -- 记录时间：用于 TTL 清理过期幂等记录
  created_at TEXT NOT NULL,
  -- 复合主键：保证同一员工、同一方法、同一路径、同一键只有一条记录
  PRIMARY KEY (staff_id, method, path, key)
);
