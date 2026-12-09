# 酒店管理系统 API 规范

本规范是门户、登录与管理后台共用的首版 HTTP 契约，由管理后台组维护。下文路径均相对于 `/api/v1`。例如 `GET /public/room-types` 的完整路径为 `GET /api/v1/public/room-types`。

## 通用约定

- 部署时使用 HTTPS。浏览器经同源路径请求，开发环境由 Vite 将 `/api` 代理至后端。带请求体的接口使用 UTF-8 JSON 和 `Content-Type: application/json`。
- 查询参数、请求和响应字段均区分大小写。日期和人数统一使用 `checkinDate`、`checkoutDate`、`guestCount`。资源路径使用复数名词和 `kebab-case`。ID 是不透明字符串，客户端作为 URL 路径段时应编码。
- 字段类型约定见各节。类型声明中的 `?` 表示可省略，`| null` 表示显式可空。服务端对未声明的查询参数或写入字段返回 400。`PATCH` 只修改提供的可写字段，缺省字段保持原值。
- 金额用非负安全整数分表示，`currency` 为 ISO 4217 三字母大写币种代码。日期使用酒店时区的有效日历日 `YYYY-MM-DD`，时间戳使用带时区的 ISO 8601。房晚区间包含入住日、排除离店日，离店日必须晚于入住日。
- 单个资源直接返回 JSON 对象。查询、更新和业务动作成功为 200，创建资源为 201，退出为 204 且响应无正文。
- 分页列表用正整数 `page`、`pageSize`，默认 1、20。非法值或 `pageSize > 100` 返回 400。`total` 为过滤后、分页前的记录数，空结果或越界页的 `items` 为空数组。列表保持稳定排序，相等时以 ID 作为排序补充。

```ts
interface Page<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}
```

### 错误响应

```json
{
  "code": "VALIDATION_ERROR",
  "message": "请检查填写内容",
  "fieldErrors": {
    "checkoutDate": "离店日必须晚于入住日"
  }
}
```

`code` 用于分支处理，`message` 是可对用户展示的文案，`fieldErrors` 可省略，键名与对应输入字段一致，值为字符串。客户端保留服务端返回的业务错误码。HTTP 状态用于兜底，单凭 409 无法确定具体冲突原因。响应和日志应避免泄露凭据、内部堆栈或数据库细节。

| HTTP | 错误码 | 触发条件与页面反馈 |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | 参数、字段或格式不合法。保留输入并展示字段错误 |
| 401 | `INVALID_CREDENTIALS` | 登录凭据不正确。统一显示「账号或密码错误」 |
| 401 | `UNAUTHENTICATED` | 需要登录或会话已失效。保护页面引导登录 |
| 403 | `FORBIDDEN` | 已认证但操作或资源未经授权。显示无权限 |
| 403 | `CSRF_INVALID` | 写请求来源或 CSRF 令牌校验失败。恢复会话后允许用户重试 |
| 404 | `NOT_FOUND` | 资源不存在或未公开。显示未找到 |
| 409 | `INVENTORY_CONFLICT` | 所选房型和日期库存不足。刷新可售或房态 |
| 409 | `ROOM_UNAVAILABLE` | 房间维修、待清洁或已占用。刷新房态 |
| 409 | `INVALID_STATE` | 当前状态不允许该操作。刷新受影响记录 |
| 409 | `DUPLICATE_RESOURCE` | 唯一字段冲突，例如房号或账号重复 |
| 409 | `IDEMPOTENCY_CONFLICT` | 同一幂等键已用于不同的请求内容 |
| 429 | `RATE_LIMITED` | 返回 `Retry-After`，以秒数表示等待时间。客户端兼容代理返回的 HTTP 日期，提示稍后重试 |
| 500 | `INTERNAL_ERROR` | 服务内部错误。显示通用失败提醒 |

网络失败和无法解析的成功响应由共享请求层标识为客户端错误。客户端错误码不属于 HTTP 响应契约。

## 门户公开查询

| 方法与路径 | 查询参数 | 200 响应 |
| --- | --- | --- |
| `GET /public/room-types` | 以下筛选字段，可加分页 | `Page<PublicRoomType>` |
| `GET /public/room-types/:roomTypeId` | 以下筛选字段 | `PublicRoomType` |

