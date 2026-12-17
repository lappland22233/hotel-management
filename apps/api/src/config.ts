/*
 * 模块职责：集中解析并校验运行环境配置，对外暴露只读的 `config` 常量。
 *
 * 设计要点：
 * - 「未配置」与「配置错误」严格区分：未配置时用有业务含义的默认值，
 *   配置了但非法（端口越界、时区不存在、来源格式不对）立即抛错，
 *   让部署错误在进程启动阶段暴露，而不是在营业中出现诡异行为。
 * - 所有取值在模块加载时固化一次（`as const`），运行期不再变化，
 *   因此可以安全地被各处 import 且不受测试中途改环境变量影响。
 */

// 用于探测 .env 文件是否存在，避免在纯环境变量注入的生产环境产生误报
import { existsSync } from 'node:fs'
// 把相对路径解析成绝对路径：数据库文件路径必须与当前工作目录无关地稳定
import { resolve } from 'node:path'

/**
 * 运行环境配置。
 * 本地开发可从 apps/api/.env 读取，生产通过进程环境变量注入。
 */
const envFile = resolve(process.cwd(), '.env')
// 本地开发体验：存在 .env 就加载它，省去每次手工 export（生产通常无此文件，故先判断）
if (existsSync(envFile)) {
  // Node 内置的 .env 解析（不引入 dotenv 依赖）；已存在的进程环境变量优先级更高
  process.loadEnvFile(envFile)
}

/**
 * 读取整数型环境变量并做区间校验。
 *
 * @param name 环境变量名，仅用于错误信息定位
 * @param fallback 未设置或为空串时使用的默认值（保留旧口径的默认行为）
 * @param min 允许的最小值（含）
 * @param max 允许的最大值（含）
 * @returns 校验通过的整数
 * @throws 取值不是整数或超出 [min, max] 时抛错，避免把非法配置带进运行期
 *
 * 说明：把「空串」等同未配置，是因为 `.env` 里留空键很常见，
 * 若把空串当成 0 会导致端口/超时出现难以排查的异常值。
 */
function readInt(name: string, fallback: number, min: number, max: number): number {
  // 读取原始字符串；未配置时为 undefined
  const raw = process.env[name]
  // 未配置或只是空白：回落到默认值（视为「没打算覆盖」）
  if (raw === undefined || raw.trim() === '') {
    // 返回默认值，不视为错误
    return fallback
  }
  // 显式配置了就必须是合法整数：Number('12abc') 得到 NaN，会被下面的判断拦下
  const value = Number(raw)
  // 三重校验：必须是整数（排除 3.5、NaN、Infinity）且落在允许区间内
  if (!Number.isInteger(value) || value < min || value > max) {
    // 报错信息带上变量名与区间，方便运维直接定位是哪一项配错
    throw new Error(`环境变量 ${name} 必须是 ${min} 到 ${max} 之间的整数`)
  }
  // 校验通过，返回规范化后的整数
  return value
}

/**
 * 读取逗号分隔的来源白名单（开发代理或已知前置域名）。
 * 每一项必须是 http/https 的「来源」形式：协议 + 主机 [+ 端口]，
 * 不允许路径、查询串、片段或末尾斜杠；非法值直接抛错，避免静默失效。
 *
 * @param name 环境变量名
 * @returns 去重后的来源字符串数组（URL 规范化后的 origin）
 * @throws 任一项不是合法 URL，或不是「来源」形式时抛错
 *
 * 为什么这么严格：该白名单用于 CSRF/跨源写请求校验，
 * 若允许带路径的写法，实际比较时会永远不相等，等于静默关闭保护。
 */
