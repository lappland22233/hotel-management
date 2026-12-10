/**
 * 重置密码页测试。
 * 覆盖：从查询串预填账号与令牌、成功后跳登录、失败一律提示「令牌无效或已过期」。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import ElementPlus from 'element-plus'

import ResetPasswordView from './ResetPasswordView.vue'

const mocks = vi.hoisted(() => ({
  route: { query: {} as Record<string, unknown> },
  replace: vi.fn(async () => undefined),
}))

vi.mock('vue-router', () => ({
  useRoute: () => mocks.route,
  useRouter: () => ({ replace: mocks.replace, push: mocks.replace }),
}))

const global = { plugins: [ElementPlus] }

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => body,
  } as unknown as Response
}

function emptyResponse(status = 204): Response {
  return {
    ok: true,
    status,
    headers: new Headers(),
    json: async () => {
      throw new SyntaxError('no body')
    },
  } as unknown as Response
}

async function fillPasswords(wrapper: VueWrapper, password: string, confirm: string) {
  await wrapper.find('input[placeholder="请输入新密码"]').setValue(password)
  await wrapper.find('input[placeholder="请再次输入新密码"]').setValue(confirm)
}

async function submit(wrapper: VueWrapper): Promise<void> {
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  await new Promise((resolve) => setTimeout(resolve, 150))
  await flushPromises()
}

beforeEach(() => {
  mocks.route.query = { username: 'front', token: 'tok-1' }
  mocks.replace.mockClear()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ResetPasswordView', () => {
  it('从查询串预填账号与令牌，提交后跳转登录页', async () => {
    const fetchMock = vi.fn(async () => emptyResponse())
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mount(ResetPasswordView, { global })
    await flushPromises()

    const username = wrapper.find('input[placeholder="请输入员工账号"]')
    const token = wrapper.find('input[placeholder="请输入重置令牌"]')
    expect((username.element as HTMLInputElement).value).toBe('front')
    expect((token.element as HTMLInputElement).value).toBe('tok-1')

    await fillPasswords(wrapper, 'new-secret', 'new-secret')
    await submit(wrapper)

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toContain('/auth/password-reset/confirm')
    expect(JSON.parse(String(init.body))).toEqual({
      username: 'front',
      token: 'tok-1',
      password: 'new-secret',
    })
    expect(mocks.replace).toHaveBeenCalledWith('/login')
  })

  it('令牌失效时统一提示「令牌无效或已过期」', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ code: 'VALIDATION_ERROR', message: 'token expired' }, 400)),
    )

    const wrapper = mount(ResetPasswordView, { global })
    await flushPromises()
    await fillPasswords(wrapper, 'new-secret', 'new-secret')
    await submit(wrapper)

    expect(wrapper.text()).toContain('令牌无效或已过期')
    expect(mocks.replace).not.toHaveBeenCalled()
  })

  it('两次密码不一致时提示且不提交', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mount(ResetPasswordView, { global })
    await flushPromises()
    await fillPasswords(wrapper, 'new-secret', 'other-secret')
    await submit(wrapper)

    expect(wrapper.text()).toContain('两次输入的密码不一致')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
