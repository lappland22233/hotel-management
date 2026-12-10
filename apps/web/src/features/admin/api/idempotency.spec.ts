/**
 * 幂等键生成测试。
 * 契约要求一次业务提交一个键，网络重试复用，改表单后换新键。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createIdempotencyGate, newIdempotencyKey } from './idempotency'

describe('newIdempotencyKey', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('每次调用都返回新的非空字符串', () => {
    const first = newIdempotencyKey()
    const second = newIdempotencyKey()
    expect(typeof first).toBe('string')
    expect(first.length).toBeGreaterThan(0)
    expect(first).not.toBe(second)
  })

  it('优先使用 crypto.randomUUID', () => {
    const uuid = '11111111-2222-3333-4444-555555555555'
    vi.stubGlobal('crypto', { randomUUID: () => uuid })
    expect(newIdempotencyKey()).toBe(uuid)
  })

  it('randomUUID 抛错时回退且仍唯一', () => {
    vi.stubGlobal('crypto', {
      randomUUID: () => {
        throw new Error('insecure context')
      },
    })
    const first = newIdempotencyKey()
    const second = newIdempotencyKey()
    expect(first.startsWith('idem-')).toBe(true)
    expect(first).not.toBe(second)
  })

  it('缺少 crypto 时回退', () => {
    vi.stubGlobal('crypto', undefined)
    expect(newIdempotencyKey().startsWith('idem-')).toBe(true)
  })
})

describe('createIdempotencyGate', () => {
  it('同一签名复用同一个键', () => {
    const gate = createIdempotencyGate()
    const first = gate('cancel:1')
    expect(gate('cancel:1')).toBe(first)
    expect(gate('cancel:1')).toBe(first)
  })

  it('签名变化后换新键', () => {
    const gate = createIdempotencyGate()
    const first = gate('cancel:1')
    const second = gate('cancel:2')
    expect(second).not.toBe(first)
    // 回到旧签名仍使用新键，不复用历史键
    expect(gate('cancel:2')).toBe(second)
  })

  it('reset 后即使签名相同也会换新键', () => {
    const gate = createIdempotencyGate()
    const first = gate('create:{"roomTypeId":"rt-1"}')
    expect(gate('create:{"roomTypeId":"rt-1"}')).toBe(first)

    // 业务提交成功后调用 reset：同一份内容的下一单必须换新键，否则会被当成重放
    gate.reset()
    const afterReset = gate('create:{"roomTypeId":"rt-1"}')
    expect(afterReset).not.toBe(first)

    // reset 之后同一内容的重试仍然复用 reset 后的新键
    expect(gate('create:{"roomTypeId":"rt-1"}')).toBe(afterReset)
  })

  it('每次新建闸门都从零开始', () => {
    const first = createIdempotencyGate()('cancel:1')
    const second = createIdempotencyGate()('cancel:1')
    expect(second).not.toBe(first)
  })
})
