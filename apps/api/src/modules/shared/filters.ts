import { errors } from '../../http/errors.ts'
import { isValidDateRange } from '../../lib/date.ts'

export interface DateFilters {
  checkinDate?: string
  checkoutDate?: string
}

/** 日期筛选必须成对提供，且离店日晚于入住日。 */
export function assertDateFilters(filters: DateFilters): void {
  const { checkinDate, checkoutDate } = filters
  if (checkinDate === undefined && checkoutDate === undefined) {
    return
  }
  if (checkinDate === undefined) {
    throw errors.validation('入住日与离店日必须同时提供', {
      checkinDate: '请同时选择入住日与离店日',
    })
  }
  if (checkoutDate === undefined) {
    throw errors.validation('入住日与离店日必须同时提供', {
      checkoutDate: '请同时选择入住日与离店日',
    })
  }
  if (!isValidDateRange(checkinDate, checkoutDate)) {
    throw errors.validation('离店日必须晚于入住日', { checkoutDate: '离店日必须晚于入住日' })
  }
}
