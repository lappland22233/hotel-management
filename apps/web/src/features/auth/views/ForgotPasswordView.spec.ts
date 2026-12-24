/*
 * 【测试目标详述】找回密码页 ForgotPasswordView 的提示口径（涉及安全承诺，必须保守）：
 * 1) 账号为空时行内提示「请输入账号」，不发起请求；
 * 2) delivery=unavailable（含 202 空正文的保守降级）时只能提示「请联系门店经理或运维管理员」，
 *    绝不能说「已发送」——本系统没有自动邮件渠道，虚假承诺会让用户白等；
 * 3) delivery=dev-token 时展示开发环境令牌，并给出预填 username/token 的重置链接；
 * 4) 请求失败时只展示错误信息，不出现任何成功或渠道文案。
 */
/**
 * 找回密码页测试。
 * 覆盖：账号必填、`delivery` 两种交付方式对应的文案（无自动渠道时不得说「已发送」）、
 * 空响应按 unavailable 保守处理，以及开发环境 `devToken` 的展示与预填重置链接。
 */
// 引入 vitest 原语与 vi（打桩 fetch）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// 引入 flushPromises 与 mount
import { RouterLinkStub, flushPromises, mount } from '@vue/test-utils'
// 引入 Element Plus 插件
import ElementPlus from 'element-plus'

// 被测页面：找回密码页
import ForgotPasswordView from './ForgotPasswordView.vue'

// 挂载共享配置：注册 Element Plus
const global = { plugins: [ElementPlus], stubs: { RouterLink: RouterLinkStub } }

/** 两个中文文案必须成对出现/不出现，避免又回到「已发送」的说法 */
// 无自动渠道时唯一允许的引导文案
const MANUAL_RESET_HINT = '请联系门店经理或运维管理员'
// 禁止出现的虚假承诺文案
const SENT_CLAIM = '已发送'

/** 无正文的 202 响应：`json()` 与 `text()` 都没有内容 */
// status 默认 202（已受理但无内容）
function emptyResponse(status = 202): Response {
  // 对象字面量
  return {
    // ok 由状态码推导
    ok: status >= 200 && status < 300,
    // 保留状态码
    status,
    // 空响应头
    headers: new Headers(),
    // text 返回空串，模拟服务端不返回任何内容
    text: async () => '',
    // json 解析抛错，模拟空 body
    json: async () => {
      // 模拟 JSON.parse('') 报错
      throw new SyntaxError('Unexpected end of JSON input')
      // 结束 json 方法
    },
    // 类型断言为 Response
  } as unknown as Response
}

// 构造带 body 的 JSON 响应（本页需要 text 与 json 两种读取方式）
function jsonResponse(body: unknown, status = 202): Response {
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
    // text 返回序列化后的 body，兼容组件的两种解析路径
    text: async () => JSON.stringify(body),
    // 类型断言为 Response
  } as unknown as Response
}

/** 提交并等过 `ElFormItem` 100ms 的错误态防抖 */
// 等待提交链路的微任务
async function settle(): Promise<void> {
  // 冲洗 Promise 队列
  await flushPromises()
  // 再等 150ms，跨过 Element Plus 错误态防抖窗口
  await new Promise((resolve) => setTimeout(resolve, 150))
  // 最后再冲洗一次，确保提示已上屏
  await flushPromises()
  // 结束 settle
}

// 填账号并提交：多个用例复用的操作序列
async function submitUsername(wrapper: ReturnType<typeof mount>, username: string): Promise<void> {
  // 按 placeholder 定位账号输入框并赋值
  await wrapper.find('input[placeholder="请输入员工账号"]').setValue(username)
  // 触发表单提交
  await wrapper.find('form').trigger('submit')
  // 等待校验与请求落地
  await settle()
  // 结束 submitUsername
}

// 每个用例前清理全局打桩，保证用例间不串
beforeEach(() => {
  // 还原 fetch
  vi.unstubAllGlobals()
  // 结束 beforeEach
})

// 每个用例后同样清理
afterEach(() => {
  // 还原 fetch
  vi.unstubAllGlobals()
  // 结束 afterEach
})

