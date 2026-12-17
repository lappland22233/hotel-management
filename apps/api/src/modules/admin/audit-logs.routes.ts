/**
 * 审计日志查询与导出（管理后台「操作记录」页面）。
 *
 * 数据来源：audit.ts 的 auditMiddleware 写入的 audit_logs 表。
 * 权限：`audit:view`（经理与运维管理员）。门店范围严格隔离：
 * - 经理只能看本店记录（hotelId 被强制改写成本店）；
 * - 运维管理员可用 hotelId 参数切换门店做交叉审计。
 *
 * 两个端点（列表 / 导出）共用同一套筛选与排序口径，保证「看到的」与「导出的」一致。
 */
// Router：构造本模块的子路由，最终由 index.ts 挂到 admin 路由上。
import { Router } from 'express'
// z：zod，用于严格校验查询参数（拒绝未知参数，避免前端静默传错字段）。
import { z } from 'zod'

// requirePermission：按权限码做 RBAC 校验（审计日志要求 audit:view）。
import { requirePermission } from '../../http/auth.ts'
// errors：统一的业务错误构造器（validation / notFound / invalidState 等）。
import { errors } from '../../http/errors.ts'
// resolveHotelId：解析本次请求生效的门店（ops_admin 可切店，其他角色按本店）。
import { resolveHotelId } from '../../http/scope.ts'
// parseWith：把 zod schema 与请求数据结合，失败时抛 400 并带字段级错误。
import { parseWith } from '../../http/validation.ts'
// getDb：获取 sqlite 连接，用于审计日志的查询。
import { getDb } from '../../db/index.ts'
// toCsvText：把二维数组序列化成带 BOM 的 CSV 文本，供 Excel 正确识别中文。
import { toCsvText } from '../../lib/csv.ts'
// toAuditLog：数据库行 → 对外 DTO；parseAuditDetail：detail JSON 文本 → 对象。
import { toAuditLog, parseAuditDetail } from '../shared/mappers.ts'
// AuditLogRow：audit_logs 表行的类型，仅用于类型标注。
import type { AuditLogRow } from '../shared/mappers.ts'
// ROLE_LABELS：角色码 → 中文名，导出 CSV 时输出人可读的角色。
import { ROLE_LABELS } from '../shared/roles.ts'
import {
  // hotelScopeShape：hotelId 查询参数的定义（仅 ops_admin 生效）。
  hotelScopeShape,
  // localDateSchema：YYYY-MM-DD 格式的日期参数校验。
  localDateSchema,
  // paginationSchema：page / pageSize 参数定义。
  paginationSchema,
  // toPagination：把校验后的分页参数转成 page / pageSize / offset 三个数值。
  toPagination,
} from '../shared/schemas.ts'
// scrubSensitive：导出前再脱敏一次，保证历史数据里的凭据类字段不会写进 CSV。
import { scrubSensitive } from './audit.ts'

/**
 * 列表查询参数。
 * strictObject 表示出现未声明的键直接 400，避免调用方以为加了筛选条件却没生效；
 * 所有筛选条件都是可选的，缺省即「本店全部记录」。
 */
const querySchema = z.strictObject({
  // 起始日（含）：与 created_at 的日期部分比较。
  dateFrom: localDateSchema.optional(),
  // 截止日（含）：与 created_at 的日期部分比较。
  dateTo: localDateSchema.optional(),
  // 操作人 id 精确筛选：用于追查某个员工在某段时间内的全部写操作。
  actorId: z.string().trim().min(1, '内容不能为空').max(200, '内容过长').optional(),
  // 资源类型筛选（reservations / rooms / staff 等），对应路径的第一段。
  resourceType: z.string().trim().min(1, '内容不能为空').max(100, '内容过长').optional(),
  // 门店范围参数（hotelId）：仅运维管理员生效，其余角色被忽略并强制本店。
  ...hotelScopeShape,
  // 分页参数（page / pageSize）。展开 shape 而非整个对象，才能与上面的字段合并成同一层。
  ...paginationSchema.shape,
})

/**
 * 导出参数与列表一致，但分页不参与导出：`page`、`pageSize` 接受后忽略，
 * 便于前端直接复用列表的查询串。`format` 只支持 `csv`。
 */
// 允许但忽略分页参数，是一种兼容性取舍：前端不必为导出单独拼参数，也不至于因多传字段被 400。
const exportQuerySchema = z.strictObject({
  // 起始日（含），语义与列表一致。
  dateFrom: localDateSchema.optional(),
  // 截止日（含），语义与列表一致。
  dateTo: localDateSchema.optional(),
  // 操作人筛选，语义与列表一致。
  actorId: z.string().trim().min(1, '内容不能为空').max(200, '内容过长').optional(),
  // 资源类型筛选，语义与列表一致。
  resourceType: z.string().trim().min(1, '内容不能为空').max(100, '内容过长').optional(),
  // 门店范围参数，仅运维管理员生效。
  ...hotelScopeShape,
  // 分页参数：导出不分页，仅为了接受列表页原样传来的查询串。
  ...paginationSchema.shape,
  // 导出格式：只支持 csv；传其它值（如 xlsx）按未支持参数直接 400。
  format: z.literal('csv').optional(),
})

