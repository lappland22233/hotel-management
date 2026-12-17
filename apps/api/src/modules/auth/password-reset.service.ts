/*
 * 模块职责（auth/password-reset.service.ts）
 * ---------------------------------------------------------------------------
 * 找回密码的业务实现（无 Express 依赖）：
 *   - createPasswordReset  为账号签发一次性重置令牌（库中只存 sha256 哈希）；
 *   - confirmPasswordReset 用令牌重设密码，并作废该员工全部会话。
 * 安全设计：
 *   - 令牌 32 字节随机（base64url），15 分钟有效、一次性；
 *   - 同一员工再次申请时作废旧的未使用记录，避免多份有效令牌并存；
 *   - 账号不存在与账号存在返回同样形状的结果（调用方据此防账号枚举）；
 *   - 「改密码 + 标记令牌已用 + 清会话」在同一个事务内完成，没有中间态窗口。
 */

// Node 加密：createHash 生成令牌指纹（不存明文）、randomBytes 生成令牌、randomUUID 生成主键
import { createHash, randomBytes, randomUUID } from 'node:crypto'

// 数据库：getDb 查询员工；withTransaction 保证签发与改密原子化
import { getDb, withTransaction } from '../../db/index.ts'
// 统一错误工厂：令牌无效统一用 validation（400）
import { errors } from '../../http/errors.ts'
// 统一时间源：nowIso() 产生 UTC ISO 字符串，便于与库中 expires_at 做字符串比较
import { nowIso } from '../../lib/date.ts'
// 密码哈希：与登录/注册同一算法（scrypt），保证改密后能立即登录
import { hashPassword } from '../../lib/password.ts'

/**
 * 找回密码（`POST /auth/password-reset/request`、`.../confirm`）。
 *
 * - 令牌 32 字节随机（base64url），库里只存 `sha256` 十六进制，泄库也无法反推出令牌；
 * - 15 分钟有效、一次性；同一员工多次请求只保留最新一条未使用记录（旧的置 `used_at`）；
 * - 请求接口不区分账号是否存在，调用方一律得到同样的响应（避免账号枚举）。
 */

/** 令牌有效期：15 分钟。 */
// 令牌 TTL：够用户走完邮件/消息链路，又不至于长期有效被滥用
const RESET_TTL_MS = 15 * 60 * 1000

