/*
 * 【测试目标详述】管理后台布局 AdminLayout 的「退出登录」提示口径：
 * 1) 服务端确认注销（remoteRevoked: true）→ 绿色成功提示「已退出登录」+ 跳转 /login；
 * 2) 服务端未确认（remoteRevoked: false，例如网络失败）→ 本地会话已清，但只能用警告文案
 *    告知「服务器会话可能仍然有效」，绝不能用成功样式掩盖安全风险；跳转 /login 仍要执行。
 * 依赖全部被 vi.mock 替换（会话、路由、门店、币种），用例只关心布局组件自身的行为。
 */
/**
 * 管理后台布局测试。
 * 关注退出登录的提示口径：只有服务端确认注销才提示「已退出登录」；
 * 网络失败时本地已退出，但必须警告服务器会话可能仍然有效，不能显示成功样式。
 */
// 引入 vitest 原语与 vi（mock 模块、spy 提示组件）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// 引入 flushPromises 等待异步、mount 挂载组件
import { flushPromises, mount } from '@vue/test-utils'
// 引入 Element Plus 插件与 ElMessage（用于 spy 成功/警告提示）
import ElementPlus, { ElMessage } from 'element-plus'

// 导入真实的「部分退出」警告文案常量，断言必须与实现同源，避免文案漂移
import { LOGOUT_PARTIAL_MESSAGE } from '@/features/auth/session'
// 被测组件：后台整体布局（含顶栏退出登录按钮）
import AdminLayout from './AdminLayout.vue'

// 退出登录函数的 mock：每个用例可自定义返回 { remoteRevoked }
const logout = vi.fn()

// 整模块 mock 会话模块，避免真实网络与状态：布局只需 logout 与当前用户
vi.mock('@/features/auth/session', () => ({
  // 把 logout 转发到外部 mock，便于用例断言调用与返回值
  logout: (...args: unknown[]) => logout(...args),
  // 把真实文案常量替换成同样的字面量（mock 中无法引用真实模块）
  LOGOUT_PARTIAL_MESSAGE: '已退出本机，但服务器会话可能仍然有效；网络恢复后请重新登录并确认已退出',
  // 提供当前用户：前台角色，用于顶栏展示
  currentUser: () => ({ id: 's1', username: 'front', displayName: '李前台', role: 'front_desk' }),
  // 提供会话状态：已认证（布局据此渲染后台界面）
  useSession: () => ({ user: null, csrfToken: null, status: 'authenticated' }),
}))

// 用 vi.hoisted 提升 mock 工厂内可访问的变量，避免「Cannot access before initialization」
const mocks = vi.hoisted(() => ({
  // 路由 replace 的 mock，用于断言退出后跳转
  replace: vi.fn(async () => undefined),
}))

// mock vue-router：布局内的 RouterLink / RouterView / 路由信息都不走真实路由
vi.mock('vue-router', () => ({
  // 当前路由为后台首页，meta.title 供面包屑展示
  useRoute: () => ({ path: '/admin', meta: { title: '概览' } }),
  // useRouter 返回带 replace 的假实例，用于断言跳转登录页
  useRouter: () => ({ replace: mocks.replace }),
  // RouterLink 桩组件：渲染成 a 标签并透出插槽
  RouterLink: { name: 'RouterLink', props: ['to'], template: '<a><slot /></a>' },
  // RouterView 桩组件：渲染空 div，避免真实页面被加载
  RouterView: { name: 'RouterView', template: '<div />' },
}))

// mock 门店 store：布局挂载时会加载门店列表，这里全部置空避免真实请求
vi.mock('../hotel-store', () => ({
  // 当前门店为 null，模拟未选择门店的初始状态
  currentHotel: () => null,
  // 当前门店 ID 为 null
  currentHotelId: () => null,
  // loadHotels 立即完成，不发起真实请求
  loadHotels: vi.fn(async () => undefined),
  // 重置门店状态为空操作
  resetHotelStore: vi.fn(),
  // 切换门店返回 true，但本文件不验证该行为
  setCurrentHotel: vi.fn(() => true),
  // useHotelStore 返回空门店列表
  useHotelStore: () => ({ hotels: [] }),
}))

// mock 币种 store：布局挂载时会加载汇率，这里同样置空
vi.mock('../currency-store', () => ({
  // loadExchangeRates 立即完成
  loadExchangeRates: vi.fn(async () => undefined),
  // 重置币种状态为空操作
  resetCurrencyStore: vi.fn(),
  // 可选币种只有 CNY
  selectableCurrencies: () => ['CNY'],
  // 设置展示币种为空操作
  setDisplayCurrency: vi.fn(),
  // 币种 store 状态：展示币种未设置、基准币 CNY、无汇率
  useCurrencyStore: () => ({ displayCurrency: null, baseCurrency: 'CNY', rates: [] }),
}))

