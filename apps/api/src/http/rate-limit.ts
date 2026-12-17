/**
 * 模块职责（http/rate-limit.ts）：登录与找回密码的内存限流。
 *
 * 目标：抵御密码爆破。策略是「按维度累计失败次数，超过阈值后在窗口内拒绝」；
 * 只统计失败（登录成功会 reset），避免把正常用户误伤。
 *
 * 限流维度由调用方拼 key，通常是「客户端 IP + 账号」：
 * - 带 IP：挡住单机撞库多个账号；
 * - 带账号：挡住分布式对单个账号的爆破。
 *
 * 已知局限（首版接受）：计数存在进程内存，多实例部署或进程重启后失效；
 * 横向扩容时必须换成 Redis 等共享存储，否则限流形同虚设。
 */
/**
 * 登录限流：内存计数，按「客户端 IP + 账号」维度限制失败次数。
 * 单个进程部署即可满足首版；多实例部署需换成共享存储。
 */
// Attempt：某个限流 key 的失败累计状态。
interface Attempt {
  // 当前窗口内累计的失败次数。
  failures: number
  // 窗口重置的绝对时间戳（毫秒）；到达该时刻后计数作废。
  resetAt: number
}

// 通用限流实现：登录与找回密码各 new 一个实例（见文件底部），两条链路的计数互不干扰。
// 时间通过参数 now 注入（默认 Date.now()），便于测试固定时间，避免用假定时器。
export class LoginRateLimiter {
  // 计数表：key → 该 key 的失败状态。key 由调用方拼装（如 `${ip}:${username}`）。
  private readonly attempts = new Map<string, Attempt>()
  // 阈值：失败次数达到该值即开始拒绝。
  private readonly maxFailures: number
  // 窗口长度（毫秒）：从第一次失败起算，窗口结束后计数清零。
  private readonly windowMs: number

  // 参数默认值 5 次 / 5 分钟：「防爆破」与「正常用户手误」之间的折中。
  constructor(maxFailures = 5, windowMs = 5 * 60 * 1000) {
    // 复制到只读字段：运行期无法改阈值，避免被误改后悄悄放开限制。
    this.maxFailures = maxFailures
    // 窗口长度同样在构造时固化。
    this.windowMs = windowMs
  }

  /** 返回需要等待的秒数；未超限返回 null。 */
  // 参数 key：限流维度字符串；now：当前时间（可注入，便于测试）。
  // 返回：已达阈值 → 距窗口重置的剩余秒数（≥1）；未达阈值或无记录 → null（表示可以继续尝试）。
  // 副作用：顺手清理已过期的记录，避免 Map 无限增长。
  retryAfterSeconds(key: string, now = Date.now()): number | null {
    // 取出该 key 的失败状态。
    const attempt = this.attempts.get(key)
    // 从未失败过：不限流。
    if (!attempt) {
      // 无记录即放行。
      return null
    }
    // 窗口已过期：这条记录不再有效。
    if (attempt.resetAt <= now) {
      // 惰性删除，防止长期运行后 Map 堆积（不必额外起定时清理任务）。
      this.attempts.delete(key)
      // 窗口已重置，等同于从未失败。
      return null
    }
    // 未达阈值：还有剩余尝试次数，不返回等待时间。
    if (attempt.failures < this.maxFailures) {
      // 放行。
      return null
    }
    // 已达阈值：剩余毫秒向上取整为秒，并保证至少 1 秒（返回 0 会让客户端立刻重试）。
    return Math.max(1, Math.ceil((attempt.resetAt - now) / 1000))
  }

  // 记录一次失败。参数 key：限流维度；now：当前时间（可注入）。
  // 副作用：可能新建或递增内存计数；不写库、不返回结果。
  // 调用约定：只在认证失败时调用；成功时应调 reset 清空，避免正常用户被历史失败拖累。
  recordFailure(key: string, now = Date.now()): void {
    // 先看是否已有有效窗口。
    const attempt = this.attempts.get(key)
    // 无记录，或记录已过期：开启一个新窗口。
    if (!attempt || attempt.resetAt <= now) {
      // 本次失败计为 1 次，窗口从现在起算 windowMs。
      this.attempts.set(key, { failures: 1, resetAt: now + this.windowMs })
      // 新建完成，直接返回。
      return
    }
    // 仍在窗口内：累加失败次数（对象是引用，直接自增即可）。
    attempt.failures += 1
  }

  // 清空某个 key 的计数：登录 / 找回密码成功后调用。
  reset(key: string): void {
    // 删除该 key 的记录；key 不存在时删除是无害的。
    this.attempts.delete(key)
  }

  // 清空全部计数：仅用于测试与运维手动解除限制，业务代码不应调用。
  clear(): void {
    // 清空整张计数表。
    this.attempts.clear()
  }
}

// 登录接口的全局单例：使用构造器默认参数（5 次 / 5 分钟），所有登录请求共用这一张计数表。
export const loginRateLimiter = new LoginRateLimiter()

/**
 * 找回密码限流：每个「IP + 账号」5 次 / 5 分钟。
 *
 * 与登录计数器分开实例化，避免两条链路的计数互相污染：
 * 找回密码是公开接口，即使账号不存在也会计数（否则计数本身就能用来枚举账号）。
 */
// 显式写出 5 与 5 * 60 * 1000（而不是依赖默认值）：这是对外承诺的阈值，改默认值不应意外改变公开接口的策略。
export const passwordResetRateLimiter = new LoginRateLimiter(5, 5 * 60 * 1000)
