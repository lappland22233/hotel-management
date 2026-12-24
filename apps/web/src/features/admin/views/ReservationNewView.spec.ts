/*
 * 【测试目标详述】新建预订独立页 ReservationNewView 的摘要与提交链路：
 * 1) 未选日期时不查询可售、摘要显示 0 晚；选定区间后按公开接口判断可售，并算出房晚与估算总价；
 * 2) 切换房型后摘要金额随之变化；售罄房型给出提示但仍允许提交（最终由后端裁决）；
 * 3) 提交时必须带幂等键，payload 与表单一致，成功后跳回预订列表；
 * 4) 失败时回填服务端 fieldErrors 并保留已填内容；
 * 5) 缺少入住区间时前端直接拦住，不发起请求。
 */
/**
 * 新建预订独立页测试。
 * 覆盖：切换房型与日期后摘要的房晚/金额变化、可售查询参数、提交请求体，
 * 以及失败时回填 `fieldErrors` 并保留输入。
 */
// 引入 vitest 原语与 vi（mock 接口与路由）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// 引入 flushPromises 与 mount
import { flushPromises, mount } from '@vue/test-utils'
// 引入 VueWrapper 类型供辅助函数使用
import type { VueWrapper } from '@vue/test-utils'
// 引入 Element Plus 插件与两个组件引用（日期选择器、房型下拉）
import ElementPlus, { ElDatePicker, ElSelect } from 'element-plus'

// 导入 ApiError 与错误码，用于构造失败场景
import { ApiError, ErrorCode } from '@/shared/api-client'
// 被测页面：新建预订独立页
import ReservationNewView from './ReservationNewView.vue'

// 内部房型列表接口 mock（含停用房型，用于下拉）
const fetchRoomTypes = vi.fn()
// 公开可售接口 mock（按日期返回 available）
const fetchPublicRoomTypes = vi.fn()
// 新建预订接口 mock（断言 payload 与幂等键）
const createReservation = vi.fn()

// mock 后台接口模块
vi.mock('../api/admin-api', () => ({
  // 转发房型列表
  fetchRoomTypes: (...args: unknown[]) => fetchRoomTypes(...args),
  // 转发公开可售查询
  fetchPublicRoomTypes: (...args: unknown[]) => fetchPublicRoomTypes(...args),
  // 转发新建预订
  createReservation: (...args: unknown[]) => createReservation(...args),
  // 结束 mock 工厂
}))

// 用 hoisted 提升路由 mock
const mocks = vi.hoisted(() => ({
  // replace 的 mock，用于断言跳回列表
  replace: vi.fn(async () => undefined),
  // push 的 mock，本页可能用到
  push: vi.fn(async () => undefined),
}))

// mock vue-router：只提供路由跳转
vi.mock('vue-router', () => ({
  // 两者都指向 mock，便于统一断言
  useRouter: () => ({ replace: mocks.replace, push: mocks.push }),
  // 结束 mock 工厂
}))

// 挂载共享配置：注册 Element Plus
const global = { plugins: [ElementPlus] }

// 房型夹具：高级大床房（可售）
const DELUXE = {
  // 房型 ID
  id: 'rt-deluxe',
  // 名称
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
  // 每晚 68000 分（¥680）
  nightlyRateCents: 68000,
  // 币种
  currency: 'CNY',
  // 上架状态
  enabled: true,
  // 结束夹具
}

// 房型夹具：行政套房（金额更高、容量更大）
const SUITE = {
  // 房型 ID
  id: 'rt-suite',
  // 名称
  name: '行政套房',
  // 描述为空
  description: '',
  // 床型
  bedType: '1 张特大床',
  // 可住 4 人
  capacity: 4,
  // 设施为空
  amenities: [],
  // 图片为空
  imageUrls: [],
  // 每晚 128000 分（¥1280）
  nightlyRateCents: 128000,
  // 币种
  currency: 'CNY',
  // 上架状态
  enabled: true,
  // 结束夹具
}

// 挂载页面并等待初始化请求完成
async function mountView(): Promise<VueWrapper> {
  // 挂载组件
  const wrapper = mount(ReservationNewView, { global })
  // 等待房型列表等初始化请求落地
  await flushPromises()
  // 返回 wrapper
  return wrapper
  // 结束 mountView
}

/** 通过组件事件设置日期区间，避免依赖日期面板的交互细节 */
// 用 $emit 直接驱动日期选择器的 v-model
async function pickDates(wrapper: VueWrapper, range: [string, string]): Promise<void> {
  // 发出 update:modelValue，值为 [入住日, 离店日]
  wrapper.findComponent(ElDatePicker).vm.$emit('update:modelValue', range)
  // 等待响应式更新与可售查询
  await flushPromises()
  // 结束 pickDates
}