// 由 schema 推导出的查询类型，供 buildWhere 使用（保证筛选字段与校验规则同源）。
type AuditQuery = z.infer<typeof querySchema>

/** 起始日晚于截止日返回 400；两个端点共用。 */
// 日期用字符串比较即可：localDateSchema 已保证形如 YYYY-MM-DD，字典序等价于时间序。
function assertDateOrder(query: { dateFrom?: string; dateTo?: string }): void {
  // 解构出两个可选的边界值。
  const { dateFrom, dateTo } = query
  // 只有两端都给出时才比较；缺一端表示单边开区间，不需要顺序校验。
  if (dateFrom !== undefined && dateTo !== undefined && dateFrom > dateTo) {
    // 抛出 400，并挂上 dateFrom 字段级错误，供前端把提示定位到具体表单项。
    throw errors.validation('起始日不能晚于截止日', { dateFrom: '起始日不能晚于截止日' })
  }
}

/** 门店固定条件 + 其余筛选叠加；dateFrom / dateTo 比较 created_at 的日期部分，均含边界。 */
// 动态拼 SQL 条件：所有值都走 ? 占位符，只有列名与运算符是常量，因此不存在注入风险。
function buildWhere(query: AuditQuery, hotelId: string): {
  // 拼好的 WHERE 子句（不含 WHERE 关键字之外的其它语句）。
  where: string
  // 与占位符一一对应的参数数组，顺序必须与条件追加顺序一致。
  params: Array<string | number>
} {
  // 门店条件永远是第一个：多酒店隔离不可省略，也保证经理无法越店查询。
  const conditions: string[] = ['hotel_id = ?']
  // 参数从 hotelId 开始，后续按追加顺序 push。
  const params: Array<string | number> = [hotelId]

  // 起始日：用 substr 截取 created_at 的前 10 位（YYYY-MM-DD）再比较，实现「按自然日筛选」。
  if (query.dateFrom !== undefined) {
    // 日期下界条件（比较 created_at 的日期部分）
    conditions.push('substr(created_at, 1, 10) >= ?')
    // 绑定起始日参数
    params.push(query.dateFrom)
  }
  // 截止日：同样按日期部分比较，且用 <= 使边界当天整天都包含在内。
  if (query.dateTo !== undefined) {
    // 日期上界条件（<= 让截止日整天都包含在内）
    conditions.push('substr(created_at, 1, 10) <= ?')
    // 绑定截止日参数
    params.push(query.dateTo)
  }
  // 操作人筛选：按员工 id 精确匹配，用于追查某位员工的操作轨迹。
  if (query.actorId !== undefined) {
    // 操作人条件：按员工 id 精确筛选
    conditions.push('actor_id = ?')
    // 绑定操作人 id
    params.push(query.actorId)
  }
  // 资源类型筛选：按业务对象维度（预订 / 房间 / 员工……）检索历史操作。
  if (query.resourceType !== undefined) {
    // 资源类型条件：按业务对象维度检索
    conditions.push('resource_type = ?')
    // 绑定资源类型
    params.push(query.resourceType)
  }
  // 用 AND 连接全部条件，拼成完整 WHERE 子句返回。
  return { where: `WHERE ${conditions.join(' AND ')}`, params }
}

/**
 * 详情列：压成单行 JSON。写入时已剔除密码类字段，导出前再脱敏一次，
 * 保证历史数据与将来新增字段都不会把凭据写进 CSV。
 */
// CSV 每个单元格不能含真实换行，JSON.stringify 天然输出单行，因此用它而非 pretty print。
function compactDetail(value: string | null): string {
  // 先把库里的 detail 文本解析成对象（历史脏数据解析失败时返回 null）。
  const detail = parseAuditDetail(value)
  // 没有详情（批量动作无请求体）时输出空单元格，而不是 "null"。
  if (detail === null) {
    // 没有详情：输出空单元格，保持列数与表头一致
    return ''
  }
  // 二次脱敏后序列化：兼容升级前写入的、尚未脱敏的历史记录。
  return JSON.stringify(scrubSensitive(detail))
}

/**
 * 组装审计日志 CSV：首行表头，其后每行一条记录。
 * 时间、操作人、角色、动作、资源、状态码与详情，覆盖追责所需的全部要素。
 */
function auditLogsCsv(rows: AuditLogRow[]): string {
  // 交给 toCsvText 统一处理转义与 BOM，避免各路由各写一套 CSV 逻辑。
  return toCsvText([
    // 表头：中文列名，直接给人看（后端固定一份，不做多语言）。
    ['时间', '操作人', '角色', '动作', '资源类型', '资源ID', '状态码', '详情'],
    // 数据行：逐条映射，字段顺序与表头严格一致。
    ...rows.map((row) => [
      // 操作发生时间（ISO 8601，含时区信息）。
      row.created_at,
      // 操作人登录名（冗余存储，员工改名后历史仍可读）。
      row.actor_username,
      // 角色：优先输出中文名，未知角色码回退原始值，避免出现空白单元格。
      ROLE_LABELS[row.actor_role] ?? row.actor_role,
      // 可读动作名，形如 `POST /admin/reservations`。
      row.action,
      // 资源类型与资源 id（集合型操作无 id 时输出空串）。
      row.resource_type,
      // 资源 id：集合型操作没有单条 id 时输出空串而不是 null
      row.resource_id ?? '',
      // HTTP 状态码：成功写操作为 2xx。
      row.status_code,
      // 详情：单行 JSON，已二次脱敏。
      compactDetail(row.detail),
    ]),
  ])
}

