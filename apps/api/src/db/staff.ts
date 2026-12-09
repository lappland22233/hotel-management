import { getDb } from './index.ts'

/**
 * 员工账号的通用只读判断。
 *
 * 账号在门店内唯一（见 005 迁移的 `UNIQUE (hotel_id, username)`），所以判重必须带
 * `hotelId`。前台建档、邀请注册都复用同一实现，避免两处规则漂移。
 */

/** 该门店内是否已存在同名账号；`exceptId` 用于更新时排除自身。 */
export function usernameTaken(username: string, hotelId: string, exceptId?: string): boolean {
  const row = getDb()
    .prepare('SELECT id FROM staff WHERE hotel_id = ? AND username = ? AND id <> ?')
    .get(hotelId, username, exceptId ?? '') as { id: string } | undefined
  return row !== undefined
}
