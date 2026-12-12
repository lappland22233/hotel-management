/**
 * 登录页提示测试。
 * 关注「同一原因只留一处主提示」：网络层失败、服务端故障与凭据错误必须可区分，
 * 会话恢复失败时只用黄色警示卡，且重试后告警不会停留在过期状态。
 * 另覆盖门店选择：多家门店显示下拉但默认不选（默认选中会把员工投到别家门店，
 * 表现为难以自查的 401）、选择后随请求发送所选 `hotelId`、一家门店隐藏下拉但仍提交 `hotelId`、
 * 服务端要求选择门店时把错误挂在门店字段并聚焦下拉，以及门店列表失败不阻塞登录。
 * 门店列表带 `includeDisabled=true`（含停用门店）：停用门店在下拉里标注「（已停用）」且允许选择，
 * 用于区分「停用门店的运维」与「启用门店的同名同密码账号」；唯一门店已停用时反而不能带 `hotelId`。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import ElementPlus, { ElMessage, ElSelect } from 'element-plus'

import { ApiError, ErrorCode } from '@/shared/api-client'
import {
  HOTEL_SELECTION_REQUIRED_MESSAGE,
  NETWORK_UNAVAILABLE_MESSAGE,
  SERVER_UNAVAILABLE_MESSAGE,
  hotelSelectionError,
  isRateLimited,
  describeLoginError,
} from '../login-error'
import { resetSession, restoreSession, useSession } from '../session'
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

const sessionBody = {
  user: { id: 's1', username: 'front', displayName: '李前台', role: 'front_desk' },
  csrfToken: 'csrf-abc',
}

/** 填好账号密码并提交表单，等待异步结果落地 */
async function submitCredentials(wrapper: VueWrapper): Promise<void> {
  const inputs = wrapper.findAll('input')
  await inputs[0]!.setValue('front')
  await inputs[1]!.setValue('secret')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
}

/** 默认门店响应：空列表，避免挂载时的门店请求打到真实网络 */
function stubHotels(items: Array<{ id: string; name: string }> = []): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => jsonResponse({ items })),
  )
}

beforeEach(() => {
  mocks.route.query = {}
  mocks.replace.mockClear()
  resetSession()
  // 登录页挂载即读取 `GET /public/hotels`
  stubHotels()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  resetSession()
})

