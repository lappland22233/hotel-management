/**
 * 登录限流：内存计数，按「客户端 IP + 账号」维度限制失败次数。
 * 单个进程部署即可满足首版；多实例部署需换成共享存储。
 */
interface Attempt {
  failures: number
  resetAt: number
}

export class LoginRateLimiter {
  private readonly attempts = new Map<string, Attempt>()
  private readonly maxFailures: number
  private readonly windowMs: number

  constructor(maxFailures = 5, windowMs = 5 * 60 * 1000) {
    this.maxFailures = maxFailures
    this.windowMs = windowMs
  }

  /** 返回需要等待的秒数；未超限返回 null。 */
  retryAfterSeconds(key: string, now = Date.now()): number | null {
    const attempt = this.attempts.get(key)
    if (!attempt) {
      return null
    }
    if (attempt.resetAt <= now) {
      this.attempts.delete(key)
      return null
    }
    if (attempt.failures < this.maxFailures) {
      return null
    }
    return Math.max(1, Math.ceil((attempt.resetAt - now) / 1000))
  }

  recordFailure(key: string, now = Date.now()): void {
    const attempt = this.attempts.get(key)
    if (!attempt || attempt.resetAt <= now) {
      this.attempts.set(key, { failures: 1, resetAt: now + this.windowMs })
      return
    }
    attempt.failures += 1
  }

  reset(key: string): void {
    this.attempts.delete(key)
  }

  clear(): void {
    this.attempts.clear()
  }
}

export const loginRateLimiter = new LoginRateLimiter()
