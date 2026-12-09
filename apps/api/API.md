# 酒店管理系统 API 规范

本文定义首版接口契约，由管理后台组维护。门户组和登录组可按本契约构造模拟响应。接口统一以 `/api/v1` 为前缀，下文路由均省略该前缀。

## 通用约定

- 使用 HTTPS 和 UTF-8 JSON。带 JSON 请求体的请求使用 `Content-Type: application/json`。响应字段采用 `camelCase`，资源路径使用复数和 `kebab-case`。
- 资源 ID 为服务端生成的不透明字符串。金额用整数分表示，使用 `currency` 指明 ISO 4217 币种。入住及离店日期为酒店当地日期 `YYYY-MM-DD`，房晚区间包含入住日、排除离店日。操作时间为带时区的 ISO 8601 时间戳。
- 单个资源直接返回 JSON 对象。列表使用 `page`、`pageSize`，默认 1、20，单页上限 100，返回 `{ "items": [], "total": 0, "page": 1, "pageSize": 20 }`。`total` 为过滤后的匹配数量。无匹配时返回空列表。
- `GET` 和更新成功返回 200，创建资源返回 201，退出登录等无响应体操作返回 204。`PATCH` 只更新请求中提供的可写字段。明确支持清空的字段可传 `null`。
- 服务端对请求参数、可写字段和对象权限进行校验。后台列表仅返回当前操作所需的住客信息，公开接口仅返回已启用房型和汇总可售结果。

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

`code` 是稳定的机器可读标识，`message` 可直接展示。字段级失败可附 `fieldErrors`，值为文本。响应避免暴露堆栈及内部数据库信息。

| HTTP | 示例错误码 | 前端处理 |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | 保留输入，在对应字段提示 |
| 401 | `INVALID_CREDENTIALS` / `UNAUTHENTICATED` | 登录表单显示凭据错误，后台会话失效时引导登录 |
| 403 | `FORBIDDEN` / `CSRF_INVALID` | 提示无权限，或重新获取会话及 CSRF 令牌 |
| 404 | `NOT_FOUND` | 提示记录不存在并返回列表 |
| 409 | `INVENTORY_CONFLICT` / `ROOM_UNAVAILABLE` / `INVALID_STATE` / `DUPLICATE_RESOURCE` | 保留输入，刷新相关房态和记录 |
| 429 | `RATE_LIMITED` | 按 `Retry-After` 提示等待 |
| 500 | `INTERNAL_ERROR` | 显示通用失败提示 |

## 门户公开查询

| 方法与路径 | 请求参数 | 成功响应 |
| --- | --- | --- |
| `GET /public/room-types` | 分页，可选 `checkinDate`、`checkoutDate`、`guestCount` | 房型分页列表 |
| `GET /public/room-types/:roomTypeId` | 可选同上日期和人数 | 房型详情 |

日期须成对提供，离店日晚于入住日，人数为正整数。设置人数时仅返回可容纳该人数的房型。房型公开字段为 `id`、`name`、`description`、`bedType`、`capacity`、`amenities`、`imageUrls`、`nightlyRateCents`、`currency`。提供日期时额外返回 `available`，容量符合但已售罄的房型返回 `false`，便于页面显示「无房」。`nightlyRateCents` 是每晚参考价，可售查询结果以实际创建预订时的服务端校验为准。

## 员工认证

| 方法与路径 | 请求 | 成功响应 |
| --- | --- | --- |
| `POST /auth/login` | `{ username, password }` | 200，设置会话 Cookie 并返回 `{ user, csrfToken }` |
| `GET /auth/session` | 会话 Cookie | 200，返回 `{ user, csrfToken }` |
| `POST /auth/logout` | 会话 Cookie 和 CSRF 请求头 | 204，注销会话并清除 Cookie |

`user` 包含 `id`、`username`、`displayName`、`role`，首版角色为 `front_desk` 和 `manager`。浏览器使用服务端设置的 `HttpOnly` 会话 Cookie，生产启用 `Secure` 和适当的 `SameSite`。已认证的写请求发送 `X-CSRF-Token`，登录入口校验请求来源并限速。认证响应使用 `Cache-Control: no-store`。密码、会话标识与 CSRF 令牌不写入日志。