| 筛选字段 | 类型与规则 |
| --- | --- |
| `checkinDate`、`checkoutDate` | 可同时省略，提供任一项时必须成对且有序。只传一项返回 400 |
| `guestCount` | 可省略。提供时为正整数，房型的 `capacity` 必须不小于该人数 |

```ts
interface PublicRoomType {
  id: string
  name: string
  description: string
  bedType: string
  capacity: number
  amenities: string[]
  imageUrls: string[]
  nightlyRateCents: number
  currency: string
  available?: boolean
}
```

- 只返回已启用、满足人数条件的房型。未启用或不匹配的房型详情返回 404，列表从结果中剔除。不含符合条件房型时列表为 200、`items: []`、`total: 0`。
- 提供日期时，`available` 是必填布尔值，表示该房型能否覆盖所选全部房晚。售罄房型保留在匹配结果中并返回 `false`。查询未提供日期时省略 `available`。
- `amenities`、`imageUrls` 始终是字符串数组，允许空数组。首张图片可作为封面。公开响应只包含上述字段，房号、剩余房量、住客及员工资料属于内部数据。
- `nightlyRateCents` 和 `currency` 均位于房型对象顶层。「每晚」由字段语义确定。前端可按所选房晚估算总价，所选入住区间只是估算区间。首版没有价格有效期、分日价格或锁价接口。
- 酒店简介和联系方式由门户静态配置。首版公开 API 范围为上述两个房型查询。

示例请求为 `GET /api/v1/public/room-types?checkinDate=2027-01-08&checkoutDate=2027-01-10&guestCount=2&page=1&pageSize=20`。

```json
{
  "items": [
    {
      "id": "deluxe-king",
      "name": "高级大床房",
      "description": "独立卫浴，适合双人入住",
      "bedType": "1 张大床",
      "capacity": 2,
      "amenities": ["免费无线网络"],
      "imageUrls": ["/images/deluxe-king.jpg"],
      "nightlyRateCents": 68000,
      "currency": "CNY",
      "available": false
    }
  ],
  "total": 1,
  "page": 1,
  "pageSize": 20
}
```

## 员工认证

| 方法与路径 | 请求 | 成功响应 |
| --- | --- | --- |
| `POST /auth/login` | `{ username: string, password: string }`，两项均必填 | 200，设置会话 Cookie，返回 `Session` |
| `GET /auth/session` | 有效会话 Cookie | 200，返回 `Session` |
| `POST /auth/logout` | 有效会话 Cookie 和 `X-CSRF-Token`，无请求体 | 204，注销服务端会话并清除 Cookie |

```ts
type StaffRole = 'housekeeping' | 'room_attendant' | 'front_desk' | 'manager' | 'ops_admin'

interface Session {
  user: {
    id: string
    username: string
    displayName: string
    role: StaffRole
  }
  csrfToken: string
}
```

- 登录接口校验请求来源和登录频率，密码使用安全密码哈希存储。会话 Cookie 使用 `HttpOnly` 和适当的 `SameSite`，生产使用 `Secure`。认证响应使用 `Cache-Control: no-store`。
- 浏览器同源请求携带 Cookie。退出和管理后台的写请求发送当前会话的 `X-CSRF-Token`。密码、会话标识及 CSRF 令牌不得写入日志和浏览器持久化存储。
- 登录失败返回 `INVALID_CREDENTIALS`。会话缺失、过期或账号停用返回 `UNAUTHENTICATED`。已登录但角色或目标资源权限不足时返回 `FORBIDDEN`。前端按分支处理，管理接口逐请求验证会话和权限。

## 管理后台

「全部员工」代表五种角色。`room:*` 权限归保洁、客房服务员、前台、经理与运维管理员；`reservation:*` 归前台、经理与运维管理员；`staff:*` 归经理（仅业务角色）与运维管理员。角色与权限矩阵见 [角色与权限矩阵](../../docs/roles-and-permissions.md)。表中 `Page<T>` 的接口均接受通用分页字段。枚举和对象类型见下文。

