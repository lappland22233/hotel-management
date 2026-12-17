/*
 * 模块职责（auth/registration.service.ts）
 * ---------------------------------------------------------------------------
 * 邀请码注册的业务实现（POST /auth/register 的服务层）：
 *   1) 校验邀请码：存在、未使用、未过期（三者共用同一错误文案，避免泄露细节）；
 *   2) 校验账号在该门店内唯一（多酒店隔离：账号唯一性是「门店内」而非全局）；
 *   3) 同一事务内创建员工 + 标记邀请已用（条件更新，天然防并发重复使用）；
 *   4) 事务提交后再创建会话，避免会话写入失败把注册回滚成「邀请码已用但账号不存在」。
 * 权限来源：角色与门店完全取自邀请码，请求体不接受 role / hotelId，注册者无法自选权限。
 */

// Node 加密：生成员工主键 UUID
import { randomUUID } from 'node:crypto'

// 数据库：getDb 查询邀请码；withTransaction 保证「建员工 + 用掉邀请码」原子
import { getDb, withTransaction } from '../../db/index.ts'
// 账号唯一性检查（按门店维度），与数据库唯一索引 UNIQUE(hotel_id, username) 保持一致
import { usernameTaken } from '../../db/staff.ts'
// 统一错误工厂：validation（邀请码无效）、duplicateResource（账号重复）
import { errors } from '../../http/errors.ts'
// 统一时间源：nowIso() 生成 UTC ISO 字符串，与库中 expires_at / used_at 可直接比较
import { nowIso } from '../../lib/date.ts'
// 密码哈希：与登录校验同一算法，保证注册后能立即登录
import { hashPassword } from '../../lib/password.ts'
// 会话创建：注册成功即登录，复用登录的会话实现
import { createSession } from './auth.service.ts'
// 会话签发结果的类型
import type { IssuedSession } from './auth.service.ts'
// 角色类型：邀请码携带的角色直接落到新员工上
import type { StaffRole } from '../shared/roles.ts'

/**
 * 邀请注册（`POST /auth/register`）。
 *
 * 角色与门店完全取自邀请码：请求体不接受 `role` / `hotelId`，避免注册者自选权限。
 * 建员工与标记邀请在同一条事务里完成（邀请只能用一次）；会话在事务之后创建，
 * 这样 Session 的写入失败不会把已完成的注册回滚成「邀请码已用但账号不存在」。
 */

// 注册入参：与路由层 registerSchema 解析结果同形（不含 role / hotelId）
export interface RegisterInput {
  // 邀请码（凭证，决定角色与门店）
  inviteCode: string
  // 期望的登录账号（门店内唯一）
  username: string
  // 明文密码（此处即时哈希，不落明文）
  password: string
  // 显示姓名
  displayName: string
}

// 邀请码查询行：校验存在性/一次性/时效，并取出角色与门店
interface InviteLookupRow {
  // 邀请码本体
  code: string
  // 该邀请码绑定的岗位（注册者无法更改）
  role: StaffRole
  // 新员工归属门店
  hotel_id: string
  // 过期时间（UTC ISO 字符串）
  expires_at: string
  // 使用时间：非 null 即已被使用
  used_at: string | null
}

/** 邀请码无效的提示：存在性、是否已用、是否过期共用同一文案，避免泄露细节。 */
// 构造「邀请码无效」的统一错误：三种失败原因同一文案与同一字段，防止探测有效码
// 返回：400 VALIDATION_ERROR，fieldErrors.inviteCode 供前端高亮输入框
function inviteInvalid(): ReturnType<typeof errors.validation> {
  // 文案不含具体原因（不存在 / 已用 / 过期）
  return errors.validation('邀请码无效或已过期', { inviteCode: '邀请码无效或已过期' })
}

// 邀请注册主流程
// 参数 input：已通过 Zod 校验的注册信息
// 返回：IssuedSession（注册成功即建立会话，前端无需再登录）
// 异常：邀请码无效 → 400；账号在该门店已存在 → 409（duplicateResource）
// 副作用：插入 staff、更新 staff_invites.used_at、插入 sessions
export function registerWithInvite(input: RegisterInput): IssuedSession {
  // 按邀请码查记录（邀请码即主键，唯一）
  const invite = getDb()
    // 显式列名：只需要校验与落库所需的字段
    .prepare(
      'SELECT code, role, hotel_id, expires_at, used_at FROM staff_invites WHERE code = ?',
    )
    // 同步取单行
    .get(input.inviteCode) as InviteLookupRow | undefined
  // 三类无效情况合并判断：不存在 / 已被使用 / 已过期（字符串比较，两端都是 UTC ISO）
  if (!invite || invite.used_at !== null || invite.expires_at <= nowIso()) {
    // 统一 400，不区分原因
    throw inviteInvalid()
  }

  // 账号在邀请码所属门店内唯一
  // 注意：唯一性是「门店内」的，不同门店可以有同名账号（登录时再消歧）
  if (usernameTaken(input.username, invite.hotel_id)) {
    // 409：与数据库唯一索引一致，提前给出友好提示而不是让 INSERT 抛约束错误
    throw errors.duplicateResource('该门店已存在同名账号')
  }

  // 预先生成员工主键：便于事务外创建会话（会话需要 staff_id）
  const staffId = randomUUID()
  // 统一时间戳：created_at / updated_at / used_at 用同一时刻，审计对齐
  const timestamp = nowIso()
  // 事务：建员工 + 用掉邀请码，两者要么都成功要么都回滚
  withTransaction((tx) => {
    // 插入员工：enabled 硬编码为 1（注册即启用），role 与 hotel_id 全部取自邀请码
    tx.prepare(
      `INSERT INTO staff (
         id, hotel_id, username, display_name, role, password_hash, enabled, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    // 参数顺序与占位符严格对应；密码在此处才做 scrypt 哈希，明文不落库
    ).run(
      // 员工主键
      staffId,
      // 门店：来自邀请码，注册者不可指定
      invite.hotel_id,
      // 账号
      input.username,
      // 显示姓名
      input.displayName,
      // 岗位：来自邀请码，注册者不可指定（防提权）
      invite.role,
      // 密码哈希
      hashPassword(input.password),
      // 创建时间
      timestamp,
      // 更新时间
      timestamp,
    )
    // 条件更新把邀请码标记为已用：used_at IS NULL 作为乐观锁，天然防并发复用
    const marked = tx
      // 只有仍未使用才更新成功
      .prepare('UPDATE staff_invites SET used_at = ? WHERE code = ? AND used_at IS NULL')
      // 返回 changes 供判断
      .run(timestamp, invite.code)
    // 没有更新到行：说明同一邀请码刚被另一个并发请求用掉
    if (Number(marked.changes) === 0) {
      // 并发注册同一邀请码：后到的那次整笔回滚
      throw inviteInvalid()
    }
  })

  // 事务提交后再建会话：即使会话写入失败，账号已创建、邀请码已用，用户可直接登录
  return createSession(staffId)
}