// 分组：找回密码页的校验与交付方式文案
describe('ForgotPasswordView', () => {
  // 用例：账号为空时提示必填且不发起请求
  it('账号为空时提示且不发起请求', async () => {
    // 桩函数不设实现，仅用于断言未被调用
    const fetchMock = vi.fn()
    // 安装桩函数
    vi.stubGlobal('fetch', fetchMock)

    // 挂载页面
    const wrapper = mount(ForgotPasswordView, { global })
    // 等待挂载期异步完成
    await flushPromises()
    // 直接提交空表单
    await wrapper.find('form').trigger('submit')
    // 等待校验错误态上屏
    await settle()

    // 断言：没有发起请求，前端校验先拦住
    expect(fetchMock).not.toHaveBeenCalled()
    // 断言：给出「请输入账号」行内提示
    expect(wrapper.text()).toContain('请输入账号')
  })

  // 用例：202 空正文时必须按 unavailable 处理，不承诺「已发送」
  it('202 空正文时按 unavailable 提示联系门店经理，不承诺「已发送」', async () => {
    // 桩函数返回无正文的 202
    const fetchMock = vi.fn(async () => emptyResponse())
    // 安装桩函数
    vi.stubGlobal('fetch', fetchMock)

    // 挂载页面
    const wrapper = mount(ForgotPasswordView, { global })
    // 等待挂载期异步完成
    await flushPromises()
    // 填写账号并提交
    await submitUsername(wrapper, 'front')

    // 取出本次请求的 url 与 init
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    // 断言：请求路径为申请重置接口
    expect(url).toContain('/auth/password-reset/request')
    // 断言：请求体只带 username，不泄露其他信息
    expect(JSON.parse(String(init.body))).toEqual({ username: 'front' })

    // 断言：展示「请联系门店经理或运维管理员」，给出可行的人工路径
    expect(wrapper.text()).toContain(MANUAL_RESET_HINT)
    // 断言：绝不出现「已发送」，避免虚假承诺
    expect(wrapper.text()).not.toContain(SENT_CLAIM)
    // 断言：空正文时不会展示开发环境令牌
    expect(wrapper.text()).not.toContain('开发环境令牌')
  })

  // 用例：delivery=unavailable 时同样只给人工渠道文案
  it('delivery=unavailable 时提示联系门店经理或运维管理员，不出现「已发送」', async () => {
    // 替换全局 fetch
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 服务端明确返回 unavailable
      vi.fn(async () => jsonResponse({ delivery: 'unavailable' })),
      // 结束 stubGlobal
    )

    // 挂载页面
    const wrapper = mount(ForgotPasswordView, { global })
    // 等待挂载期异步完成
    await flushPromises()
    // 填写账号并提交
    await submitUsername(wrapper, 'front')

    // 断言：展示人工渠道提示
    expect(wrapper.text()).toContain(MANUAL_RESET_HINT)
    // 断言：不出现「已发送」
    expect(wrapper.text()).not.toContain(SENT_CLAIM)
    // 没有令牌时不该出现重置链接
    // 断言：页面上没有「前往重置密码」链接，避免给出无效入口
    expect(wrapper.findAll('a').some((item) => item.text().includes('前往重置密码'))).toBe(false)
  })

  // 用例：delivery=dev-token 时展示令牌并预填重置链接
  it('开发环境返回 devToken 时展示令牌并预填重置链接', async () => {
    // 替换全局 fetch
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 服务端返回开发环境令牌（仅开发/演示环境）
      vi.fn(async () => jsonResponse({ delivery: 'dev-token', devToken: 'dev-token-1' })),
      // 结束 stubGlobal
    )

    // 挂载页面
    const wrapper = mount(ForgotPasswordView, { global })
    // 等待挂载期异步完成
    await flushPromises()
    // 填写账号并提交
    await submitUsername(wrapper, 'front')

    // 断言：出现「开发环境令牌」标识，提醒这不是生产流程
    expect(wrapper.text()).toContain('开发环境令牌')
    // 断言：令牌原文展示，开发者可直接复制
    expect(wrapper.text()).toContain('dev-token-1')

    // 定位「前往重置密码」路由链接
    const link = wrapper
      .findAllComponents(RouterLinkStub)
      .find((item) => item.text().includes('前往重置密码'))
    // 断言：链接已预填 username 与 token，用户点击即可重置
    expect(link?.props('to')).toBe('/reset-password?username=front&token=dev-token-1')
  })

  // 用例：请求失败时只展示错误，不出现任何成功文案
  it('请求失败时展示错误提示且不显示成功文案', async () => {
    // 替换全局 fetch
    vi.stubGlobal(
      // 指定全局名
      'fetch',
      // 服务端 500 内部错误
      vi.fn(async () => jsonResponse({ code: 'INTERNAL_ERROR', message: '服务暂时不可用' }, 500)),
      // 结束 stubGlobal
    )

    // 挂载页面
    const wrapper = mount(ForgotPasswordView, { global })
    // 等待挂载期异步完成
    await flushPromises()
    // 填写账号并提交
    await submitUsername(wrapper, 'front')

    // 断言：展示服务端错误信息
    expect(wrapper.text()).toContain('服务暂时不可用')
    // 断言：不出现人工渠道提示，因为本次是失败而非降级
    expect(wrapper.text()).not.toContain(MANUAL_RESET_HINT)
    // 断言：也不出现「已发送」
    expect(wrapper.text()).not.toContain(SENT_CLAIM)
  })
})
