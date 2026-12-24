/*
 * 【测试目标详述】员工注册页 RegisterView（邀请码制注册，注册成功即登录）：
 * 1) 邀请码必填，缺失时行内提示且不发请求、会话保持 unknown；
 * 2) 两次密码必须一致，不一致时前端拦截；
 * 3) 弱口令/疑似外部系统凭据（如游戏入口）不得注册为员工密码，且要保留邀请码方便换密码；
 * 4) 成功后写入内存会话（状态、用户、CSRF 令牌）并跳转 /admin；
 * 5) 服务端 fieldErrors 回填到对应字段，已填内容不得丢失。
 * 会话层使用真实实现，仅 stub fetch，以此验证「注册即登录」的完整链路。
 */
/**
 * 注册页测试。
 * 覆盖：邀请码必填、两次密码一致校验、成功后写入会话并跳转后台、服务端 `fieldErrors` 回填。
 * 会话层使用真实实现（`session.register`），只 stub `fetch`，以此验证「注册即登录」。
 */
// 引入 vitest 原语与 vi（mock 路由、打桩 fetch）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// 引入 flushPromises 与 mount
import { RouterLinkStub, flushPromises, mount } from '@vue/test-utils'
// 引入 VueWrapper 类型用于辅助函数签名
import type { VueWrapper } from '@vue/test-utils'
// 引入 Element Plus 插件
import ElementPlus from 'element-plus'

// 导入真实会话模块的读接口与重置，用于断言注册后的登录态
import { currentCsrfToken, currentUser, resetSession, useSession } from '../session'
// 被测页面：员工注册页
import RegisterView from './RegisterView.vue'

// 用 vi.hoisted 提升 mock 变量
const mocks = vi.hoisted(() => ({
  // 路由 replace 的 mock，用于断言成功后跳转
  replace: vi.fn(async () => undefined),
}))
// mock vue-router：本页只用到路由跳转

// replace 与 push 指向同一个 mock
vi.mock('vue-router', () => ({
  // 结束 mock 工厂
  useRouter: () => ({ replace: mocks.replace, push: mocks.replace }),
}))

// 挂载共享配置：注册 Element Plus
const global = { plugins: [ElementPlus], stubs: { RouterLink: RouterLinkStub } }

// 注册成功返回的会话响应体
const SESSION_BODY = {
  // 用户信息
  user: {
    // 新员工 ID
    id: 's9',
    // 登录账号
    username: 'newstaff',
    // 姓名
    displayName: '王新人',
    // 默认角色：前台
    role: 'front_desk',
    // 所属门店 h1
    hotelId: 'h1',
    // 结束用户信息
  },
  // CSRF 令牌，注册即登录后直接可用
  csrfToken: 'csrf-new',
  // 结束响应体
}

// 构造 JSON 响应
function jsonResponse(body: unknown, status = 200): Response {
  // 对象字面量
  return {
    // ok 由状态码推导
    ok: status >= 200 && status < 300,
    // 保留状态码（201 表示创建成功）
    status,
    // 空响应头
    headers: new Headers(),
    // json 返回预设 body
    json: async () => body,
    // 类型断言为 Response
  } as unknown as Response
}

// 按字段名批量填表单：key 与 placeholder 的映射集中维护
async function fill(
  // 组件包装器
  wrapper: VueWrapper,
  // 只允许这五个字段，避免拼错名字
  values: Partial<
    // 值类型为字符串
    Record<'inviteCode' | 'username' | 'displayName' | 'password' | 'confirm', string>
    // 结束类型参数
  >,
  // 开始函数体
): Promise<void> {
  // 字段名到 placeholder 的映射表
  const placeholders: Record<string, string> = {
    // 邀请码输入框
    inviteCode: '请输入一次性邀请码',
    // 登录账号输入框
    username: '请输入登录账号',
    // 姓名输入框
    displayName: '请输入姓名',
    // 密码输入框
    password: '请输入密码',
    // 确认密码输入框
    confirm: '请再次输入密码',
    // 结束映射表
  }
  // 遍历待填字段
  for (const [key, value] of Object.entries(values)) {
    // 按 placeholder 定位输入框
    const input = wrapper.find(`input[placeholder="${placeholders[key]}"]`)
    // 断言：输入框存在，缺失时直接报出字段名便于定位
    expect(input.exists(), `未找到输入框：${key}`).toBe(true)
    // 写入值，触发 v-model 更新
    await input.setValue(value as string)
    // 结束循环
  }
  // 结束 fill
}

/**
 * 提交表单并等待校验结果落地。
 * `ElFormItem` 的错误态经过 100ms 防抖才上屏，断言前必须等过这个窗口。
 */
