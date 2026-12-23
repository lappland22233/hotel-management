/*
 * 【测试目标详述】酒店时区日期工具（shared/hotel-date.ts）的边界行为：
 * 1) hotelToday：按酒店所在时区给出「今天」的日历日，跨日/跨月/跨年不能错位；
 * 2) hotelTimeZone：从环境变量读取时区并去空格，缺失或纯空白时回退 Asia/Shanghai；
 * 3) isCalendarDate：严格接受 YYYY-MM-DD，拒绝非法日期（2 月 29 日）、宽松格式与完整 ISO 时间戳；
 * 4) countNights：房晚数按「含入住日、不含离店日」计算，非法区间返回 0；
 * 5) formatDateTime：按酒店时区展示时间戳，空值/非法值统一给占位符「—」。
 * 这些规则直接决定订单房晚数与报表日期归属，故全部用固定时刻断言，避免依赖真实当前时间。
 */
/**
 * 日期工具测试：酒店时区今天、房晚计算、日期格式化。
 */
// 引入 vitest 原语与 vi（用于 stubEnv 覆盖环境变量）
import { afterEach, describe, expect, it, vi } from 'vitest'

// 导入被测日期工具集
import {
  // countNights：计算房晚数
  countNights,
  // formatDateTime：按酒店时区格式化时间戳
  formatDateTime,
  // hotelToday：取酒店时区的「今天」
  hotelToday,
  // hotelTimeZone：读取酒店时区配置
  hotelTimeZone,
  // isCalendarDate：校验 YYYY-MM-DD 日历日
  isCalendarDate,
} from './hotel-date'

// 每个用例后撤销环境变量打桩，保证时区配置不泄漏到下一个用例
afterEach(() => {
  // 还原所有 vi.stubEnv 设置
  vi.unstubAllEnvs()
})

// 分组：hotelToday —— 酒店时区的「今天」
describe('hotelToday', () => {
  // 用例：同一 UTC 时刻在不同时区可能属于不同日历日，必须按酒店时区判定
  it('按酒店时区给出当天日历日', () => {
    // 2027-01-07T16:30:00Z 在东八区已是 1 月 8 日
    // 2027-01-07T16:30:00Z 在东八区已是 1 月 8 日
    // 构造固定时刻：UTC 1 月 7 日 16:30，即北京时间 1 月 8 日 00:30
    const now = new Date('2027-01-07T16:30:00Z')
    // 断言：东八区返回 1 月 8 日，说明做了时区位移而非直接截取 UTC 日期
    expect(hotelToday(now, 'Asia/Shanghai')).toBe('2027-01-08')
    // 同一时刻在 UTC 仍是 1 月 7 日
    // 同一时刻在 UTC 仍是 1 月 7 日
    expect(hotelToday(now, 'UTC')).toBe('2027-01-07')
    // 断言：UTC 下仍为 1 月 7 日，证明结果确实随时区参数变化
  })

  // 用例：跨月、跨年与闰年 2 月末的边界不能错位
  it('跨月与跨年边界正确', () => {
    // UTC 12-31 20:00 为北京时间次年 1 月 1 日 04:00，应跨年
    expect(hotelToday(new Date('2026-12-31T20:00:00Z'), 'Asia/Shanghai')).toBe('2027-01-01')
    // UTC 02-28 15:59 为北京时间 23:59，仍在 2 月 28 日（非闰年 2027）
    expect(hotelToday(new Date('2027-02-28T15:59:00Z'), 'Asia/Shanghai')).toBe('2027-02-28')
    // UTC 02-28 16:01 已跨到北京时间 3 月 1 日，验证分钟级边界
    expect(hotelToday(new Date('2027-02-28T16:01:00Z'), 'Asia/Shanghai')).toBe('2027-03-01')
  })

  // 用例：未配置时区时使用默认值，保证部署环境缺省也能工作
  it('默认时区回退到 Asia/Shanghai', () => {
    // 断言：默认返回 Asia/Shanghai（酒店常用时区）
    expect(hotelTimeZone()).toBe('Asia/Shanghai')
  })

  // 用例：环境变量里的时区可能带多余空格，需 trim 后再使用
  it('去除时区配置的首尾空格后再计算日期', () => {
    // 设置带首尾空格的环境变量，模拟运维配置不规范
    vi.stubEnv('VITE_HOTEL_TIME_ZONE', ' America/Los_Angeles ')
    // 断言：返回值已去除空格，避免 Intl 因非法时区名抛错
    expect(hotelTimeZone()).toBe('America/Los_Angeles')
    // 同一时刻在洛杉矶仍是 7 月 20 日
    // 同一时刻在洛杉矶仍是 7 月 20 日
    // 断言：洛杉矶为 UTC-7，20:00Z 仍是 7 月 20 日 13:00，说明配置生效且日期未错位
    expect(hotelToday(new Date('2027-07-20T20:00:00Z'))).toBe('2027-07-20')
  })

  // 用例：纯空白的时区配置应等同于未配置，而不是传给 Intl 报错
  it('纯空白的时区配置按未配置处理', () => {
    // 只设置空白字符
    vi.stubEnv('VITE_HOTEL_TIME_ZONE', '   ')
    // 断言：回退到默认时区 Asia/Shanghai
    expect(hotelTimeZone()).toBe('Asia/Shanghai')
  })
})