// 通过组件事件切换房型下拉值
async function pickRoomType(wrapper: VueWrapper, id: string): Promise<void> {
  // 驱动房型下拉 v-model
  wrapper.findComponent(ElSelect).vm.$emit('update:modelValue', id)
  // 等待更新与可售查询完成
  await flushPromises()
  // 结束 pickRoomType
}

// 填写联系人姓名与电话
async function fillContact(wrapper: VueWrapper): Promise<void> {
  // 姓名输入框写张三（字段统一称「联系人」）
  await wrapper.find('input[placeholder="请输入联系人姓名"]').setValue('张三')
  // 电话输入框写假号码
  await wrapper.find('input[placeholder="请输入联系人电话"]').setValue('13800000000')
  // 结束 fillContact
}

// 点击「创建预订」并等待校验与请求完成
async function submit(wrapper: VueWrapper): Promise<void> {
  // 按文案定位创建按钮
  await wrapper
    // 取全部按钮
    .findAll('button')
    // 找到包含文案的按钮
    .find((item) => item.text().includes('创建预订'))!
    // 取到按钮
    .trigger('click')
  // 触发点击
  await flushPromises()
  // 等待提交链路微任务
  await new Promise((resolve) => setTimeout(resolve, 150))
  // 再等 150ms 跨过 Element Plus 校验错误防抖
  await flushPromises()
  // 最后冲洗一次，确保界面与事件落地
}
// 结束 submit

// 每个用例前重置三个接口 mock 与路由 mock
beforeEach(() => {
  // 清空房型列表 mock
  fetchRoomTypes.mockReset()
  // 清空可售查询 mock
  fetchPublicRoomTypes.mockReset()
  // 清空新建预订 mock
  createReservation.mockReset()
  // 清空 replace 调用记录
  mocks.replace.mockClear()
  // 清空 push 调用记录
  mocks.push.mockClear()

  // 房型列表默认返回两个房型
  fetchRoomTypes.mockResolvedValue({
    // 高级大床房
    items: [DELUXE, SUITE],
    // 行政套房
    total: 2,
    // 总数 2
    page: 1,
    // 页码
    pageSize: 100,
    // 分页大小设为 100（一次性取全部）
  })
  // 结束房型响应
  fetchPublicRoomTypes.mockResolvedValue({
    // 可售查询默认返回：大床房可售、套房售罄
    items: [
      { ...DELUXE, available: true },
      { ...SUITE, available: false },
    ],
    total: 2,
    // 结束可售响应
    page: 1,
    // 结束 beforeEach
    pageSize: 100,
    // 结束 beforeEach
  })
})

// 每个用例后清空 mock 调用记录
afterEach(() => {
  // 清空调用记录但保留实现
  vi.clearAllMocks()
  // 结束 afterEach
})

