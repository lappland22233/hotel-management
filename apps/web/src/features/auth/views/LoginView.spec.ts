/*
 * 【测试目标详述】登录页 LoginView 的提示口径与门店选择交互（涉及安全与可自查性）：
 * 1) 「同一原因只留一处主提示」：网络层失败 → 红色错误条「无法连接服务」；服务端 5xx →
 *    「服务暂时不可用」；凭据错误 → 「账号或密码错误」；429 交给倒计时组件而非文案；
 * 2) 会话恢复失败的黄色警示卡（带「重试读取会话」）只使用一次，重试不再弹全局 toast，
 *    恢复成功直接回 next，恢复为匿名则清掉地址栏里过期的 reason；
 * 3) 门店选择：多家门店显示下拉且默认不选（预选会把员工投到别家门店，表现为难查的 401）；
 *    唯一门店隐藏下拉但仍提交 hotelId；服务端 400 fieldErrors.hotelId 时把错误挂到门店字段并聚焦下拉；
 * 4) 停用门店：列表带 includeDisabled=true，停用门店标注「（已停用）」但仍可选（用于区分同名同密码账号）；
 *    唯一门店已停用时反而不能带 hotelId；
 * 5) 门店列表失败不得阻塞登录，也不得把失败说成登录失败。
 */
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
// 引入 vitest 原语与 vi（mock 路由、打桩 fetch、spy 提示组件）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// 引入 flushPromises 与 mount
import { RouterLinkStub, flushPromises, mount } from '@vue/test-utils'
// 引入 VueWrapper 类型供辅助函数使用
import type { VueWrapper } from '@vue/test-utils'
// 引入 Element Plus 插件与 ElMessage（spy 全局提示）、ElSelect（定位门店下拉）
import ElementPlus, { ElMessage, ElSelect } from 'element-plus'

// 导入 ApiError 与错误码，用于构造各类失败场景
import { ApiError, ErrorCode } from '@/shared/api-client'
// 导入登录错误文案与错误归类工具
import {
  // 门店必选提示文案常量（与服务端 fieldErrors 里的值一致）
  HOTEL_SELECTION_REQUIRED_MESSAGE,
  // 网络不可用文案常量
  NETWORK_UNAVAILABLE_MESSAGE,
  // 服务端不可用文案常量
  SERVER_UNAVAILABLE_MESSAGE,
  // 从错误对象中提取「需要补选门店」的字段错误
  hotelSelectionError,
  // 判断是否为 429 限流错误
  isRateLimited,
  // 把登录异常翻译成用户可见文案
  describeLoginError,
  // 结束导入
} from '../login-error'
// 导入真实会话模块：重置、恢复、读状态（本页与恢复流程强耦合）
import { resetSession, restoreSession, useSession } from '../session'
// 被测页面：登录页
import LoginView from './LoginView.vue'

// 用 vi.hoisted 提升 mock 变量
const mocks = vi.hoisted(() => ({
  // 可控路由：path 与 query（next / reason 由此注入）
  route: { path: '/login', query: {} as Record<string, string> },
  // 路由 replace 的 mock，用于断言跳转
  replace: vi.fn(async () => undefined),
  // 结束 hoisted
}))

// mock vue-router，页面内的路由调用全部走假实现
vi.mock('vue-router', () => ({
  // 返回可控路由对象
  useRoute: () => mocks.route,
  // useRouter 只提供 replace
  useRouter: () => ({ replace: mocks.replace }),
  // 结束 mock 工厂
}))

// 挂载共享配置：注册 Element Plus
const globalOptions = { plugins: [ElementPlus], stubs: { RouterLink: RouterLinkStub } }
// 凭据错误的标准文案（多处复用）
const CREDENTIALS_MESSAGE = '账号或密码错误'

// 构造 JSON 响应
function jsonResponse(body: unknown, status = 200): Response {
  // 对象字面量
  return {
    // ok 由状态码推导
    ok: status >= 200 && status < 300,
    // 保留状态码
    status,
    // 空响应头
    headers: new Headers(),
    // json 返回预设 body
    json: async () => body,
    // 类型断言为 Response
  } as unknown as Response
}

// 标准登录成功响应体
const sessionBody = {
  // 用户信息：前台角色
  user: { id: 's1', username: 'front', displayName: '李前台', role: 'front_desk' },
  // CSRF 令牌
  csrfToken: 'csrf-abc',
  // 结束响应体
}

/** 填好账号密码并提交表单，等待异步结果落地 */
// 填好账号密码并提交表单，等待异步结果落地
async function submitCredentials(wrapper: VueWrapper): Promise<void> {
  // 按顺序取全部输入框（账号、密码）
  const inputs = wrapper.findAll('input')
  // 账号输入框写 front
  await inputs[0]!.setValue('front')
  // 密码输入框写 secret
  await inputs[1]!.setValue('secret')
  // 触发表单提交
  await wrapper.find('form').trigger('submit')
  // 等待登录请求与状态更新完成
  await flushPromises()
  // 结束 submitCredentials
}

/** 默认门店响应：空列表，避免挂载时的门店请求打到真实网络 */
// 默认门店响应：空列表，避免挂载时的门店请求打到真实网络
function stubHotels(items: Array<{ id: string; name: string }> = []): void {
  // 替换全局 fetch
  vi.stubGlobal(
    // 指定全局名
    'fetch',
    // 门店列表返回空数组，登录页因此隐藏门店下拉
    vi.fn(async () => jsonResponse({ items })),
    // 结束 stubGlobal
  )
  // 结束 stubHotels
}

// 每个用例前重置路由、跳转记录与会话，并兜住挂载期的门店请求
beforeEach(() => {
  // 清空查询串，避免上一个用例的 reason/next 残留
  mocks.route.query = {}
  // 清空跳转记录
  mocks.replace.mockClear()
  // 重置会话状态
  resetSession()
  // 登录页挂载即读取 `GET /public/hotels`
  // 默认返回空门店列表
  stubHotels()
  // 结束 beforeEach
})

// 每个用例后清理全局打桩与 spy
afterEach(() => {
  // 还原 fetch
  vi.unstubAllGlobals()
  // 还原 ElMessage 等 spy
  vi.restoreAllMocks()
  // 重置会话
  resetSession()
  // 结束 afterEach
})

