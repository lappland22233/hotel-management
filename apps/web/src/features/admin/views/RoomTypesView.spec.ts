/*
 * 【测试目标详述】房型列表视图 RoomTypesView 的四态渲染与按钮级权限：
 * 1) 加载中显示「加载中…」，成功后渲染列表（名称 + 格式化后的参考价）；
 * 2) 请求失败显示「请求失败」+ 错误原因，点击「重试」可恢复；
 * 3) 空结果展示空态文案「还没有房型」；
 * 4) 权限分级：manager（含 roomType:manage）可见「新建房型」「导入 CSV」「导出 CSV」；
 *    前台只有 roomType:view，必须隐藏「导入 CSV」与「新建房型」，但仍可导出。
 * api 模块与会话模块均被 mock，测试不依赖真实网络。
 */
/**
 * 房型列表视图测试：验证加载、失败+重试、空态、有数据分支，
 * 以及「导入 CSV」按 `roomType:manage` 显隐（导出只需 `roomType:view`）。
 * 通过 stub api 模块与会话模块，不依赖真实网络。
 */
// 引入 vitest 原语与 vi（mock 模块）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// 引入 flushPromises 与 mount
import { flushPromises, mount } from '@vue/test-utils'
// 引入 Element Plus 插件
import ElementPlus from 'element-plus'

// 被测页面：房型管理页
import RoomTypesView from './RoomTypesView.vue'
// 导入 ApiError 与错误码，用于构造失败场景
import { ApiError, ErrorCode } from '@/shared/api-client'

// 房型列表接口的 mock
const fetchRoomTypes = vi.fn()

/** 可变的角色，用于验证按钮级权限 */
// 用 hoisted 提升角色变量，mock 工厂里可动态读取
const sessionMock = vi.hoisted(() => ({ role: 'manager' as 'manager' | 'front_desk' }))

// mock 后台接口模块，页面不发真实请求
vi.mock('../api/admin-api', () => ({
  // 转发房型列表查询，便于断言
  fetchRoomTypes: (...args: unknown[]) => fetchRoomTypes(...args),
  // 新建房型
  createRoomType: vi.fn(),
  // 更新房型
  updateRoomType: vi.fn(),
  // 导出 CSV
  exportRoomTypesCsv: vi.fn(),
  // 导入 CSV
  importRoomTypes: vi.fn(),
  // 公开房型
  fetchPublicRoomTypes: vi.fn(),
  // 房间列表
  fetchRooms: vi.fn(),
  // 新建房间
  createRoom: vi.fn(),
  // 更新房间
  updateRoom: vi.fn(),
  // 保洁完成
  markRoomClean: vi.fn(),
  // 房态查询
  fetchRoomStatus: vi.fn(),
  // 预订列表
  fetchReservations: vi.fn(),
  // 预订详情
  fetchReservation: vi.fn(),
  // 新建预订
  createReservation: vi.fn(),
  // 更新预订
  updateReservation: vi.fn(),
  // 取消预订
  cancelReservation: vi.fn(),
  // 入住
  checkInReservation: vi.fn(),
  // 退房
  checkOutReservation: vi.fn(),
  // 员工列表
  fetchStaff: vi.fn(),
  // 新建员工
  createStaff: vi.fn(),
  // 更新员工
  updateStaff: vi.fn(),
  // 审计日志
  fetchAuditLogs: vi.fn(),
  // 结束 mock 工厂
}))

// mock 会话模块，当前用户角色由 sessionMock 动态给出
vi.mock('@/features/auth/session', () => ({
  // 当前用户
  currentUser: () => ({
    // 用户 ID
    id: 's1',
    // 账号
    username: 'manager',
    // 姓名
    displayName: '张经理',
    // 角色取自可变夹具，用于切换权限
    role: sessionMock.role,
    // 所属门店
    hotelId: 'h1',
    // 结束用户对象
  }),
  // CSRF 令牌
  currentCsrfToken: () => 'csrf',
  // 已认证的会话状态
  useSession: () => ({ user: null, csrfToken: null, status: 'authenticated', errorMessage: null }),
  // 恢复会话
  restoreSession: vi.fn(),
  // 登录
  login: vi.fn(),
  // 退出登录
  logout: vi.fn(),
  // 重置会话
  resetSession: vi.fn(),
  // 结束 mock 工厂
}))

// 挂载共享配置：注册 Element Plus
const global = { plugins: [ElementPlus] }
// 房型夹具
const roomType = {
  // 房型 ID
  id: 'rt1',
  // 名称（断言列表文本用）
  name: '高级大床房',
  // 描述为空
  description: '',
  // 床型
  bedType: '1 张大床',
  // 可住 2 人
  capacity: 2,
  // 设施为空
  amenities: [],
  // 图片为空
  imageUrls: [],
  // 每晚 68000 分
  nightlyRateCents: 68000,
  // 币种 CNY
  currency: 'CNY',
  // 上架状态
  enabled: true,
  // 结束夹具
}

// 每个用例前重置列表 mock 与角色
beforeEach(() => {
  // 清空列表 mock 的实现与调用记录
  fetchRoomTypes.mockReset()
  // 默认角色为经理（拥有 roomType:manage）
  sessionMock.role = 'manager'
  // 结束 beforeEach
})

// 每个用例后清空 mock 调用记录
afterEach(() => {
  // 清空调用记录但保留实现
  vi.clearAllMocks()
  // 结束 afterEach
})

