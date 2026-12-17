/**
 * 审计日志的写入与中间件（管理后台的「谁在什么时候改了什么」留痕）。
 *
 * 模块职责：
 * - recordAudit：把一条已成功的写操作落进 audit_logs 表；
 * - scrubSensitive：请求体脱敏，避免密码类字段被写进日志与 CSV；
 * - parseResourcePath / auditPath / auditAction：把 HTTP 请求转换成可读的审计字段；
 * - auditMiddleware：以中间件形式挂到 admin 路由，响应结束后按状态码决定是否入库。
 *
 * 设计约束：审计是旁路能力，任何写入失败都只能打日志，绝不能影响已经成功的业务响应。
 */
// randomUUID：审计记录主键由服务端生成，避免使用自增 id 暴露记录总量。
import { randomUUID } from 'node:crypto'
// Request / Response / RequestHandler 均为类型导入，仅用于函数签名标注。
import type { Request, RequestHandler, Response } from 'express'

// getDb：获取 sqlite 连接（懒初始化，进程内复用同一连接）。
import { getDb } from '../../db/index.ts'
// nowIso：统一的时间戳格式（ISO 8601），保证 created_at 可按字符串比较排序。
import { nowIso } from '../../lib/date.ts'
// getAuth：从 res.locals 取出当前登录员工的认证信息（操作人与所属门店）。
import { getAuth } from '../../http/auth.ts'
// resolveHotelId：按请求解析门店作用域（ops_admin 可用 hotelId 切换门店）。
import { resolveHotelId } from '../../http/scope.ts'

/**
 * 审计日志。
 *
 * 范围：管理后台的成功写操作（方法不是 GET/HEAD，响应状态 < 400）。
 * 不含登录凭据：登录、退出与认证接口不经过管理后台路由，且 detail 会递归剔除
 * 键名包含 password 的字段。幂等回放的请求不重复记录。
 * 每条记录带 hotel_id：经理只能查本店，运维可按门店隔离查看。
 */

/**
 * 一条审计记录的内存形态。
 * 字段与 audit_logs 表列一一对应（见 005 迁移），写入时不带 created_at —— 由写入方补当前时间，
 * 避免调用方传入伪造的时间戳。
 */
export interface AuditEntry {
  // 操作所属门店：多酒店隔离的关键字段，决定经理能否看到这条日志。
  hotelId: string
  // 操作人员工 id（staff.id），用于按人筛选审计记录。
  actorId: string
  // 操作人登录名，冗余存储以便员工改名或删除后日志仍可读。
  actorUsername: string
  // 操作人角色（manager / ops_admin / front_desk 等），用于区分越权行为的来源。
  actorRole: string
  // 可读动作名，形如 `POST /admin/reservations`，便于人眼快速判断做了什么。
  action: string
  // 资源类型，来自路径第一段（reservations / rooms / staff 等），用于按业务维度筛选。
  resourceType: string
  // 资源 id；批量或集合型写操作（如 CSV 导入）没有单条 id 时为 null。
  resourceId: string | null
  // HTTP 方法，便于按动作性质（新增 / 修改 / 状态流转）统计。
  method: string
  // 去掉 API 前缀与查询串后的业务路径，部署前缀变化后历史记录仍可比对。
  path: string
  // 响应状态码：成功写操作正常为 2xx。
  statusCode: number
  // 请求体（已脱敏）的 JSON 文本；无请求体或空对象时为 null，避免日志里堆积 `{}`。
  detail: string | null
}