| 方法与路径 | 权限 | 附加参数或请求体 | 成功响应 |
| --- | --- | --- | --- |
| `GET /admin/room-status` | 全部员工 | 必填 `date`，可选 `roomTypeId`、`floor`、`status` | 200 `Page<RoomStatusItem>` |
| `GET /admin/room-types` | 全部员工 | 分页 | 200 `Page<AdminRoomType>` |
| `POST /admin/room-types` | 经理、运维 | `RoomTypeInput` | 201 `AdminRoomType` |
| `PATCH /admin/room-types/:id` | 经理、运维 | `Partial<RoomTypeInput>` | 200 `AdminRoomType` |
| `GET /admin/rooms` | 全部员工 | 分页 | 200 `Page<Room>` |
| `POST /admin/rooms` | 经理、运维 | `RoomInput` | 201 `Room` |
| `PATCH /admin/rooms/:id` | 经理、运维 | `Partial<RoomInput>` | 200 `Room` |
| `POST /admin/rooms/:id/mark-clean` | 全部员工 | 无请求体 | 200 `Room` |
| `GET /admin/reservations` | 前台、经理、运维 | 可选 `status`、`checkinDateFrom`、`checkinDateTo` | 200 `Page<ReservationSummary>` |
| `POST /admin/reservations` | 前台、经理、运维 | `ReservationInput` | 201 `Reservation` |
| `GET /admin/reservations/:id` | 前台、经理、运维 | 路径 ID | 200 `Reservation` |
| `PATCH /admin/reservations/:id` | 前台、经理、运维 | `Partial<ReservationInput>` | 200 `Reservation` |
| `POST /admin/reservations/:id/cancel` | 前台、经理、运维 | 无请求体 | 200 `Reservation` |
| `POST /admin/reservations/:id/check-in` | 前台、经理、运维 | `{ roomId: string }` | 200 `Reservation` |
| `POST /admin/reservations/:id/check-out` | 前台、经理、运维 | 无请求体 | 200 `Reservation` |
| `GET /admin/staff` | 经理、运维 | 分页 | 200 `Page<Staff>` |
| `POST /admin/staff` | 经理、运维 | `StaffInput` | 201 `Staff` |
| `PATCH /admin/staff/:id` | 经理、运维 | `Partial<StaffInput>` | 200 `Staff` |
| `GET /admin/audit-logs` | 经理、运维 | 可选 `dateFrom`、`dateTo`、`actorId`、`resourceType`，可加分页 | 200 `Page<AuditLog>` |

以下 `date`、`checkinDateFrom`、`checkinDateTo` 使用 `YYYY-MM-DD`。预订列表的起止过滤均含边界，可独立提供，起始日晚于截止日时返回 400。`floor` 为非空字符串，以支持 `B1` 等楼层标记。`roomTypeId` 为字符串。状态筛选采用对应资源枚举。

### 房型、房间与房态

```ts
type AdminRoomType = Omit<PublicRoomType, 'available'> & { enabled: boolean }

type RoomTypeInput = Pick<AdminRoomType, 'name' | 'bedType' | 'capacity' | 'nightlyRateCents' | 'currency' | 'enabled'> &
  Partial<Pick<AdminRoomType, 'description' | 'amenities' | 'imageUrls'>>

interface RoomInput {
  roomNumber: string
  roomTypeId: string
  floor: string
  enabled: boolean
  maintenance?: boolean
}

type CleaningStatus = 'clean' | 'needs_cleaning'

type Room = Required<RoomInput> & { id: string; cleaningStatus: CleaningStatus }

type RoomStatus = 'available' | 'reserved' | 'occupied' | 'needs_cleaning' | 'maintenance'

type RoomStatusItem = Pick<Room, 'roomNumber' | 'roomTypeId' | 'floor'> & {
  roomId: string
  status: RoomStatus
}
```

