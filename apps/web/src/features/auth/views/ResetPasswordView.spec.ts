/*
 * 【测试目标详述】重置密码页 ResetPasswordView 的行为：
 * 1) 从路由查询串读取 username / token 并预填到表单，用户只需输入新密码；
 * 2) 提交时把账号、令牌、新密码 POST 到 /auth/password-reset/confirm，成功后跳 /login；
 * 3) 令牌失效（后端 400）时统一提示「令牌无效或已过期」，避免把后端原始英文错误暴露给用户；
 * 4) 两次密码不一致时前端拦截，不发请求，也不跳转。
 * 路由被 mock 成可控对象，fetch 被 stub，测试不触网。
 */
/**
 * 重置密码页测试。
 * 覆盖：从查询串预填账号与令牌、成功后跳登录、失败一律提示「令牌无效或已过期」。
 */
// 引入 vitest 原语与 vi（mock 路由、打桩 fetch）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// 引入 flushPromises 与 mount
import { RouterLinkStub, flushPromises, mount } from '@vue/test-utils'
// 引入 VueWrapper 类型用于辅助函数签名
import type { VueWrapper } from '@vue/test-utils'
// 引入 Element Plus 插件
import ElementPlus from 'element-plus'

// 被测页面：重置密码页
import ResetPasswordView from './ResetPasswordView.vue'

// 用 vi.hoisted 提升 mock 变量，保证 mock 工厂能访问
const mocks = vi.hoisted(() => ({
  // 可控的当前路由对象：用例通过改 query 模拟不同的重置链接
  route: { query: {} as Record<string, unknown> },
  // 路由 replace 的 mock，用于断言成功后的跳转
  replace: vi.fn(async () => undefined),
}))
// mock vue-router，页面里的 useRoute / useRouter 都走假实现

// 返回可控路由，query 中带 username 与 token
vi.mock('vue-router', () => ({
  // useRouter 的 replace 与 push 指向同一个 mock，本页只用其一
  useRoute: () => mocks.route,
  // 结束 mock 工厂
  useRouter: () => ({ replace: mocks.replace, push: mocks.replace }),
}))

// 挂载共享配置：注册 Element Plus
const global = { plugins: [ElementPlus], stubs: { RouterLink: RouterLinkStub } }

// 构造 JSON 响应（本文件仅失败场景用到）
function jsonResponse(body: unknown, status = 200): Response {
  // 对象字面量
  return {
    // ok 由状态码推导
    ok: status >= 200 && status < 300,
    // 保留状态码
    status,
    // 空响应头
    headers: new Headers(),
    // json 返回错误体
    json: async () => body,
    // 类型断言为 Response
  } as unknown as Response
}

// 构造 204 空响应：成功重置密码时服务端不返回 body
function emptyResponse(status = 204): Response {
  // 对象字面量
  return {
    // 成功响应（204）
    ok: true,
    // 状态码 204 无内容
    status,
    // 空响应头
    headers: new Headers(),
    // json 解析直接抛错，模拟空 body
    json: async () => {
      // 模拟 JSON.parse('') 报错
      throw new SyntaxError('no body')
      // 结束 json 方法
    },
    // 类型断言为 Response
  } as unknown as Response
}

// 填两次新密码：按 placeholder 定位两个输入框
async function fillPasswords(wrapper: VueWrapper, password: string, confirm: string) {
  // 新密码输入框
  await wrapper.find('input[placeholder="请输入新密码"]').setValue(password)
  // 确认密码输入框
  await wrapper.find('input[placeholder="请再次输入新密码"]').setValue(confirm)
  // 结束 fillPasswords
}

// 提交表单并等过 Element Plus 校验错误的 100ms 防抖窗口
async function submit(wrapper: VueWrapper): Promise<void> {
  // 触发表单 submit 事件，走页面真实的校验与提交逻辑
  await wrapper.find('form').trigger('submit')
  // 等待提交链路里的微任务
  await flushPromises()
  // 额外等待 150ms，覆盖校验器与请求 mock 的异步
  await new Promise((resolve) => setTimeout(resolve, 150))
  // 再次冲洗微任务，确保提示与跳转已落地
  await flushPromises()
  // 结束 submit
}

