/*
 * 模块职责：员工账号的通用只读判断（目前只有「用户名是否被占用」）。
 *
 * 该模块存在的意义是消除规则漂移：前台建档（POST /admin/staff）与邀请注册
 * 两条链路都要判重，如果各写一份 SQL，很容易一边忘了带 hotel_id、
 * 或在更新场景忘了排除自身，导致「自己跟自己重名」的误报。
 */

// 获取全局唯一连接，复用进程级 SQLite 与事务语义
import { getDb } from './index.ts'

/**
 * 员工账号的通用只读判断。
 *
 * 账号在门店内唯一（见 005 迁移的 `UNIQUE (hotel_id, username)`），所以判重必须带
 * `hotelId`。前台建档、邀请注册都复用同一实现，避免两处规则漂移。
 *
 * 业务含义：同一用户名允许在不同门店各自存在（如两店都有 `frontdesk`），
 * 因为登录时还必须配合门店上下文，跨店不应互相占用用户名。
 */

/**
 * 补充说明：
 * @param username 待检查的登录名（由调用方完成格式/大小写规范化）
 * @param hotelId 门店 id —— 唯一约束的作用域，必须传，否则会跨店误判
 * @param exceptId 更新场景下当前员工 id；排除自身后才不会把自己判成冲突
 * @returns 已存在同名账号返回 true（调用方应返回 409 用户名已被占用）
 *
 * 注意：这里只做只读判断，真正的唯一性仍由数据库唯一索引兜底，
 * 避免「检查通过后并发插入」的竞态导致重复账号。
 */
/** 该门店内是否已存在同名账号；`exceptId` 用于更新时排除自身。 */
export function usernameTaken(username: string, hotelId: string, exceptId?: string): boolean {
  // 查询同门店同用户名的员工；`id <> ?` 配合 exceptId 排除自身
  const row = getDb()
    .prepare('SELECT id FROM staff WHERE hotel_id = ? AND username = ? AND id <> ?')
    // 新建场景通过 exceptId ?? '' 传空串：员工 id 非空，空串不会匹配任何行，
    // 等价于「不排除任何记录」，因此两种情况可共用同一条 SQL
    .get(hotelId, username, exceptId ?? '') as { id: string } | undefined
  // 查到行即说明用户名已被占用
  return row !== undefined
}
