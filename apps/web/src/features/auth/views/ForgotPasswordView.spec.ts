/**
 * 找回密码页测试。
 * 覆盖：账号必填、202 无正文时的统一文案（不泄露账号是否存在）、
 * 开发环境 `devToken` 的展示与预填好账号与令牌的重置链接。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'

import ForgotPasswordView from './ForgotPasswordView.vue'

const global = { plugins: [ElementPlus] }

/** 无正文的 202 响应：`json()` 与 `text()` 都没有内容 */
function emptyResponse(status = 202): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    text: async () => '',
    json: async () => {
      throw new SyntaxError('Unexpected end of JSON input')
    },
  } as unknown as Response
}

function jsonResponse(body: unknown, status = 202): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

/** 提交并等过 `ElFormItem` 100ms 的错误态防抖 */
async function settle(): Promise<void> {
  await flushPromises()
  await new Promise((resolve) => setTimeout(resolve, 150))
  await flushPromises()
}

async function submitUsername(wrapper: ReturnType<typeof mount>, username: string): Promise<void> {
  await wrapper.find('input[placeholder="请输入员工账号"]').setValue(username)
  await wrapper.find('form').trigger('submit')
  await settle()
}

beforeEach(() => {
  vi.unstubAllGlobals()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ForgotPasswordView', () => {
  it('账号为空时提示且不发起请求', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mount(ForgotPasswordView, { global })
    await flushPromises()
    await wrapper.find('form').trigger('submit')
    await settle()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('请输入账号')
  })

  it('202 无正文时提示「若账号存在，重置指引已发送」', async () => {
    const fetchMock = vi.fn(async () => emptyResponse())
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mount(ForgotPasswordView, { global })
    await flushPromises()
    await submitUsername(wrapper, 'front')

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toContain('/auth/password-reset/request')
    expect(JSON.parse(String(init.body))).toEqual({ username: 'front' })

    expect(wrapper.text()).toContain('若账号存在，重置指引已发送')
    expect(wrapper.text()).not.toContain('开发环境令牌')
  })

  it('开发环境返回 devToken 时展示令牌并预填重置链接', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ devToken: 'dev-token-1' })),
    )

    const wrapper = mount(ForgotPasswordView, { global })
    await flushPromises()
    await submitUsername(wrapper, 'front')

    expect(wrapper.text()).toContain('开发环境令牌')
    expect(wrapper.text()).toContain('dev-token-1')

    const link = wrapper.findAll('a').find((item) => item.text().includes('前往重置密码'))
    expect(link?.attributes('href')).toBe('/reset-password?username=front&token=dev-token-1')
  })

  it('请求失败时展示错误提示且不显示成功文案', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ code: 'INTERNAL_ERROR', message: '服务暂时不可用' }, 500)),
    )

    const wrapper = mount(ForgotPasswordView, { global })
    await flushPromises()
    await submitUsername(wrapper, 'front')

    expect(wrapper.text()).toContain('服务暂时不可用')
    expect(wrapper.text()).not.toContain('若账号存在，重置指引已发送')
  })
})