// 分组：登录页彩蛋（特定组合直接进入内置游戏，不发送任何凭据）
describe('登录页彩蛋', () => {
  // 用例：命中完整组合时只加载游戏，返回后清空凭据但保留可登录状态
  it('匹配完整组合时只加载游戏，返回后清空凭据并保留登录入口', async () => {
    // 挂载登录页
    const wrapper = mount(LoginView, { global: globalOptions })
    // 等待挂载期异步（门店列表）完成
    await flushPromises()
    // 记录当前已发生的请求数，用于断言彩蛋不发请求
    const requests = vi.mocked(fetch).mock.calls.length
    // 在账号框输入彩蛋账号
    await wrapper.get('input[autocomplete="username"]').setValue('0d00')
    // 在密码框输入彩蛋口令
    await wrapper.get('input[autocomplete="current-password"]').setValue('0721')
    // 提交表单
    await wrapper.get('form').trigger('submit')
    // 等待提交链路完成
    await flushPromises()
    // 断言：登录表单已被游戏界面替换
    expect(wrapper.find('form').exists()).toBe(false)
    // 断言：提供「返回登录」入口，用户可随时回到登录
    expect(wrapper.get('button').text()).toContain('返回登录')
    // 断言：请求数没有增加，彩蛋凭据不会被发往服务端
    expect(fetch).toHaveBeenCalledTimes(requests)
    // 断言：没有跳转到后台
    expect(mocks.replace).not.toHaveBeenCalled()
    // 断言：会话状态仍为 unknown，彩蛋不是登录
    expect(useSession().status).toBe('unknown')
    // 点击「返回登录」
    await wrapper.get('button').trigger('click')
    // 等待界面切换完成
    await flushPromises()
    // 断言：游戏 iframe 已卸载
    expect(wrapper.find('iframe').exists()).toBe(false)
    // 断言：账号输入框已被清空，避免凭据留在页面上
    expect(wrapper.get<HTMLInputElement>('input[autocomplete="username"]').element.value).toBe('')
    // 断言：密码输入框同样已清空
    expect(
      // 通过包装器读取原生 input 的 value
      wrapper.get<HTMLInputElement>('input[autocomplete="current-password"]').element.value,
      // 断言结果为空字符串
    ).toBe('')
    // 卸载组件，释放游戏 iframe 等资源
    wrapper.unmount()
    // 结束用例
  })

  // 参数化用例：任何「近似」组合都必须交给服务端校验，不能被前端彩蛋逻辑误判
  it.each([
    // 大小写不同
    ['0D00', '0721'],
    // 口令少一位
    ['0d00', '721'],
    // 口令尾部多空格
    ['0d00', '0721 '],
    // 账号尾部多空格
    ['0d00 ', '0721'],
    // 逐个断言：仍走正常登录流程并被服务端拒绝
  ])('近似组合 %s / %s 仍由服务端校验', async (name, password) => {
    // 挂载登录页
    const wrapper = mount(LoginView, { global: globalOptions })
    // 等待挂载期异步完成
    await flushPromises()
    // 登录接口桩：返回 401 凭据错误
    const request = vi.fn(
      async () =>
        // 错误体为标准凭据错误
        jsonResponse({ code: ErrorCode.INVALID_CREDENTIALS, message: CREDENTIALS_MESSAGE }, 401),
      // 结束桩函数
    )
    // 安装桩函数
    vi.stubGlobal('fetch', request)
    // 输入近似的账号（用例参数）
    await wrapper.get('input[autocomplete="username"]').setValue(name)
    // 输入近似的口令（用例参数）
    await wrapper.get('input[autocomplete="current-password"]').setValue(password)
    // 提交表单
    await wrapper.get('form').trigger('submit')
    // 等待请求完成
    await flushPromises()
    // 断言：确实调用了服务端一次（说明没有被彩蛋拦截）
    expect(request).toHaveBeenCalledTimes(1)
    // 断言：展示凭据错误文案
    expect(wrapper.text()).toContain(CREDENTIALS_MESSAGE)
    // 断言：没有加载游戏
    expect(wrapper.find('iframe').exists()).toBe(false)
    // 断言：没有跳转后台
    expect(mocks.replace).not.toHaveBeenCalled()
    // 卸载组件
    wrapper.unmount()
    // 结束参数化用例
  })
  // 结束分组
})

