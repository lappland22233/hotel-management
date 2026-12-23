/*
 * 【测试目标详述】幂等键工具（idempotency.ts）的契约：
 * 1) newIdempotencyKey：每次调用生成新的非空字符串；优先使用 crypto.randomUUID；
 *    在没有 crypto 或 randomUUID 抛错（非安全上下文）时回退到自研前缀 idem- 的键，且仍保证唯一；
 * 2) createIdempotencyGate：以「业务签名」为粒度的键闸门——同一签名复用同一个键（支持网络重试），
 *    签名变化立即换新键，reset（提交成功后调用）后即使签名相同也换新键，防止被服务端当成重放。
 */
/**
 * 幂等键生成测试。
 * 契约要求一次业务提交一个键，网络重试复用，改表单后换新键。
 */
// 引入 vitest 原语与 vi（替换全局 crypto 模拟不同运行环境）
import { afterEach, describe, expect, it, vi } from 'vitest'

// 导入被测的键生成函数与闸门工厂
import { createIdempotencyGate, newIdempotencyKey } from './idempotency'

// 分组：底层键生成
describe('newIdempotencyKey', () => {
  // 每个用例后清理对全局 crypto 的替换，避免真实 crypto 被永久移除
  afterEach(() => {
    // 还原所有 vi.stubGlobal 替换
    vi.unstubAllGlobals()
  })

  // 用例：每次调用都返回新的非空字符串，这是幂等键的基本要求
  it('每次调用都返回新的非空字符串', () => {
    // 第一次生成
    const first = newIdempotencyKey()
    // 第二次生成
    const second = newIdempotencyKey()
    // 断言：类型为字符串，可直接放进 HTTP 头
    expect(typeof first).toBe('string')
    // 断言：长度大于 0，服务端不会把空键当成有效去重依据
    expect(first.length).toBeGreaterThan(0)
    // 断言：两次结果不同，否则重试会被误判为同一次提交
    expect(first).not.toBe(second)
  })

  // 用例：优先使用平台自带的 crypto.randomUUID（真随机、无需额外实现）
  it('优先使用 crypto.randomUUID', () => {
    // 固定的 UUID 便于断言透传
    const uuid = '11111111-2222-3333-4444-555555555555'
    // 替换全局 crypto，只保留 randomUUID 方法
    vi.stubGlobal('crypto', { randomUUID: () => uuid })
    // 断言：生成结果就是 UUID 原值，说明优先走平台实现
    expect(newIdempotencyKey()).toBe(uuid)
  })

  // 用例：randomUUID 在非 HTTPS 环境会抛错，此时必须回退且仍保证唯一
  it('randomUUID 抛错时回退且仍唯一', () => {
    // 替换全局 crypto
    vi.stubGlobal('crypto', {
      // randomUUID 每次调用都抛错
      randomUUID: () => {
        // 模拟非安全上下文下浏览器禁用 randomUUID
        throw new Error('insecure context')
        // 结束方法定义
      },
      // 结束 crypto 桩
    })
    // 第一次回退生成
    const first = newIdempotencyKey()
    // 第二次回退生成
    const second = newIdempotencyKey()
    // 断言：回退实现带 idem- 前缀，便于日志里识别来源
    expect(first.startsWith('idem-')).toBe(true)
    // 断言：两次仍不重复，回退实现也必须保证唯一性
    expect(first).not.toBe(second)
  })

  // 用例：运行环境完全没有 crypto 时同样要能生成键
  it('缺少 crypto 时回退', () => {
    // 把 crypto 替换为 undefined，模拟老环境或测试环境缺失
    vi.stubGlobal('crypto', undefined)
    // 断言：回退键带 idem- 前缀，页面不会因缺少 API 而崩溃
    expect(newIdempotencyKey().startsWith('idem-')).toBe(true)
  })
})

// 分组：按业务签名复用的键闸门
describe('createIdempotencyGate', () => {
  // 用例：同一签名必须复用同一个键，这才是「网络重试不重复下单」的前提
  it('同一签名复用同一个键', () => {
    // 创建一个键闸门实例（通常一个表单对应一个闸门）
    const gate = createIdempotencyGate()
    // 第一次为签名 cancel:1 取键
    const first = gate('cancel:1')
    // 断言：同签名再取一次得到同一个键
    expect(gate('cancel:1')).toBe(first)
    // 断言：连续取仍然是同一个键，说明结果被缓存
    expect(gate('cancel:1')).toBe(first)
  })

  // 用例：签名变化（用户改了表单内容）后必须换新键
  it('签名变化后换新键', () => {
    // 创建键闸门
    const gate = createIdempotencyGate()
    // 为签名 cancel:1 取键
    const first = gate('cancel:1')
    // 签名变为 cancel:2（例如改成了另一笔预订）
    const second = gate('cancel:2')
    // 断言：新签名得到新键
    expect(second).not.toBe(first)
    // 回到旧签名仍使用新键，不复用历史键
    // 回到旧签名仍使用新键，不复用历史键
    // 断言：回到 cancel:2 仍是刚才那个新键，说明闸门只保留最近一次签名而非历史缓存
    expect(gate('cancel:2')).toBe(second)
  })

  // 用例：reset 后即使签名相同也换新键，防止提交成功后同一内容被当成重放
  it('reset 后即使签名相同也会换新键', () => {
    // 创建键闸门
    const gate = createIdempotencyGate()
    // 以新建预订的表单内容作为签名
    const first = gate('create:{"roomTypeId":"rt-1"}')
    // 断言：同一签名先复用同一个键
    expect(gate('create:{"roomTypeId":"rt-1"}')).toBe(first)

    // 业务提交成功后调用 reset：同一份内容的下一单必须换新键，否则会被当成重放
    // 业务提交成功后调用 reset：同一份内容的下一单必须换新键，否则会被当成重放
    // 提交成功后重置闸门，模拟「这一单已结束」
    gate.reset()
    // reset 后以完全相同的签名再取键
    const afterReset = gate('create:{"roomTypeId":"rt-1"}')
    // 断言：得到的是不同的新键，保证第二次下单会真正创建新预订
    expect(afterReset).not.toBe(first)

    // reset 之后同一内容的重试仍然复用 reset 后的新键
    // reset 之后同一内容的重试仍然复用 reset 后的新键
    // 断言：reset 后的重试复用 afterReset，兼顾「换新键」与「重试不重复」
    expect(gate('create:{"roomTypeId":"rt-1"}')).toBe(afterReset)
  })

  // 用例：每次新建闸门都从头开始，互不共享状态
  it('每次新建闸门都从零开始', () => {
    // 第一个闸门取键
    const first = createIdempotencyGate()('cancel:1')
    // 第二个独立闸门取同一签名
    const second = createIdempotencyGate()('cancel:1')
    // 断言：两个闸门互不影响，各自生成不同的键（不同表单/不同用户的隔离性）
    expect(second).not.toBe(first)
  })
})