// 每个用例前重置路由 query 与跳转记录
beforeEach(() => {
  // 默认带 username 与 token，模拟从邮件链接进入
  mocks.route.query = { username: 'front', token: 'tok-1' }
  // 清空 replace 的调用记录
  mocks.replace.mockClear()
  // 结束 beforeEach
})

// 每个用例后清理全局打桩
afterEach(() => {
  // 还原 fetch 等全局替换
  vi.unstubAllGlobals()
  // 结束 afterEach
})

// 分组：重置密码页的预填、提交与校验
describe('ResetPasswordView', () => {
  // 用例：查询串里的账号与令牌要预填，提交后跳登录页
  it('从查询串预填账号与令牌，提交后跳转登录页', async () => {
    // 桩函数返回 204 成功响应
    const fetchMock = vi.fn(async () => emptyResponse())
    // 安装桩函数
    vi.stubGlobal('fetch', fetchMock)

    // 挂载页面
    const wrapper = mount(ResetPasswordView, { global })
    // 等待挂载期异步完成
    await flushPromises()

    // 定位账号输入框
    const username = wrapper.find('input[placeholder="请输入员工账号"]')
    // 定位令牌输入框
    const token = wrapper.find('input[placeholder="请输入重置令牌"]')
    // 断言：账号已被预填为 front，用户无需手动输入
    expect((username.element as HTMLInputElement).value).toBe('front')
    // 断言：令牌已被预填为 tok-1，避免用户手动复制出错
    expect((token.element as HTMLInputElement).value).toBe('tok-1')

    // 填写两次一致的新密码
    await fillPasswords(wrapper, 'new-secret', 'new-secret')
    // 提交表单
    await submit(wrapper)

    // 取出第一次请求的 url 与 init
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    // 断言：请求路径为确认重置接口
    expect(url).toContain('/auth/password-reset/confirm')
    // 断言：请求体包含账号、令牌与新密码
    expect(JSON.parse(String(init.body))).toEqual({
      // 账号来自查询串
      username: 'front',
      // 令牌来自查询串
      token: 'tok-1',
      // 新密码来自用户输入
      password: 'new-secret',
      // 结束请求体断言
    })
    // 断言：成功后跳转登录页，让用户用新密码登录
    expect(mocks.replace).toHaveBeenCalledWith('/login')
  })

  // 用例：令牌失效时统一提示「令牌无效或已过期」
  it('令牌失效时统一提示「令牌无效或已过期」', async () => {
    // 替换全局 fetch
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 后端返回 400 与英文错误信息，验证前端不直接暴露原文
      vi.fn(async () => jsonResponse({ code: 'VALIDATION_ERROR', message: 'token expired' }, 400)),
      // 结束 stubGlobal
    )

    // 挂载页面
    const wrapper = mount(ResetPasswordView, { global })
    // 等待挂载期异步完成
    await flushPromises()
    // 填写一致的新密码
    await fillPasswords(wrapper, 'new-secret', 'new-secret')
    // 提交表单
    await submit(wrapper)

    // 断言：用户看到的是统一中文提示，而不是后端英文 message
    expect(wrapper.text()).toContain('令牌无效或已过期')
    // 断言：没有跳转登录页，用户可以重新走一次找回流程
    expect(mocks.replace).not.toHaveBeenCalled()
  })

  // 用例：两次密码不一致时前端直接拦截，不发请求
  it('两次密码不一致时提示且不提交', async () => {
    // 桩函数不设实现，仅用于断言未被调用
    const fetchMock = vi.fn()
    // 安装桩函数
    vi.stubGlobal('fetch', fetchMock)

    // 挂载页面
    const wrapper = mount(ResetPasswordView, { global })
    // 等待挂载期异步完成
    await flushPromises()
    // 两次输入不同的密码
    await fillPasswords(wrapper, 'new-secret', 'other-secret')
    // 提交表单
    await submit(wrapper)

    // 断言：提示两次输入的密码不一致
    expect(wrapper.text()).toContain('两次输入的密码不一致')
    // 断言：没有任何网络请求，前端校验先拦住
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
