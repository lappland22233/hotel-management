/**
 * 幂等键生成。
 * 契约要求新建预订、取消、入住和退房携带 `Idempotency-Key`：
 * 一次业务提交生成一个键；网络重试复用同一个键；用户修改表单后发起新操作必须换新键。
 * 不要为每次 fetch 重试重新生成，否则会重复提交业务。
 */

/*
 * 模块补充说明（admin/api/idempotency.ts）：
 * 1. newIdempotencyKey：优先用 crypto.randomUUID 生成强随机键，环境不支持时回退到
 *    「时间戳 + 自增计数 + 随机串」，保证同一页面会话内不重复；
 * 2. createIdempotencyGate：把「键」与「业务内容签名」绑定——签名不变就复用键（支持网络重试），
 *    签名变化就换新键（用户改了表单/换了记录），避免把两次不同业务误当成同一次重放；
 * 3. 生命周期约定：业务提交成功后必须调用 reset()，否则下一次相同内容的提交会复用旧键，
 *    服务端会把它当重放而不再创建记录。
 */
// 回退方案的自增计数器：同毫秒内多次生成时用于区分，避免随机串碰撞导致键重复
let fallbackCounter = 0

// 回退键生成：时间戳 + 计数 + 随机串，兼具单调性与一定随机性，仅在无 crypto.randomUUID 时使用
function fallbackKey(): string {
  // 计数自增，保证同一毫秒内连续调用也不会拿到相同键
  fallbackCounter += 1
  // 取 8 位 36 进制随机串，进一步降低碰撞概率
  const random = Math.random().toString(36).slice(2, 10)
  // 拼装可读且足够唯一的键：idem-<时间戳36进制>-<计数36进制>-<随机串>
  return `idem-${Date.now().toString(36)}-${fallbackCounter.toString(36)}-${random}`
}

/** 生成一个新的幂等键；`crypto.randomUUID` 不可用时回退到时间戳 + 随机串 */
// 返回一个字符串键，调用方放入请求头 Idempotency-Key
export function newIdempotencyKey(): string {
  // 读取全局 crypto；非浏览器/旧环境可能为 undefined，故保留 undefined 可能
  const cryptoApi = globalThis.crypto as Crypto | undefined
  // 能力探测：只有存在且支持 randomUUID 才走标准实现
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    // randomUUID 在极少数环境（非安全上下文）仍会抛错，需要兜住
    try {
      // 返回标准 UUID v4，碰撞概率可忽略
      return cryptoApi.randomUUID()
    } catch {
      // 某些环境在非安全上下文下会抛错，走回退分支
    }
  }
  // 回退到时间戳 + 计数 + 随机串的实现
  return fallbackKey()
}

/**
 * 幂等键闸门：同一业务内容复用同一个键，内容变化后自动换新键。
 * 用法：一次业务动作（如取消预订）点击时取键；网络失败后用户重试同一动作复用该键；
 * 用户改动表单或切换到另一条记录则换新键。
 *
 * 生命周期约定：**业务提交成功后必须调用 `reset()`**，否则下一次同内容的提交会命中上次的键，
 * 服务端会把它当成同一次重放而不再创建新记录。只有「同一次提交的网络重试」才复用键。
 */
// 闸门接口：可像函数一样调用取键，并附带 reset 方法清空状态
export interface IdempotencyGate {
  /** 取当前业务动作的键；签名变化时自动换新键 */
  // signature 通常由「接口名 + 记录 ID + 表单关键字段」拼成，用于识别是否同一业务内容
  (signature: string): string
  /** 丢弃当前签名与键，下一次取键必然是新的（业务提交成功后调用） */
  // 无参无返回，仅重置内部状态
  reset(): void
}

/** 创建一个幂等键闸门；需要「每次打开表单都从零开始」时直接重新调用本函数 */
// 返回一个带 reset 的函数对象；闭包内的两个变量即闸门的全部状态
export function createIdempotencyGate(): IdempotencyGate {
  // 上一次使用的业务签名；null 表示尚未生成过键
  let lastSignature: string | null = null
  // 上一次生成的幂等键；与 lastSignature 配对使用
  let lastKey: string | null = null
  // 用函数对象承载「取键」行为：签名相同则复用，签名变化则换新键
  const gate = ((signature: string): string => {
    // 首次调用或业务内容已变化：必须生成新键，避免把新业务当成旧请求的重放
    if (lastKey === null || lastSignature !== signature) {
      // 生成新键
      lastKey = newIdempotencyKey()
      // 记录本次签名，作为后续「是否同一业务」的判断依据
      lastSignature = signature
    }
    // 返回当前键（可能是刚生成的，也可能是复用的）
    return lastKey
  }) as IdempotencyGate
  // 挂上 reset 方法：清空签名与键，使下一次调用必然生成新键
  gate.reset = (): void => {
    // 清空签名
    lastSignature = null
    // 清空键（与签名同时清空，保证状态一致）
    lastKey = null
  }
  // 返回可调用的闸门对象
  return gate
}
