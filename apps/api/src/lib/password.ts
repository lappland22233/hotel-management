import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

const KEY_LENGTH = 64
const SALT_BYTES = 16
const SCHEME = 'scrypt'

/** 生成带随机盐的密码哈希，存储格式为 scrypt:salt:hash（十六进制）。 */
export function hashPassword(password: string): string {
  const salt = randomBytes(SALT_BYTES)
  const derived = scryptSync(password, salt, KEY_LENGTH)
  return `${SCHEME}:${salt.toString('hex')}:${derived.toString('hex')}`
}

/** 以恒定时间比较密码与存储的哈希。 */
export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, saltHex, hashHex] = stored.split(':')
  if (scheme !== SCHEME || !saltHex || !hashHex) {
    return false
  }
  const salt = Buffer.from(saltHex, 'hex')
  const expected = Buffer.from(hashHex, 'hex')
  if (salt.length === 0 || expected.length === 0) {
    return false
  }
  const actual = scryptSync(password, salt, expected.length)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}