// 分组：describeLoginError 错误文案归类（纯函数）
describe('describeLoginError', () => {
  // 用例：网络层失败统一翻译成「无法连接服务」并提示确认后端
  it('网络层失败给出「无法连接服务」并提示确认后端', () => {
    // 断言开始
    expect(
      // 调用归类函数
      describeLoginError(
        // 网络错误（status 默认 0）
        new ApiError({ code: ErrorCode.NETWORK_ERROR, message: '请求失败，请稍后重试' }),
        // 结束调用
      ),
      // 断言：文案为网络不可用
    ).toBe(NETWORK_UNAVAILABLE_MESSAGE)
    // status === 0 同样视为网络层失败
    // HTTP_ERROR 且无 status 等价于请求根本没到达服务端
    expect(describeLoginError(new ApiError({ code: ErrorCode.HTTP_ERROR, message: '' }))).toBe(
      // 断言：同样归为网络不可用
      NETWORK_UNAVAILABLE_MESSAGE,
      // 结束断言
    )
    // 结束用例
  })

  // 用例：5xx / INTERNAL_ERROR 保留「服务暂时不可用」类文案
  it('5xx / INTERNAL_ERROR 保留服务不可用类文案', () => {
    // 断言开始
    expect(
      // 调用归类函数
      describeLoginError(
        // 500 内部错误
        new ApiError({ code: ErrorCode.INTERNAL_ERROR, message: '内部错误', status: 500 }),
        // 结束调用
      ),
      // 断言：文案为服务端不可用
    ).toBe(SERVER_UNAVAILABLE_MESSAGE)
    // 断言开始
    expect(
      // 调用归类函数
      describeLoginError(
        // 502 网关错误也属于服务端故障
        new ApiError({ code: ErrorCode.INTERNAL_ERROR, message: '网关错误', status: 502 }),
        // 结束调用
      ),
      // 断言：同样归为服务端不可用
    ).toBe(SERVER_UNAVAILABLE_MESSAGE)
    // 结束用例
  })

  // 用例：凭据错误保持「账号或密码错误」，不能被翻译成服务故障
  it('凭据错误仍是「账号或密码错误」', () => {
    // 断言开始
    expect(
      // 调用归类函数
      describeLoginError(
        // 构造 401 凭据错误
        new ApiError({
          // 错误码 INVALID_CREDENTIALS
          code: ErrorCode.INVALID_CREDENTIALS,
          // 服务端文案
          message: CREDENTIALS_MESSAGE,
          // HTTP 401
          status: 401,
          // 结束错误构造
        }),
        // 结束调用
      ),
      // 断言：文案仍是凭据错误
    ).toBe(CREDENTIALS_MESSAGE)
    // 结束用例
  })

  // 用例：429 交给倒计时组件接管，不产生静态文案
  it('429 交由倒计时接管，不被翻译成文案', () => {
    // 构造限流错误，带 12 秒等待
    const limited = new ApiError({
      // 错误码 RATE_LIMITED
      code: ErrorCode.RATE_LIMITED,
      // 服务端文案（页面不用它）
      message: '请求过于频繁',
      // HTTP 429
      status: 429,
      // 等待秒数用于倒计时
      retryAfterSeconds: 12,
      // 结束错误构造
    })
    // 断言：识别为限流错误，页面据此渲染倒计时
    expect(isRateLimited(limited)).toBe(true)
    // 断言开始
    expect(
      // 普通 400 不应被误判为限流
      isRateLimited(new ApiError({ code: ErrorCode.HTTP_ERROR, message: '', status: 400 })),
      // 断言：不是限流
    ).toBe(false)
    // 结束用例
  })

  // 用例：其他业务错误沿用服务端文案，避免前端臆造
  it('其他业务错误沿用服务端文案', () => {
    // 断言开始
    expect(
      // 调用归类函数
      describeLoginError(
        // CSRF 失效（403）属于业务错误
        new ApiError({ code: ErrorCode.CSRF_INVALID, message: '凭据已过期', status: 403 }),
        // 结束调用
      ),
      // 断言：直接展示服务端文案「凭据已过期」
    ).toBe('凭据已过期')
    // 结束用例
  })

  // 用例：hotelSelectionError 只认 400 上的 fieldErrors.hotelId
  it('hotelSelectionError 只认 400 上的 fieldErrors.hotelId', () => {
    // 构造带 hotelId 字段错误的 400
    const withField = new ApiError({
      // 校验错误码
      code: ErrorCode.VALIDATION_ERROR,
      // 总体提示
      message: '请求参数有误',
      // HTTP 400
      status: 400,
      // 字段错误：要求补选门店
      fieldErrors: { hotelId: HOTEL_SELECTION_REQUIRED_MESSAGE },
      // 结束错误构造
    })
    // 断言：识别为「需要补选门店」，页面据此聚焦下拉
    expect(hotelSelectionError(withField)).toBe(HOTEL_SELECTION_REQUIRED_MESSAGE)
    // 没有 hotelId 字段错误时不属于「补选门店」，走顶部错误条
    // 断言开始
    expect(
      // 调用提取函数
      hotelSelectionError(
        // 构造只有 username 字段错误的 400
        new ApiError({
          // 校验错误码
          code: ErrorCode.VALIDATION_ERROR,
          // 总体提示
          message: '请求参数有误',
          // HTTP 400
          status: 400,
          // 字段错误落在账号上
          fieldErrors: { username: '账号格式不正确' },
          // 结束错误构造
        }),
        // 结束调用
      ),
      // 断言：返回 null，说明不是门店问题
    ).toBeNull()
    // 凭据错误不能被当成门店问题
    // 断言开始
    expect(
      // 调用提取函数
      hotelSelectionError(
        // 构造 401 凭据错误
        new ApiError({
          // 错误码 INVALID_CREDENTIALS
          code: ErrorCode.INVALID_CREDENTIALS,
          // 服务端文案
          message: CREDENTIALS_MESSAGE,
          // HTTP 401
          status: 401,
          // 结束错误构造
        }),
        // 结束调用
      ),
      // 断言：返回 null，凭据问题应展示密码错误
    ).toBeNull()
    // 结束用例
  })
  // 结束分组
})