/** 写入一条审计记录。调用方负责只记录已成功的写操作。 */
// 同步写入：审计发生在响应 finish 事件里，此时已无法向客户端报错，只能尽力而为。
export function recordAudit(entry: AuditEntry): void {
  // 取值链：getDb() 拿连接 → prepare() 预编译语句 → run() 执行插入，参数全部走占位符防注入。
  getDb()
    // 语句分行书写：便于与 audit_logs 的列顺序逐行对照
    .prepare(
      // 显式列出列名（而非 INSERT INTO audit_logs VALUES）：列顺序与迁移脚本保持一致，
      // 将来给表加列也不会因位置错乱而写错字段。
      `INSERT INTO audit_logs (
         id, hotel_id, actor_id, actor_username, actor_role, action, resource_type, resource_id,
         method, path, status_code, detail, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    // 逐参数绑定，顺序与上面的列名严格一致
    .run(
      // 主键：随机 UUID，避免暴露审计记录的增长速度。
      randomUUID(),
      // 门店归属：多酒店隔离的基础，经理查询时强制按其门店过滤。
      entry.hotelId,
      // 操作人 id / 登录名 / 角色：三者一起落到日志，历史可追溯。
      entry.actorId,
      // 操作人登录名与角色（冗余存储，员工改名后历史仍可读）
      entry.actorUsername,
      // 角色：用于区分越权行为的来源
      entry.actorRole,
      // 动作名与资源坐标：形成 `POST /admin/reservations/<id>` 这类可读审计条目。
      entry.action,
      // 资源类型与资源 id（集合型写操作的 id 为 null）
      entry.resourceType,
      // 资源 id
      entry.resourceId,
      // 请求元信息（方法 / 路径 / 状态码）。
      entry.method,
      // 业务路径（已去掉 /api/v1 前缀与查询串）
      entry.path,
      // 成功状态码
      entry.statusCode,
      // 请求体摘要（已脱敏）或 null。
      entry.detail,
      // 服务端时间：以入库时刻为准，不信任调用方传入的时间。
      nowIso(),
    )
}

/** 请求体去敏：递归剔除键名包含 password（不区分大小写）的字段。 */
// 递归处理数组与嵌套对象，返回结构相同但敏感键被删除的新值（不修改入参）。
export function scrubSensitive(value: unknown): unknown {
  // 数组：逐元素递归脱敏，保持下标与长度不变，日志里仍能看出「传了几项」。
  if (Array.isArray(value)) {
    // 数组分支：逐元素递归脱敏，长度与下标保持不变
    return value.map(scrubSensitive)
  }
  // null 与基本类型（字符串 / 数字 / 布尔）：没有键名可判断，原样返回。
  if (value === null || typeof value !== 'object') {
    // null 与基本类型：没有键名可判断，原样返回
    return value
  }
  // 普通对象：逐键拷贝，命中敏感键名时跳过该键，实现「删除字段」。
  const scrubbed: Record<string, unknown> = {}
  // 遍历对象的每个键值对
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    // 键名归一化为小写后用 includes 匹配：password / newPassword / passwordConfirm 都会被剔除。
    if (key.toLowerCase().includes('password')) {
      // continue 而非赋值 null：连「这里有个密码字段」这一信息都不留在日志里。
      continue
    }
    // 递归处理子值：嵌套在对象 / 数组里的密码字段同样被剔除。
    scrubbed[key] = scrubSensitive(entry)
  }
  // 返回脱敏后的新对象。
  return scrubbed
}

/**
 * 从路径解析出的资源坐标。
 * resourceType 为 `unknown` 表示路径不含 `/admin/<type>` 结构，属于兜底值。
 */
interface ResourcePath {
  // 资源类型：路径中 admin 之后的第一段，例如 reservations。
  resourceType: string
  // 资源 id：路径中 admin 之后的第二段；集合型接口（无 id）为 null。
  resourceId: string | null
}

/**
 * 从 `/admin/<type>/<id>/<action>` 提取资源类型与 ID。
 * 只有一段资源名（如 POST /admin/reservations）时 resourceId 为 null。
 */
// 纯字符串解析，不依赖 Express 的 params（审计中间件注册在业务路由之前，拿不到 params）。
export function parseResourcePath(path: string): ResourcePath {
  // 先去掉查询串，再按 `/` 切段并丢弃空段（兼容首尾斜杠与连续斜杠）。
  const segments = path
    // 去掉查询串，只保留路径部分
    .split('?')[0]!
    // 按斜杠切分成路径段
    .split('/')
    // 丢弃空段，兼容首尾斜杠与连续斜杠
    .filter((segment) => segment.length > 0)
  // 定位路由前缀段：以 `admin` 为锚点，避免把 /api/v1 之类的前缀算进资源坐标。
  const adminIndex = segments.indexOf('admin')
  // 找不到 admin 或 admin 之后没有资源名：无法解析，返回兜底值而不是抛错（审计不能阻断业务）。
  if (adminIndex < 0 || adminIndex + 1 >= segments.length) {
    // 解析失败：返回兜底坐标，审计写入不因此中断
    return { resourceType: 'unknown', resourceId: null }
  }
  // 资源类型 = admin 的下一段。
  const resourceType = segments[adminIndex + 1]!
  // 资源 id = 再下一段；不存在（集合型接口）时为 null。
  const resourceId = adminIndex + 2 < segments.length ? segments[adminIndex + 2]! : null
  // 返回解析结果。
  return { resourceType, resourceId }
}

/**
 * 在本应用内挂载的 API 前缀。
 * 审计记录只存业务路径（`/admin/reservations`），刻意去掉 `/api/v1`，
 * 以免部署前缀变化后历史记录不可比对。
 */
// 常量：与 app 层挂载前缀保持一致，仅用于裁剪审计路径。
const API_PREFIX = '/api/v1'

/** 去掉 API 前缀与查询串，得到可读的业务路径。 */
// 查询串不参与审计（其中的筛选条件对「改了什么」无意义，且可能很长）。
export function auditPath(originalUrl: string): string {
  // 截断查询串；极端情况下得到空串时回退为 '/'，保证 path 字段不为空。
  const path = originalUrl.split('?')[0] || '/'
  // 命中应用前缀则裁掉它；未命中（例如直连内部路径）则原样返回，避免误切。
  return path.startsWith(`${API_PREFIX}/`) ? path.slice(API_PREFIX.length) : path
}

/** 可读动作名，与契约中的示例一致：`POST /admin/reservations`。 */
// 方法统一大写，保证同一动作在不同客户端下写法一致，便于按 action 聚合查询。
export function auditAction(method: string, path: string): string {
  // 统一大写方法名并拼成可读动作名
  return `${method.toUpperCase()} ${path}`
}

/**
 * 生成 detail 列内容：请求体的脱敏 JSON 文本。
 * 无请求体或空对象时返回 null —— 减少无信息量的 `{}` 记录，也让日志更易读。
 */
function detailOf(body: unknown): string | null {
  // undefined / null：没有请求体（如退房这类无 body 的动作），直接记 null。
  if (body === undefined || body === null) {
    // 无请求体（如退房动作）：详情记 null
    return null
  }
  // 空对象：形如 PATCH 传 {} 的空操作，记录 `{}` 没有价值，按 null 处理。
  if (typeof body === 'object' && Object.keys(body as Record<string, unknown>).length === 0) {
    // 空对象请求体没有信息量，同样记 null
    return null
  }
  // 其余情况：序列化脱敏后的请求体；JSON.stringify 减少存储体积且便于前端展开查看。
  return JSON.stringify(scrubSensitive(body))
}

/**
 * 审计记录的门店归属。
 * 写操作可能是 ops_admin 跨店发起的，所以优先按请求解析出的门店记录；
 * 解析失败（如门店已被删除）时退回操作者所属门店，保证日志仍可写入。
 */
// 兜底策略：宁可把日志记到操作人本店，也不能因为解析异常而丢掉这条审计。
function auditHotelId(req: Request, res: Response, fallback: string): string {
  // 正常路径：按请求解析出真实操作门店
  try {
    // 正常路径：按请求中的 hotelId（或登录信息）解析出真实操作门店。
    return resolveHotelId(res, req)
  // 解析失败：退回操作人所属门店，保证日志仍能写入
  } catch {
    // 解析失败：吞掉异常并退回操作人所属门店，审计写入不应失败。
    return fallback
  }
}

/**
 * 管理写操作审计中间件，须注册在认证之后。
 * 在响应结束时按状态码决定是否入库，避免影响主流程。
 */
// 以 RequestHandler 形式导出，供 index.ts 统一挂载到 admin 路由。
export const auditMiddleware: RequestHandler = (req, res, next) => {
  // 只读请求不产生审计记录：GET / HEAD 不改变服务端状态（查询行为另有访问日志）。
  if (req.method === 'GET' || req.method === 'HEAD') {
    // 直接放行，不注册 finish 监听，省掉无谓开销。
    next()
    // 提前返回，避免继续挂监听。
    return
  }

  // 监听响应完成事件：此时 statusCode 与 req.body 都已是最终值，可以决定是否记录。
  res.on('finish', () => {
    // 整体包 try/catch：审计属于旁路能力，任何异常都只能记控制台，不能影响已发出的响应。
    try {
      // 4xx / 5xx 属于失败或非法请求，不构成「成功操作」，不入库。
      if (res.statusCode >= 400) {
        // 只读请求：直接放行，不注册 finish 监听
        return
      }
      // 幂等回放不重复记录：回放已由原请求写入
      // 标记由预订等幂等写接口在回放分支里设置，避免同一次业务动作产生多条日志。
      if (res.locals.auditSkip === true) {
        // 提前返回，避免重复挂监听
        return
      }
      // 取认证信息：中间件注册在 requireStaff 之后，这里必然能拿到当前员工。
      const auth = getAuth(res)
      // 业务路径：去掉 /api/v1 前缀与查询串，得到 /admin/xxx 形式。
      const path = auditPath(req.originalUrl || req.path)
      // 从路径解析资源坐标；解析不出 id 时 resourceId 为 null（集合型写操作）。
      const { resourceType, resourceId } = parseResourcePath(path)
      // 组装并写入审计记录：门店、操作人、动作、资源、请求元信息与脱敏后的请求体。
      recordAudit({
        // 门店优先按请求解析，失败时退回操作人所属门店。
        hotelId: auditHotelId(req, res, auth.staff.hotelId),
        // 操作人三元组：id 用于精确筛选，用户名 / 角色用于日志可读性。
        actorId: auth.staff.id,
        // 操作人登录名与角色
        actorUsername: auth.staff.username,
        // 角色：用于区分越权行为的来源
        actorRole: auth.staff.role,
        // 可读动作名：`POST /admin/reservations/<id>/check-out` 这类形式。
        action: auditAction(req.method, path),
        // 资源坐标：用于按业务对象检索（例如某个房型被改过几次）。
        resourceType,
        // 资源 id（集合型写操作为 null）
        resourceId,
        // 方法统一大写；路径已裁剪前缀。
        method: req.method.toUpperCase(),
        // 业务路径（已裁剪 API 前缀）
        path,
        // 成功状态码（正常为 200 / 201）。
        statusCode: res.statusCode,
        // 请求体摘要（密码类字段已被 recursive 剔除）。
        detail: detailOf(req.body),
      })
    // 审计异常只留痕，绝不向上抛出影响已完成的响应
    } catch (error) {
      // 审计失败不影响已完成的业务响应，但需留痕
      // 只打错误日志，不重新抛出：此时响应已发送，抛错只会变成未捕获异常。
      console.error('写入审计日志失败：', error)
    }
  })

  // 放行到业务 handler；审计在响应结束后异步补记，不阻塞主流程。
  next()
}
