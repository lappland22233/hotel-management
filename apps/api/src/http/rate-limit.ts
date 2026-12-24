/**
 * 模块职责（http/rate-limit.ts）：登录与找回密码的限流计数（可注入存储）。
 *
 * 目标：抵御密码爆破。策略是「按维度累计失败次数，超过阈值后在窗口内拒绝」；
 * 只统计失败（登录成功会 reset），避免把正常用户误伤。
 *
 * 限流维度由调用方拼 key，通常是「客户端 IP + 账号」：
 * - 带 IP：挡住单机撞库多个账号；
 * - 带账号：挡住分布式对单个账号的爆破。
 *
 * 存储：生产使用 SQLite（`rate_limits` 表，见迁移 009）持久化计数，
 * 多实例部署与进程重启后仍然生效；测试可注入内存实现 MemoryRateLimitStore。
 * 表里只存 key 的 SHA-256 摘要，不落原始 IP / 账号。
 * 过期记录在读取或写入时惰性清理，不依赖后台定时任务。
 */
// 仅导入类型：SQLite 连接（由存储注入，避免限流器直接依赖全局单例）。
import type { DatabaseSync } from 'node:sqlite'
// SHA-256：限流 key 只以摘要形式交给存储，内存与数据库都不保存原始 IP / 账号。
import { createHash } from 'node:crypto'
// 数据库连接：生产 SQLite 存储默认从全局单例取连接。
import { getDb } from '../db/index.ts'

/** 某个限流 key 的失败累计状态（存储层读取结果）。 */
export interface RateLimitRecord {
  // 当前窗口内累计的失败次数。
  failures: number
  // 窗口重置的绝对时间戳（毫秒）；到达该时刻后计数作废。
  resetAt: number
}

/**
 * 限流计数存储接口。
 * 实现必须自行处理窗口过期语义（read 返回 undefined、increment 重开窗口），
 * 并且只接收哈希后的 key（不接触原始 IP / 账号）。
 */
export interface RateLimitStore {
  /** 读取某 key 的有效记录；不存在或已过期返回 undefined（可顺手清理过期行）。 */
  read(keyHash: string, now: number): RateLimitRecord | undefined
  /** 记录一次失败：无有效窗口则新建（失败 1 次，窗口从 now 起算），否则累加。 */
  increment(keyHash: string, now: number, windowMs: number): void
  /** 清空某 key 的计数（登录 / 找回密码成功后调用）。 */
  reset(keyHash: string): void
  /** 清空当前存储中的全部计数（仅用于测试与运维手动解除限制）。 */
  clear(): void
}

/**
 * 把限流维度字符串哈希为定长十六进制摘要。
 * 原始 key（含 IP / 账号）只在进程内短暂存在，数据库与共享存储都不落原文。
 */
export function hashRateLimitKey(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex')
}

/**
 * 内存存储：单实例计数，供测试与单进程临时场景使用。
 * 过期记录在 read 命中该 key 时惰性删除，避免 Map 无限增长。
 */
export class MemoryRateLimitStore implements RateLimitStore {
  // 计数表：key 的 SHA-256 摘要 → 失败状态。
  private readonly entries = new Map<string, RateLimitRecord>()

  /** 当前保留的记录条数（供测试断言惰性清理效果）。 */
  get size(): number {
    return this.entries.size
  }

  // 读取：过期则顺手删除并视为无记录；返回副本避免调用方改写内部状态。
  read(keyHash: string, now: number): RateLimitRecord | undefined {
    const record = this.entries.get(keyHash)
    if (!record) {
      return undefined
    }
    if (record.resetAt <= now) {
      // 惰性删除过期项，防止长期运行后 Map 堆积。
      this.entries.delete(keyHash)
      return undefined
    }
    return { failures: record.failures, resetAt: record.resetAt }
  }

  // 记录失败：无记录或已过期则开启新窗口，否则累加。
  increment(keyHash: string, now: number, windowMs: number): void {
    const record = this.entries.get(keyHash)
    if (!record || record.resetAt <= now) {
      this.entries.set(keyHash, { failures: 1, resetAt: now + windowMs })
      return
    }
    record.failures += 1
  }