// 分组：登录页的提示渲染（同一原因只留一处主提示）
describe('LoginView 提示', () => {
  // 用例：网络不通时提示「无法连接服务」而不是账号密码错误
  it('网络不通时提示「无法连接服务」而不是账号密码错误', async () => {
    // 替换全局 fetch
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 桩函数模拟断网
      vi.fn(async () => {
        // fetch 在断网时抛 TypeError
        throw new TypeError('Failed to fetch')
        // 结束桩函数
      }),
      // 结束 stubGlobal
    )

    // 挂载登录页
    const wrapper = mount(LoginView, { global: globalOptions })
    // 填写凭据并提交
    await submitCredentials(wrapper)

    // 取页面文本
    const text = wrapper.text()
    // 断言：展示「无法连接服务」
    expect(text).toContain(NETWORK_UNAVAILABLE_MESSAGE)
    // 断言：不展示「账号或密码错误」，避免误导用户改密码
    expect(text).not.toContain(CREDENTIALS_MESSAGE)
    // 同一原因只留红色错误条一处，不再额外出现警示卡
    // 断言：红色错误条存在
    expect(wrapper.find('.login-card__submit-error').exists()).toBe(true)
    // 断言：黄色恢复警示卡不存在，避免重复提示
    expect(wrapper.find('.login-card__restore').exists()).toBe(false)
    // 结束用例
  })

  // 用例：凭据错误仍提示「账号或密码错误」
  it('凭据错误仍提示「账号或密码错误」', async () => {
    // 替换全局 fetch
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 桩函数返回 401
      vi.fn(
        async () =>
          // 错误体为标准凭据错误
          jsonResponse({ code: ErrorCode.INVALID_CREDENTIALS, message: CREDENTIALS_MESSAGE }, 401),
        // 结束 stubGlobal
      ),
    )

    // 挂载登录页
    const wrapper = mount(LoginView, { global: globalOptions })
    // 填写凭据并提交
    await submitCredentials(wrapper)

    // 取页面文本
    const text = wrapper.text()
    // 断言：展示凭据错误文案
    expect(text).toContain(CREDENTIALS_MESSAGE)
    // 断言：不展示网络故障文案
    expect(text).not.toContain(NETWORK_UNAVAILABLE_MESSAGE)
    // 结束用例
  })

  // 用例：reason=unavailable 时只渲染带重试按钮的警示卡，不渲染红色错误条
  it('reason=unavailable 时只渲染带重试按钮的警示卡，不渲染红色错误条', async () => {
    // 模拟从路由守卫带过来的失败原因
    mocks.route.query = { next: '/admin', reason: 'unavailable' }

    // 挂载登录页
    const wrapper = mount(LoginView, { global: globalOptions })
    // 等待挂载期异步完成
    await flushPromises()

    // 断言：黄色恢复警示卡存在
    expect(wrapper.find('.login-card__restore').exists()).toBe(true)
    // 断言：文案为网络不可用
    expect(wrapper.text()).toContain(NETWORK_UNAVAILABLE_MESSAGE)
    // 断言：提供「重试读取会话」按钮
    expect(wrapper.text()).toContain('重试读取会话')
    // 断言：没有红色错误条，避免同一原因两处提示
    expect(wrapper.find('.login-card__submit-error').exists()).toBe(false)
    // 断言：也没有 el-alert 错误样式
    expect(wrapper.find('.el-alert--error').exists()).toBe(false)
    // 结束用例
  })

  // 用例：重试仍失败时只更新卡片，不再弹全局 toast
  it('重试仍失败时只更新卡片，不再弹全局 toast', async () => {
    // 同样以 reason=unavailable 进入
    mocks.route.query = { next: '/admin', reason: 'unavailable' }
    // 监听全局 error toast，断言其不被调用
    const errorToast = vi.spyOn(ElMessage, 'error')

    // 挂载登录页
    const wrapper = mount(LoginView, { global: globalOptions })
    // 等待挂载期异步完成
    await flushPromises()

    // 替换全局 fetch
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 桩函数继续模拟断网
      vi.fn(async () => {
        // 断网
        throw new TypeError('Failed to fetch')
        // 结束桩函数
      }),
      // 结束 stubGlobal
    )
    // 定位「重试读取会话」按钮
    const retry = wrapper.findAll('button').find((item) => item.text().includes('重试读取会话'))
    // 断言：按钮存在
    expect(retry).toBeDefined()
    // 点击重试
    await retry!.trigger('click')
    // 等待重试完成
    await flushPromises()

    // 断言：没有弹全局 toast，失败信息只在卡片内更新
    expect(errorToast).not.toHaveBeenCalled()
    // 断言：警示卡仍在（重试失败）
    expect(wrapper.find('.login-card__restore').exists()).toBe(true)
    // 断言：文案仍为网络不可用
    expect(wrapper.text()).toContain(NETWORK_UNAVAILABLE_MESSAGE)
    // 断言：仍没有红色错误条
    expect(wrapper.find('.login-card__submit-error').exists()).toBe(false)
    // 结束用例
  })

  // 用例：会话恢复遇到 500 时提示「服务暂时不可用」，不提示「无法连接服务」
  it('会话恢复遇到 500 时提示「服务暂时不可用」，不提示「无法连接服务」', async () => {
    // 替换全局 fetch
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 服务端 500
      vi.fn(async () => jsonResponse({ code: ErrorCode.INTERNAL_ERROR, message: '内部错误' }, 500)),
      // 结束 stubGlobal
    )
    // 走真实的会话恢复，验证 errorKind 归类能传导到页面文案
    // 执行恢复（预期失败）
    await restoreSession()
    // 断言：会话层把失败归类为 server
    expect(useSession().errorKind).toBe('server')

    // 挂载登录页
    const wrapper = mount(LoginView, { global: globalOptions })
    // 等待挂载期异步完成
    await flushPromises()

    // 取页面文本
    const text = wrapper.text()
    // 断言：渲染恢复警示卡
    expect(wrapper.find('.login-card__restore').exists()).toBe(true)
    // 断言：文案为服务端不可用
    expect(text).toContain(SERVER_UNAVAILABLE_MESSAGE)
    // 服务端有响应但失败，不能让用户去排查网络或后端是否启动
    // 断言：不出现网络不可用文案
    expect(text).not.toContain(NETWORK_UNAVAILABLE_MESSAGE)
    // 结束用例
  })

  // 用例：reason=server 时警示卡文案为「服务暂时不可用」
  it('reason=server 时警示卡文案为「服务暂时不可用」', async () => {
    // 模拟服务端故障导致的路由守卫跳转
    mocks.route.query = { next: '/admin', reason: 'server' }

    // 挂载登录页
    const wrapper = mount(LoginView, { global: globalOptions })
    // 等待挂载期异步完成
    await flushPromises()

    // 取页面文本
    const text = wrapper.text()
    // 断言：渲染恢复警示卡
    expect(wrapper.find('.login-card__restore').exists()).toBe(true)
    // 断言：文案为服务端不可用
    expect(text).toContain(SERVER_UNAVAILABLE_MESSAGE)
    // 断言：不出现网络不可用文案
    expect(text).not.toContain(NETWORK_UNAVAILABLE_MESSAGE)
    // 断言：仍提供重试按钮
    expect(text).toContain('重试读取会话')
    // 结束用例
  })

  // 用例：重试后会话变为匿名（401）时警示卡消失且 URL 不再带 reason
  it('重试后会话变为匿名（401）时警示卡消失且 URL 不再带 reason', async () => {
    // 以 reason=server 进入
    mocks.route.query = { next: '/admin', reason: 'server' }

    // 挂载登录页
    const wrapper = mount(LoginView, { global: globalOptions })
    // 等待挂载期异步完成
    await flushPromises()
    // 断言：初始有警示卡
    expect(wrapper.find('.login-card__restore').exists()).toBe(true)

    // 服务端恢复：会话确实已失效，页面回到可登录状态
    // 替换全局 fetch
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 桩函数返回 401
      vi.fn(
        async () =>
          // 会话已失效
          jsonResponse({ code: ErrorCode.UNAUTHENTICATED, message: '请先登录' }, 401),
        // 结束 stubGlobal
      ),
    )
    // 定位重试按钮
    const retry = wrapper.findAll('button').find((item) => item.text().includes('重试读取会话'))
    // 点击重试
    await retry!.trigger('click')
    // 等待重试完成
    await flushPromises()

    // 断言：会话状态为 anonymous
    expect(useSession().status).toBe('anonymous')
    // 断言：警示卡消失，页面回到正常登录态
    expect(wrapper.find('.login-card__restore').exists()).toBe(false)
    // 断言：文案也不再出现
    expect(wrapper.text()).not.toContain(SERVER_UNAVAILABLE_MESSAGE)
    // 过期的 reason 必须从地址栏去掉，同时保留登录后的回跳目标
    // 断言：replace 到 /login 且只保留 next
    expect(mocks.replace).toHaveBeenCalledWith({ path: '/login', query: { next: '/admin' } })
    // 结束用例
  })

  // 用例：重试后恢复登录时直接回到 next 目标页
  it('重试后恢复登录时直接回到 next 目标页', async () => {
    // 模拟守卫带了 next 与网络失败原因
    mocks.route.query = { next: '/admin/reservations', reason: 'unavailable' }

    // 挂载登录页
    const wrapper = mount(LoginView, { global: globalOptions })
    // 等待挂载期异步完成
    await flushPromises()

    // 替换全局 fetch
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 恢复成功返回标准会话
      vi.fn(async () => jsonResponse(sessionBody)),
      // 结束 stubGlobal
    )
    // 定位重试按钮
    const retry = wrapper.findAll('button').find((item) => item.text().includes('重试读取会话'))
    // 点击重试
    await retry!.trigger('click')
    // 等待恢复完成
    await flushPromises()

    // 断言：会话已认证
    expect(useSession().status).toBe('authenticated')
    // 断言：直接跳到用户原本要去的预订页
    expect(mocks.replace).toHaveBeenCalledWith('/admin/reservations')
    // 结束用例
  })
  // 结束分组
})

