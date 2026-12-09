import { randomUUID } from 'node:crypto'

import { getDb, withTransaction } from '../../db/index.ts'
import { usernameTaken } from '../../db/staff.ts'
import { errors } from '../../http/errors.ts'
import { nowIso } from '../../lib/date.ts'
import { hashPassword } from '../../lib/password.ts'
import { createSession } from './auth.service.ts'
import type { IssuedSession } from './auth.service.ts'
import type { StaffRole } from '../shared/roles.ts'

/**
 * 邀请注册（`POST /auth/register`）。
 *
 * 角色与门店完全取自邀请码：请求体不接受 `role` / `hotelId`，避免注册者自选权限。
 * 建员工与标记邀请在同一条事务里完成（邀请只能用一次）；会话在事务之后创建，
 * 这样 Session 的写入失败不会把已完成的注册回滚成「邀请码已用但账号不存在」。
 */

export interface RegisterInput {
  inviteCode: string
  username: string
  password: string
  displayName: string
}

interface InviteLookupRow {
  code: string
  role: StaffRole
  hotel_id: string
  expires_at: string
  used_at: string | null
}

/** 邀请码无效的提示：存在性、是否已用、是否过期共用同一文案，避免泄露细节。 */
function inviteInvalid(): ReturnType<typeof errors.validation> {
  return errors.validation('邀请码无效或已过期', { inviteCode: '邀请码无效或已过期' })
}

export function registerWithInvite(input: RegisterInput): IssuedSession {
  const invite = getDb()
    .prepare(
      'SELECT code, role, hotel_id, expires_at, used_at FROM staff_invites WHERE code = ?',
    )
    .get(input.inviteCode) as InviteLookupRow | undefined
  if (!invite || invite.used_at !== null || invite.expires_at <= nowIso()) {
    throw inviteInvalid()
  }

  // 账号在邀请码所属门店内唯一
  if (usernameTaken(input.username, invite.hotel_id)) {
    throw errors.duplicateResource('该门店已存在同名账号')
  }

  const staffId = randomUUID()
  const timestamp = nowIso()
  withTransaction((tx) => {
    tx.prepare(
      `INSERT INTO staff (
         id, hotel_id, username, display_name, role, password_hash, enabled, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    ).run(
      staffId,
      invite.hotel_id,
      input.username,
      input.displayName,
      invite.role,
      hashPassword(input.password),
      timestamp,
      timestamp,
    )
    const marked = tx
      .prepare('UPDATE staff_invites SET used_at = ? WHERE code = ? AND used_at IS NULL')
      .run(timestamp, invite.code)
    if (Number(marked.changes) === 0) {
      // 并发注册同一邀请码：后到的那次整笔回滚
      throw inviteInvalid()
    }
  })

  return createSession(staffId)
}
