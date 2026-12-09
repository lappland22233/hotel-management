import { Router } from 'express'
import { z } from 'zod'

import { requirePermission } from '../../http/auth.ts'
import { errors } from '../../http/errors.ts'
import { parseWith } from '../../http/validation.ts'
import { getDb } from '../../db/index.ts'
import { toAuditLog } from '../shared/mappers.ts'
import type { AuditLogRow } from '../shared/mappers.ts'
import { localDateSchema, paginationSchema, toPagination } from '../shared/schemas.ts'

const querySchema = z.strictObject({
  dateFrom: localDateSchema.optional(),
  dateTo: localDateSchema.optional(),
  actorId: z.string().trim().min(1, '内容不能为空').max(200, '内容过长').optional(),
  resourceType: z.string().trim().min(1, '内容不能为空').max(100, '内容过长').optional(),
  ...paginationSchema.shape,
})

/**
 * 审计日志查询：经理与运维管理员（交叉审计）。
 * dateFrom / dateTo 比较 created_at 的日期部分，均含边界。
 */
export const adminAuditLogsRouter: Router = Router()

adminAuditLogsRouter.get('/audit-logs', requirePermission('audit:view'), (req, res) => {
  const query = parseWith(querySchema, req.query, '查询条件有误，请检查后重试')
  const { dateFrom, dateTo } = query
  if (dateFrom !== undefined && dateTo !== undefined && dateFrom > dateTo) {
    throw errors.validation('起始日不能晚于截止日', { dateFrom: '起始日不能晚于截止日' })
  }
  const { page, pageSize, offset } = toPagination(query)

  const conditions: string[] = []
  const params: Array<string | number> = []

  if (dateFrom !== undefined) {
    conditions.push('substr(created_at, 1, 10) >= ?')
    params.push(dateFrom)
  }
  if (dateTo !== undefined) {
    conditions.push('substr(created_at, 1, 10) <= ?')
    params.push(dateTo)
  }
  if (query.actorId !== undefined) {
    conditions.push('actor_id = ?')
    params.push(query.actorId)
  }
  if (query.resourceType !== undefined) {
    conditions.push('resource_type = ?')
    params.push(query.resourceType)
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''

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
