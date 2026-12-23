/*
 * 【测试目标详述】预订表单弹窗 ReservationFormDialog 的幂等键生命周期（服务端去重的客户端前提）：
 * 1) 连续两次「打开 → 填相同内容 → 提交成功 → 关闭」必须得到两个不同的键，
 *    否则第二单会被服务端当成第一单的重放（界面成功但订单没创建）；
 * 2) 提交失败后原样重试必须复用同一个键（同一次业务提交的重试语义）；
 * 3) 失败后修改字段再提交必须换新键（内容变了就是另一笔业务）。
 * crypto.randomUUID 被替换成可预测序列 idem-key-1/2/3…，便于直接断言键的异同。
 */
/**
 * 预订表单弹窗测试。
 * 重点覆盖幂等键的生命周期：连续两次「打开 → 填相同内容 → 提交成功 → 关闭」必须得到两个不同的键，
 * 否则服务端会把第二单当成第一单的重放（界面成功但没有新订单）；
 * 而失败后的原样重试必须复用同一个键，改动字段后必须换新键。
 */
// 引入 vitest 原语与 vi（mock 接口层、替换 crypto）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// 引入 flushPromises 与 mount
import { flushPromises, mount } from '@vue/test-utils'
// 引入 VueWrapper 类型，辅助函数参数用得到
import type { VueWrapper } from '@vue/test-utils'
// 引入 Element Plus 插件与三个组件引用：日期选择器、下拉选择、消息提示
import ElementPlus, { ElDatePicker, ElMessage, ElSelect } from 'element-plus'

// 导入 ApiError 与错误码，用于构造失败场景
import { ApiError, ErrorCode } from '@/shared/api-client'
// 被测组件：预订表单弹窗
import ReservationFormDialog from './ReservationFormDialog.vue'

// 新建预订接口的 mock，用例据此断言调用次数与幂等键
const createReservation = vi.fn()
// 更新预订接口的 mock（编辑场景使用，本文件主要验证新建）
const updateReservation = vi.fn()

// mock 接口模块，弹窗内的保存逻辑不会发真实请求
vi.mock('../api/admin-api', () => ({
  // 转发新建请求到外部 mock，便于断言
  createReservation: (...args: unknown[]) => createReservation(...args),
  // 转发更新请求到外部 mock
  updateReservation: (...args: unknown[]) => updateReservation(...args),
  // 结束 mock 工厂
}))

// 挂载共享配置：注册 Element Plus
const global = { plugins: [ElementPlus] }

// 房型夹具：一个可用的高级大床房，作为下拉选项
const DELUXE = {
  // 房型 ID 与表单提交值对应
  id: 'rt-deluxe',
  // 房型名称
  name: '高级大床房',
  // 房型描述为空
  description: '',
  // 床型
  bedType: '1 张大床',
  // 可住 2 人
  capacity: 2,
  // 设施为空数组
  amenities: [],
  // 图片为空数组
  imageUrls: [],
  // 每晚 68000 分
  nightlyRateCents: 68000,
  // 币种 CNY
  currency: 'CNY',
  // 上架状态
  enabled: true,
}

// 造一个可预测的 UUID 序列，便于直接断言键是否相同
/** 造一个可预测的 UUID 序列，便于直接断言键是否相同 */
// 替换全局 crypto.randomUUID 为自增序列
function stubUuidSequence(): void {
  // 计数器闭包，保证每次生成不同值
  let counter = 0
  // 替换全局 crypto
  vi.stubGlobal('crypto', {
    // 每次调用返回 idem-key-N，第 1 次为 idem-key-1
    randomUUID: () => `idem-key-${(counter += 1)}`,
    // 结束桩函数
  })
  // 结束 stubUuidSequence
}

// 挂载弹窗（初始不可见，模拟页面初始状态）
async function mountDialog(): Promise<VueWrapper> {
  // 挂载组件，传入房型列表作为下拉数据源
  const wrapper = mount(ReservationFormDialog, {
    // visible 初始为 false，reservation 为 null 表示新建模式
    props: { visible: false, reservation: null, roomTypes: [DELUXE] },
    // 挂载共享配置
    global,
  })
  // 等待挂载期异步（表单初始化等）完成
  await flushPromises()
  // 返回 wrapper
  return wrapper
}

// 打开弹窗：真实流程里由父级把 visible 置为 true，弹窗内容在这之后才渲染
/** 打开弹窗：真实流程里由父级把 visible 置为 true，弹窗内容在这之后才渲染 */
// 通过修改 props 触发打开，等价于父组件的 v-model 变化
async function openDialog(wrapper: VueWrapper): Promise<void> {
  // 把 visible 置为 true
  await wrapper.setProps({ visible: true })
  // 等待渲染与内部 watch 完成
  await flushPromises()
}

