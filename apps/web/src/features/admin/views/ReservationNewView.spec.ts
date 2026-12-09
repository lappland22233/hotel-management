/**
 * 新建预订独立页测试。
 * 覆盖：切换房型与日期后摘要的房晚/金额变化、可售查询参数、提交请求体，
 * 以及失败时回填 `fieldErrors` 并保留输入。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import ElementPlus, { ElDatePicker, ElSelect } from 'element-plus'

import { ApiError, ErrorCode } from '@/shared/api-client'
import ReservationNewView from './ReservationNewView.vue'

const fetchRoomTypes = vi.fn()
const fetchPublicRoomTypes = vi.fn()
const createReservation = vi.fn()

vi.mock('../api/admin-api', () => ({
  fetchRoomTypes: (...args: unknown[]) => fetchRoomTypes(...args),
  fetchPublicRoomTypes: (...args: unknown[]) => fetchPublicRoomTypes(...args),
  createReservation: (...args: unknown[]) => createReservation(...args),
}))

const mocks = vi.hoisted(() => ({
  replace: vi.fn(async () => undefined),
  push: vi.fn(async () => undefined),
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: mocks.replace, push: mocks.push }),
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

const SUITE = {
  id: 'rt-suite',
  name: '行政套房',
  description: '',
  bedType: '1 张特大床',
  capacity: 4,
  amenities: [],
  imageUrls: [],
  nightlyRateCents: 128000,
  currency: 'CNY',
  enabled: true,
}

async function mountView(): Promise<VueWrapper> {
  const wrapper = mount(ReservationNewView, { global })
  await flushPromises()
  return wrapper
}

/** 通过组件事件设置日期区间，避免依赖日期面板的交互细节 */
async function pickDates(wrapper: VueWrapper, range: [string, string]): Promise<void> {
  wrapper.findComponent(ElDatePicker).vm.$emit('update:modelValue', range)
  await flushPromises()
}

async function pickRoomType(wrapper: VueWrapper, id: string): Promise<void> {
  wrapper.findComponent(ElSelect).vm.$emit('update:modelValue', id)
  await flushPromises()
}

async function fillContact(wrapper: VueWrapper): Promise<void> {
  await wrapper.find('input[placeholder="请输入客人姓名"]').setValue('张三')
  await wrapper.find('input[placeholder="请输入客人电话"]').setValue('13800000000')
}

async function submit(wrapper: VueWrapper): Promise<void> {
  await wrapper
    .findAll('button')
    .find((item) => item.text().includes('创建预订'))!
    .trigger('click')
  await flushPromises()
  await new Promise((resolve) => setTimeout(resolve, 150))
  await flushPromises()
}

beforeEach(() => {
  fetchRoomTypes.mockReset()
  fetchPublicRoomTypes.mockReset()
  createReservation.mockReset()
  mocks.replace.mockClear()
  mocks.push.mockClear()

  fetchRoomTypes.mockResolvedValue({
    items: [DELUXE, SUITE],
    total: 2,
    page: 1,
    pageSize: 100,
  })
  fetchPublicRoomTypes.mockResolvedValue({
    items: [
      { ...DELUXE, available: true },
      { ...SUITE, available: false },
    ],
    total: 2,
    page: 1,
    pageSize: 100,
  })
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('ReservationNewView', () => {
  it('选择日期后按公开接口判断可售并算出房晚与估算总价', async () => {
    const wrapper = await mountView()

    // 未选日期时不发可售查询
    expect(fetchPublicRoomTypes).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('0 晚')

    await pickDates(wrapper, ['2027-01-08', '2027-01-10'])

    expect(fetchPublicRoomTypes).toHaveBeenCalledWith(
      expect.objectContaining({ checkinDate: '2027-01-08', checkoutDate: '2027-01-10' }),
    )
    expect(wrapper.text()).toContain('2 晚')
    // 默认选中第一个房型：680 元 × 2 晚
    expect(wrapper.text()).toContain('¥1,360.00')
    expect(wrapper.text()).toContain('所选区间还有房')
  })

  it('切换房型后摘要金额随之变化，售罄房型给出提示', async () => {
    const wrapper = await mountView()
    await pickDates(wrapper, ['2027-01-08', '2027-01-10'])

    await pickRoomType(wrapper, 'rt-suite')

    expect(wrapper.text()).toContain('行政套房')
    // 1280 元 × 2 晚
    expect(wrapper.text()).toContain('¥2,560.00')
    expect(wrapper.text()).toContain('所选区间已无房，仍可提交由后端裁决')
  })

  it('提交带幂等键并跳回预订列表', async () => {
    createReservation.mockResolvedValueOnce({ id: 'r1' })
    const wrapper = await mountView()
    await pickDates(wrapper, ['2027-01-08', '2027-01-10'])
    await fillContact(wrapper)

    await submit(wrapper)

    expect(createReservation).toHaveBeenCalledTimes(1)
    const [payload, key] = createReservation.mock.calls[0] as unknown as [unknown, string]
    expect(payload).toEqual({
      roomTypeId: 'rt-deluxe',
      checkinDate: '2027-01-08',
      checkoutDate: '2027-01-10',
      guestCount: 1,
      contactName: '张三',
      contactPhone: '13800000000',
    })
    expect(typeof key).toBe('string')
    expect(mocks.replace).toHaveBeenCalledWith('/admin/reservations')
  })

  it('提交失败回填字段错误并保留已填内容', async () => {
    createReservation.mockRejectedValueOnce(
      new ApiError({
        code: ErrorCode.VALIDATION_ERROR,
        message: '请检查填写内容',
        status: 400,
        fieldErrors: { contactPhone: '联系电话格式不正确' },
      }),
    )
    const wrapper = await mountView()
    await pickDates(wrapper, ['2027-01-08', '2027-01-10'])
    await fillContact(wrapper)

    await submit(wrapper)

    expect(wrapper.text()).toContain('请检查填写内容')
    expect(wrapper.text()).toContain('联系电话格式不正确')
    expect(
      (wrapper.find('input[placeholder="请输入客人姓名"]').element as HTMLInputElement).value,
    ).toBe('张三')
    expect(mocks.replace).not.toHaveBeenCalled()
  })

  it('缺少入住区间时不提交', async () => {
    const wrapper = await mountView()
    await fillContact(wrapper)

    await submit(wrapper)

    expect(createReservation).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('请选择有效的入住与离店日期')
  })
})
