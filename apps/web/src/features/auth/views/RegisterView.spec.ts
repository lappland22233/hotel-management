/**
 * 注册页测试。
 * 覆盖：邀请码必填、两次密码一致校验、成功后写入会话并跳转后台、服务端 `fieldErrors` 回填。
 * 会话层使用真实实现（`session.register`），只 stub `fetch`，以此验证「注册即登录」。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import ElementPlus from 'element-plus'

import { currentCsrfToken, currentUser, resetSession, useSession } from '../session'
import RegisterView from './RegisterView.vue'

const mocks = vi.hoisted(() => ({
  replace: vi.fn(async () => undefined),
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: mocks.replace, push: mocks.replace }),
}))

const global = { plugins: [ElementPlus] }

const SESSION_BODY = {
  user: {
    id: 's9',
    username: 'newstaff',
    displayName: '王新人',
    role: 'front_desk',
    hotelId: 'h1',
  },
  csrfToken: 'csrf-new',
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => body,
  } as unknown as Response
}

async function fill(
  wrapper: VueWrapper,
  values: Partial<
    Record<'inviteCode' | 'username' | 'displayName' | 'password' | 'confirm', string>
  >,
): Promise<void> {
  const placeholders: Record<string, string> = {
    inviteCode: '请输入一次性邀请码',
    username: '请输入登录账号',
    displayName: '请输入姓名',
    password: '请输入密码',
    confirm: '请再次输入密码',
  }
  for (const [key, value] of Object.entries(values)) {
    const input = wrapper.find(`input[placeholder="${placeholders[key]}"]`)
    expect(input.exists(), `未找到输入框：${key}`).toBe(true)
    await input.setValue(value as string)
  }
}

/**
 * 提交表单并等待校验结果落地。
 * `ElFormItem` 的错误态经过 100ms 防抖才上屏，断言前必须等过这个窗口。
 */
async function submit(wrapper: VueWrapper): Promise<void> {
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  await new Promise((resolve) => setTimeout(resolve, 150))
  await flushPromises()
}

beforeEach(() => {
  mocks.replace.mockClear()
  resetSession()
})

afterEach(() => {
  vi.unstubAllGlobals()
  resetSession()
})

describe('RegisterView', () => {
  it('未填邀请码时行内提示，且不发起请求', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mount(RegisterView, { global })
    await flushPromises()
    await submit(wrapper)

    expect(wrapper.text()).toContain('请输入邀请码')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(useSession().status).toBe('unknown')
  })

  it('两次密码不一致时提示且不提交', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mount(RegisterView, { global })
    await flushPromises()
    await fill(wrapper, {
      inviteCode: 'INV-1',
      username: 'newstaff',
      displayName: '王新人',
      password: 'secret1',
      confirm: 'secret2',
    })
    await submit(wrapper)

    expect(wrapper.text()).toContain('两次输入的密码不一致')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('不能将游戏入口注册成员工凭据，保留邀请码以便换密码', async () => {
    const request = vi.fn()
    vi.stubGlobal('fetch', request)
    const wrapper = mount(RegisterView, { global })
    await fill(wrapper, {
      inviteCode: 'INV-1',
      username: '0d00',
      displayName: '王新人',
      password: '0721',
      confirm: '0721',
    })
    await submit(wrapper)
    expect(wrapper.text()).toContain('请更换密码')
    expect(wrapper.get<HTMLInputElement>('input[autocomplete="one-time-code"]').element.value).toBe(
      'INV-1',
    )
    expect(request).not.toHaveBeenCalled()
    expect(mocks.replace).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('注册成功后写入会话并跳转 /admin', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(SESSION_BODY, 201))
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mount(RegisterView, { global })
    await flushPromises()
    await fill(wrapper, {
      inviteCode: 'INV-1',
      username: 'newstaff',
      displayName: '王新人',
      password: 'secret',
      confirm: 'secret',
    })
    await submit(wrapper)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toContain('/auth/register')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({
      inviteCode: 'INV-1',
      username: 'newstaff',
      displayName: '王新人',
      password: 'secret',
    })

    // 与登录共用同一套落地逻辑：内存会话被写入
    expect(useSession().status).toBe('authenticated')
    expect(currentUser()?.username).toBe('newstaff')
    expect(currentCsrfToken()).toBe('csrf-new')
    expect(mocks.replace).toHaveBeenCalledWith('/admin')
  })

  it('服务端 fieldErrors 回填到邀请码并保留已填内容', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        {
          code: 'VALIDATION_ERROR',
          message: '请检查填写内容',
          fieldErrors: { inviteCode: '邀请码无效或已过期' },
        },
        400,
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mount(RegisterView, { global })
    await flushPromises()
    await fill(wrapper, {
      inviteCode: 'BAD-CODE',
      username: 'newstaff',
      displayName: '王新人',
      password: 'secret',
      confirm: 'secret',
    })
    await submit(wrapper)

    expect(wrapper.text()).toContain('邀请码无效或已过期')
    const input = wrapper.find('input[placeholder="请输入一次性邀请码"]')
    expect((input.element as HTMLInputElement).value).toBe('BAD-CODE')
    expect(mocks.replace).not.toHaveBeenCalled()
    expect(useSession().status).not.toBe('authenticated')
  })

  it('注册页提供返回登录入口', async () => {
    const wrapper = mount(RegisterView, { global })
    await flushPromises()

    const link = wrapper.findAll('a').find((item) => item.text().includes('返回登录'))
    expect(link?.attributes('href')).toBe('/login')
  })
})