// 计算令牌指纹：库中只存哈希，即使库被拖走也无法反推出可用令牌
// 参数 token：明文令牌（只在内存与响应中出现）
// 返回：sha256 十六进制摘要（定长，可安全建索引与比较）
function hashToken(token: string): string {
  // utf8 编码后做 sha256，输出 hex；不需要加盐（令牌本身已是 256 位随机）
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

// 查员工 ID 的行结构：按用户名跨店可能有多个
interface StaffIdRow {
  // 员工主键
  id: string
}

// 确认重置时的查询行：需要重置记录 ID（用于原子标记已用）与员工 ID（用于改密与清会话）
interface ResetLookupRow {
  // 重置记录主键
  reset_id: string
  // 归属员工
  staff_id: string
}

/**
 * 为账号创建找回密码令牌，返回明文令牌；账号不存在时返回 `null`。
 *
 * 账号只在门店内唯一，所以同一 `username` 可能对应多家门店的员工：
 * 逐个员工各发一个令牌（每个令牌只绑定一名员工），返回值取第一个，
 * 仅用于开发环境的 `devToken`。
 */
// 签发重置令牌
// 参数 username：申请重置的账号（可能跨店对应多名员工）
// 返回：第一个员工的明文令牌；账号不存在 → null（调用方据此防枚举，不暴露差异）
// 副作用：作废该员工旧的未使用令牌，并插入新记录（同一事务）
export function createPasswordReset(username: string): string | null {
  // 按用户名找到全部候选员工（跨门店）；排序固定，保证「第一个」是确定的那一个
  const rows = getDb()
    // 显式只取 id，避免把 password_hash 之类字段带到内存
    .prepare('SELECT id FROM staff WHERE username = ? ORDER BY created_at ASC, id ASC')
    // 执行查询
    .all(username) as unknown as StaffIdRow[]
  // 账号不存在：直接返回 null，调用方仍会走完同样的响应流程（防账号枚举）
  if (rows.length === 0) {
    // 无候选
    return null
  }

  // 收集每个员工生成的明文令牌（只有第一个会被返回，其余仅用于调试时人工排查）
  const tokens: string[] = []
  // 事务：作废旧令牌 + 写入新令牌必须一起成功，避免出现「旧令牌失效但新令牌没写进去」
  withTransaction((tx) => {
    // 统一时间戳：同一次请求内的作废时间、创建时间完全一致，便于审计对齐
    const timestamp = nowIso()
    // 过期时间：当前时间 + 15 分钟
    const expiresAt = new Date(Date.now() + RESET_TTL_MS).toISOString()
    // 作废旧令牌的语句：把该员工所有仍未被使用的重置记录标记为已用
    const invalidatePrevious = tx.prepare(
      'UPDATE password_resets SET used_at = ? WHERE staff_id = ? AND used_at IS NULL',
    )
    // 插入新令牌的语句：只存哈希，used_at 初始为 NULL，表示未使用
    const insert = tx.prepare(
      `INSERT INTO password_resets (id, staff_id, token_hash, expires_at, used_at, created_at)
       VALUES (?, ?, ?, ?, NULL, ?)`,
    )

    // 为每个同名员工各发一个令牌（每个令牌只绑定一名员工，确认时按 staff_id 定位）
    for (const row of rows) {
      // 32 字节 CSPRNG 随机 + base64url：URL 安全，约 256 位熵
      const token = randomBytes(32).toString('base64url')
      // 先作废该员工此前所有未使用的重置记录（只保留最新一条有效）
      invalidatePrevious.run(timestamp, row.id)
      // 写入新记录：主键 UUID、员工、令牌哈希、过期时间、创建时间（不存明文）
      insert.run(randomUUID(), row.id, hashToken(token), expiresAt, timestamp)
      // 记录明文令牌（仅第一个会被返回给调用方）
      tokens.push(token)
    }
  })

  // 返回第一个令牌；理论上 rows 非空时 tokens 必非空，`?? null` 只是类型收窄的兜底
  return tokens[0] ?? null
}

/** 令牌无效的唯一提示：不存在、已用、过期、账号不匹配都不做区分。 */
// 构造「令牌无效」的统一错误：四种失败原因共用同一文案，避免泄露令牌状态
// 返回：400 VALIDATION_ERROR（无 fieldErrors：令牌可能来自邮件链接，没有可高亮的字段）
function tokenInvalid(): ReturnType<typeof errors.validation> {
  // 提示用户重新申请，而不是暴露「已使用」或「已过期」这类细节
  return errors.validation('重置链接无效或已过期，请重新申请')
}

/**
 * 用令牌重设密码。
 * 校验通过后：更新密码哈希 → 标记令牌已用 → 删除该员工全部会话（含当前会话），
 * 三步在同一事务内完成，避免出现「密码已改但旧会话仍有效」的窗口。
 */
// 确认重置：校验令牌并改密
// 参数 username/token/password：账号、明文令牌、新明文密码
// 返回：无（成功即静默返回）
// 异常：令牌不存在 / 已用 / 过期 → 400（统一文案）
// 副作用：更新 staff.password_hash、标记 password_resets 已用、删除该员工全部会话
export function confirmPasswordReset(username: string, token: string, password: string): void {
  // 令牌查询：用「账号 + 令牌哈希 + 未使用 + 未过期」四重条件一次性定位记录
  const row = getDb()
    // JOIN staff 是为了用 username 定位（用户只知道账号，不知道 staff_id）
    .prepare(
      `SELECT r.id AS reset_id, r.staff_id
         FROM password_resets r
         JOIN staff st ON st.id = r.staff_id
        WHERE st.username = ?
          AND r.token_hash = ?
          AND r.used_at IS NULL
          AND r.expires_at > ?`,
    )
    // 过期判断用「当前 ISO 时间」，与 expires_at 同为 UTC ISO 字符串，可直接字典序比较
    .get(username, hashToken(token), nowIso()) as ResetLookupRow | undefined
  // 四条任一不满足都查不到记录：统一报「无效或已过期」，不区分具体原因
  if (!row) {
    // 抛 400
    throw tokenInvalid()
  }

  // 先算好新密码哈希（scrypt 较慢，放在事务外，缩短事务持锁时间）
  const passwordHash = hashPassword(password)
  // 事务：标记令牌已用 + 更新密码 + 清会话三者原子完成
  withTransaction((tx) => {
    // 事务内统一时间戳，保证三处写入的 updated_at / used_at 一致
    const timestamp = nowIso()
    // 条件更新：只有仍未使用才标记成功，这是防「同一令牌被并发使用两次」的关键
    const marked = tx
      // used_at IS NULL 作为乐观锁条件
      .prepare('UPDATE password_resets SET used_at = ? WHERE id = ? AND used_at IS NULL')
      // 返回 changes 用于判断是否真的更新到
      .run(timestamp, row.reset_id)
    // 没有更新到任何行：说明令牌刚被另一个并发请求用掉，本次必须失败并回滚
    if (Number(marked.changes) === 0) {
      // 抛错会触发事务回滚，避免出现「令牌已用但密码也被改」的不一致
      throw tokenInvalid()
    }
    // 更新密码哈希与更新时间：此后旧密码立即失效
    tx.prepare('UPDATE staff SET password_hash = ?, updated_at = ? WHERE id = ?').run(
      // 新密码的 scrypt 哈希
      passwordHash,
      // 更新时间戳
      timestamp,
      // 目标员工
      row.staff_id,
    )
    // 删除该员工全部会话：包括可能被攻击者持有的旧会话，强制所有端重新登录
    tx.prepare('DELETE FROM sessions WHERE staff_id = ?').run(row.staff_id)
  })
}