function readTrustedOrigins(name: string): string[] {
  // 读取原始配置字符串
  const raw = process.env[name]
  // 未配置或全空白：返回空数组，表示「只接受与 Host 严格同源的写请求」
  if (raw === undefined || raw.trim() === '') {
    // 同源部署无需白名单，空数组是合法且安全的默认
    return []
  }
  // 用 Set 去重：同一来源写两次（如大小写不同）不应产生重复项
  const origins = new Set<string>()
  // 逗号分隔逐项解析，便于在 .env 中追加多个代理域名
  for (const item of raw.split(',')) {
    // 去掉首尾空白，容忍 `a, b` 这类书写习惯
    const value = item.trim()
    // 跳过空项（如末尾多写了一个逗号），不视为配置错误
    if (value === '') {
      // 继续处理下一项
      continue
    }
    // 声明解析结果，便于在 try 之外复用
    let parsed: URL
    // 用 URL 构造器解析，非法 URL 会抛 TypeError
    try {
      // 解析原始字符串（不基于 base，强制要求写完整来源）
      parsed = new URL(value)
    } catch {
      // 不是合法 URL：直接报错并回显原始值，便于运维改正
      throw new Error(`环境变量 ${name} 的取值不是合法的 URL 来源：${value}`)
    }
    // 只允许 http/https：file:/javascript: 之类的协议不应出现在来源白名单中
    const isHttp = parsed.protocol === 'http:' || parsed.protocol === 'https:'
    // 「来源形式」判定：有主机、无路径、无查询、无片段、无用户信息、原串不以 / 结尾
    const isOriginForm =
      // 必须有主机名（排除不出网的空 host）
      parsed.host !== '' &&
      // URL 会把空路径规范成 '/'，超出此值说明原始串带了路径
      parsed.pathname === '/' &&
      // 不允许查询串
      parsed.search === '' &&
      // 不允许片段
      parsed.hash === '' &&
      // 不允许内嵌用户名（凭证不应写进白名单）
      parsed.username === '' &&
      // 不允许内嵌密码
      parsed.password === '' &&
      // 末尾斜杠虽会被 URL 规范掉，但说明书写不规范，按错误处理以统一口径
      !value.endsWith('/')
    // 协议或格式任一不合规即报错，避免白名单静默失效
    if (!isHttp || !isOriginForm) {
      // 错误信息说明正确写法：协议 + 主机 [+ 端口]，不带路径/查询/末尾斜杠
      throw new Error(
        `环境变量 ${name} 的取值必须是 http/https 来源形式（协议+主机[+端口]，不能带路径、查询或末尾斜杠）：${value}`,
      )
    }
    // 统一以 URL 规范化后的来源存储，比较时大小写才一致
    origins.add(parsed.origin)
  }
  // 展开成数组，供后续按引用比较/遍历
  return [...origins]
}

/**
 * 门店营业时区（IANA 名称）。
 * 用于「今天」的判定、入住日期回填与跨时区门店的本地日期换算；
 * 未配置时默认 Asia/Shanghai（项目主要面向国内门店）。
 */
const hotelTimeZone = process.env.HOTEL_TIME_ZONE?.trim() || 'Asia/Shanghai'

// 启动期时区自检：非法 IANA 时区会让所有日期计算失去意义，必须尽早失败
try {
  // 用一次真实格式化验证时区是否被当前运行环境（ICU 数据）接受
  new Intl.DateTimeFormat('en-CA', { timeZone: hotelTimeZone }).format(new Date())
} catch {
  // 时区名拼写错误（如 Asia/Shangai）在此处抛错，避免房态日期整体错位
  throw new Error(`环境变量 HOTEL_TIME_ZONE 不是有效的 IANA 时区：${hotelTimeZone}`)
}

/**
 * 全局只读配置对象。
 * 各字段在模块加载时一次性解析完成：后续读取不存在二次解析与不一致风险，
 * 测试也无法通过中途改环境变量影响已加载的配置。
 */
export const config = {
  // HTTP 监听端口；1~65535 之外的取值没有意义，直接拒绝
  port: readInt('PORT', 3000, 1, 65_535),
  // 门店营业时区，供「今天」判定、入住日期回填等日期计算使用
  hotelTimeZone,
  // SQLite 数据库文件绝对路径；默认落在进程工作目录下的 data/hotel.sqlite
  databaseFile: resolve(process.env.DATABASE_FILE?.trim() || './data/hotel.sqlite'),
  // 会话有效期（小时）：1~168（最长 7 天），过期会话由启动时清理任务回收
  sessionTtlHours: readInt('SESSION_TTL_HOURS', 8, 1, 168),
  // 会话 Cookie 是否带 Secure 标记：仅 HTTPS（或本地 https 代理）部署时应打开
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  // 是否信任一层反向代理：影响 req.ip 与协议还原，仅在代理之后部署时打开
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
  // 冻结对象类型：任何配置项在运行期被意外赋值都会在编译期报错
} as const