// 分组：新建预订页的摘要、可售与提交
describe('ReservationNewView', () => {
  // 用例：选择日期后按公开接口判断可售并算出房晚与估算总价
  it('选择日期后按公开接口判断可售并算出房晚与估算总价', async () => {
    // 挂载页面
    const wrapper = await mountView()

    // 未选日期时不发可售查询
    // 断言：未调用可售接口，避免无意义查询
    expect(fetchPublicRoomTypes).not.toHaveBeenCalled()
    // 断言：摘要显示 0 晚，提示用户还需选择日期
    expect(wrapper.text()).toContain('0 晚')

    // 选择两晚的日期区间
    await pickDates(wrapper, ['2027-01-08', '2027-01-10'])

    // 断言：可售查询带了入住日与离店日
    expect(fetchPublicRoomTypes).toHaveBeenCalledWith(
      // 两个日期都进入查询条件
      expect.objectContaining({ checkinDate: '2027-01-08', checkoutDate: '2027-01-10' }),
      // 结束断言
    )
    // 断言：摘要显示 2 晚（房晚按含入住日不含离店日计算）
    expect(wrapper.text()).toContain('2 晚')
    // 默认选中第一个房型：680 元 × 2 晚
    // 断言：估算总价为 ¥1,360.00，含千分位与两位小数
    expect(wrapper.text()).toContain('¥1,360.00')
    // 断言：提示「所选区间还有房」，引导用户放心提交
    expect(wrapper.text()).toContain('所选区间还有房')
    // 结束用例
  })

  // 用例：切换房型后摘要金额随之变化，售罄房型给出提示
  it('切换房型后摘要金额随之变化，售罄房型给出提示', async () => {
    // 挂载页面
    const wrapper = await mountView()
    // 先选定两晚日期
    await pickDates(wrapper, ['2027-01-08', '2027-01-10'])

    // 切换到行政套房（1280 元/晚）
    await pickRoomType(wrapper, 'rt-suite')

    // 断言：摘要显示所选房型名称
    expect(wrapper.text()).toContain('行政套房')
    // 1280 元 × 2 晚
    // 断言：估算总价更新为 ¥2,560.00
    expect(wrapper.text()).toContain('¥2,560.00')
    // 断言：明确提示所选区间已无房，但仍允许提交由后端裁决（避免前端误拦）
    expect(wrapper.text()).toContain('所选区间已无房，仍可提交由后端裁决')
    // 结束用例
  })

  // 用例：提交带幂等键并跳回预订列表
  it('提交带幂等键并跳回预订列表', async () => {
    // 让新建预订成功返回一条记录
    createReservation.mockResolvedValueOnce({ id: 'r1' })
    // 挂载页面
    const wrapper = await mountView()
    // 选定两晚日期
    await pickDates(wrapper, ['2027-01-08', '2027-01-10'])
    // 填写联系人信息
    await fillContact(wrapper)

    // 提交表单
    await submit(wrapper)

    // 断言：接口被调用 1 次
    expect(createReservation).toHaveBeenCalledTimes(1)
    // 取出 payload 与幂等键
    const [payload, key] = createReservation.mock.calls[0] as unknown as [unknown, string]
    // 断言：payload 与表单一致
    expect(payload).toEqual({
      // 房型为默认选中的大床房
      roomTypeId: 'rt-deluxe',
      // 入住日
      checkinDate: '2027-01-08',
      // 离店日
      checkoutDate: '2027-01-10',
      // 人数默认为 1
      guestCount: 1,
      // 联系人姓名
      contactName: '张三',
      // 联系人电话
      contactPhone: '13800000000',
      // 结束 payload 断言
    })
    // 断言：幂等键是字符串（由前端生成，防止重复下单）
    expect(typeof key).toBe('string')
    // 断言：成功后跳回预订列表页
    expect(mocks.replace).toHaveBeenCalledWith('/admin/reservations')
    // 结束用例
  })

  // 用例：提交失败回填字段错误并保留已填内容
  it('提交失败回填字段错误并保留已填内容', async () => {
    // 让新建预订失败（400 校验错误）
    createReservation.mockRejectedValueOnce(
      // 构造 ApiError
      new ApiError({
        // 校验失败错误码
        code: ErrorCode.VALIDATION_ERROR,
        // 总体提示
        message: '请检查填写内容',
        // HTTP 400
        status: 400,
        // 字段错误落在联系电话
        fieldErrors: { contactPhone: '联系电话格式不正确' },
        // 结束错误构造
      }),
      // 结束错误构造
    )
    // 挂载页面
    const wrapper = await mountView()
    // 选定两晚日期
    await pickDates(wrapper, ['2027-01-08', '2027-01-10'])
    // 填写联系人信息
    await fillContact(wrapper)

    // 提交表单
    await submit(wrapper)

    // 断言：总体错误提示展示
    expect(wrapper.text()).toContain('请检查填写内容')
    // 断言：字段级错误「联系电话格式不正确」展示，用户可直接改该字段
    expect(wrapper.text()).toContain('联系电话格式不正确')
    // 断言开始
    expect(
      // 读取联系人姓名输入框的原生值
      (wrapper.find('input[placeholder="请输入联系人姓名"]').element as HTMLInputElement).value,
      // 断言：输入内容仍为张三，失败不得清空用户已填内容
    ).toBe('张三')
    // 断言：没有跳转列表页
    expect(mocks.replace).not.toHaveBeenCalled()
    // 结束用例
  })

  // 用例：缺少入住区间时不提交
  it('缺少入住区间时不提交', async () => {
    // 挂载页面
    const wrapper = await mountView()
    // 只填联系人，不选日期
    await fillContact(wrapper)

    // 提交表单
    await submit(wrapper)

    // 断言：没有调用新建接口
    expect(createReservation).not.toHaveBeenCalled()
    // 断言：给出「请选择有效的入住与离店日期」提示
    expect(wrapper.text()).toContain('请选择有效的入住与离店日期')
    // 结束用例
  })
  // 结束分组
})
