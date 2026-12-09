/**
 * 幂等键生成。
 * 契约要求新建预订、取消、入住和退房携带 `Idempotency-Key`：
 * 一次业务提交生成一个键；网络重试复用同一个键；用户修改表单后发起新操作必须换新键。
 * 不要为每次 fetch 重试重新生成，否则会重复提交业务。
 */

let fallbackCounter = 0

function fallbackKey(): string {
  fallbackCounter += 1
  const random = Math.random().toString(36).slice(2, 10)
  return `idem-${Date.now().toString(36)}-${fallbackCounter.toString(36)}-${random}`
}

/** 生成一个新的幂等键；`crypto.randomUUID` 不可用时回退到时间戳 + 随机串 */
export function newIdempotencyKey(): string {
  const cryptoApi = globalThis.crypto as Crypto | undefined
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    try {
      return cryptoApi.randomUUID()
    } catch {
      // 某些环境在非安全上下文下会抛错，走回退分支
    }
  }
  return fallbackKey()
}

/**
 * 幂等键闸门：同一业务内容复用同一个键，内容变化后自动换新键。
 * 用法：一次业务动作（如取消预订）点击时取键；网络失败后用户重试同一动作复用该键；
 * 用户改动表单或切换到另一条记录则换新键。
 */
export function createIdempotencyGate(): (signature: string) => string {
  let lastSignature: string | null = null
  let lastKey: string | null = null
  return (signature: string): string => {
    if (lastKey === null || lastSignature !== signature) {
      lastKey = newIdempotencyKey()
      lastSignature = signature
    }
    return lastKey
  }
}
