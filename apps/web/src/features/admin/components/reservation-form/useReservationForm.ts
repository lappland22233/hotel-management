/**
 * 预订新建页与编辑弹窗共用的表单模型、校验、估价与提交载荷逻辑。
 * 交互形态（整页分段 / 弹窗）由页面决定，字段与规则只在此维护一份。
 */
import { computed, toValue } from 'vue'
import type { MaybeRefOrGetter } from 'vue'
import type { FormRules } from 'element-plus'
import type { AdminRoomType, Reservation, ReservationInput } from '../../api/types'
import { countNights, hotelToday } from '@/shared/hotel-date'
import { formatCurrency } from '@/shared/money'

/** 两份预订表单共用的字段形状 */
export interface ReservationFormState {
  roomTypeId: string
  checkinDate: string
  checkoutDate: string
  guestCount: number
  contactName: string
  contactPhone: string
}

/** 整页新建使用一个入住区间选择器，弹窗编辑使用两个独立日期选择器 */
export type ReservationDateMode = 'range' | 'separate'

/** 整页新建缺少有效日期区间时的统一提示 */
export const RANGE_DATE_ERROR = '请选择有效的入住与离店日期（离店日必须晚于入住日）'

/** 联系电话允许数字、加号、横线、空格与括号，长度 5–20 */
export const CONTACT_PHONE_PATTERN = /^[\d+\-\s()]{5,20}$/

/** 生成空表单：整页新建不预填日期（保留「先选区间」的引导），弹窗默认入住日为门店今天 */
export function createEmptyReservationForm(
  options: { defaultCheckinToday?: boolean } = {},
): ReservationFormState {
  return {
    roomTypeId: '',
    checkinDate: options.defaultCheckinToday ? hotelToday() : '',
    checkoutDate: '',
    guestCount: 1,
    contactName: '',
    contactPhone: '',
  }
}

/** 弹窗打开时重置表单：编辑模式逐字段回填，新建模式恢复默认值 */
export function resetReservationForm(
  form: ReservationFormState,
  reservation: Reservation | null,
  options: { defaultCheckinToday?: boolean } = {},
): void {
  if (!reservation) {
    Object.assign(form, createEmptyReservationForm(options))
    return
  }
  Object.assign(form, {
    roomTypeId: reservation.roomTypeId,
    checkinDate: reservation.checkinDate,
    checkoutDate: reservation.checkoutDate,
    guestCount: reservation.guestCount,
    contactName: reservation.contactName,
    contactPhone: reservation.contactPhone,
  })
}

/** 房型下拉的统一选项文案：名称、容量与每晚参考价（按记录本币） */
export function formatReservationRoomTypeOption(item: AdminRoomType): string {
  return `${item.name}（最多 ${item.capacity} 人，${formatCurrency(
    item.nightlyRateCents,
    item.currency,
  )}／晚）`
}

/** 预订表单的共享派生值与校验规则 */
export function useReservationForm(
  form: ReservationFormState,
  roomTypes: MaybeRefOrGetter<AdminRoomType[]>,
) {
  const selectedRoomType = computed(
    () => toValue(roomTypes).find((item) => item.id === form.roomTypeId) ?? null,
  )
  const nights = computed(() => countNights(form.checkinDate, form.checkoutDate))
  const estimatedCents = computed(() => {
    const roomType = selectedRoomType.value
    if (!roomType || nights.value <= 0) return null
    return roomType.nightlyRateCents * nights.value
  })
  const estimatedCurrency = computed(() => selectedRoomType.value?.currency ?? 'CNY')
  const maxGuests = computed(() => selectedRoomType.value?.capacity ?? 20)

  /** 规范化提交载荷：人数取整、文本去空格 */
  function buildPayload(): ReservationInput {
    return {
      roomTypeId: form.roomTypeId,
      checkinDate: form.checkinDate,
      checkoutDate: form.checkoutDate,
      guestCount: Math.trunc(form.guestCount),
      contactName: form.contactName.trim(),
      contactPhone: form.contactPhone.trim(),
    }
  }

  /** 根据日期选择器形态生成同一套校验规则 */
  function createRules(mode: ReservationDateMode): FormRules {
    const rules: FormRules = {
      roomTypeId: [{ required: true, message: '请选择房型', trigger: 'change' }],
      guestCount: [
        {
          validator: (_rule, value: number, callback) => {
            if (!Number.isInteger(value) || value < 1) {
              callback(new Error('入住人数需为不小于 1 的整数'))
              return
            }
            const roomType = selectedRoomType.value
            if (roomType && value > roomType.capacity) {
              callback(new Error(`该房型最多入住 ${roomType.capacity} 人`))
              return
            }
            callback()
          },
          trigger: 'change',
        },
      ],
      contactName: [{ required: true, message: '请输入联系人', trigger: 'blur' }],
      contactPhone: [
        { required: true, message: '请输入联系电话', trigger: 'blur' },
        { pattern: CONTACT_PHONE_PATTERN, message: '请输入有效的联系电话', trigger: 'blur' },
      ],
    }

    if (mode === 'range') {
      rules.checkinDate = [
        {
          validator: (_rule, _value, callback) => {
            if (!form.checkinDate || !form.checkoutDate || nights.value <= 0) {
              callback(new Error(RANGE_DATE_ERROR))
              return
            }
            callback()
          },
          trigger: 'change',
        },
      ]
      return rules
    }

    rules.checkinDate = [{ required: true, message: '请选择入住日', trigger: 'change' }]
    rules.checkoutDate = [
      { required: true, message: '请选择离店日', trigger: 'change' },
      {
        validator: (_rule, value: string, callback) => {
          if (value && form.checkinDate && countNights(form.checkinDate, value) <= 0) {
            callback(new Error('离店日必须晚于入住日'))
            return
          }
          callback()
        },
        trigger: 'change',
      },
    ]
    return rules
  }

  return {
    selectedRoomType,
    nights,
    estimatedCents,
    estimatedCurrency,
    maxGuests,
    buildPayload,
    createRules,
  }
}