- `capacity` 是正整数。房型创建时，省略的描述为 `""`，设施和图片分别为空数组。房号唯一。新房间默认 `maintenance: false`、`cleaningStatus: "clean"`，清洁状态由业务操作更新。
- 看板仅返回启用房间。房间状态按「维修中、入住中、已预订、待清洁、可用」优先展示。占用按所查日期与房晚区间计算。房型级预订会占库存，只有已绑定房间的记录能影响对应房间的预订标记。看板结合当前清洁与维修状态。
- 确认清洁返回更新后的房间，已清洁的房间可安全重复确认。待清洁或维修中的房间不能办理入住。停用使用 `enabled: false`，保留历史记录。有受影响的未完成预订或入住时返回 409 `INVALID_STATE`。

### 预订与入住

```ts
type ReservationStatus = 'reserved' | 'checked_in' | 'checked_out' | 'cancelled'

interface ReservationInput {
  roomTypeId: string
  checkinDate: string
  checkoutDate: string
  guestCount: number
  contactName: string
  contactPhone: string
}

type ReservationSummary = Omit<ReservationInput, 'contactPhone'> & {
  id: string
  status: ReservationStatus
  roomId: string | null
  createdAt: string
  updatedAt: string
}

type Reservation = ReservationSummary & {
  contactPhone: string
  checkedInAt: string | null
  checkedInBy: string | null
  checkedOutAt: string | null
  checkedOutBy: string | null
}
```

- 新建预订为 `reserved`，`roomId` 为 `null`，在入住时绑定房间。状态只允许 `reserved → checked_in → checked_out` 或 `reserved → cancelled`。只有 `reserved` 可修改。办理动作由服务端记录员工 ID 与时间，列表省略电话，详情及写响应按权限返回联系人信息。
- 创建、修改和取消预订时在事务内调整对应日期的房型库存。入住时校验房型、日期、房间启用、清洁、维修及重叠占用。退房和房间设为待清洁在同一事务完成。并发请求不能重复占用同一库存或房间。
- 新建预订、取消、入住和退房须发送 `Idempotency-Key`。缺少该头返回 400 `VALIDATION_ERROR`。前端一次业务提交生成一个键，网络重试复用该键。服务端在同一员工、方法及具体路径下保证同键同内容只提交一次，并返回已提交的原状态码和响应体。已有键用于不同内容时返回 `IDEMPOTENCY_CONFLICT`。修正表单后发起新操作使用新键。

### 员工

```ts
type Staff = Session['user'] & { enabled: boolean }
type StaffInput = Omit<Staff, 'id'> & { password: string }
```

账号唯一。密码只接收于写请求，员工响应始终省略密码及哈希。账号停用后已有会话失效。管理后台组同步维护权限校验和可供前端联调的演示角色数据。经理只能查看和修改业务角色（`housekeeping`、`room_attendant`、`front_desk`、`manager`），不能创建、修改或提权为 `ops_admin`；`ops_admin` 拥有兜底的全部权限，仅能由 `ops_admin` 管理。

### 审计日志

```ts
interface AuditLog {
  id: string
  actorId: string
  actorUsername: string
  actorRole: StaffRole
  action: string
  resourceType: string
  resourceId: string | null
  method: string
  path: string
  statusCode: number
  detail: Record<string, unknown> | null
  createdAt: string
}
```

- 只记录管理后台的**成功写操作**（非 `GET`/`HEAD` 且状态码小于 400），用于交叉审计与故障追溯；登录、退出与凭据操作不记入。
- `detail` 是请求体快照，写入前递归剔除键名包含 `password` 的字段，可对经理展示。幂等回放的请求不重复记录。
- `dateFrom`、`dateTo` 比较 `createdAt` 的日期部分，均含边界，起始日晚于截止日返回 400。`resourceType` 取路径中 `/admin/` 后的第一段（如 `reservations`）。

## 联调验收

- 门户列表和详情校验实际请求键名、公开字段形状及可售布尔值。验证不带日期、日期缺一项、离店日非法、`pageSize=100` 和 `pageSize=101`，以及售罄和无匹配。
- 登录验证正常登录、错误凭据、会话过期、退出、CSRF 失败和 429。后台写请求验证权限、字段校验和 409 业务码，并验证预订到清洁恢复完整流程。
- 模拟、测试与真实实现使用相同字段、状态码和错误码。变更接口时同步更新本契约及受到影响的调用和模拟数据。破坏兼容性的已发布接口变更发布新版本。
