/**
 * 模块职责（lib/password.ts）：密码哈希与校验。
 *
 * 方案：scrypt（Node 内置，内存硬，抗 GPU / ASIC 暴力破解），而不是 md5 / sha256 这类快哈希。
 * 每个密码使用独立随机盐，杜绝彩虹表；存储串自描述，便于将来平滑更换算法：
 *
 *     scrypt:<salt 十六进制>:<derivedKey 十六进制>
 *
 * 校验阶段使用 timingSafeEqual 做恒定时间比较，避免通过响应时间逐字节推断哈希。
 * 职责边界：本文件只负责哈希与比对；密码复杂度校验属于 Zod schema（validation 层）。
 */
// randomBytes：生成密码学安全的随机盐；scryptSync：同步派生密钥（登录路径可接受，免去回调）；timingSafeEqual：恒定时间比较。
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

// 派生密钥长度（字节）：64 字节 = 512 位，scrypt 的常用强度。
const KEY_LENGTH = 64
// 盐长度（字节）：16 字节 = 128 位随机数，碰撞概率可忽略。
const SALT_BYTES = 16
// 算法标识：写在存储串最前面，校验时先比对，为将来换算法（如 argon2）留下兼容判断点。
const SCHEME = 'scrypt'

/** 生成带随机盐的密码哈希，存储格式为 scrypt:salt:hash（十六进制）。 */
// 参数 password：明文密码（不要在此做 trim 或复杂度校验，保持「所见即所存」，否则登录会莫名失败）。
// 返回：scrypt:<saltHex>:<hashHex> 格式字符串，直接写入 staff.password_hash。
// 副作用：消耗 CPU（scrypt 故意慢）；同步实现会短暂阻塞事件循环，仅用于登录 / 改密等低频路径。
export function hashPassword(password: string): string {
  // 每次哈希都取新的随机盐：同一密码两次哈希结果不同，攻击者无法批量比对。
  const salt = randomBytes(SALT_BYTES)
  // scryptSync(明文, 盐, 输出长度)：默认参数下需要约 16MB 内存，足以抬高离线爆破成本。
  const derived = scryptSync(password, salt, KEY_LENGTH)
  // 拼成自描述格式：算法、盐、派生密钥都用十六进制编码，一行即可完整还原校验所需信息。
  return `${SCHEME}:${salt.toString('hex')}:${derived.toString('hex')}`
}

/** 以恒定时间比较密码与存储的哈希。 */
// 参数 password：用户提交的明文；stored：库里存的 scrypt:salt:hash 串。
// 返回：是否匹配。任何格式异常都返回 false（不抛错），避免「存储损坏」被放大成 500。
// 安全性：先用存储里的盐与长度重新派生，再恒定时间比较；长度不等则直接失败。
export function verifyPassword(password: string, stored: string): boolean {
  // 按冒号拆成三段；段数不足时对应变量为 undefined，由下一行统一判空。
  const [scheme, saltHex, hashHex] = stored.split(':')
  // 算法标识不匹配（旧格式 / 被篡改），或缺少盐 / 哈希：直接判定失败。
  if (scheme !== SCHEME || !saltHex || !hashHex) {
    // 不进入派生流程，避免对脏数据做无意义的 CPU 消耗。
    return false
  }
  // 十六进制解码出盐。
  const salt = Buffer.from(saltHex, 'hex')
  // 解码出期望哈希；用它自身的长度作为派生长度，兼容历史上不同 KEY_LENGTH 的记录。
  const expected = Buffer.from(hashHex, 'hex')
  // 解码结果为空说明十六进制串非法（含非 hex 字符会被截断）。
  if (salt.length === 0 || expected.length === 0) {
    // 判失败，避免用空盐调用 scryptSync。
    return false
  }
  // 用同一个盐与同样的输出长度重新派生候选哈希。
  const actual = scryptSync(password, salt, expected.length)
  // 长度必须一致（timingSafeEqual 对不等长会抛错）；一致时做恒定时间比较，避免时序侧信道。
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}