// 分组：RoomTypesView 的渲染与权限
describe('RoomTypesView', () => {
  // 用例：加载中先显示加载态，成功后渲染列表
  it('加载中先显示加载态，成功后渲染列表', async () => {
    // 保存 promise 的 resolve 句柄，用于控制请求完成时机
    let resolve: (value: unknown) => void = () => undefined
    // 让列表请求返回一个手动控制的 promise
    fetchRoomTypes.mockReturnValue(
      // 构造未完成的 promise
      new Promise((done) => {
        // 保存 resolve
        resolve = done
        // 结束 Promise 构造
      }),
      // 结束 mockReturnValue
    )

    // 挂载页面
    const wrapper = mount(RoomTypesView, { global })
    // 等待挂载期微任务（此时请求仍未完成）
    await flushPromises()
    // 断言：展示「加载中…」，用户知道正在取数据
    expect(wrapper.text()).toContain('加载中…')

    // 手动让请求成功返回一条房型
    resolve({ items: [roomType], total: 1, page: 1, pageSize: 20 })
    // 等待渲染更新
    await flushPromises()

    // 断言：加载态消失
    expect(wrapper.text()).not.toContain('加载中…')
    // 断言：渲染出房型名称
    expect(wrapper.text()).toContain('高级大床房')
    // 断言：展示格式化后的参考价 ¥680.00，说明金额按分转元展示
    expect(wrapper.text()).toContain('¥680.00')
    // 结束用例
  })

  // 用例：失败时显示「请求失败」并可重试
  it('失败时显示「请求失败」并可重试', async () => {
    // 让列表请求失败（网络错误）
    fetchRoomTypes.mockRejectedValueOnce(
      // 构造 ApiError 网络错误，文案为真实提示
      new ApiError({ code: ErrorCode.NETWORK_ERROR, message: '网络不可用，请稍后重试' }),
      // 结束错误构造
    )

    // 挂载页面
    const wrapper = mount(RoomTypesView, { global })
    // 等待失败状态渲染
    await flushPromises()

    // 断言：展示「请求失败」标题
    expect(wrapper.text()).toContain('请求失败')
    // 断言：展示具体错误原因，便于用户判断
    expect(wrapper.text()).toContain('网络不可用')

    // 重试成功后显示数据
    // 让下一次调用成功返回一条房型
    fetchRoomTypes.mockResolvedValueOnce({ items: [roomType], total: 1, page: 1, pageSize: 20 })
    // 定位「重试」按钮
    const retry = wrapper.findAll('button').find((item) => item.text().includes('重试'))
    // 断言：按钮存在
    expect(retry).toBeDefined()
    // 点击重试
    await retry!.trigger('click')
    // 等待重试请求完成
    await flushPromises()

    // 断言：重试后渲染出房型名称
    expect(wrapper.text()).toContain('高级大床房')
    // 断言：接口共被调用 2 次（首次失败 + 重试）
    expect(fetchRoomTypes).toHaveBeenCalledTimes(2)
    // 结束用例
  })

  // 用例：空结果时显示空态文案
  it('空结果时显示空态文案', async () => {
    // 列表返回空分页
    fetchRoomTypes.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
    // 挂载页面
    const wrapper = mount(RoomTypesView, { global })
    // 等待请求完成
    await flushPromises()

    // 断言：展示空态文案「还没有房型」，引导用户新建
    expect(wrapper.text()).toContain('还没有房型')
    // 结束用例
  })

  // 用例：经理可见新建房型按钮
  it('经理可见新建房型按钮', async () => {
    // 列表返回空分页（本用例只关心按钮）
    fetchRoomTypes.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
    // 挂载页面
    const wrapper = mount(RoomTypesView, { global })
    // 等待请求完成
    await flushPromises()

    // 断言：出现「新建房型」入口
    expect(wrapper.text()).toContain('新建房型')
    // 结束用例
  })

  // 用例：有 roomType:manage 时可见「导入 CSV」与「导出 CSV」
  it('有 roomType:manage 时可见「导入 CSV」与「导出 CSV」', async () => {
    // 列表返回空分页
    fetchRoomTypes.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
    // 挂载页面
    const wrapper = mount(RoomTypesView, { global })
    // 等待请求完成
    await flushPromises()

    // 断言：批量导入入口可见（需要 manage 权限）
    expect(wrapper.text()).toContain('导入 CSV')
    // 断言：导出入口可见
    expect(wrapper.text()).toContain('导出 CSV')
    // 结束用例
  })

  // 用例：只有 roomType:view 时隐藏「导入 CSV」，仍可导出
  it('只有 roomType:view 时隐藏「导入 CSV」，仍可导出', async () => {
    // 把当前用户切成前台（只有 roomType:view）
    sessionMock.role = 'front_desk'
    // 列表返回空分页
    fetchRoomTypes.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
    // 挂载页面
    const wrapper = mount(RoomTypesView, { global })
    // 等待请求完成
    await flushPromises()

    // 断言：没有「导入 CSV」，批量写入属于管理权限
    expect(wrapper.text()).not.toContain('导入 CSV')
    // 断言：也没有「新建房型」，前台不能改房型配置
    expect(wrapper.text()).not.toContain('新建房型')
    // 断言：仍保留「导出 CSV」，导出属于只读能力
    expect(wrapper.text()).toContain('导出 CSV')
    // 结束用例
  })
  // 结束分组
})