/** 按 URL 分流的 fetch 桩：门店列表与登录各返回各的响应 */
// 按 URL 分流的 fetch 桩：门店列表与登录各返回各的响应
function stubRoutedFetch(
  // handler 同时拿到 url 与 init，用例可按请求体决策
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
  // 结束参数声明
) {
  // 包装成 vi.fn 并记录调用
  const mock = vi.fn(async (input: string, init?: RequestInit) => handler(input, init))
  // 替换全局 fetch
  vi.stubGlobal('fetch', mock)
  // 返回桩函数供断言
  return mock
  // 结束 stubRoutedFetch
}

/** 取出所有登录请求体，按发送顺序 */
// 取出所有登录请求体，按发送顺序
function loginBodies(mock: ReturnType<typeof stubRoutedFetch>): Array<Record<string, unknown>> {
  // 遍历全部调用
  return (
    mock.mock.calls
      // 只保留登录接口的调用
      .filter(([url]) => String(url).includes('/auth/login'))
      // 把请求体解析成对象
      .map(([, init]) => JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
  )
  // 结束 loginBodies
}

/** 当前渲染出的表单项标签，用于判断「门店」下拉是否出现 */
// 当前渲染出的表单项标签，用于判断「门店」下拉是否出现
function formLabels(wrapper: VueWrapper): string[] {
  // 读取所有表单项标签文本
  return wrapper.findAll('.el-form-item__label').map((item) => item.text())
  // 结束 formLabels
}

/** 门店下拉的占位文案：未选择时应为「请选择门店」 */
// 门店下拉的占位文案：未选择时应为「请选择门店」
function hotelPlaceholder(wrapper: VueWrapper): string {
  // 读取下拉占位符文本
  return wrapper.find('.el-select__placeholder').text()
  // 结束 hotelPlaceholder
}

/**
 * 在门店下拉里选中某家门店。
 * 候选项渲染在 teleport 出来的弹层里，点击链路脆弱，
 * 这里直接驱动 `v-model` 与 `change`，与用户真实选择后父组件收到的信号一致。
 */
// 在门店下拉里选中某家门店（直接驱动 v-model 与 change，等价于用户选择）
async function chooseHotel(wrapper: VueWrapper, id: string): Promise<void> {
  // 定位唯一的下拉组件
  const select = wrapper.findComponent(ElSelect)
  // 断言：下拉已渲染，否则无法选择
  expect(select.exists()).toBe(true)
  // 驱动 v-model 更新（受控组件的标准做法）
  select.vm.$emit('update:modelValue', id)
  // 同时触发 change 事件，与真实选择保持一致
  select.vm.$emit('change', id)
  // 等待响应式更新
  await flushPromises()
  // 结束 chooseHotel
}

/** 等过 `ElFormItem` 错误提示的 100ms 防抖 */
// 等过 ElFormItem 错误提示的 100ms 防抖
async function settle(): Promise<void> {
  // 先冲洗一遍微任务
  await flushPromises()
  // 再等 150ms 跨过防抖窗口
  await new Promise((resolve) => setTimeout(resolve, 150))
  // 最后冲洗，确保错误提示已上屏
  await flushPromises()
  // 结束 settle
}

// 分组：门店选择（多店 / 单店 / 补选 / 列表失败）
describe('LoginView 门店选择', () => {
  // 两家门店的夹具
  const twoHotels = [
    // 望江门店
    { id: 'h1', name: '望江门店' },
    // 南山门店
    { id: 'h2', name: '南山门店' },
    // 结束夹具
  ]

  // 用例：两家门店时显示下拉，默认不选并提示「请选择门店」
  it('两家门店时显示门店下拉，默认不选并提示「请选择门店」', async () => {
    // 按 URL 分流：门店接口返回两家门店，登录接口返回会话
    const fetchMock = stubRoutedFetch(
      (url) =>
        // 命中公开门店接口
        url.includes('/public/hotels')
          ? // 返回两家门店，页面应渲染下拉
            jsonResponse({ items: twoHotels })
          : // 其他请求（登录）返回成功会话
            jsonResponse(sessionBody),
      // 结束 handler
    )

    // 挂载登录页
    const wrapper = mount(LoginView, { global: globalOptions })
    // 等待门店列表加载完成
    await flushPromises()

    // 断言：门店下拉已渲染
    expect(wrapper.find('.el-select').exists()).toBe(true)
    // 断言：出现「门店」表单项标签
    expect(formLabels(wrapper)).toContain('门店')
    // 下拉必须有可读标签，屏幕阅读器能读出「门店」
    // 断言：带 aria-label=门店 的控件存在
    expect(wrapper.find('[aria-label="门店"]').exists()).toBe(true)
    // 默认不预选任何门店：预选排序第一家会把员工投到别家门店
    // 断言：占位文案为「请选择门店」，说明未预选
    expect(hotelPlaceholder(wrapper)).toBe('请选择门店')

    // 填写凭据并提交
    await submitCredentials(wrapper)

    // 未选择门店时请求体不带 hotelId，由服务端按唯一账号处理
    // 断言：登录请求体只有账号密码
    expect(loginBodies(fetchMock)).toEqual([{ username: 'front', password: 'secret' }])
    // 断言：登录成功
    expect(useSession().status).toBe('authenticated')
    // 结束用例
  })

  // 用例：选择了门店后登录请求带该门店 ID
  it('选择了门店后登录请求带该门店 ID', async () => {
    // 按 URL 分流（同前）
    const fetchMock = stubRoutedFetch(
      (url) =>
        // 门店接口
        url.includes('/public/hotels')
          ? // 返回两家门店
            jsonResponse({ items: twoHotels })
          : // 登录接口返回成功
            jsonResponse(sessionBody),
      // 结束 handler
    )

    // 挂载登录页
    const wrapper = mount(LoginView, { global: globalOptions })
    // 等待门店列表加载完成
    await flushPromises()

    // 在下拉里选择南山门店 h2
    await chooseHotel(wrapper, 'h2')
    // 断言：下拉显示所选门店名，用户可见选择结果
    expect(hotelPlaceholder(wrapper)).toBe('南山门店')

    // 提交凭据
    await submitCredentials(wrapper)

    // 断言：请求体带 hotelId=h2
    expect(loginBodies(fetchMock)).toEqual([
      // 与所选门店一致
      { username: 'front', password: 'secret', hotelId: 'h2' },
      // 结束断言
    ])
    // 断言：登录成功
    expect(useSession().status).toBe('authenticated')
    // 结束用例
  })

  // 用例：只有一家门店时隐藏下拉，但请求体仍带该门店 ID
  it('只有一家门店时不显示下拉，但请求体仍带该门店 ID', async () => {
    // 按 URL 分流：门店接口只返回一家门店
    const fetchMock = stubRoutedFetch(
      (url) =>
        // 门店接口
        url.includes('/public/hotels')
          ? // 唯一门店
            jsonResponse({ items: [{ id: 'only', name: '唯一门店' }] })
          : // 登录接口返回成功
            jsonResponse(sessionBody),
      // 结束 handler
    )

    // 挂载登录页
    const wrapper = mount(LoginView, { global: globalOptions })
    // 等待门店列表加载完成
    await flushPromises()

    // 断言：不渲染下拉，单店无需选择
    expect(wrapper.find('.el-select').exists()).toBe(false)
    // 断言：也没有「门店」表单项
    expect(formLabels(wrapper)).not.toContain('门店')

    // 提交凭据
    await submitCredentials(wrapper)

    // 断言：请求体仍带唯一门店的 ID，服务端据此确定门店上下文
    expect(loginBodies(fetchMock)).toEqual([
      // 门店 ID 为 only
      { username: 'front', password: 'secret', hotelId: 'only' },
      // 结束断言
    ])
    // 结束用例
  })

  // 用例：400 fieldErrors.hotelId 时在门店字段提示、聚焦下拉，且不清空账号密码
  it('400 fieldErrors.hotelId 时在门店字段提示、聚焦下拉，且不清空账号密码', async () => {
    // 按 URL 分流：门店接口正常，登录接口返回 400 要求补选门店
    stubRoutedFetch(
      (url) =>
        // 门店接口
        url.includes('/public/hotels')
          ? // 返回两家门店
            jsonResponse({ items: twoHotels })
          : // 登录接口返回 400
            jsonResponse(
              // 错误体
              {
                // 校验失败
                code: ErrorCode.VALIDATION_ERROR,
                // 总体提示
                message: '请求参数有误',
                // 字段错误：必须选择门店
                fieldErrors: { hotelId: HOTEL_SELECTION_REQUIRED_MESSAGE },
                // 结束错误体
              },
              // HTTP 400
              400,
              // 结束 jsonResponse
            ),
      // 结束 handler
    )

    // 挂载并 attachTo body，焦点断言需要真实 DOM
    const wrapper = mount(LoginView, { global: globalOptions, attachTo: document.body })
    // 等待门店列表加载完成
    await flushPromises()
    // 提交凭据（未选门店）
    await submitCredentials(wrapper)
    // 等待字段错误提示上屏
    await settle()

    // 断言：展示「该账号在多家门店存在」提示
    expect(wrapper.text()).toContain('该账号在多家门店存在')
    // 提示挂在门店下拉下方，不再叠加顶部红色错误条
    // 断言：存在表单项级错误提示
    expect(wrapper.find('.el-form-item__error').exists()).toBe(true)
    // 断言：没有顶部红色错误条
    expect(wrapper.find('.login-card__submit-error').exists()).toBe(false)
    // 焦点自动落到门店下拉，用户不必自己找控件
    // 断言：当前焦点元素是门店下拉（aria-label=门店）
    expect(document.activeElement?.getAttribute('aria-label')).toBe('门店')

    // 输入保留：用户只需补选门店再提交
    // 取全部输入框
    const inputs = wrapper.findAll('input')
    // 断言：账号仍是 front
    expect((inputs[0]!.element as HTMLInputElement).value).toBe('front')
    // 断言：密码仍是 secret
    expect((inputs[1]!.element as HTMLInputElement).value).toBe('secret')
    // 断言：会话未进入已认证状态
    expect(useSession().status).not.toBe('authenticated')
    // 卸载组件，清理 attachTo 到 body 的节点
    wrapper.unmount()
    // 结束用例
  })

  // 用例：补选门店后重试，请求带所选门店 ID 且字段错误随之清除
  it('补选门店后重试，请求带所选门店 ID 且字段错误随之清除', async () => {
    // 按 URL 分流的桩：根据请求体里是否有 hotelId 决定成功或 400
    const fetchMock = stubRoutedFetch((url, init) => {
      // 门店接口
      if (url.includes('/public/hotels')) {
        // 返回两家门店
        return jsonResponse({ items: twoHotels })
        // 结束 if
      }
      // 第一次未带 hotelId → 400；带上所选门店后成功
      // 解析登录请求体，只看 hotelId
      const body = JSON.parse(String(init?.body ?? '{}')) as { hotelId?: string }
      // 带了 hotelId 就返回成功会话
      return body.hotelId
        ? // 成功响应
          jsonResponse(sessionBody)
        : // 否则返回 400 要求补选门店
          jsonResponse(
            // 错误体
            {
              // 校验失败
              code: ErrorCode.VALIDATION_ERROR,
              // 总体提示
              message: '请求参数有误',
              // 字段错误：必须选择门店
              fieldErrors: { hotelId: HOTEL_SELECTION_REQUIRED_MESSAGE },
              // 结束错误体
            },
            // HTTP 400
            400,
            // 结束 jsonResponse
          )
      // 结束 handler
    })

    // 挂载登录页
    const wrapper = mount(LoginView, { global: globalOptions })
    // 等待门店列表加载完成
    await flushPromises()
    // 第一次提交（未选门店）
    await submitCredentials(wrapper)
    // 等待字段错误上屏
    await settle()
    // 断言：出现补选门店提示
    expect(wrapper.text()).toContain('该账号在多家门店存在')

    // 补选南山门店
    await chooseHotel(wrapper, 'h2')
    // 等待表单状态刷新
    await settle()
    // 选择即视为已修正，旧提示不再残留在下拉下方
    // 断言：表单项错误提示已消失
    expect(wrapper.find('.el-form-item__error').exists()).toBe(false)

    // 补选门店后再次提交（账号密码仍是上次的输入）
    // 再次提交
    await submitCredentials(wrapper)

    // 断言：第一次不带 hotelId、第二次带 hotelId=h2
    expect(loginBodies(fetchMock)).toEqual([
      // 第一次：只有账号密码
      { username: 'front', password: 'secret' },
      // 第二次：补上了所选门店
      { username: 'front', password: 'secret', hotelId: 'h2' },
      // 结束断言
    ])
    // 断言：登录成功
    expect(useSession().status).toBe('authenticated')
    // 结束用例
  })

  // 用例：门店列表为空时隐藏下拉，登录请求不带 hotelId
  it('门店列表为空时隐藏下拉，登录请求不带 hotelId', async () => {
    // 门店接口返回空列表，登录接口成功
    const fetchMock = stubRoutedFetch(
      (url) =>
        // 空列表
        url.includes('/public/hotels') ? jsonResponse({ items: [] }) : jsonResponse(sessionBody),
      // 结束 handler
    )

    // 挂载登录页
    const wrapper = mount(LoginView, { global: globalOptions })
    // 等待门店列表加载完成
    await flushPromises()

    // 断言：不渲染门店下拉
    expect(wrapper.find('.el-select').exists()).toBe(false)

    // 提交凭据
    await submitCredentials(wrapper)

    // 断言：请求体不带 hotelId
    expect(loginBodies(fetchMock)).toEqual([{ username: 'front', password: 'secret' }])
    // 断言：登录成功
    expect(useSession().status).toBe('authenticated')
    // 结束用例
  })

  // 用例：门店列表首次读取失败、服务端又要求选店时，要补拉列表并渲染下拉
  it('门店列表首次读取失败、服务端要求选店时补拉列表并渲染下拉', async () => {
    // 记录门店接口被调用次数，用于断言补拉发生了第 2 次
    let hotelsAttempt = 0
    // 按 URL 分流的桩
    stubRoutedFetch((url) => {
      // 门店接口
      if (url.includes('/public/hotels')) {
        // 计数自增
        hotelsAttempt += 1
        // 第一次请求模拟失败
        if (hotelsAttempt === 1) {
          // 抛网络异常
          throw new TypeError('Failed to fetch')
          // 结束 if
        }
        // 第二次及以后返回两家门店，页面才能渲染下拉
        return jsonResponse({ items: twoHotels })
        // 结束门店分支
      }
      // 其他请求（登录）返回 400 要求补选门店
      return jsonResponse(
        // 错误体
        {
          // 校验失败
          code: ErrorCode.VALIDATION_ERROR,
          // 总体提示
          message: '请求参数有误',
          // 字段错误：必须选择门店
          fieldErrors: { hotelId: HOTEL_SELECTION_REQUIRED_MESSAGE },
          // 结束错误体
        },
        // HTTP 400
        400,
        // 结束 jsonResponse
      )
      // 结束 handler
    })

    // 挂载登录页
    const wrapper = mount(LoginView, { global: globalOptions })
    // 等待首次门店请求失败
    await flushPromises()
    // 断言：此时没有门店下拉（列表为空）
    expect(wrapper.find('.el-select').exists()).toBe(false)

    // 提交凭据，触发 400
    await submitCredentials(wrapper)
    // 等待错误与补拉完成
    await settle()

    // 提示出现的同时把门店列表补回来，用户才能真正完成选择
    // 断言：出现补选门店提示
    expect(wrapper.text()).toContain('该账号在多家门店存在')
    // 断言：补拉后渲染出门店下拉
    expect(wrapper.find('.el-select').exists()).toBe(true)
    // 断言：门店接口被调用 2 次（首次失败 + 补拉）
    expect(hotelsAttempt).toBe(2)
    // 结束用例
  })

  // 用例：公开门店接口失败时仍能登录，请求体不带 hotelId
  it('公开门店接口失败时仍能登录，请求体不带 hotelId', async () => {
    // 门店接口抛错，登录接口成功
    const fetchMock = stubRoutedFetch((url) => {
      // 门店接口
      if (url.includes('/public/hotels')) {
        // 抛网络异常
        throw new TypeError('Failed to fetch')
        // 结束 if
      }
      // 登录接口返回成功会话
      return jsonResponse(sessionBody)
      // 结束 handler
    })

    // 挂载登录页
    const wrapper = mount(LoginView, { global: globalOptions })
    // 等待挂载期异步完成
    await flushPromises()

    // 门店列表拿不到不能阻塞登录，也不能把失败提示成登录失败
    // 断言：不渲染门店下拉
    expect(wrapper.find('.el-select').exists()).toBe(false)
    // 断言：不提示「无法连接服务」，避免把辅助请求的失败说成登录故障
    expect(wrapper.text()).not.toContain(NETWORK_UNAVAILABLE_MESSAGE)

    // 提交凭据
    await submitCredentials(wrapper)

    // 断言：请求体不带 hotelId
    expect(loginBodies(fetchMock)).toEqual([{ username: 'front', password: 'secret' }])
    // 断言：仍然登录成功，登录主流程不被门店列表拖垮
    expect(useSession().status).toBe('authenticated')
    // 结束用例
  })
  // 结束分组
})

/** 打开门店下拉并读取选项文案（选项挂在 body 上的浮层里） */
// 打开门店下拉并读取选项文案（选项挂在 body 上的浮层里）
async function openHotelOptions(wrapper: VueWrapper): Promise<string[]> {
  // 定位下拉组件
  const select = wrapper.findComponent(ElSelect)
  // 点击下拉触发器展开浮层
  await select.find('.el-select__wrapper').trigger('click')
  // 等待浮层渲染
  await flushPromises()
  // 读取 body 上所有候选项的文本
  return Array.from(document.body.querySelectorAll('.el-select-dropdown__item')).map(
    // 去空格后的选项文案
    (item) => item.textContent?.trim() ?? '',
    // 结束映射
  )
  // 结束 openHotelOptions
}

/** 取出门店列表请求的 URL，用于校验 `includeDisabled` 查询参数 */
// 取出门店列表请求的 URL，用于校验 includeDisabled 查询参数
function hotelCalls(mock: ReturnType<typeof stubRoutedFetch>): URL[] {
  // 遍历全部调用
  return (
    mock.mock.calls
      // 取请求地址字符串
      .map(([url]) => String(url))
      // 只保留门店接口
      .filter((url) => url.includes('/public/hotels'))
      // 解析成 URL 便于读查询参数
      .map((url) => new URL(url, 'http://localhost'))
  )
  // 结束 hotelCalls
}

// 分组：停用门店（多门店 SaaS 中「同名同密码账号」的区分手段）
describe('LoginView 停用门店', () => {
  /** 一家启用 + 一家停用：运维在停用门店、同名同密码前台在启用门店 */
  // 门店夹具
  const mixedHotels = [
    // 望江门店：启用
    { id: 'h1', name: '望江门店', enabled: true },
    // 老城门店：停用
    { id: 'h2', name: '老城门店', enabled: false },
    // 结束夹具
  ]

  // 用例：多店（含停用）默认不选，停用门店标注「（已停用）」但仍可选
  it('多店（含停用）默认不选，停用门店标注「（已停用）」但仍可选', async () => {
    // 门店接口返回含停用门店的列表，登录接口成功
    const fetchMock = stubRoutedFetch(
      (url) =>
        // 门店接口
        url.includes('/public/hotels')
          ? // 返回混合列表
            jsonResponse({ items: mixedHotels })
          : // 登录接口成功
            jsonResponse(sessionBody),
      // 结束 handler
    )

    // 挂载登录页
    const wrapper = mount(LoginView, { global: globalOptions })
    // 等待门店列表加载完成
    await flushPromises()

    // 登录页必须请求含停用门店的列表，否则停用门店的账号无店可选
    // 断言：查询参数 includeDisabled=true
    expect(hotelCalls(fetchMock)[0]?.searchParams.get('includeDisabled')).toBe('true')

    // 断言：渲染门店下拉
    expect(wrapper.find('.el-select').exists()).toBe(true)
    // 断言：默认不选（占位为请选择门店）
    expect(hotelPlaceholder(wrapper)).toBe('请选择门店')

    // 展开下拉并读取选项文案
    const options = await openHotelOptions(wrapper)
    // 断言：启用门店正常展示
    expect(options).toContain('望江门店')
    // 断言：停用门店带「（已停用）」标注，用户能区分
    expect(options).toContain('老城门店（已停用）')
    // 停用门店只是被标注，不是被禁用：选项本身可点选
    // 在浮层里定位停用门店的选项
    const disabledOption = Array.from(
      // 读取全部候选项
      document.body.querySelectorAll('.el-select-dropdown__item'),
      // 按文本找到老城门店
    ).find((item) => item.textContent?.includes('老城门店'))
    // 断言：选项没有 is-disabled 类，说明仍可选择
    expect(disabledOption?.className).not.toContain('is-disabled')

    // 默认不选 → 请求不带 hotelId，交给服务端按密码匹配集合判定
    // 提交凭据
    await submitCredentials(wrapper)
    // 断言：请求体不带 hotelId
    expect(loginBodies(fetchMock)).toEqual([{ username: 'front', password: 'secret' }])
    // 卸载组件，清理浮层
    wrapper.unmount()
    // 结束用例
  })

  // 用例：选择停用门店后登录请求带该门店 ID（用于区分同名同密码账号）
  it('选择停用门店后登录请求带该门店 ID（用于区分同名同密码账号）', async () => {
    // 门店接口返回混合列表，登录接口成功
    const fetchMock = stubRoutedFetch(
      (url) =>
        // 门店接口
        url.includes('/public/hotels')
          ? // 返回混合列表
            jsonResponse({ items: mixedHotels })
          : // 登录接口成功
            jsonResponse(sessionBody),
      // 结束 handler
    )

    // 挂载登录页
    const wrapper = mount(LoginView, { global: globalOptions })
    // 等待门店列表加载完成
    await flushPromises()

    // 选择停用的老城门店
    await chooseHotel(wrapper, 'h2')
    // 断言：下拉展示带停用标注的门店名
    expect(hotelPlaceholder(wrapper)).toBe('老城门店（已停用）')

    // 提交凭据
    await submitCredentials(wrapper)

    // 断言：请求体带 hotelId=h2，把员工定位到停用门店
    expect(loginBodies(fetchMock)).toEqual([
      // 与所选门店一致
      { username: 'front', password: 'secret', hotelId: 'h2' },
      // 结束断言
    ])
    // 断言：登录成功
    expect(useSession().status).toBe('authenticated')
    // 结束用例
  })

  // 用例：唯一门店已停用时隐藏下拉，且请求体不带 hotelId
  it('唯一门店已停用时隐藏下拉，且请求体不带 hotelId', async () => {
    // 门店接口只返回一个停用门店，登录接口成功
    const fetchMock = stubRoutedFetch(
      (url) =>
        // 门店接口
        url.includes('/public/hotels')
          ? // 唯一门店但已停用
            jsonResponse({ items: [{ id: 'disabled-only', name: '停用门店', enabled: false }] })
          : // 登录接口成功
            jsonResponse(sessionBody),
      // 结束 handler
    )

    // 挂载登录页
    const wrapper = mount(LoginView, { global: globalOptions })
    // 等待门店列表加载完成
    await flushPromises()

    // 断言：不渲染门店下拉
    expect(wrapper.find('.el-select').exists()).toBe(false)
    // 断言：也没有门店表单项
    expect(formLabels(wrapper)).not.toContain('门店')

    // 提交凭据
    await submitCredentials(wrapper)

    // 不能把停用门店硬塞给别的门店的账号
    // 断言：请求体不带 hotelId，交给服务端按账号匹配
    expect(loginBodies(fetchMock)).toEqual([{ username: 'front', password: 'secret' }])
    // 断言：登录成功
    expect(useSession().status).toBe('authenticated')
    // 结束用例
  })

  // 用例：唯一门店启用时隐藏下拉，但仍自动带上该门店 ID（回归）
  it('唯一门店启用时隐藏下拉，但仍自动带上该门店 ID（回归）', async () => {
    // 门店接口返回唯一启用门店，登录接口成功
    const fetchMock = stubRoutedFetch(
      (url) =>
        // 门店接口
        url.includes('/public/hotels')
          ? // 唯一且启用的门店
            jsonResponse({ items: [{ id: 'enabled-only', name: '唯一启用门店', enabled: true }] })
          : // 登录接口成功
            jsonResponse(sessionBody),
      // 结束 handler
    )

    // 挂载登录页
    const wrapper = mount(LoginView, { global: globalOptions })
    // 等待门店列表加载完成
    await flushPromises()

    // 断言：不渲染门店下拉（单店无需选择）
    expect(wrapper.find('.el-select').exists()).toBe(false)

    // 提交凭据
    await submitCredentials(wrapper)

    // 断言：自动带 hotelId=enabled-only，服务端无需猜测门店
    expect(loginBodies(fetchMock)).toEqual([
      // 门店 ID 与唯一门店一致
      { username: 'front', password: 'secret', hotelId: 'enabled-only' },
      // 结束断言
    ])
    // 断言：登录成功
    expect(useSession().status).toBe('authenticated')
    // 结束用例
  })
  // 结束分组
})