## 管理后台

所有接口要求有效员工会话。下表中「双方」指前台和经理；权限由服务端在每次请求中校验。

| 方法与路径 | 权限 | 用途 |
| --- | --- | --- |
| `GET /admin/room-status` | 双方 | 按 `date` 查询房态，可筛选 `roomTypeId`、`floor`、`status`，支持分页 |
| `GET /admin/room-types`、`GET /admin/rooms` | 双方 | 分页查询房型和房间 |
| `POST /admin/room-types`、`PATCH /admin/room-types/:id` | 经理 | 创建、编辑或停用房型 |
| `POST /admin/rooms`、`PATCH /admin/rooms/:id` | 经理 | 创建、编辑或停用房间，设置维修状态 |
| `POST /admin/rooms/:id/mark-clean` | 双方 | 确认房间已清洁，返回更新后的房间 |
| `GET /admin/reservations` | 双方 | 分页查询，可按 `status`、入住日范围过滤 |
| `POST /admin/reservations` | 双方 | 创建预订，返回 201 和预订记录 |
| `GET /admin/reservations/:id`、`PATCH /admin/reservations/:id` | 双方 | 查询预订详情，或修改仍处于已预订状态的记录 |
| `POST /admin/reservations/:id/cancel` | 双方 | 取消预订，返回更新后的预订 |
| `POST /admin/reservations/:id/check-in` | 双方 | 提交 `{ roomId }`，返回入住后的预订 |
| `POST /admin/reservations/:id/check-out` | 双方 | 办理退房，返回退房后的预订 |
| `GET /admin/staff`、`POST /admin/staff`、`PATCH /admin/staff/:id` | 经理 | 查询、创建、编辑或停用员工账号 |

### 核心字段

| 资源 | 主要字段与写入规则 |
| --- | --- |
| 房型 | 公开房型字段加 `enabled`。创建时提交名称、床型、容量、每晚参考价、币种及启用状态，说明、设施和图片可选 |
| 房间 | `id`、`roomNumber`、`roomTypeId`、`floor`、`enabled`、`maintenance`、`cleaningStatus`。房号唯一，清洁状态由业务操作更新 |
| 房态 | `roomId`、`roomNumber`、`roomTypeId`、`floor`、`status`，状态包括 `available`、`reserved`、`occupied`、`needs_cleaning`、`maintenance` |
| 预订 | 创建时提交 `roomTypeId`、`checkinDate`、`checkoutDate`、`guestCount`、`contactName`、`contactPhone`。服务端返回 `id`、`status`、可为空的 `roomId`、`createdAt`、`updatedAt`；详情返回联系人，列表省略电话 |
| 员工 | `id`、`username`、`displayName`、`role`、`enabled`。创建时需提供 `password`，密码及其哈希均不出现在响应中 |

### 状态与并发

- 预订状态允许 `reserved → checked_in → checked_out` 或 `reserved → cancelled`。修改日期、入住、退房及取消均由服务端验证当前状态。
- 创建预订在事务中检查并占用房型库存。入住时验证目标房间属于相同房型、已启用、已清洁、未维修且没有重叠占用。退房与标记待清洁一起提交。清洁状态取值为 `clean` 或 `needs_cleaning`，独立于维修状态。
- 创建预订、取消、入住和退房接受 `Idempotency-Key`。前端为每次业务提交生成唯一键，重试沿用同一键。服务端按员工和操作作用域保存键和请求结果，同键同请求返回原结果，同键不同内容返回 409 `IDEMPOTENCY_CONFLICT`。写请求超时后，前端复用原键重试或先刷新记录确认结果。
- 停用使用 `enabled: false`，历史预订保持可查。存在未完成预订或入住记录时，后台停用操作应返回 409，由前台先完成受影响业务。

## 联调约定

门户至少联调有房、售罄、无匹配和查询失败。登录至少联调凭据错误、会话恢复、过期和退出。管理后台至少联调完整的预订到退房流程、并发冲突、重复提交和角色权限。新增或调整响应字段时，管理后台组同步更新本文和模拟数据。破坏性改动通过新 API 版本发布。