  // 清空单个 key。
  reset(keyHash: string): void {
    this.entries.delete(keyHash)
  }

  // 清空全部。
  clear(): void {
    this.entries.clear()
  }
}

/**
 * SQLite 存储：计数落在 `rate_limits` 表，跨实例 / 进程重启共享。
 * - 每个实例绑定一个 scope（login / password_reset），两条链路互不干扰；
 * - 写入用单条 UPSERT 原子完成，读取为单条 SELECT；
 * - 过期行在读取自身或写入任意 key 时惰性删除。
 */
export class SqliteRateLimitStore implements RateLimitStore {
  // 本存储所属的限流链路（login / password_reset）。
  private readonly scope: string
  // 数据库连接提供者：默认全局单例，测试可注入独立连接。
  private readonly dbProvider: () => DatabaseSync

  // 构造：显式指定 scope，连接提供者默认取 getDb（延迟到实际读写时才建连）。
  constructor(scope: string, dbProvider: () => DatabaseSync = getDb) {
    this.scope = scope
    this.dbProvider = dbProvider
  }

  // 读取：命中已过期行时删除该行并返回 undefined。
  read(keyHash: string, now: number): RateLimitRecord | undefined {
    const db = this.dbProvider()
    const row = db
      .prepare('SELECT failures, reset_at FROM rate_limits WHERE scope = ? AND key_hash = ?')
      .get(this.scope, keyHash) as { failures: number | bigint; reset_at: number | bigint } | undefined
    if (!row) {
      return undefined
    }
    const resetAt = Number(row.reset_at)
    if (resetAt <= now) {
      // 惰性删除过期记录。
      // 只删仍然过期的行：另一连接若已重开窗口，不能把新计数一起删掉。
      db.prepare(
        'DELETE FROM rate_limits WHERE scope = ? AND key_hash = ? AND reset_at <= ?',
      ).run(this.scope, keyHash, now)
      return undefined
    }
    return { failures: Number(row.failures), resetAt }
  }

  // 记录失败：先清理过期行，再用单条 UPSERT 原子完成新建 / 累加 / 过期重开窗口。
  increment(keyHash: string, now: number, windowMs: number): void {
    const db = this.dbProvider()
    // 惰性清理：顺带删除所有已过期记录，避免表随时间无限增长。
    db.prepare('DELETE FROM rate_limits WHERE reset_at <= ?').run(now)
    const resetAt = now + windowMs
    // UPSERT 的 CASE 分支同时处理「并发下仍残留过期行」的情况：
    // reset_at <= now 时失败次数重置为 1、窗口重开；否则在原窗口内 +1。
    db.prepare(
      `INSERT INTO rate_limits (scope, key_hash, failures, reset_at)
       VALUES (?, ?, 1, ?)
       ON CONFLICT (scope, key_hash) DO UPDATE SET
         failures = CASE WHEN rate_limits.reset_at <= ? THEN 1 ELSE rate_limits.failures + 1 END,
         reset_at = CASE WHEN rate_limits.reset_at <= ? THEN ? ELSE rate_limits.reset_at END`,
    ).run(this.scope, keyHash, resetAt, now, now, resetAt)
  }

  // 清空单个 key（仅当前链路）。
  reset(keyHash: string): void {
    this.dbProvider()
      .prepare('DELETE FROM rate_limits WHERE scope = ? AND key_hash = ?')
      .run(this.scope, keyHash)
  }

  // 清空当前链路的全部 key；另一条链路的计数不受影响。
  clear(): void {
    this.dbProvider().prepare('DELETE FROM rate_limits WHERE scope = ?').run(this.scope)
  }
}