describe('登录页彩蛋', () => {
  it('匹配完整组合时只加载游戏，返回后清空凭据并保留登录入口', async () => {
    const wrapper = mount(LoginView, { global: globalOptions })
    await flushPromises()
    const requests = vi.mocked(fetch).mock.calls.length
    await wrapper.get('input[autocomplete="username"]').setValue('0d00')
    await wrapper.get('input[autocomplete="current-password"]').setValue('0721')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.find('form').exists()).toBe(false)
    expect(wrapper.get('button').text()).toContain('返回登录')
    expect(fetch).toHaveBeenCalledTimes(requests)
    expect(mocks.replace).not.toHaveBeenCalled()
    expect(useSession().status).toBe('unknown')
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(wrapper.find('iframe').exists()).toBe(false)
    expect(wrapper.get<HTMLInputElement>('input[autocomplete="username"]').element.value).toBe('')
    expect(
      wrapper.get<HTMLInputElement>('input[autocomplete="current-password"]').element.value,
    ).toBe('')
    wrapper.unmount()
  })

  it.each([
    ['0D00', '0721'],
    ['0d00', '721'],
    ['0d00', '0721 '],
    ['0d00 ', '0721'],
  ])('近似组合 %s / %s 仍由服务端校验', async (name, password) => {
    const wrapper = mount(LoginView, { global: globalOptions })
    await flushPromises()
    const request = vi.fn(async () =>
      jsonResponse({ code: ErrorCode.INVALID_CREDENTIALS, message: CREDENTIALS_MESSAGE }, 401),
    )
    vi.stubGlobal('fetch', request)
    await wrapper.get('input[autocomplete="username"]').setValue(name)
    await wrapper.get('input[autocomplete="current-password"]').setValue(password)
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(request).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain(CREDENTIALS_MESSAGE)
    expect(wrapper.find('iframe').exists()).toBe(false)
    expect(mocks.replace).not.toHaveBeenCalled()
    wrapper.unmount()
  })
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
    ).toBe(SERVER_UNAVAILABLE_MESSAGE)
    expect(
      describeLoginError(
        new ApiError({ code: ErrorCode.INTERNAL_ERROR, message: '网关错误', status: 502 }),
      ),
    ).toBe(SERVER_UNAVAILABLE_MESSAGE)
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

  it('hotelSelectionError 只认 400 上的 fieldErrors.hotelId', () => {
    const withField = new ApiError({
      code: ErrorCode.VALIDATION_ERROR,
      message: '请求参数有误',
      status: 400,
      fieldErrors: { hotelId: HOTEL_SELECTION_REQUIRED_MESSAGE },
    })
    expect(hotelSelectionError(withField)).toBe(HOTEL_SELECTION_REQUIRED_MESSAGE)
    // 没有 hotelId 字段错误时不属于「补选门店」，走顶部错误条
    expect(
      hotelSelectionError(
        new ApiError({
          code: ErrorCode.VALIDATION_ERROR,
          message: '请求参数有误',
          status: 400,
          fieldErrors: { username: '账号格式不正确' },
        }),
      ),
    ).toBeNull()
    // 凭据错误不能被当成门店问题
    expect(
      hotelSelectionError(
        new ApiError({
          code: ErrorCode.INVALID_CREDENTIALS,
          message: CREDENTIALS_MESSAGE,
          status: 401,
        }),
      ),
    ).toBeNull()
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

  it('会话恢复遇到 500 时提示「服务暂时不可用」，不提示「无法连接服务」', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ code: ErrorCode.INTERNAL_ERROR, message: '内部错误' }, 500)),
    )
    // 走真实的会话恢复，验证 errorKind 归类能传导到页面文案
    await restoreSession()
    expect(useSession().errorKind).toBe('server')

    const wrapper = mount(LoginView, { global: globalOptions })
    await flushPromises()

    const text = wrapper.text()
    expect(wrapper.find('.login-card__restore').exists()).toBe(true)
    expect(text).toContain(SERVER_UNAVAILABLE_MESSAGE)
    // 服务端有响应但失败，不能让用户去排查网络或后端是否启动
    expect(text).not.toContain(NETWORK_UNAVAILABLE_MESSAGE)
  })

  it('reason=server 时警示卡文案为「服务暂时不可用」', async () => {
    mocks.route.query = { next: '/admin', reason: 'server' }

    const wrapper = mount(LoginView, { global: globalOptions })
    await flushPromises()

    const text = wrapper.text()
    expect(wrapper.find('.login-card__restore').exists()).toBe(true)
    expect(text).toContain(SERVER_UNAVAILABLE_MESSAGE)
    expect(text).not.toContain(NETWORK_UNAVAILABLE_MESSAGE)
    expect(text).toContain('重试读取会话')
  })

  it('重试后会话变为匿名（401）时警示卡消失且 URL 不再带 reason', async () => {
    mocks.route.query = { next: '/admin', reason: 'server' }

    const wrapper = mount(LoginView, { global: globalOptions })
    await flushPromises()
    expect(wrapper.find('.login-card__restore').exists()).toBe(true)

    // 服务端恢复：会话确实已失效，页面回到可登录状态
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ code: ErrorCode.UNAUTHENTICATED, message: '请先登录' }, 401),
      ),
    )
    const retry = wrapper.findAll('button').find((item) => item.text().includes('重试读取会话'))
    await retry!.trigger('click')
    await flushPromises()

    expect(useSession().status).toBe('anonymous')
    expect(wrapper.find('.login-card__restore').exists()).toBe(false)
    expect(wrapper.text()).not.toContain(SERVER_UNAVAILABLE_MESSAGE)
    // 过期的 reason 必须从地址栏去掉，同时保留登录后的回跳目标
    expect(mocks.replace).toHaveBeenCalledWith({ path: '/login', query: { next: '/admin' } })
  })

  it('重试后恢复登录时直接回到 next 目标页', async () => {
    mocks.route.query = { next: '/admin/reservations', reason: 'unavailable' }

    const wrapper = mount(LoginView, { global: globalOptions })
    await flushPromises()

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(sessionBody)),
    )
    const retry = wrapper.findAll('button').find((item) => item.text().includes('重试读取会话'))
    await retry!.trigger('click')
    await flushPromises()

    expect(useSession().status).toBe('authenticated')
    expect(mocks.replace).toHaveBeenCalledWith('/admin/reservations')
  })
})