// 分组：isCalendarDate —— 日历日格式校验
describe('isCalendarDate', () => {
  // 用例：只接受合法的 YYYY-MM-DD，其余一律拒绝
  it('接受合法日历日，拒绝其他格式与非法日期', () => {
    // 合法日期返回 true
    expect(isCalendarDate('2027-01-08')).toBe(true)
    // 2027 年不是闰年，2 月 29 日不存在，必须拒绝（防止用户订到不存在的日期）
    expect(isCalendarDate('2027-02-29')).toBe(false)
    // 缺前导零的宽松格式拒绝，保证与后端字符串比较一致
    expect(isCalendarDate('2027-1-8')).toBe(false)
    // 完整 ISO 时间戳不是日历日，拒绝以免房晚计算出现时区歧义
    expect(isCalendarDate('2027-01-08T00:00:00Z')).toBe(false)
    // 空串直接拒绝
    expect(isCalendarDate('')).toBe(false)
  })
})

// 分组：countNights —— 房晚数语义
describe('countNights', () => {
  // 用例：房晚区间含入住日、不含离店日（酒店行业惯例：1/8 入住 1/10 离店为 2 晚）
  it('房晚区间含入住日、不含离店日', () => {
    // 两晚：1/8 → 1/10
    expect(countNights('2027-01-08', '2027-01-10')).toBe(2)
    // 一晚：1/8 → 1/9
    expect(countNights('2027-01-08', '2027-01-09')).toBe(1)
  })

  // 用例：跨月与跨年的房晚计算不受月份长度影响
  it('跨月与跨年计算正确', () => {
    // 跨月：1/31 → 2/2 为 2 晚
    expect(countNights('2027-01-31', '2027-02-02')).toBe(2)
    // 跨年：12/31 → 1/1 为 1 晚
    expect(countNights('2026-12-31', '2027-01-01')).toBe(1)
  })

  // 用例：非法或倒序区间返回 0，避免出现负数房晚与负数金额
  it('非法区间返回 0', () => {
    // 同日入住离店为 0 晚（不住店，通常应被上层表单拦截）
    expect(countNights('2027-01-10', '2027-01-10')).toBe(0)
    // 离店早于入住是倒序区间，返回 0 而不是负数
    expect(countNights('2027-01-10', '2027-01-08')).toBe(0)
    // 非法日期字符串返回 0，不抛错以便页面容错
    expect(countNights('bad', '2027-01-08')).toBe(0)
  })
})

// 分组：formatDateTime —— 按酒店时区展示时间戳
describe('formatDateTime', () => {
  // 用例：ISO 时间戳应换算成酒店时区后的可读文本
  it('按酒店时区格式化 ISO 时间戳', () => {
    // 用固定时刻 + 东八区格式化，结果文本与运行环境 locale 有关，故用包含关系断言
    const formatted = formatDateTime('2027-01-07T16:30:00Z', 'Asia/Shanghai')
    // 断言：年份为 2027
    expect(formatted).toContain('2027')
    // 断言：月份为 01
    expect(formatted).toContain('01')
    // 东八区应为次日 00:30
    // 东八区应为次日 00:30
    // 断言：日期为 08，证明做了时区换算而不是直接展示 UTC 的 07 日
    expect(formatted).toContain('08')
  })

  // 用例：空值或非法值返回统一占位符，避免页面出现 Invalid Date
  it('空值与非法值返回占位符', () => {
    // null 返回占位符「—」
    expect(formatDateTime(null)).toBe('—')
    // undefined 返回占位符「—」
    expect(formatDateTime(undefined)).toBe('—')
    // 非法字符串返回占位符「—」，不让异常冒泡到渲染层
    expect(formatDateTime('not-a-date')).toBe('—')
  })
})
