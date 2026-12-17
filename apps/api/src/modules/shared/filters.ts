/*
 * 模块职责（shared/filters.ts）
 * ---------------------------------------------------------------------------
 * 查询条件的业务级校验（不属于单一资源的通用片段）。
 * 目前只有「入住日 / 离店日」这一对筛选条件：门户列表与详情、后台报表等接口
 * 都按同一口径校验，避免各路由各写一份判断导致口径分叉。
 * 校验失败统一抛 `errors.validation`，由全局错误中间件转成 400 + fieldErrors。
 */

// 统一错误工厂：`validation` 会生成 400 VALIDATION_ERROR，并携带字段级错误提示给前端表单
import { errors } from '../../http/errors.ts'
// 日期区间工具：判断离店日是否严格晚于入住日（纯字符串比较 + 日历日合法性已在上层校验）
import { isValidDateRange } from '../../lib/date.ts'

// 日期筛选条件的接口形状：两个字段都是可选的字符串（门店当地 YYYY-MM-DD）
export interface DateFilters {
  // 入住日；与 checkoutDate 必须成对出现
  checkinDate?: string
  // 离店日；必须晚于 checkinDate
  checkoutDate?: string
}

/** 日期筛选必须成对提供，且离店日晚于入住日。 */
// 校验日期筛选条件：不合法即抛 400，合法则静默返回（无返回值、无副作用）
// 参数 filters：已通过 Zod 格式校验（YYYY-MM-DD 且为真实日历日）的查询条件
// 异常：两字段只给一个 → 400（分别指出缺失字段）；区间倒置或同一天 → 400
export function assertDateFilters(filters: DateFilters): void {
  // 解构出两个日期，后续判断都基于这两个局部变量
  const { checkinDate, checkoutDate } = filters
  // 两个都没传：不做日期筛选（列表返回全量房型，详情不附加 available），直接放行
  if (checkinDate === undefined && checkoutDate === undefined) {
    // 合法的「未筛选」状态，提前返回
    return
  }
  // 只给离店日：缺少入住日，无法构成区间，按字段错误返回给前端定位到入住日输入框
  if (checkinDate === undefined) {
    // 抛出 400，fieldErrors.checkinDate 提示用户补选入住日（不能悄悄补默认值，会误导用户）
    throw errors.validation('入住日与离店日必须同时提供', {
      // 字段级提示，前端据此高亮入住日控件
      checkinDate: '请同时选择入住日与离店日',
    })
  }
  // 只给入住日：同样无法构成区间，字段错误定位到离店日
  if (checkoutDate === undefined) {
    // 抛出 400，提示补选离店日
    throw errors.validation('入住日与离店日必须同时提供', {
      // 字段级提示，前端据此高亮离店日控件
      checkoutDate: '请同时选择入住日与离店日',
    })
  }
  // 两个都给了：要求离店日严格晚于入住日（至少住 1 晚），否则「0 晚」订单没有业务含义
  if (!isValidDateRange(checkinDate, checkoutDate)) {
    // 同日或倒置的区间一律拒绝，避免后续按晚循环（nightDates）算出空列表导致「永远可售」
    throw errors.validation('离店日必须晚于入住日', { checkoutDate: '离店日必须晚于入住日' })
  }
}