// 通用限流实现：登录与找回密码各 new 一个实例（见文件底部），两条链路的计数互不干扰。
// 时间通过参数 now 注入（默认 Date.now()），便于测试固定时间，避免用假定时器。
export class LoginRateLimiter {
  // 计数存储：默认内存实现，生产单例注入 SQLite 实现。
  private readonly store: RateLimitStore
  // 阈值：失败次数达到该值即开始拒绝。
  private readonly maxFailures: number
  // 窗口长度（毫秒）：从第一次失败起算，窗口结束后计数清零。
  private readonly windowMs: number

  // 参数默认值 5 次 / 5 分钟：「防爆破」与「正常用户手误」之间的折中。
  constructor(
    maxFailures = 5,
    windowMs = 5 * 60 * 1000,
    store: RateLimitStore = new MemoryRateLimitStore(),
  ) {
    // 复制到只读字段：运行期无法改阈值，避免被误改后悄悄放开限制。
    this.maxFailures = maxFailures
    // 窗口长度同样在构造时固化。
    this.windowMs = windowMs
    // 存储由调用方注入；未注入时使用内存实现（测试 / 单实例场景）。
    this.store = store
  }

  /** 返回需要等待的秒数；未超限返回 null。 */
  // 参数 key：限流维度字符串；now：当前时间（可注入，便于测试）。
  // 返回：已达阈值 → 距窗口重置的剩余秒数（≥1）；未达阈值或无记录 → null（表示可以继续尝试）。
  // 副作用：由存储顺手清理已过期的记录，避免无限增长。
  retryAfterSeconds(key: string, now = Date.now()): number | null {
    // 只把哈希后的 key 交给存储；读取时存储会清理过期记录。
    const attempt = this.store.read(hashRateLimitKey(key), now)
    // 从未失败过，或记录刚被清理：不限流。
    if (!attempt) {
      return null
    }
    // 防御性判断：注入的存储若未清理过期记录，这里仍按窗口过期放行。
    if (attempt.resetAt <= now) {
      return null
    }
    // 未达阈值：还有剩余尝试次数，不返回等待时间。
    if (attempt.failures < this.maxFailures) {
      return null
    }
    // 已达阈值：剩余毫秒向上取整为秒，并保证至少 1 秒（返回 0 会让客户端立刻重试）。
    return Math.max(1, Math.ceil((attempt.resetAt - now) / 1000))
  }

  // 记录一次失败。参数 key：限流维度；now：当前时间（可注入）。
  // 副作用：存储内新建或递增计数；不返回结果。
  // 调用约定：只在认证失败时调用；成功时应调 reset 清空，避免正常用户被历史失败拖累。
  recordFailure(key: string, now = Date.now()): void {
    // 存储按哈希后的 key 原子 upsert；过期窗口由存储的 increment 重开。
    this.store.increment(hashRateLimitKey(key), now, this.windowMs)
  }

  // 清空某个 key 的计数：登录 / 找回密码成功后调用。
  reset(key: string): void {
    // key 不存在时删除是无害的。
    this.store.reset(hashRateLimitKey(key))
  }

  // 清空当前实例对应存储的全部计数：仅用于测试与运维手动解除限制，业务代码不应调用。
  clear(): void {
    this.store.clear()
  }
}

// 登录接口的全局单例：5 次 / 5 分钟，计数持久化到 SQLite（scope=login）。
// 所有登录请求共用这一份计数，进程重启或多实例部署后仍生效。
export const loginRateLimiter = new LoginRateLimiter(
  5,
  5 * 60 * 1000,
  new SqliteRateLimitStore('login'),
)

/**
 * 找回密码限流：每个「IP + 账号」5 次 / 5 分钟。
 *
 * 与登录计数器分开实例化并使用独立 scope（password_reset），避免两条链路的计数互相污染：
 * 找回密码是公开接口，即使账号不存在也会计数（否则计数本身就能用来枚举账号）。
 */
// 显式写出 5 与 5 * 60 * 1000（而不是依赖默认值）：这是对外承诺的阈值，改默认值不应意外改变公开接口的策略。
export const passwordResetRateLimiter = new LoginRateLimiter(
  5,
  5 * 60 * 1000,
  new SqliteRateLimitStore('password_reset'),
)
