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
| `hotelId` | 可省略。显式指定门店；指向停用或不存在的门店返回 404。省略时使用首家启用门店 |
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
- 提供日期时，`available` 是必填布尔值，表示该房型能否覆盖所选全部房晚。售罄房型保留在匹配结果中并返回 `false`。查询未提供日期时省略 `available`。可售量只按「已启用且未维修」的房间统计：维修中的房间无法入住，不计入库存，因此房型下所有房间都在维修时 `available` 为 `false`、下单返回 409 `INVENTORY_CONFLICT`。
- 占用按**实际状态**计算：`reserved` 用计划日期区间；`checked_in` 从**实际入住当天**（提前入住时即今天）持续占用，计划离店日已过的在住记录同样占住当晚（等同于实际占用到退房为止）。因此「一间逾期未退 + 一间维修」「提前入住 + 当天待售」的房型在对应日期都没有可售量，查询、房态看板与下单都必须一致拒绝。判断「今天」用该门店的 `Hotel.timeZone`，不是部署时区。
- `amenities`、`imageUrls` 始终是字符串数组，允许空数组。首张图片可作为封面。公开响应只包含上述字段，房号、剩余房量、住客及员工资料属于内部数据。
- `nightlyRateCents` 和 `currency` 均位于房型对象顶层。「每晚」由字段语义确定。前端可按所选房晚估算总价，所选入住区间只是估算区间。首版没有价格有效期、分日价格或锁价接口。
- 酒店简介和联系方式由门户静态配置。公开查询还包括 `GET /public/hotels`：默认只返回启用门店；`?includeDisabled=true` 时包含停用门店，供登录页选择账号归属。该接口只暴露 `id`、`name`、`enabled`。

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
| `POST /auth/login` | `{ username: string, password: string, hotelId?: string }`，账号密码必填 | 200，设置会话 Cookie，返回 `Session` |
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
    /** 员工所属门店；非 ops_admin 的全部数据范围都限定为该门店 */
    hotelId: string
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
| `GET /admin/room-status` | 全部员工 | 必填 `date`；筛选按角色限制：保洁仅 `floor`，客房服务员 `floor`、`status`，前台、经理、运维 `roomTypeId`、`floor`、`status`；传入不允许的筛选参数返回 403 `FORBIDDEN` | 200 `Page<RoomStatusItem>` |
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
- 看板仅返回启用房间。房间状态按「维修中、入住中、已预订、待清洁、可用」优先展示。入住中按**实际占用窗口**判断：已入住的记录从**实际入住当天**（提前入住即办理入住当天，不随查询日期移动）开始占用，到计划离店日当天为止；若计划离店日已到但客人尚未退房，当天仍显示入住中，退房后转为待清洁。已预订按所查日期与房晚区间计算。房型级预订会占库存，只有已绑定房间的记录能影响对应房间的预订标记。看板结合当前清洁与维修状态。
- 确认清洁返回更新后的房间，已清洁的房间可安全重复确认。待清洁或维修中的房间不能办理入住。
- 停用使用 `enabled: false`，保留历史记录。有受影响的未完成预订或入住时返回 409 `INVALID_STATE`；停用或置维修（`enabled: false`、`maintenance: true`）后，按**实际占用**逐晚校验该房型剩余可用房量（已启用且未维修，且考虑换房型时旧/新房型两侧），任一晚需求大于供给即 409，并指出日期。「今天」按门店时区计算，逾期未退的在住记录占用到实际退房为止。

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
  /** 实际入住日期（门店时区 `YYYY-MM-DD`）；提前入住时早于 checkinDate，库存与房态占用从这一天起算 */
  checkedInDate: string | null
  checkedInBy: string | null
  checkedOutAt: string | null
  checkedOutBy: string | null
}
```

- 新建预订为 `reserved`，`roomId` 为 `null`，在入住时绑定房间。状态只允许 `reserved → checked_in → checked_out` 或 `reserved → cancelled`。只有 `reserved` 可修改。办理动作由服务端记录员工 ID 与时间，列表省略电话，详情及写响应按权限返回联系人信息。
- 创建、修改和取消预订时在事务内调整对应日期的房型库存。入住时校验房型、日期、房间启用、清洁、维修及重叠占用；同一房间只要还有其他未退房的在住记录就不能再办理入住（与日期区间是否重叠无关），返回 409 `ROOM_UNAVAILABLE`。**提前入住**会从办理入住当天开始新增占用：服务端按「实际入住当天 → max(计划离店日, 今天+1)」重新校验该房型的逐晚库存，若新增房晚已被售出（例如当天已有另一位客人占用最后一间房），提前入住返回 409 `ROOM_UNAVAILABLE`，不能挤占当天已确认的订单。服务端记录实际入住日期（`checkedInDate`），后续库存与房态都以该日期为占用起点，不随查询日期移动。退房和房间设为待清洁在同一事务完成。并发请求不能重复占用同一库存或房间。
- 新建预订、取消、入住和退房须发送 `Idempotency-Key`。缺少该头返回 400 `VALIDATION_ERROR`。前端一次业务提交生成一个键，网络重试复用该键。服务端在同一员工、**同一门店**、方法及具体路径下保证同键同内容只提交一次，并返回已提交的原状态码和响应体。已有键用于不同内容时返回 `IDEMPOTENCY_CONFLICT`。修正表单后发起新操作使用新键。幂等记录与业务写入在同一事务内提交：任一步失败整体回滚，不会出现业务已落库而幂等键未记录、同键重试又下一单的情况。切换门店后同一键属于新的作用域，不会回放另一家门店的旧结果。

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
  /** 该条记录归属的门店；经理只能查本店，ops_admin 可用 hotelId 切换 */
  hotelId: string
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
- `GET /admin/audit-logs/export`：参数同上，另加 `format=csv`，返回 `text/csv; charset=utf-8`（含 BOM），权限 `audit:view`。

## 多酒店、报表与数据导入导出

首版升级为「单库多酒店」：一家酒店一个 `hotelId`，数据按酒店隔离；运维管理员（`ops_admin`）可跨店，其余角色只能访问所属酒店。

### 数据范围与酒店参数

- `room_types`、`rooms`、`reservations`、`staff` 均带 `hotelId`。普通员工的所有查询与写入自动限定为所属酒店，跨店资源一律返回 404（不泄露存在性）。
- 管理接口统一接受可选查询参数 `hotelId`：`ops_admin` 用它切换门店；其他角色传入会被忽略并按本店处理。
- 停用的门店（`enabled: false`）不能再接单：公开房型查询不返回它；指向停用门店的 `hotelId` 在管理查询与 `POST /admin/reservations` 等写接口上一律 404 `NOT_FOUND`（`ops_admin` 可以读取其历史数据用于对账，但不能新建预订/房型/房间）。
- `GET /public/hotels` 默认只返回启用门店；唯一例外是显式的 `?includeDisabled=true`（也接受 `1`），为登录页在「停用门店账号与启用门店同名」时提供选择入口，只暴露 `id`、`name`、`enabled`，不暴露任何业务数据。
- 停用门店前必须结清在途订单：该门店存在 `reserved` 或 `checked_in` 的预订时，`PATCH /admin/hotels/:id { enabled: false }` 返回 409 `INVALID_STATE`。已停用门店的历史订单仍可通过 `POST /admin/reservations/:id/cancel` 与 `POST /admin/reservations/:id/check-out` 结清（这两个动作不要求门店处于启用状态），但不能再办理入住。
- `hotel:manage` 的门店详情与编辑仍可用于重新启用停用门店。
- 公开查询接受可选 `hotelId`；省略时使用首家启用酒店，保持门户现有调用不变。
- 账号在门店内唯一，因此不同门店可能有同名账号。`POST /auth/login` 支持可选 `hotelId`，解析规则以「密码匹配的账号集合」为准：
  - 按用户名收集**全部门店（含停用门店）**的候选账号，逐个校验密码，得到「密码匹配且启用」的集合 `M`。
  - `|M| = 0` → 401 `INVALID_CREDENTIALS`，不泄露账号分布。
  - `|M| = 1` → 直接登录该账号，返回其真实 `hotelId`（`hotelId` 只作提示，不覆盖唯一结果）。
  - `|M| > 1` → `hotelId` 命中其中恰好一个时登录该账号；否则 400 `VALIDATION_ERROR`（`fieldErrors.hotelId`「该账号在多家门店存在，请选择门店」）。
  - `hotelId` 指向不存在的门店 → 400 `VALIDATION_ERROR`。登录本身不检查门店启用状态，是否可写由各管理接口判定。

```ts
interface Hotel {
  id: string
  name: string
  address: string
  timeZone: string
  /** 门店本币，ISO 4217 */
  currency: string
  enabled: boolean
}
```

| 方法与路径 | 权限 | 说明 |
| --- | --- | --- |
| `GET /admin/hotels` | `hotel:view`（全部员工） | 返回 `{ items: Hotel[] }`；普通员工只含所属酒店；`ops_admin` 含全部，用于切换 |
| `GET /public/hotels` | 公开 | `{ items: Array<{ id: string; name: string; enabled: boolean }> }`；默认只含启用门店，`?includeDisabled=true` 时包含停用门店（登录页用于在停用门店账号与启用门店同名时选择归属，仅暴露门店名与状态，不暴露业务数据） |
| `POST /admin/hotels` | `hotel:manage`（运维） | `HotelInput`，`id` 由服务端生成 |
| `PATCH /admin/hotels/:id` | `hotel:manage`（运维） | `Partial<HotelInput>`，停用最后一家门店返回 409 |

### 汇率与本币换算

入库金额始终使用门店本币的整数分，汇率只用于展示与报表折算，不改变已记录的金额。

```ts
interface ExchangeRate {
  /** 目标币种，ISO 4217 三字母大写 */
  currency: string
  /** 1 CNY 可兑换的该币种数量，最多 6 位小数 */
  ratePerCny: number
  updatedAt: string
}
```

| 方法与路径 | 权限 | 说明 |
| --- | --- | --- |
| `GET /admin/exchange-rates` | `report:view` | `{ baseCurrency: 'CNY', rates: ExchangeRate[] }` |
| `PUT /admin/exchange-rates/:currency` | `hotel:manage`（运维） | `{ ratePerCny: number }`，正数；返回 200 `ExchangeRate` |

- 前端换算统一走 `MoneyText` 组件，按所选币种显示并标注「按设置汇率估算」；本币不标注。
- 汇率缺失时不得静默按 1:1 换算，应提示「未设置汇率，暂按本币显示」。

### 营收报表与导出

```ts
interface RevenueReport {
  hotelId: string
  /** 门店本币 */
  currency: string
  from: string
  to: string
  /** 报表区间内的总房晚数 */
  nights: number
  /** 区间内有效的预订条数 */
  reservations: number
  totalCents: number
  byDate: Array<{ date: string; nights: number; amountCents: number }>
  byRoomType: Array<{ roomTypeId: string; roomTypeName: string; nights: number; amountCents: number }>
  /** 指定 displayCurrency 时返回；缺该币种汇率则整单 400，不返回半成品 */
  converted?: { currency: string; ratePerCny: number; totalCents: number }
}
```

| 方法与路径 | 权限 | 说明 |
| --- | --- | --- |
| `GET /admin/reports/revenue` | `report:view` | 必填 `from`、`to`（含边界，含首尾不超过 366 天）；可选 `displayCurrency` |
| `GET /admin/reports/revenue/export` | `report:view` | 同上参数 + `format=csv`，返回 `text/csv; charset=utf-8`（含 BOM） |

- 收入口径：`reserved`、`checked_in`、`checked_out` 的预订按房晚计入；`cancelled` 不计。每个房晚的金额取该房型当前的 `nightlyRateCents`，区间按入住日裁剪到 `[from, to]`（含尾：`to` 当天计入，跨出 `to` 的预订只计到 `to` 当天）。
- `byDate` 输出 `from` 到 `to` 的每一天（含 `to`）；`from === to` 合法，返回当天数据。
- **币种折算**：`currency` 是**门店本币**（`Hotel.currency`）。房型的 `currency` 可能与之不同，计算时先把每笔金额折到门店本币：`amountBase = amount × ratePerCny(本币) / ratePerCny(房型币种)`，其中 `ratePerCny('CNY') = 1` 且其他币种以 CNY 为基准；若门店本币不是 CNY，则先按 CNY 中转再折到本币。`byDate`、`byRoomType`、`totalCents` 一律是**门店本币分**，并且 `currency` 字段必须与金额一致。`displayCurrency` 再按 `amountTarget = amountBase × ratePerCny(target) / ratePerCny(本币)` 换算，`converted.currency` 与 `converted.totalCents` 必须同币种。
- 若某房型币种、门店本币或 `displayCurrency` 币种缺少汇率，不得按 1:1 计入：整个报表返回 400 `VALIDATION_ERROR`，`message` 指出缺失的币种；不允许静默算错，也不返回「币种与金额不一致」的 `converted`。
- 导出 CSV 的金额列同样按门店本币：本币为 `CNY` 时表头为「金额（本币元）」，其它本币写成「金额（USD 元）」这类明确文案。
- `totalCents = byDate` 之和 = `byRoomType` 之和；`nights` 为房晚数，不是间夜单价。
- 起始日晚于截止日返回 400；区间含首尾超过 366 天返回 400（含首尾 366 天合法，367 天不合法）。

### 房型数据导入导出

- `GET /admin/room-types/export?format=csv`（`roomType:view`）：列固定为 `id,name,bedType,capacity,currency,nightlyRateCents,enabled,description,amenities,imageUrls`；`amenities`、`imageUrls` 用 `|` 分隔；`id` 为空表示新建。
- `POST /admin/room-types/import`（`roomType:manage`）：`{ format: 'csv', content: string, dryRun?: boolean }`。按 `id` 或 `name` 匹配已有房型：匹配则更新，未匹配则新建。`dryRun` 只校验不写入。

```ts
interface ImportResult {
  created: number
  updated: number
  skipped: number
  errors: Array<{ line: number; message: string }>
}
```

- 单次最多 500 行；任一行字段非法只跳过该行并记入 `errors`，其余行照常处理；`dryRun` 返回的结果与正式导入一致但不落库。
- 导入使用 `roomType:manage` 权限，导入的成功与失败都不改变审计要求的「成功写操作」记录口径：正式导入成功记为一条写操作。
- 表头必须与导出列一致（顺序可不同，按列名映射）：缺列、未知列、重复列与空内容都返回 400 `VALIDATION_ERROR`，错误挂在 `fieldErrors.content`；超出 500 行同样返回 400。`errors[].line` 以表头为第 1 行编号，首个数据行为 2。全空白行忽略，不计入行数上限。
- 行级校验：`name`、`bedType` 非空；`capacity` 为 1~20 的整数；`currency` 三位大写字母；`nightlyRateCents` 非负整数分；`enabled` 只接受 `true`/`false`/`1`/`0`。导入提供的 `id` 在本店不存在时忽略该 `id`，按 `name` 匹配或新建（`id` 由服务端生成）。

### 注册、邀请与找回密码

- `POST /admin/staff/invites`（`staff:manage`）：`{ role: StaffRole, hotelId?: string }`，生成一次性邀请码，24 小时有效，返回 201 `Invite`。经理不能签发 `ops_admin` 邀请；`hotelId` 缺省为签发人本店，经理传入其它门店返回 404（按「本店内无此门店」处理，不泄露存在性）。
- `GET /admin/staff/invites`（`staff:manage`）：返回未使用且未过期的邀请数组（`Invite[]`，不分页），便于复制与撤销。经理只看到本店且不含 `ops_admin`。
- `POST /auth/register`（公开）：`{ inviteCode, username, password, displayName }` → 201 `Session`，账号角色与门店取自邀请码，邀请码随即失效。密码只要求非空。账号在邀请码所属门店内唯一，冲突返回 409 `DUPLICATE_RESOURCE`；邀请码无效、已用或过期返回 400 `VALIDATION_ERROR`（`fieldErrors.inviteCode`）。
- `POST /auth/password-reset/request`（公开）：`{ username }` → 202，响应体 `{ delivery: 'dev-token' | 'unavailable', devToken?: string }`，避免枚举账号。仅当 `PASSWORD_RESET_DEV_TOKEN=true` 且 `NODE_ENV !== 'production'` 时 `delivery='dev-token'` 并返回 `devToken`（账号不存在时也返回一个随机无效令牌，保持响应一致）；其余环境 `delivery='unavailable'`，表示需由门店经理或运维管理员协助重置，**不得**向前端承诺「已发送」。同一 `IP|username` 5 次 / 5 分钟，超出返回 429 与 `Retry-After`。
- `POST /auth/password-reset/confirm`（公开）：`{ username, token, password }` → 204，令牌一次性、15 分钟有效；改密后该员工所有会话失效。任何失败统一 400 `VALIDATION_ERROR`，不区分原因。
- 这三个公开写接口都校验请求来源（`assertSameOrigin`），`/auth/register` 与找回密码此时没有会话，因此不要求 CSRF 令牌。

```ts
interface Invite {
  code: string
  role: StaffRole
  hotelId: string
  expiresAt: string
  createdAt: string
}
```

### 新增权限码

| 权限码 | 保洁 | 客房服务员 | 前台 | 经理 | 运维 |
| --- | --- | --- | --- | --- | --- |
| `hotel:view` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `hotel:manage` | ✗ | ✗ | ✗ | ✗ | ✓ |
| `report:view` | ✗ | ✗ | ✗ | ✓ | ✓ |

导出（报表与审计 CSV）复用对应 `view` 权限，不单独设码；导入复用 `roomType:manage`。

## 联调验收

- 门户列表和详情校验实际请求键名、公开字段形状及可售布尔值。验证不带日期、日期缺一项、离店日非法、`pageSize=100` 和 `pageSize=101`，以及售罄和无匹配。
- 登录验证正常登录、错误凭据、会话过期、退出、CSRF 失败和 429。后台写请求验证权限、字段校验和 409 业务码，并验证预订到清洁恢复完整流程。
- 模拟、测试与真实实现使用相同字段、状态码和错误码。变更接口时同步更新本契约及受到影响的调用和模拟数据。破坏兼容性的已发布接口变更发布新版本。
