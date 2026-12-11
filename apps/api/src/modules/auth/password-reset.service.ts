import { createHash, randomBytes, randomUUID } from 'node:crypto'

import { getDb, withTransaction } from '../../db/index.ts'
import { errors } from '../../http/errors.ts'
import { nowIso } from '../../lib/date.ts'
import { hashPassword } from '../../lib/password.ts'

/**
 * 找回密码（`POST /auth/password-reset/request`、`.../confirm`）。
 *
 * - 令牌 32 字节随机（base64url），库里只存 `sha256` 十六进制，泄库也无法反推出令牌；
 * - 15 分钟有效、一次性；同一员工多次请求只保留最新一条未使用记录（旧的置 `used_at`）；
 * - 请求接口不区分账号是否存在，调用方一律得到同样的响应（避免账号枚举）。
 */

/** 令牌有效期：15 分钟。 */
const RESET_TTL_MS = 15 * 60 * 1000

function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

interface StaffIdRow {
  id: string
}

interface ResetLookupRow {
  reset_id: string
  staff_id: string
}

/**
 * 为账号创建找回密码令牌，返回明文令牌；账号不存在时返回 `null`。
 *
 * 账号只在门店内唯一，所以同一 `username` 可能对应多家门店的员工：
 * 逐个员工各发一个令牌（每个令牌只绑定一名员工），返回值取第一个，
 * 仅用于开发环境的 `devToken`。
 */
export function createPasswordReset(username: string): string | null {
  const rows = getDb()
    .prepare('SELECT id FROM staff WHERE username = ? ORDER BY created_at ASC, id ASC')
    .all(username) as unknown as StaffIdRow[]
  if (rows.length === 0) {
    return null
  }

  const tokens: string[] = []
  withTransaction((tx) => {
    const timestamp = nowIso()
    const expiresAt = new Date(Date.now() + RESET_TTL_MS).toISOString()
    const invalidatePrevious = tx.prepare(
      'UPDATE password_resets SET used_at = ? WHERE staff_id = ? AND used_at IS NULL',
    )
    const insert = tx.prepare(
      `INSERT INTO password_resets (id, staff_id, token_hash, expires_at, used_at, created_at)
       VALUES (?, ?, ?, ?, NULL, ?)`,
    )

    for (const row of rows) {
      const token = randomBytes(32).toString('base64url')
      invalidatePrevious.run(timestamp, row.id)
      insert.run(randomUUID(), row.id, hashToken(token), expiresAt, timestamp)
      tokens.push(token)
    }
  })

  return tokens[0] ?? null
}

/** 令牌无效的唯一提示：不存在、已用、过期、账号不匹配都不做区分。 */
function tokenInvalid(): ReturnType<typeof errors.validation> {
  return errors.validation('重置链接无效或已过期，请重新申请')
}

/**
 * 用令牌重设密码。
 * 校验通过后：更新密码哈希 → 标记令牌已用 → 删除该员工全部会话（含当前会话），
 * 三步在同一事务内完成，避免出现「密码已改但旧会话仍有效」的窗口。
 */
export function confirmPasswordReset(username: string, token: string, password: string): void {
  const row = getDb()
    .prepare(
      `SELECT r.id AS reset_id, r.staff_id
         FROM password_resets r
         JOIN staff st ON st.id = r.staff_id
        WHERE st.username = ?
          AND r.token_hash = ?
          AND r.used_at IS NULL
          AND r.expires_at > ?`,
    )
    .get(username, hashToken(token), nowIso()) as ResetLookupRow | undefined
  if (!row) {
    throw tokenInvalid()
  }

  const passwordHash = hashPassword(password)
  withTransaction((tx) => {
    const timestamp = nowIso()
    const marked = tx
      .prepare('UPDATE password_resets SET used_at = ? WHERE id = ? AND used_at IS NULL')
      .run(timestamp, row.reset_id)
    if (Number(marked.changes) === 0) {
      throw tokenInvalid()
    }
    tx.prepare('UPDATE staff SET password_hash = ?, updated_at = ? WHERE id = ?').run(
      passwordHash,
      timestamp,
      row.staff_id,
    )
    tx.prepare('DELETE FROM sessions WHERE staff_id = ?').run(row.staff_id)
  })
}