// 触发 form submit，走页面真实校验与注册逻辑
async function submit(wrapper: VueWrapper): Promise<void> {
  // 等待提交链路的微任务
  await wrapper.find('form').trigger('submit')
  // 冲洗一次 Promise 队列
  await flushPromises()
  // 再等 150ms，跨过 Element Plus 的错误态防抖
  await new Promise((resolve) => setTimeout(resolve, 150))
  // 最后冲洗，确保提示已上屏
  await flushPromises()
  // 结束 submit
}

// 每个用例前重置路由 mock 与会话
beforeEach(() => {
  // 清空跳转调用记录
  mocks.replace.mockClear()
  // 重置会话（状态回到 unknown、令牌清空）
  resetSession()
  // 结束 beforeEach
})

// 每个用例后清理全局打桩与会话
afterEach(() => {
  // 还原 fetch
  vi.unstubAllGlobals()
  // 重置会话，避免登录态泄漏到其他测试文件
  resetSession()
  // 结束 afterEach
})

// 分组：注册页的校验、凭据安全与注册即登录
describe('RegisterView', () => {
  // 用例：未填邀请码时行内提示，且不发起请求
  it('未填邀请码时行内提示，且不发起请求', async () => {
    // 桩函数不设实现，仅用于断言未被调用
    const fetchMock = vi.fn()
    // 安装桩函数
    vi.stubGlobal('fetch', fetchMock)

    // 挂载页面
    const wrapper = mount(RegisterView, { global })
    // 等待挂载期异步完成
    await flushPromises()
    // 直接提交空表单
    await submit(wrapper)

    // 断言：给出「请输入邀请码」提示，说明邀请码是注册的前置条件
    expect(wrapper.text()).toContain('请输入邀请码')
    // 断言：没有发起请求，前端校验先拦住
    expect(fetchMock).not.toHaveBeenCalled()
    // 断言：会话状态仍为 unknown，注册失败不能留下半登录状态
    expect(useSession().status).toBe('unknown')
  })

  // 用例：两次密码不一致时提示且不提交
  it('两次密码不一致时提示且不提交', async () => {
    // 桩函数仅用于断言未被调用
    const fetchMock = vi.fn()
    // 安装桩函数
    vi.stubGlobal('fetch', fetchMock)

    // 挂载页面
    const wrapper = mount(RegisterView, { global })
    // 等待挂载期异步完成
    await flushPromises()
    // 填写除确认密码外全部正确的表单
    await fill(wrapper, {
      // 合法邀请码
      inviteCode: 'INV-1',
      // 账号
      username: 'newstaff',
      // 姓名
      displayName: '王新人',
      // 密码与确认密码不同
      password: 'secret1',
      // 确认密码故意写成 secret2
      confirm: 'secret2',
      // 结束表单数据
    })
    // 提交
    await submit(wrapper)

    // 断言：提示两次输入的密码不一致
    expect(wrapper.text()).toContain('两次输入的密码不一致')
    // 断言：没有任何请求发出
    expect(fetchMock).not.toHaveBeenCalled()
  })

  // 用例：不能把游戏入口（弱口令）注册成员工凭据，且要保留邀请码
  it('不能将游戏入口注册成员工凭据，保留邀请码以便换密码', async () => {
    // 桩函数仅用于断言未被调用
    const request = vi.fn()
    // 安装桩函数
    vi.stubGlobal('fetch', request)
    // 挂载页面（未等待 flushPromises，直接填表；该用例只关心校验结果）
    const wrapper = mount(RegisterView, { global })
    // 填写弱口令表单
    await fill(wrapper, {
      // 合法邀请码
      inviteCode: 'INV-1',
      // 账号为游戏入口账号
      username: '0d00',
      // 姓名
      displayName: '王新人',
      // 密码是 4 位纯数字弱口令
      password: '0721',
      // 确认密码一致
      confirm: '0721',
      // 结束表单数据
    })
    // 提交
    await submit(wrapper)
    // 断言：提示需更换密码，防止把外部系统的弱口令复用为员工密码
    expect(wrapper.text()).toContain('请更换密码')
    // 断言：邀请码输入框仍保留 INV-1
    expect(wrapper.get<HTMLInputElement>('input[autocomplete="one-time-code"]').element.value).toBe(
      // 用户无需重新申请邀请码即可换一个更强的密码
      'INV-1',
      // 结束断言
    )
    // 断言：没有发出请求，弱口令在客户端就被拒绝
    expect(request).not.toHaveBeenCalled()
    // 断言：没有跳转后台
    expect(mocks.replace).not.toHaveBeenCalled()
    // 卸载组件，避免残留的定时器/校验器影响后续用例
    wrapper.unmount()
  })

  // 用例：注册成功后写入会话并跳转 /admin
  it('注册成功后写入会话并跳转 /admin', async () => {
    // 桩函数返回 201 与完整会话
    const fetchMock = vi.fn(async () => jsonResponse(SESSION_BODY, 201))
    // 安装桩函数
    vi.stubGlobal('fetch', fetchMock)

    // 挂载页面
    const wrapper = mount(RegisterView, { global })
    // 等待挂载期异步完成
    await flushPromises()
    // 填写完整合法表单
    await fill(wrapper, {
      // 合法邀请码
      inviteCode: 'INV-1',
      // 账号
      username: 'newstaff',
      // 姓名
      displayName: '王新人',
      // 密码
      password: 'secret',
      // 确认密码与之一致
      confirm: 'secret',
      // 结束表单数据
    })
    // 提交
    await submit(wrapper)

    // 断言：只发了一次请求（注册），没有被额外调用
    expect(fetchMock).toHaveBeenCalledTimes(1)
    // 取出请求的 url 与 init
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    // 断言：命中注册接口
    expect(url).toContain('/auth/register')
    // 断言：使用 POST 创建账号
    expect(init.method).toBe('POST')
    // 断言：请求体只包含四个字段（确认密码不发送给服务端）
    expect(JSON.parse(String(init.body))).toEqual({
      // 邀请码
      inviteCode: 'INV-1',
      // 账号
      username: 'newstaff',
      // 姓名
      displayName: '王新人',
      // 密码
      password: 'secret',
      // 结束请求体断言
    })

    // 与登录共用同一套落地逻辑：内存会话被写入
    // 断言：会话状态为 authenticated，说明注册即登录
    expect(useSession().status).toBe('authenticated')
    // 断言：当前用户为刚注册的账号
    expect(currentUser()?.username).toBe('newstaff')
    // 断言：CSRF 令牌已缓存，进入后台即可发写请求
    expect(currentCsrfToken()).toBe('csrf-new')
    // 断言：跳转到后台首页
    expect(mocks.replace).toHaveBeenCalledWith('/admin')
  })

  // 用例：服务端 fieldErrors 回填到邀请码，并保留已填内容
  it('服务端 fieldErrors 回填到邀请码并保留已填内容', async () => {
    // 桩函数返回 400 校验错误
    const fetchMock = vi.fn(
      async () =>
        // 构造错误体
        jsonResponse(
          // 错误码：校验失败
          {
            // 总体提示
            code: 'VALIDATION_ERROR',
            // 字段级错误：邀请码无效或已过期
            message: '请检查填写内容',
            // 结束错误体
            fieldErrors: { inviteCode: '邀请码无效或已过期' },
            // 结束 jsonResponse 参数
          },
          // HTTP 400
          400,
          // 结束 jsonResponse 调用
        ),
      // 结束桩函数
    )
    // 安装桩函数
    vi.stubGlobal('fetch', fetchMock)

    // 挂载页面
    const wrapper = mount(RegisterView, { global })
    // 等待挂载期异步完成
    await flushPromises()
    // 填写表单（邀请码是错的）
    await fill(wrapper, {
      // 无效的邀请码
      inviteCode: 'BAD-CODE',
      // 账号
      username: 'newstaff',
      // 姓名
      displayName: '王新人',
      // 密码
      password: 'secret',
      // 确认密码
      confirm: 'secret',
      // 结束表单数据
    })
    // 提交
    await submit(wrapper)

    // 断言：字段级错误文案展示给用户，指明是邀请码问题
    expect(wrapper.text()).toContain('邀请码无效或已过期')
    // 定位邀请码输入框
    const input = wrapper.find('input[placeholder="请输入一次性邀请码"]')
    // 断言：输入内容仍为 BAD-CODE，用户只需换邀请码而不用重填其他字段
    expect((input.element as HTMLInputElement).value).toBe('BAD-CODE')
    // 断言：没有跳转后台
    expect(mocks.replace).not.toHaveBeenCalled()
    // 断言：会话没有进入已认证状态，注册失败不能登录
    expect(useSession().status).not.toBe('authenticated')
  })

  // 用例：注册页提供返回登录入口
  it('注册页提供返回登录入口', async () => {
    // 挂载页面
    const wrapper = mount(RegisterView, { global })
    // 等待挂载期异步完成
    await flushPromises()

    // 定位「返回登录」路由链接
    const link = wrapper
      .findAllComponents(RouterLinkStub)
      .find((item) => item.text().includes('返回登录'))
    // 断言：使用 RouterLink 指向 /login，用户可放弃注册回到登录页
    expect(link?.props('to')).toBe('/login')
  })
})
