/**
 * 登录页提示测试。
 * 关注「同一原因只留一处主提示」：网络层失败与凭据错误必须可区分，
 * 会话恢复失败时只用黄色警示卡，且重试失败不再叠加全局 toast。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import { ElMessage } from 'element-plus'

import { ApiError, ErrorCode } from '@/shared/api-client'
import { NETWORK_UNAVAILABLE_MESSAGE, isRateLimited, describeLoginError } from '../login-error'
import { resetSession } from '../session'
import LoginView from './LoginView.vue'

const mocks = vi.hoisted(() => ({
  route: { path: '/login', query: {} as Record<string, string> },
  replace: vi.fn(async () => undefined),
}))

vi.mock('vue-router', () => ({
  useRoute: () => mocks.route,
  useRouter: () => ({ replace: mocks.replace }),
}))

const globalOptions = { plugins: [ElementPlus] }
const CREDENTIALS_MESSAGE = '账号或密码错误'

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => body,
  } as unknown as Response
}

/** 填好账号密码并提交表单，等待异步结果落地 */
async function submitCredentials(wrapper: VueWrapper): Promise<void> {
  const inputs = wrapper.findAll('input')
  await inputs[0]!.setValue('front')
  await inputs[1]!.setValue('secret')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
}

beforeEach(() => {
  mocks.route.query = {}
  mocks.replace.mockClear()
  resetSession()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  resetSession()
})

describe('describeLoginError', () => {
  it('网络层失败给出「无法连接服务」并提示确认后端', () => {
    expect(
      describeLoginError(
        new ApiError({ code: ErrorCode.NETWORK_ERROR, message: '请求失败，请稍后重试' }),
      ),
    ).toBe(NETWORK_UNAVAILABLE_MESSAGE)
    // status === 0 同样视为网络层失败
    expect(describeLoginError(new ApiError({ code: ErrorCode.HTTP_ERROR, message: '' }))).toBe(
      NETWORK_UNAVAILABLE_MESSAGE,
    )
  })

  it('5xx / INTERNAL_ERROR 保留服务不可用类文案', () => {
    expect(
      describeLoginError(
        new ApiError({ code: ErrorCode.INTERNAL_ERROR, message: '内部错误', status: 500 }),
      ),
    ).toBe('服务暂时不可用，请稍后重试')
    expect(
      describeLoginError(
        new ApiError({ code: ErrorCode.INTERNAL_ERROR, message: '网关错误', status: 502 }),
      ),
    ).toBe('服务暂时不可用，请稍后重试')
  })

  it('凭据错误仍是「账号或密码错误」', () => {
    expect(
      describeLoginError(
        new ApiError({
          code: ErrorCode.INVALID_CREDENTIALS,
          message: CREDENTIALS_MESSAGE,
          status: 401,
        }),
      ),
    ).toBe(CREDENTIALS_MESSAGE)
  })

  it('429 交由倒计时接管，不被翻译成文案', () => {
    const limited = new ApiError({
      code: ErrorCode.RATE_LIMITED,
      message: '请求过于频繁',
      status: 429,
      retryAfterSeconds: 12,
    })
    expect(isRateLimited(limited)).toBe(true)
    expect(
      isRateLimited(new ApiError({ code: ErrorCode.HTTP_ERROR, message: '', status: 400 })),
    ).toBe(false)
  })

  it('其他业务错误沿用服务端文案', () => {
    expect(
      describeLoginError(
        new ApiError({ code: ErrorCode.CSRF_INVALID, message: '凭据已过期', status: 403 }),
      ),
    ).toBe('凭据已过期')
  })
})

describe('LoginView 提示', () => {
  it('网络不通时提示「无法连接服务」而不是账号密码错误', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )

    const wrapper = mount(LoginView, { global: globalOptions })
    await submitCredentials(wrapper)

    const text = wrapper.text()
    expect(text).toContain(NETWORK_UNAVAILABLE_MESSAGE)
    expect(text).not.toContain(CREDENTIALS_MESSAGE)
    // 同一原因只留红色错误条一处，不再额外出现警示卡
    expect(wrapper.find('.login-card__submit-error').exists()).toBe(true)
    expect(wrapper.find('.login-card__restore').exists()).toBe(false)
  })

  it('凭据错误仍提示「账号或密码错误」', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ code: ErrorCode.INVALID_CREDENTIALS, message: CREDENTIALS_MESSAGE }, 401),
      ),
    )

    const wrapper = mount(LoginView, { global: globalOptions })
    await submitCredentials(wrapper)

    const text = wrapper.text()
    expect(text).toContain(CREDENTIALS_MESSAGE)
    expect(text).not.toContain(NETWORK_UNAVAILABLE_MESSAGE)
  })

  it('reason=unavailable 时只渲染带重试按钮的警示卡，不渲染红色错误条', async () => {
    mocks.route.query = { next: '/admin', reason: 'unavailable' }

    const wrapper = mount(LoginView, { global: globalOptions })
    await flushPromises()

    expect(wrapper.find('.login-card__restore').exists()).toBe(true)
    expect(wrapper.text()).toContain(NETWORK_UNAVAILABLE_MESSAGE)
    expect(wrapper.text()).toContain('重试读取会话')
    expect(wrapper.find('.login-card__submit-error').exists()).toBe(false)
    expect(wrapper.find('.el-alert--error').exists()).toBe(false)
  })

  it('重试仍失败时只更新卡片，不再弹全局 toast', async () => {
    mocks.route.query = { next: '/admin', reason: 'unavailable' }
    const errorToast = vi.spyOn(ElMessage, 'error')

    const wrapper = mount(LoginView, { global: globalOptions })
    await flushPromises()

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )
    const retry = wrapper.findAll('button').find((item) => item.text().includes('重试读取会话'))
    expect(retry).toBeDefined()
    await retry!.trigger('click')
    await flushPromises()

    expect(errorToast).not.toHaveBeenCalled()
    expect(wrapper.find('.login-card__restore').exists()).toBe(true)
    expect(wrapper.text()).toContain(NETWORK_UNAVAILABLE_MESSAGE)
    expect(wrapper.find('.login-card__submit-error').exists()).toBe(false)
  })
})