/**
 * 审计日志查询：经理与运维管理员（交叉审计）。
 * 范围按门店隔离：经理只看本店，运维管理员可用 hotelId 切换。
 * dateFrom / dateTo 比较 created_at 的日期部分，均含边界。
 */
// 子路由实例：注意本模块的路径都是绝对路径（/audit-logs），不依赖挂载前缀。
export const adminAuditLogsRouter: Router = Router()

// GET /audit-logs：分页列表。权限码 audit:view —— 经理及以上可查。
adminAuditLogsRouter.get('/audit-logs', requirePermission('audit:view'), (req, res) => {
  // 校验查询参数；失败时返回 400 并带「查询条件有误，请检查后重试」的总提示。
  const query = parseWith(querySchema, req.query, '查询条件有误，请检查后重试')
  // 先做日期顺序校验，避免把合法的空结果当成「没有操作」而误导审计结论。
  assertDateOrder(query)
  // 换算分页：page / pageSize 用于回显，offset 用于 SQL 的 OFFSET。
  const { page, pageSize, offset } = toPagination(query)
  // 解析门店：ops_admin 可切店；其他角色传入的 hotelId 会被忽略，强制本店。
  const hotelId = resolveHotelId(res, req)
  // 拼出门店固定条件与可选筛选条件，得到 where 子句与参数数组。
  const { where, params } = buildWhere(query, hotelId)

  // 复用同一连接，count 与 list 两次查询在同一上下文中执行。
  const db = getDb()
  // 总数用于分页器；只查 COUNT，不取列，避免无谓的数据传输。
  const total = (
    // 执行计数查询：与列表共用同一 where 与同一组参数
    db.prepare(`SELECT COUNT(*) AS count FROM audit_logs ${where}`).get(...params) as {
      // COUNT(*) 的返回类型：记录条数。
      count: number
    }
  ).count

  // 当前页数据：按时间倒序（最新操作在最前），同一时间按 id 升序保证分页稳定。
  const rows = db
    // 分页查询：语句分行书写以便与 SQL 关键字对齐
    .prepare(
      // LIMIT / OFFSET 放在最后两个占位符，参数顺序与 where 参数保持一致。
      `SELECT * FROM audit_logs ${where}
        ORDER BY created_at DESC, id ASC
        LIMIT ? OFFSET ?`,
    )
    // 参数顺序与占位符一致：筛选参数 → pageSize → offset
    .all(...params, pageSize, offset) as unknown as AuditLogRow[]

  // 统一响应结构：items + total + page + pageSize，与其它列表接口保持一致。
  res.json({ items: rows.map(toAuditLog), total, page, pageSize })
})

/** 导出与列表同口径、同排序，但不分页；CSV 带 BOM，详情为单行 JSON。 */
// 导出同样要求 audit:view：导出的是全量记录，权限不能低于列表。
adminAuditLogsRouter.get('/audit-logs/export', requirePermission('audit:view'), (req, res) => {
  // 使用导出专用 schema：接受并忽略分页参数，只允许 format=csv。
  const query = parseWith(exportQuerySchema, req.query, '查询条件有误，请检查后重试')
  // 导出同样校验日期顺序，避免导出一个非法区间却看起来正常。
  assertDateOrder(query)
  // 门店范围与列表完全一致，保证导出内容不会越店。
  const hotelId = resolveHotelId(res, req)
  // 复用同一套 where 构造逻辑，杜绝「列表与导出筛选口径不一致」。
  const { where, params } = buildWhere(query, hotelId)

  // 取全量结果：不分页，排序与列表一致（时间倒序 + id 升序）。
  const rows = getDb()
    // 导出查询：同样分行书写，便于与列表端点逐条对照口径
    .prepare(
      // 导出取全量，不加 LIMIT / OFFSET
      `SELECT * FROM audit_logs ${where}
        ORDER BY created_at DESC, id ASC`,
    )
    // 只绑定筛选参数，没有分页参数
    .all(...params) as unknown as AuditLogRow[]

  // 声明 CSV 响应类型并带 charset，避免浏览器按 latin-1 解码出现中文乱码。
  res.setHeader('Content-Type', 'text/csv; charset=utf-8')
  // attachment 触发浏览器下载；文件名固定，便于运维统一归档。
  res.setHeader('Content-Disposition', 'attachment; filename="audit-logs.csv"')
  // 发送 CSV 文本（toCsvText 已加 BOM，Excel 可直接正确识别）。
  res.send(auditLogsCsv(rows))
})
