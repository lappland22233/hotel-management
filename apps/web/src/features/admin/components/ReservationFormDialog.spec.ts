/**
 * 预订表单弹窗测试。
 * 重点覆盖幂等键的生命周期：连续两次「打开 → 填相同内容 → 提交成功 → 关闭」必须得到两个不同的键，
 * 否则服务端会把第二单当成第一单的重放（界面成功但没有新订单）；
 * 而失败后的原样重试必须复用同一个键，改动字段后必须换新键。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import ElementPlus, { ElDatePicker, ElMessage, ElSelect } from 'element-plus'

import { ApiError, ErrorCode } from '@/shared/api-client'
import ReservationFormDialog from './ReservationFormDialog.vue'

const createReservation = vi.fn()
const updateReservation = vi.fn()

vi.mock('../api/admin-api', () => ({
  createReservation: (...args: unknown[]) => createReservation(...args),
  updateReservation: (...args: unknown[]) => updateReservation(...args),
}))

const global = { plugins: [ElementPlus] }

const DELUXE = {
  id: 'rt-deluxe',
  name: '高级大床房',
  description: '',
  bedType: '1 张大床',
  capacity: 2,
  amenities: [],
  imageUrls: [],
  nightlyRateCents: 68000,
  currency: 'CNY',
  enabled: true,
}

/** 造一个可预测的 UUID 序列，便于直接断言键是否相同 */
function stubUuidSequence(): void {
  let counter = 0
  vi.stubGlobal('crypto', {
    randomUUID: () => `idem-key-${(counter += 1)}`,
  })
}

async function mountDialog(): Promise<VueWrapper> {
  const wrapper = mount(ReservationFormDialog, {
    props: { visible: false, reservation: null, roomTypes: [DELUXE] },
    global,
  })
  await flushPromises()
  return wrapper
}

/** 打开弹窗：真实流程里由父级把 visible 置为 true，弹窗内容在这之后才渲染 */
async function openDialog(wrapper: VueWrapper): Promise<void> {
  await wrapper.setProps({ visible: true })
  await flushPromises()
}

async function closeDialog(wrapper: VueWrapper): Promise<void> {
  await wrapper.setProps({ visible: false })
  await flushPromises()
}

/** 填一份固定内容，便于验证「相同内容」与「改动字段」两种场景 */
async function fillForm(wrapper: VueWrapper, contactName = '张三'): Promise<void> {
  wrapper.findComponent(ElSelect).vm.$emit('update:modelValue', 'rt-deluxe')
  const [checkin, checkout] = wrapper.findAllComponents(ElDatePicker)
  checkin!.vm.$emit('update:modelValue', '2027-01-08')
  checkout!.vm.$emit('update:modelValue', '2027-01-10')
  await flushPromises()
  await wrapper.find('input[placeholder="请输入客人姓名"]').setValue(contactName)
  await wrapper.find('input[placeholder="请输入客人电话"]').setValue('13800000000')
  await flushPromises()
}

async function submit(wrapper: VueWrapper): Promise<void> {
  const button = wrapper.findAll('button').find((item) => item.text().includes('保存'))
  expect(button).toBeDefined()
  await button!.trigger('click')
  await flushPromises()
  // 表单校验是异步的，再让校验器与请求的微任务落地
  await new Promise((resolve) => setTimeout(resolve, 50))
  await flushPromises()
}

/** 取第 `index` 次提交时传给 `createReservation` 的幂等键 */
function keyOfCall(index: number): string {
  return (createReservation.mock.calls[index] as unknown as [unknown, string])[1]
}

beforeEach(() => {
  createReservation.mockReset()
  updateReservation.mockReset()
  createReservation.mockResolvedValue({ id: 'r-new' })
  stubUuidSequence()
  vi.spyOn(ElMessage, 'success')
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('ReservationFormDialog 幂等键生命周期', () => {
  it('连续两次「打开 → 填相同内容 → 提交成功 → 关闭」生成两个不同的键', async () => {
    const wrapper = await mountDialog()

    await openDialog(wrapper)
    await fillForm(wrapper)
    await submit(wrapper)

    expect(createReservation).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('saved')).toBeTruthy()
    await closeDialog(wrapper)

    // 第二次打开：内容与第一次完全相同，但必须换新键，否则后端会回放第一单
    await openDialog(wrapper)
    await fillForm(wrapper)
    await submit(wrapper)

    expect(createReservation).toHaveBeenCalledTimes(2)
    expect(wrapper.emitted('saved')).toHaveLength(2)
    expect(keyOfCall(0)).toBe('idem-key-1')
    expect(keyOfCall(1)).not.toBe(keyOfCall(0))
    // 两次提交的请求体完全一致，差异只应体现在幂等键上
    expect(createReservation.mock.calls[1]?.[0]).toEqual(createReservation.mock.calls[0]?.[0])
  })

  it('提交失败后原样重试复用同一个键', async () => {
    createReservation.mockRejectedValueOnce(
      new ApiError({ code: ErrorCode.INTERNAL_ERROR, message: '服务暂时不可用', status: 500 }),
    )
    const wrapper = await mountDialog()

    await openDialog(wrapper)
    await fillForm(wrapper)
    await submit(wrapper)

    expect(createReservation).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('服务暂时不可用')
    expect(wrapper.emitted('saved')).toBeFalsy()

    // 用户什么都没改，直接再点保存：这是同一次业务提交的重试，键必须复用
    await submit(wrapper)

    expect(createReservation).toHaveBeenCalledTimes(2)
    expect(keyOfCall(1)).toBe(keyOfCall(0))
  })

  it('失败后修改字段再提交会换新键', async () => {
    createReservation.mockRejectedValueOnce(
      new ApiError({ code: ErrorCode.VALIDATION_ERROR, message: '请检查填写内容', status: 400 }),
    )
    const wrapper = await mountDialog()

    await openDialog(wrapper)
    await fillForm(wrapper)
    await submit(wrapper)

    await fillForm(wrapper, '李四')
    await submit(wrapper)

    expect(createReservation).toHaveBeenCalledTimes(2)
    expect(keyOfCall(1)).not.toBe(keyOfCall(0))
  })
})