// 关闭弹窗：等价于父组件收起对话框，用于验证「关闭后再次打开」的键隔离
async function closeDialog(wrapper: VueWrapper): Promise<void> {
  // 把 visible 置为 false
  await wrapper.setProps({ visible: false })
  // 等待渲染完成
  await flushPromises()
  // 结束 closeDialog
}

// 填一份固定内容，便于验证「相同内容」与「改动字段」两种场景
/** 填一份固定内容，便于验证「相同内容」与「改动字段」两种场景 */
// contactName 默认张三，改字段场景传李四
async function fillForm(wrapper: VueWrapper, contactName = '张三'): Promise<void> {
  // 通过组件事件设置房型下拉值（直接操作 ElSelect 的 v-model）
  wrapper.findComponent(ElSelect).vm.$emit('update:modelValue', 'rt-deluxe')
  // 按顺序取出入住、离店两个日期选择器
  const [checkin, checkout] = wrapper.findAllComponents(ElDatePicker)
  // 入住日设为 2027-01-08
  checkin!.vm.$emit('update:modelValue', '2027-01-08')
  // 离店日设为 2027-01-10（两晚）
  checkout!.vm.$emit('update:modelValue', '2027-01-10')
  // 等待响应式更新完成
  await flushPromises()
  // 填写联系人姓名，按 placeholder 定位输入框
  await wrapper.find('input[placeholder="请输入联系人姓名"]').setValue(contactName)
  // 填写联系人电话（假号码，仅满足校验）
  await wrapper.find('input[placeholder="请输入联系人电话"]').setValue('13800000000')
  // 等待表单状态更新
  await flushPromises()
  // 结束 fillForm
}

// 提交表单：点「保存」并等待校验与请求完成
async function submit(wrapper: VueWrapper): Promise<void> {
  // 按文案定位保存按钮
  const button = wrapper.findAll('button').find((item) => item.text().includes('保存'))
  // 断言：按钮存在，保证后续点击有效
  expect(button).toBeDefined()
  // 触发点击，走真实校验 + 提交链路
  await button!.trigger('click')
  // 等待提交链路中的微任务
  await flushPromises()
  // 表单校验是异步的，再让校验器与请求的微任务落地
  // 表单校验是异步的，再让校验器与请求的微任务落地
  // 额外等待 50ms，覆盖校验器的定时任务与接口 mock 的 Promise
  await new Promise((resolve) => setTimeout(resolve, 50))
  // 再次冲洗微任务，确保 UI 状态与 emitted 事件都已落地
  await flushPromises()
  // 结束 submit
}

// 取第 index 次提交时传给 createReservation 的幂等键
/** 取第 `index` 次提交时传给 `createReservation` 的幂等键 */
// mock.calls 的第二项即幂等键（第一项是表单 payload）
function keyOfCall(index: number): string {
  // 返回该次调用的幂等键
  return (createReservation.mock.calls[index] as unknown as [unknown, string])[1]
  // 结束 keyOfCall
}

// 每个用例前重置两个接口 mock 并预设新建成功
beforeEach(() => {
  // 清空新建预订的调用记录与实现
  createReservation.mockReset()
  // 清空更新预订的调用记录与实现
  updateReservation.mockReset()
  // 默认新建预订成功，返回新订单 ID
  createReservation.mockResolvedValue({ id: 'r-new' })
  // 安装可预测的 UUID 序列，保证键值可断言
  stubUuidSequence()
  // 监听成功提示，避免真实弹窗污染测试输出
  vi.spyOn(ElMessage, 'success')
  // 结束 beforeEach
})

// 每个用例后清理全局替换与 spy
afterEach(() => {
  // 还原 crypto 等全局替换
  vi.unstubAllGlobals()
  // 还原所有 spyOn
  vi.restoreAllMocks()
  // 清空 mock 调用记录
  vi.clearAllMocks()
  // 结束 afterEach
})

