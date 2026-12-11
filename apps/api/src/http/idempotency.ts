import { createHash } from 'node:crypto'
import type { Request } from 'express'

import { getDb } from '../db/index.ts'
import { nowIso } from '../lib/date.ts'
import { errors } from './errors.ts'

const HEADER_NAME = 'Idempotency-Key'
const MAX_KEY_LENGTH = 200

interface StoredResult {
  status: number
  body: unknown
}

interface IdempotencyRow {
  request_hash: string
  status_code: number
  response_body: string
}

/** 请求内容指纹：同一键只允许对应同一内容。 */
export function requestHash(body: unknown): string {
  return createHash('sha256').update(JSON.stringify(body ?? null)).digest('hex')
}

/** 读取并校验 Idempotency-Key；缺失或格式不合法时返回 400。 */
export function requireIdempotencyKey(req: Request): string {
  const key = req.get(HEADER_NAME)?.trim()
  if (!key) {
    throw errors.validation('缺少 Idempotency-Key 请求头')
  }
  if (key.length > MAX_KEY_LENGTH) {
    throw errors.validation('Idempotency-Key 过长')
  }
  return key
}

/** 当前请求的具体路径，不含查询串。 */
export function idempotencyPath(req: Request): string {
  return (req.originalUrl.split('?')[0] ?? req.path).toString()
}

/**
 * 查找已提交的结果。
 * 同员工 + 同门店 + 同方法 + 同路径 + 同键：内容一致返回原结果，内容不同返回 409。
 *
 * `hotelId` 进入作用域是必须的：`ops_admin` 切换门店后，同一个键属于新门店的新作用域，
 * 不能回放到另一家门店的旧结果（见 006 迁移）。
 */
export function findIdempotent(
  staffId: string,
  hotelId: string,
  method: string,
  path: string,
  key: string,
  hash: string,
): StoredResult | null {
  const row = getDb()
    .prepare(
      `SELECT request_hash, status_code, response_body
         FROM idempotency_keys
        WHERE staff_id = ? AND hotel_id = ? AND method = ? AND path = ? AND key = ?`,
    )
    .get(staffId, hotelId, method, path, key) as IdempotencyRow | undefined

  if (!row) {
    return null
  }
  if (row.request_hash !== hash) {
    throw errors.idempotencyConflict()
  }
  return { status: row.status_code, body: JSON.parse(row.response_body) as unknown }
}

/** 记录成功响应，供同键重试原样回放；作用域与 findIdempotent 一致（含门店）。 */
export function saveIdempotent(
  staffId: string,
  hotelId: string,
  method: string,
  path: string,
  key: string,
  hash: string,
  status: number,
  body: unknown,
): void {
  getDb()
    .prepare(
      `INSERT INTO idempotency_keys
         (staff_id, hotel_id, method, path, key, request_hash, status_code, response_body, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (staff_id, hotel_id, method, path, key) DO NOTHING`,
    )
    .run(staffId, hotelId, method, path, key, hash, status, JSON.stringify(body), nowIso())
}
