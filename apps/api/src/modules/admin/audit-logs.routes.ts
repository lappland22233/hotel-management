import { Router } from 'express'
import { z } from 'zod'

import { requirePermission } from '../../http/auth.ts'
import { errors } from '../../http/errors.ts'
import { resolveHotelId } from '../../http/scope.ts'
import { parseWith } from '../../http/validation.ts'
import { getDb } from '../../db/index.ts'
import { toCsvText } from '../../lib/csv.ts'
import { toAuditLog, parseAuditDetail } from '../shared/mappers.ts'
import type { AuditLogRow } from '../shared/mappers.ts'
import { ROLE_LABELS } from '../shared/roles.ts'
import {
  hotelScopeShape,
  localDateSchema,
  paginationSchema,
  toPagination,
} from '../shared/schemas.ts'
import { scrubSensitive } from './audit.ts'

const querySchema = z.strictObject({
  dateFrom: localDateSchema.optional(),
  dateTo: localDateSchema.optional(),
  actorId: z.string().trim().min(1, '内容不能为空').max(200, '内容过长').optional(),
  resourceType: z.string().trim().min(1, '内容不能为空').max(100, '内容过长').optional(),
  ...hotelScopeShape,
  ...paginationSchema.shape,
})

/**
 * 导出参数与列表一致，但分页不参与导出：`page`、`pageSize` 接受后忽略，
 * 便于前端直接复用列表的查询串。`format` 只支持 `csv`。
 */
const exportQuerySchema = z.strictObject({
  dateFrom: localDateSchema.optional(),
  dateTo: localDateSchema.optional(),
  actorId: z.string().trim().min(1, '内容不能为空').max(200, '内容过长').optional(),
  resourceType: z.string().trim().min(1, '内容不能为空').max(100, '内容过长').optional(),
  ...hotelScopeShape,
  ...paginationSchema.shape,
  format: z.literal('csv').optional(),
})

type AuditQuery = z.infer<typeof querySchema>

/** 起始日晚于截止日返回 400；两个端点共用。 */
function assertDateOrder(query: { dateFrom?: string; dateTo?: string }): void {
  const { dateFrom, dateTo } = query
  if (dateFrom !== undefined && dateTo !== undefined && dateFrom > dateTo) {
    throw errors.validation('起始日不能晚于截止日', { dateFrom: '起始日不能晚于截止日' })
  }
}

/** 门店固定条件 + 其余筛选叠加；dateFrom / dateTo 比较 created_at 的日期部分，均含边界。 */
function buildWhere(query: AuditQuery, hotelId: string): {
  where: string
  params: Array<string | number>
} {
  const conditions: string[] = ['hotel_id = ?']
  const params: Array<string | number> = [hotelId]

  if (query.dateFrom !== undefined) {
    conditions.push('substr(created_at, 1, 10) >= ?')
    params.push(query.dateFrom)
  }
  if (query.dateTo !== undefined) {
    conditions.push('substr(created_at, 1, 10) <= ?')
    params.push(query.dateTo)
  }
  if (query.actorId !== undefined) {
    conditions.push('actor_id = ?')
    params.push(query.actorId)
  }
  if (query.resourceType !== undefined) {
    conditions.push('resource_type = ?')
    params.push(query.resourceType)
  }
  return { where: `WHERE ${conditions.join(' AND ')}`, params }
}

/**
 * 详情列：压成单行 JSON。写入时已剔除密码类字段，导出前再脱敏一次，
 * 保证历史数据与将来新增字段都不会把凭据写进 CSV。
 */
function compactDetail(value: string | null): string {
  const detail = parseAuditDetail(value)
  if (detail === null) {
    return ''
  }
  return JSON.stringify(scrubSensitive(detail))
}

function auditLogsCsv(rows: AuditLogRow[]): string {
  return toCsvText([
    ['时间', '操作人', '角色', '动作', '资源类型', '资源ID', '状态码', '详情'],
    ...rows.map((row) => [
      row.created_at,
      row.actor_username,
      ROLE_LABELS[row.actor_role] ?? row.actor_role,
      row.action,
      row.resource_type,
      row.resource_id ?? '',
      row.status_code,
      compactDetail(row.detail),
    ]),
  ])
}

/**
 * 审计日志查询：经理与运维管理员（交叉审计）。
 * 范围按门店隔离：经理只看本店，运维管理员可用 hotelId 切换。
 * dateFrom / dateTo 比较 created_at 的日期部分，均含边界。
 */
export const adminAuditLogsRouter: Router = Router()

adminAuditLogsRouter.get('/audit-logs', requirePermission('audit:view'), (req, res) => {
  const query = parseWith(querySchema, req.query, '查询条件有误，请检查后重试')
  assertDateOrder(query)
  const { page, pageSize, offset } = toPagination(query)
  const hotelId = resolveHotelId(res, req)
  const { where, params } = buildWhere(query, hotelId)

  const db = getDb()
  const total = (
    db.prepare(`SELECT COUNT(*) AS count FROM audit_logs ${where}`).get(...params) as {
      count: number
    }
  ).count

  const rows = db
    .prepare(
      `SELECT * FROM audit_logs ${where}
        ORDER BY created_at DESC, id ASC
        LIMIT ? OFFSET ?`,
    )
    .all(...params, pageSize, offset) as unknown as AuditLogRow[]

  res.json({ items: rows.map(toAuditLog), total, page, pageSize })
})

/** 导出与列表同口径、同排序，但不分页；CSV 带 BOM，详情为单行 JSON。 */
adminAuditLogsRouter.get('/audit-logs/export', requirePermission('audit:view'), (req, res) => {
  const query = parseWith(exportQuerySchema, req.query, '查询条件有误，请检查后重试')
  assertDateOrder(query)
  const hotelId = resolveHotelId(res, req)
  const { where, params } = buildWhere(query, hotelId)

  const rows = getDb()
    .prepare(
      `SELECT * FROM audit_logs ${where}
        ORDER BY created_at DESC, id ASC`,
    )
    .all(...params) as unknown as AuditLogRow[]

  res.setHeader('Content-Type', 'text/csv; charset=utf-8')
  res.setHeader('Content-Disposition', 'attachment; filename="audit-logs.csv"')
  res.send(auditLogsCsv(rows))
})