// 分组：幂等键生命周期（本文件的核心契约）
describe('ReservationFormDialog 幂等键生命周期', () => {
  // 用例：两次「打开-填写-提交成功-关闭」必须生成两个不同的键
  it('连续两次「打开 → 填相同内容 → 提交成功 → 关闭」生成两个不同的键', async () => {
    // 挂载弹窗（初始关闭）
    const wrapper = await mountDialog()

    // 第一次打开
    await openDialog(wrapper)
    // 填写固定内容
    await fillForm(wrapper)
    // 提交并等待成功
    await submit(wrapper)

    // 断言：只调用了 1 次新建接口，说明第一次提交成功且未重复
    expect(createReservation).toHaveBeenCalledTimes(1)
    // 断言：向父组件抛出 saved 事件，页面可据此刷新列表
    expect(wrapper.emitted('saved')).toBeTruthy()
    // 关闭弹窗，为第二次打开做准备
    await closeDialog(wrapper)

    // 第二次打开：内容与第一次完全相同，但必须换新键，否则后端会回放第一单
    // 第二次打开：内容与第一次完全相同，但必须换新键，否则后端会回放第一单
    // 重新打开弹窗
    await openDialog(wrapper)
    // 填相同的房型、日期、姓名
    await fillForm(wrapper)
    // 再次提交
    await submit(wrapper)

    // 断言：接口被调用第 2 次，说明第二次提交真的发了请求
    expect(createReservation).toHaveBeenCalledTimes(2)
    // 断言：saved 事件共 2 次，界面层面两单都成功
    expect(wrapper.emitted('saved')).toHaveLength(2)
    // 断言：第一次的键为可预测序列的第 1 个，锁定生成时机（打开时生成）
    expect(keyOfCall(0)).toBe('idem-key-1')
    // 断言：第二次的键不等于第一次，这是本用例的核心断言
    expect(keyOfCall(1)).not.toBe(keyOfCall(0))
    // 两次提交的请求体完全一致，差异只应体现在幂等键上
    // 两次提交的请求体完全一致，差异只应体现在幂等键上
    // 断言：两次 payload 完全相同，说明「换键」不是因为内容变化而是因为重新打开
    expect(createReservation.mock.calls[1]?.[0]).toEqual(createReservation.mock.calls[0]?.[0])
  })

  // 用例：提交失败后原样重试必须复用同一个键，否则会创建两条订单
  it('提交失败后原样重试复用同一个键', async () => {
    // 让第一次新建预订失败（构造 ApiError）
    createReservation.mockRejectedValueOnce(
      // 服务端 500，提示「服务暂时不可用」
      new ApiError({ code: ErrorCode.INTERNAL_ERROR, message: '服务暂时不可用', status: 500 }),
      // 结束错误构造
    )
    // 挂载弹窗
    const wrapper = await mountDialog()

    // 打开弹窗
    await openDialog(wrapper)
    // 填写内容
    await fillForm(wrapper)
    // 提交（本次会失败）
    await submit(wrapper)

    // 断言：接口被调用 1 次
    expect(createReservation).toHaveBeenCalledTimes(1)
    // 断言：错误信息展示在弹窗内，用户能看到失败原因
    expect(wrapper.text()).toContain('服务暂时不可用')
    // 断言：没有触发 saved 事件，父组件不会误刷新或误以为成功
    expect(wrapper.emitted('saved')).toBeFalsy()

    // 用户什么都没改，直接再点保存：这是同一次业务提交的重试，键必须复用
    // 用户什么都没改，直接再点保存：这是同一次业务提交的重试，键必须复用
    // 再次提交，内容完全未变
    await submit(wrapper)

    // 断言：接口被调用第 2 次（确实重试了）
    expect(createReservation).toHaveBeenCalledTimes(2)
    // 断言：第二次的键与第一次相同，服务端据此识别为重放并返回同一结果
    expect(keyOfCall(1)).toBe(keyOfCall(0))
  })

  // 用例：失败后修改字段再提交必须换新键（内容变了就是新业务）
  it('失败后修改字段再提交会换新键', async () => {
    // 让第一次提交失败（校验错误）
    createReservation.mockRejectedValueOnce(
      // 服务端 400，提示请检查填写内容
      new ApiError({ code: ErrorCode.VALIDATION_ERROR, message: '请检查填写内容', status: 400 }),
      // 结束错误构造
    )
    // 挂载弹窗
    const wrapper = await mountDialog()

    // 打开弹窗
    await openDialog(wrapper)
    // 填写张三的内容
    await fillForm(wrapper)
    // 提交（失败）
    await submit(wrapper)

    // 把姓名改成李四：内容已变化
    await fillForm(wrapper, '李四')
    // 再次提交
    await submit(wrapper)

    // 断言：接口被调用 2 次
    expect(createReservation).toHaveBeenCalledTimes(2)
    // 断言：第二次的键已更新，说明签名变化会换新键而非误复用
    expect(keyOfCall(1)).not.toBe(keyOfCall(0))
  })
})