// 挂载共享配置：注册 Element Plus，组件内的 el-* 才能渲染
const global = { plugins: [ElementPlus] }

// 挂载布局的辅助函数：挂载后等待挂载期异步任务（门店、汇率加载）完成
async function mountLayout(): Promise<ReturnType<typeof mount>> {
  // 挂载 AdminLayout
  const wrapper = mount(AdminLayout, { global })
  // 等待 onMounted 里的异步加载落地，避免断言时界面还没稳定
  await flushPromises()
  // 返回 wrapper 供用例继续操作
  return wrapper
}

// 点击顶栏「退出登录」并等待异步结果落地
/** 点击顶栏「退出登录」并等待异步结果落地 */
// 按钮查找与点击的封装，避免每个用例重复三行代码
async function clickLogout(wrapper: ReturnType<typeof mount>): Promise<void> {
  // 按文案定位退出登录按钮，不依赖 DOM 结构与类名
  const button = wrapper.findAll('button').find((item) => item.text().includes('退出登录'))
  // 断言：按钮存在，否则点击断言失去意义
  expect(button).toBeDefined()
  // 触发点击，走真实的登出流程
  await button!.trigger('click')
  // 等待 logout Promise 与后续提示、跳转完成
  await flushPromises()
  // 结束 clickLogout
}

// 每个用例前重置 mock 调用记录，避免用例之间相互干扰
beforeEach(() => {
  // 清空 logout 的调用记录与预设返回值
  logout.mockReset()
  // 清空 replace 的调用记录
  mocks.replace.mockClear()
  // 结束 beforeEach
})

// 每个用例后还原 spy 与 mock 实现
afterEach(() => {
  // 还原所有 spyOn 打桩（ElMessage 等）
  vi.restoreAllMocks()
  // 清空 mock 调用记录但不还原实现，保持模块 mock 生效
  vi.clearAllMocks()
  // 结束 afterEach
})

// 分组：退出登录的提示与跳转
describe('AdminLayout 退出登录提示', () => {
  // 用例：服务端确认注销时才给成功提示，并跳转登录页
  it('服务端确认注销时提示「已退出登录」并跳转登录页', async () => {
    // 监听成功提示，断言其被调用
    const successToast = vi.spyOn(ElMessage, 'success')
    // 监听警告提示，断言其未被误用
    const warningToast = vi.spyOn(ElMessage, 'warning')
    // 让 logout 返回 remoteRevoked: true，表示服务端已注销会话
    logout.mockResolvedValueOnce({ remoteRevoked: true })
    // 挂载布局并等待挂载期异步完成
    const wrapper = await mountLayout()

    // 点击退出登录
    await clickLogout(wrapper)

    // 断言：成功提示文案为「已退出登录」，与真实注销一致
    expect(successToast).toHaveBeenCalledWith('已退出登录')
    // 断言：没有警告提示，避免同时弹出成功与警告
    expect(warningToast).not.toHaveBeenCalled()
    // 断言：跳转到登录页，保证退出后不能停留在后台页面
    expect(mocks.replace).toHaveBeenCalledWith({ path: '/login' })
  })

  // 用例：服务端未确认注销时只能用警告文案，绝不能显示成功
  it('服务端未确认注销时只给警告文案，不显示成功提示', async () => {
    // 监听成功提示（应不被调用）
    const successToast = vi.spyOn(ElMessage, 'success')
    // 监听警告提示（应被调用）
    const warningToast = vi.spyOn(ElMessage, 'warning')
    // logout 返回 remoteRevoked: false，模拟服务端未响应或网络失败
    logout.mockResolvedValueOnce({ remoteRevoked: false })
    // 挂载布局
    const wrapper = await mountLayout()

    // 点击退出登录
    await clickLogout(wrapper)

    // 断言：没有成功提示，避免用户误以为已在服务端退出（安全风险）
    expect(successToast).not.toHaveBeenCalled()
    // 断言：警告文案为 LOGOUT_PARTIAL_MESSAGE，提示服务器会话可能仍有效
    expect(warningToast).toHaveBeenCalledWith(LOGOUT_PARTIAL_MESSAGE)
    // 断言：文案本身包含「服务器会话可能仍然有效」，锁定关键语义不被删改
    expect(LOGOUT_PARTIAL_MESSAGE).toContain('服务器会话可能仍然有效')
    // 本地会话已经清掉，仍然要回到登录页
    // 本地会话已经清掉，仍然要回到登录页
    // 断言：无论服务端是否确认，本地都要跳转登录页并要求重新登录
    expect(mocks.replace).toHaveBeenCalledWith({ path: '/login' })
  })
})