/** 按 URL 分流的 fetch 桩：门店列表与登录各返回各的响应 */
function stubRoutedFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
) {
  const mock = vi.fn(async (input: string, init?: RequestInit) => handler(input, init))
  vi.stubGlobal('fetch', mock)
  return mock
}

/** 取出所有登录请求体，按发送顺序 */
function loginBodies(mock: ReturnType<typeof stubRoutedFetch>): Array<Record<string, unknown>> {
  return mock.mock.calls
    .filter(([url]) => String(url).includes('/auth/login'))
    .map(([, init]) => JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
}

/** 当前渲染出的表单项标签，用于判断「门店」下拉是否出现 */
function formLabels(wrapper: VueWrapper): string[] {
  return wrapper.findAll('.el-form-item__label').map((item) => item.text())
}

/** 门店下拉的占位文案：未选择时应为「请选择门店」 */
function hotelPlaceholder(wrapper: VueWrapper): string {
  return wrapper.find('.el-select__placeholder').text()
}

/**
 * 在门店下拉里选中某家门店。
 * 候选项渲染在 teleport 出来的弹层里，点击链路脆弱，
 * 这里直接驱动 `v-model` 与 `change`，与用户真实选择后父组件收到的信号一致。
 */
async function chooseHotel(wrapper: VueWrapper, id: string): Promise<void> {
  const select = wrapper.findComponent(ElSelect)
  expect(select.exists()).toBe(true)
  select.vm.$emit('update:modelValue', id)
  select.vm.$emit('change', id)
  await flushPromises()
}

/** 等过 `ElFormItem` 错误提示的 100ms 防抖 */
async function settle(): Promise<void> {
  await flushPromises()
  await new Promise((resolve) => setTimeout(resolve, 150))
  await flushPromises()
}

describe('LoginView 门店选择', () => {
  const twoHotels = [
    { id: 'h1', name: '望江门店' },
    { id: 'h2', name: '南山门店' },
  ]

  it('两家门店时显示门店下拉，默认不选并提示「请选择门店」', async () => {
    const fetchMock = stubRoutedFetch((url) =>
      url.includes('/public/hotels')
        ? jsonResponse({ items: twoHotels })
        : jsonResponse(sessionBody),
    )

    const wrapper = mount(LoginView, { global: globalOptions })
    await flushPromises()

    expect(wrapper.find('.el-select').exists()).toBe(true)
    expect(formLabels(wrapper)).toContain('门店')
    // 下拉必须有可读标签，屏幕阅读器能读出「门店」
    expect(wrapper.find('[aria-label="门店"]').exists()).toBe(true)
    // 默认不预选任何门店：预选排序第一家会把员工投到别家门店
    expect(hotelPlaceholder(wrapper)).toBe('请选择门店')

    await submitCredentials(wrapper)

    // 未选择门店时请求体不带 hotelId，由服务端按唯一账号处理
    expect(loginBodies(fetchMock)).toEqual([{ username: 'front', password: 'secret' }])
    expect(useSession().status).toBe('authenticated')
  })

  it('选择了门店后登录请求带该门店 ID', async () => {
    const fetchMock = stubRoutedFetch((url) =>
      url.includes('/public/hotels')
        ? jsonResponse({ items: twoHotels })
        : jsonResponse(sessionBody),
    )

    const wrapper = mount(LoginView, { global: globalOptions })
    await flushPromises()

    await chooseHotel(wrapper, 'h2')
    expect(hotelPlaceholder(wrapper)).toBe('南山门店')

    await submitCredentials(wrapper)

    expect(loginBodies(fetchMock)).toEqual([
      { username: 'front', password: 'secret', hotelId: 'h2' },
    ])
    expect(useSession().status).toBe('authenticated')
  })

  it('只有一家门店时不显示下拉，但请求体仍带该门店 ID', async () => {
    const fetchMock = stubRoutedFetch((url) =>
      url.includes('/public/hotels')
        ? jsonResponse({ items: [{ id: 'only', name: '唯一门店' }] })
        : jsonResponse(sessionBody),
    )

    const wrapper = mount(LoginView, { global: globalOptions })
    await flushPromises()

    expect(wrapper.find('.el-select').exists()).toBe(false)
    expect(formLabels(wrapper)).not.toContain('门店')

    await submitCredentials(wrapper)

    expect(loginBodies(fetchMock)).toEqual([
      { username: 'front', password: 'secret', hotelId: 'only' },
    ])
  })

  it('400 fieldErrors.hotelId 时在门店字段提示、聚焦下拉，且不清空账号密码', async () => {
    stubRoutedFetch((url) =>
      url.includes('/public/hotels')
        ? jsonResponse({ items: twoHotels })
        : jsonResponse(
            {
              code: ErrorCode.VALIDATION_ERROR,
              message: '请求参数有误',
              fieldErrors: { hotelId: HOTEL_SELECTION_REQUIRED_MESSAGE },
            },
            400,
          ),
    )

    const wrapper = mount(LoginView, { global: globalOptions, attachTo: document.body })
    await flushPromises()
    await submitCredentials(wrapper)
    await settle()

    expect(wrapper.text()).toContain('该账号在多家门店存在')
    // 提示挂在门店下拉下方，不再叠加顶部红色错误条
    expect(wrapper.find('.el-form-item__error').exists()).toBe(true)
    expect(wrapper.find('.login-card__submit-error').exists()).toBe(false)
    // 焦点自动落到门店下拉，用户不必自己找控件
    expect(document.activeElement?.getAttribute('aria-label')).toBe('门店')

    // 输入保留：用户只需补选门店再提交
    const inputs = wrapper.findAll('input')
    expect((inputs[0]!.element as HTMLInputElement).value).toBe('front')
    expect((inputs[1]!.element as HTMLInputElement).value).toBe('secret')
    expect(useSession().status).not.toBe('authenticated')
    wrapper.unmount()
  })

  it('补选门店后重试，请求带所选门店 ID 且字段错误随之清除', async () => {
    const fetchMock = stubRoutedFetch((url, init) => {
      if (url.includes('/public/hotels')) {
        return jsonResponse({ items: twoHotels })
      }
      // 第一次未带 hotelId → 400；带上所选门店后成功
      const body = JSON.parse(String(init?.body ?? '{}')) as { hotelId?: string }
      return body.hotelId
        ? jsonResponse(sessionBody)
        : jsonResponse(
            {
              code: ErrorCode.VALIDATION_ERROR,
              message: '请求参数有误',
              fieldErrors: { hotelId: HOTEL_SELECTION_REQUIRED_MESSAGE },
            },
            400,
          )
    })

    const wrapper = mount(LoginView, { global: globalOptions })
    await flushPromises()
    await submitCredentials(wrapper)
    await settle()
    expect(wrapper.text()).toContain('该账号在多家门店存在')

    await chooseHotel(wrapper, 'h2')
    await settle()
    // 选择即视为已修正，旧提示不再残留在下拉下方
    expect(wrapper.find('.el-form-item__error').exists()).toBe(false)

    // 补选门店后再次提交（账号密码仍是上次的输入）
    await submitCredentials(wrapper)

    expect(loginBodies(fetchMock)).toEqual([
      { username: 'front', password: 'secret' },
      { username: 'front', password: 'secret', hotelId: 'h2' },
    ])
    expect(useSession().status).toBe('authenticated')
  })

  it('门店列表为空时隐藏下拉，登录请求不带 hotelId', async () => {
    const fetchMock = stubRoutedFetch((url) =>
      url.includes('/public/hotels') ? jsonResponse({ items: [] }) : jsonResponse(sessionBody),
    )

    const wrapper = mount(LoginView, { global: globalOptions })
    await flushPromises()

    expect(wrapper.find('.el-select').exists()).toBe(false)

    await submitCredentials(wrapper)

    expect(loginBodies(fetchMock)).toEqual([{ username: 'front', password: 'secret' }])
    expect(useSession().status).toBe('authenticated')
  })

  it('门店列表首次读取失败、服务端要求选店时补拉列表并渲染下拉', async () => {
    let hotelsAttempt = 0
    stubRoutedFetch((url) => {
      if (url.includes('/public/hotels')) {
        hotelsAttempt += 1
        if (hotelsAttempt === 1) {
          throw new TypeError('Failed to fetch')
        }
        return jsonResponse({ items: twoHotels })
      }
      return jsonResponse(
        {
          code: ErrorCode.VALIDATION_ERROR,
          message: '请求参数有误',
          fieldErrors: { hotelId: HOTEL_SELECTION_REQUIRED_MESSAGE },
        },
        400,
      )
    })

    const wrapper = mount(LoginView, { global: globalOptions })
    await flushPromises()
    expect(wrapper.find('.el-select').exists()).toBe(false)

    await submitCredentials(wrapper)
    await settle()

    // 提示出现的同时把门店列表补回来，用户才能真正完成选择
    expect(wrapper.text()).toContain('该账号在多家门店存在')
    expect(wrapper.find('.el-select').exists()).toBe(true)
    expect(hotelsAttempt).toBe(2)
  })

  it('公开门店接口失败时仍能登录，请求体不带 hotelId', async () => {
    const fetchMock = stubRoutedFetch((url) => {
      if (url.includes('/public/hotels')) {
        throw new TypeError('Failed to fetch')
      }
      return jsonResponse(sessionBody)
    })

    const wrapper = mount(LoginView, { global: globalOptions })
    await flushPromises()

    // 门店列表拿不到不能阻塞登录，也不能把失败提示成登录失败
    expect(wrapper.find('.el-select').exists()).toBe(false)
    expect(wrapper.text()).not.toContain(NETWORK_UNAVAILABLE_MESSAGE)

    await submitCredentials(wrapper)

    expect(loginBodies(fetchMock)).toEqual([{ username: 'front', password: 'secret' }])
    expect(useSession().status).toBe('authenticated')
  })
})

/** 打开门店下拉并读取选项文案（选项挂在 body 上的浮层里） */
async function openHotelOptions(wrapper: VueWrapper): Promise<string[]> {
  const select = wrapper.findComponent(ElSelect)
  await select.find('.el-select__wrapper').trigger('click')
  await flushPromises()
  return Array.from(document.body.querySelectorAll('.el-select-dropdown__item')).map(
    (item) => item.textContent?.trim() ?? '',
  )
}

/** 取出门店列表请求的 URL，用于校验 `includeDisabled` 查询参数 */
function hotelCalls(mock: ReturnType<typeof stubRoutedFetch>): URL[] {
  return mock.mock.calls
    .map(([url]) => String(url))
    .filter((url) => url.includes('/public/hotels'))
    .map((url) => new URL(url, 'http://localhost'))
}

describe('LoginView 停用门店', () => {
  /** 一家启用 + 一家停用：运维在停用门店、同名同密码前台在启用门店 */
  const mixedHotels = [
    { id: 'h1', name: '望江门店', enabled: true },
    { id: 'h2', name: '老城门店', enabled: false },
  ]

  it('多店（含停用）默认不选，停用门店标注「（已停用）」但仍可选', async () => {
    const fetchMock = stubRoutedFetch((url) =>
      url.includes('/public/hotels')
        ? jsonResponse({ items: mixedHotels })
        : jsonResponse(sessionBody),
    )

    const wrapper = mount(LoginView, { global: globalOptions })
    await flushPromises()

    // 登录页必须请求含停用门店的列表，否则停用门店的账号无店可选
    expect(hotelCalls(fetchMock)[0]?.searchParams.get('includeDisabled')).toBe('true')

    expect(wrapper.find('.el-select').exists()).toBe(true)
    expect(hotelPlaceholder(wrapper)).toBe('请选择门店')

    const options = await openHotelOptions(wrapper)
    expect(options).toContain('望江门店')
    expect(options).toContain('老城门店（已停用）')
    // 停用门店只是被标注，不是被禁用：选项本身可点选
    const disabledOption = Array.from(
      document.body.querySelectorAll('.el-select-dropdown__item'),
    ).find((item) => item.textContent?.includes('老城门店'))
    expect(disabledOption?.className).not.toContain('is-disabled')

    // 默认不选 → 请求不带 hotelId，交给服务端按密码匹配集合判定
    await submitCredentials(wrapper)
    expect(loginBodies(fetchMock)).toEqual([{ username: 'front', password: 'secret' }])
    wrapper.unmount()
  })

  it('选择停用门店后登录请求带该门店 ID（用于区分同名同密码账号）', async () => {
    const fetchMock = stubRoutedFetch((url) =>
      url.includes('/public/hotels')
        ? jsonResponse({ items: mixedHotels })
        : jsonResponse(sessionBody),
    )

    const wrapper = mount(LoginView, { global: globalOptions })
    await flushPromises()

    await chooseHotel(wrapper, 'h2')
    expect(hotelPlaceholder(wrapper)).toBe('老城门店（已停用）')

    await submitCredentials(wrapper)

    expect(loginBodies(fetchMock)).toEqual([
      { username: 'front', password: 'secret', hotelId: 'h2' },
    ])
    expect(useSession().status).toBe('authenticated')
  })

  it('唯一门店已停用时隐藏下拉，且请求体不带 hotelId', async () => {
    const fetchMock = stubRoutedFetch((url) =>
      url.includes('/public/hotels')
        ? jsonResponse({ items: [{ id: 'disabled-only', name: '停用门店', enabled: false }] })
        : jsonResponse(sessionBody),
    )

    const wrapper = mount(LoginView, { global: globalOptions })
    await flushPromises()

    expect(wrapper.find('.el-select').exists()).toBe(false)
    expect(formLabels(wrapper)).not.toContain('门店')

    await submitCredentials(wrapper)

    // 不能把停用门店硬塞给别的门店的账号
    expect(loginBodies(fetchMock)).toEqual([{ username: 'front', password: 'secret' }])
    expect(useSession().status).toBe('authenticated')
  })

  it('唯一门店启用时隐藏下拉，但仍自动带上该门店 ID（回归）', async () => {
    const fetchMock = stubRoutedFetch((url) =>
      url.includes('/public/hotels')
        ? jsonResponse({ items: [{ id: 'enabled-only', name: '唯一启用门店', enabled: true }] })
        : jsonResponse(sessionBody),
    )

    const wrapper = mount(LoginView, { global: globalOptions })
    await flushPromises()

    expect(wrapper.find('.el-select').exists()).toBe(false)

    await submitCredentials(wrapper)

    expect(loginBodies(fetchMock)).toEqual([
      { username: 'front', password: 'secret', hotelId: 'enabled-only' },
    ])
    expect(useSession().status).toBe('authenticated')
  })
})
