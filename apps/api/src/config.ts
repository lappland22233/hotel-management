import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * 运行环境配置。
 * 本地开发可从 apps/api/.env 读取，生产通过进程环境变量注入。
 */
const envFile = resolve(process.cwd(), '.env')
if (existsSync(envFile)) {
  process.loadEnvFile(envFile)
}

function readInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') {
    return fallback
  }
  const value = Number(raw)
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`环境变量 ${name} 必须是 ${min} 到 ${max} 之间的整数`)
  }
  return value
}

/**
 * 读取逗号分隔的来源白名单（开发代理或已知前置域名）。
 * 每一项必须是 http/https 的「来源」形式：协议 + 主机 [+ 端口]，
 * 不允许路径、查询串、片段或末尾斜杠；非法值直接抛错，避免静默失效。
 */
function readTrustedOrigins(name: string): string[] {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') {
    return []
  }
  const origins = new Set<string>()
  for (const item of raw.split(',')) {
    const value = item.trim()
    if (value === '') {
      continue
    }
    let parsed: URL
    try {
      parsed = new URL(value)
    } catch {
      throw new Error(`环境变量 ${name} 的取值不是合法的 URL 来源：${value}`)
    }
    const isHttp = parsed.protocol === 'http:' || parsed.protocol === 'https:'
    const isOriginForm =
      parsed.host !== '' &&
      parsed.pathname === '/' &&
      parsed.search === '' &&
      parsed.hash === '' &&
      parsed.username === '' &&
      parsed.password === '' &&
      !value.endsWith('/')
    if (!isHttp || !isOriginForm) {
      throw new Error(
        `环境变量 ${name} 的取值必须是 http/https 来源形式（协议+主机[+端口]，不能带路径、查询或末尾斜杠）：${value}`,
      )
    }
    // 统一以 URL 规范化后的来源存储，比较时大小写才一致
    origins.add(parsed.origin)
  }
  return [...origins]
}

const hotelTimeZone = process.env.HOTEL_TIME_ZONE?.trim() || 'Asia/Shanghai'

try {
  new Intl.DateTimeFormat('en-CA', { timeZone: hotelTimeZone }).format(new Date())
} catch {
  throw new Error(`环境变量 HOTEL_TIME_ZONE 不是有效的 IANA 时区：${hotelTimeZone}`)
}

export const config = {
  port: readInt('PORT', 3000, 1, 65_535),
  hotelTimeZone,
  databaseFile: resolve(process.env.DATABASE_FILE?.trim() || './data/hotel.sqlite'),
  sessionTtlHours: readInt('SESSION_TTL_HOURS', 8, 1, 168),
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  trustProxy: process.env.TRUST_PROXY === 'true',
  /**
   * 可信来源白名单，仅用于开发代理或已知前置域名。
   * 同源部署无需配置；留空即只接受与 Host 严格同源的写请求。
   */
  trustedOrigins: readTrustedOrigins('TRUSTED_ORIGINS'),
  /** 会话 Cookie 名称 */
  sessionCookieName: 'hotel_session',
  /**
   * 找回密码的本地调试通道，默认关闭。
   *
   * 生产环境没有交付渠道（不发邮件/短信），因此默认 `delivery: 'unavailable'`，
   * 由门店经理或运维管理员协助重置；只有显式打开本开关且非生产环境才返回 `devToken`。
   */
  passwordResetDevToken: process.env.PASSWORD_RESET_DEV_TOKEN?.trim().toLowerCase() === 'true',
} as const
