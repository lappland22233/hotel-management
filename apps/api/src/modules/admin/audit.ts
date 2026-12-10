import { randomUUID } from 'node:crypto'
import type { Request, RequestHandler, Response } from 'express'

import { getDb } from '../../db/index.ts'
import { nowIso } from '../../lib/date.ts'
import { getAuth } from '../../http/auth.ts'
import { resolveHotelId } from '../../http/scope.ts'

/**
 * 审计日志。
 *
 * 范围：管理后台的成功写操作（方法不是 GET/HEAD，响应状态 < 400）。
 * 不含登录凭据：登录、退出与认证接口不经过管理后台路由，且 detail 会递归剔除
 * 键名包含 password 的字段。幂等回放的请求不重复记录。
 * 每条记录带 hotel_id：经理只能查本店，运维可按门店隔离查看。
 */

export interface AuditEntry {
  hotelId: string
  actorId: string
  actorUsername: string
  actorRole: string
  action: string
  resourceType: string
  resourceId: string | null
  method: string
  path: string
  statusCode: number
  detail: string | null
}

/** 写入一条审计记录。调用方负责只记录已成功的写操作。 */
export function recordAudit(entry: AuditEntry): void {
  getDb()
    .prepare(
      `INSERT INTO audit_logs (
         id, hotel_id, actor_id, actor_username, actor_role, action, resource_type, resource_id,
         method, path, status_code, detail, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      randomUUID(),
      entry.hotelId,
      entry.actorId,
      entry.actorUsername,
      entry.actorRole,
      entry.action,
      entry.resourceType,
      entry.resourceId,
      entry.method,
      entry.path,
      entry.statusCode,
      entry.detail,
      nowIso(),
    )
}

/** 请求体去敏：递归剔除键名包含 password（不区分大小写）的字段。 */
export function scrubSensitive(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(scrubSensitive)
  }
  if (value === null || typeof value !== 'object') {
    return value
  }
  const scrubbed: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (key.toLowerCase().includes('password')) {
      continue
    }
    scrubbed[key] = scrubSensitive(entry)
  }
  return scrubbed
}

interface ResourcePath {
  resourceType: string
  resourceId: string | null
}

/**
 * 从 `/admin/<type>/<id>/<action>` 提取资源类型与 ID。
 * 只有一段资源名（如 POST /admin/reservations）时 resourceId 为 null。
 */
export function parseResourcePath(path: string): ResourcePath {
  const segments = path
    .split('?')[0]!
    .split('/')
    .filter((segment) => segment.length > 0)
  const adminIndex = segments.indexOf('admin')
  if (adminIndex < 0 || adminIndex + 1 >= segments.length) {
    return { resourceType: 'unknown', resourceId: null }
  }
  const resourceType = segments[adminIndex + 1]!
  const resourceId = adminIndex + 2 < segments.length ? segments[adminIndex + 2]! : null
  return { resourceType, resourceId }
}

/**
 * 在本应用内挂载的 API 前缀。
 * 审计记录只存业务路径（`/admin/reservations`），刻意去掉 `/api/v1`，
 * 以免部署前缀变化后历史记录不可比对。
 */
const API_PREFIX = '/api/v1'

/** 去掉 API 前缀与查询串，得到可读的业务路径。 */
export function auditPath(originalUrl: string): string {
  const path = originalUrl.split('?')[0] || '/'
  return path.startsWith(`${API_PREFIX}/`) ? path.slice(API_PREFIX.length) : path
}

/** 可读动作名，与契约中的示例一致：`POST /admin/reservations`。 */
export function auditAction(method: string, path: string): string {
  return `${method.toUpperCase()} ${path}`
}

function detailOf(body: unknown): string | null {
  if (body === undefined || body === null) {
    return null
  }
  if (typeof body === 'object' && Object.keys(body as Record<string, unknown>).length === 0) {
    return null
  }
  return JSON.stringify(scrubSensitive(body))
}

/**
 * 审计记录的门店归属。
 * 写操作可能是 ops_admin 跨店发起的，所以优先按请求解析出的门店记录；
 * 解析失败（如门店已被删除）时退回操作者所属门店，保证日志仍可写入。
 */
function auditHotelId(req: Request, res: Response, fallback: string): string {
  try {
    return resolveHotelId(res, req)
  } catch {
    return fallback
  }
}

/**
 * 管理写操作审计中间件，须注册在认证之后。
 * 在响应结束时按状态码决定是否入库，避免影响主流程。
 */
export const auditMiddleware: RequestHandler = (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') {
    next()
    return
  }

  res.on('finish', () => {
    try {
      if (res.statusCode >= 400) {
        return
      }
      // 幂等回放不重复记录：回放已由原请求写入
      if (res.locals.auditSkip === true) {
        return
      }
      const auth = getAuth(res)
      const path = auditPath(req.originalUrl || req.path)
      const { resourceType, resourceId } = parseResourcePath(path)
      recordAudit({
        hotelId: auditHotelId(req, res, auth.staff.hotelId),
        actorId: auth.staff.id,
        actorUsername: auth.staff.username,
        actorRole: auth.staff.role,
        action: auditAction(req.method, path),
        resourceType,
        resourceId,
        method: req.method.toUpperCase(),
        path,
        statusCode: res.statusCode,
        detail: detailOf(req.body),
      })
    } catch (error) {
      // 审计失败不影响已完成的业务响应，但需留痕
      console.error('写入审计日志失败：', error)
    }
  })

  next()
}
