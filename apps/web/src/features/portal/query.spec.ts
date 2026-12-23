/*
 * 【测试目标详述】门户 URL 查询串解析（portal/query.ts）——URL 是门户的「唯一状态源」：
 * 1) readRoomSearchQuery：空查询用「酒店今天 / 明天 / 默认人数 / 第 1 页」兜底；
 *    同时兼容大小写别名（checkInDate、guests 等历史链接）、数组形式（?a=1&a=2 取第一项）；
 *    非法日期与越界数值一律回退默认值，只给入住日时离店日顺延一晚；
 * 2) parseGuestCount / parsePage / parseCalendarDate：只接受明确合法的输入，其余走回退；
 * 3) hasRoomSearchFilters：只有日期与人数算「筛选」，页码不算（用于判断是否展示「清空筛选」入口）。
 */
// 引入 vitest 原语
import { describe, expect, it } from 'vitest'

// 导入酒店时区「今天」工具：默认查询必须按酒店时区取今天，而不是浏览器本地时间
import { hotelToday } from '@/shared/hotel-date'

// 导入日期加减工具，用于由入住日推导默认离店日
import { addDays } from './date'
// 导入被测的查询串解析工具
import {
  // 默认入住人数常量，断言要与实现同源
  DEFAULT_GUEST_COUNT,
  // 判断查询串里是否存在真正的筛选条件
  hasRoomSearchFilters,
  // 解析单值日历日，非法则回退
  parseCalendarDate,
  // 解析入住人数
  parseGuestCount,
  // 解析页码
  parsePage,
  // 整体解析：把原始查询串归一成门户查询对象
  readRoomSearchQuery,
  // 结束导入
} from './query'

// 分组：readRoomSearchQuery 把 URL 归一成查询对象
describe('readRoomSearchQuery', () => {
  // 用例：空查询使用酒店今天、明天、默认人数和第 1 页
  it('空查询使用酒店今天、明天、默认人数和第 1 页', () => {
    // 按酒店时区取「今天」，保证与后端房态口径一致
    const today = hotelToday()

    // 空查询对象的解析结果
    expect(readRoomSearchQuery({})).toEqual({
      // 入住日默认为酒店今天
      checkinDate: today,
      // 离店日默认为明天（一晚）
      checkoutDate: addDays(today, 1),
      // 人数为默认值
      guestCount: DEFAULT_GUEST_COUNT,
      // 页码为第 1 页
      page: 1,
      // 结束断言
    })
  })

  // 用例：兼容大小写别名并读取页码（老链接 / 手写链接不能失效）
  it('兼容大小写别名并读取页码', () => {
    // 断言开始
    expect(
      // 传入历史别名：checkInDate、checkOutDate、guests
      readRoomSearchQuery({
        // 入住日（驼峰别名）
        checkInDate: '2027-01-09',
        // 离店日（驼峰别名）
        checkOutDate: '2027-01-11',
        // 人数用 guests 别名
        guests: '3',
        // 页码为字符串形式
        page: '2',
        // 结束入参
      }),
      // 断言：全部归一为门户内部的小写字段名
    ).toEqual({
      // 入住日
      checkinDate: '2027-01-09',
      // 离店日
      checkoutDate: '2027-01-11',
      // 人数被解析为数字
      guestCount: 3,
      // 页码被解析为数字
      page: 2,
      // 结束断言
    })
  })

  // 用例：非法日期、人数和页码回退到默认值（URL 可被用户随意编辑，不能崩）
  it('非法日期、人数和页码回退到默认值', () => {
    // 取酒店今天作为回退基准
    const today = hotelToday()

    // 断言开始
    expect(
      // 传入一组非法值
      readRoomSearchQuery({
        // 2026-02-30 不存在的日期
        checkinDate: '2026-02-30',
        // 完全不是日期的字符串
        checkoutDate: 'not-a-date',
        // 人数 0 非法
        guestCount: '0',
        // 页码 0 非法
        page: '0',
        // 结束入参
      }),
      // 断言：全部回退为默认值
    ).toEqual({
      // 入住日回退为今天
      checkinDate: today,
      // 离店日回退为明天
      checkoutDate: addDays(today, 1),
      // 人数回退为默认值
      guestCount: DEFAULT_GUEST_COUNT,
      // 页码回退为第 1 页
      page: 1,
      // 结束断言
    })
  })

  // 用例：只给出入住日时，离店日顺延一晚（避免出现 0 晚的非法区间）
  it('只给出入住日时，离店日顺延一晚', () => {
    // 只传入住日
    expect(readRoomSearchQuery({ checkinDate: '2027-01-09' })).toMatchObject({
      // 入住日保留用户输入
      checkinDate: '2027-01-09',
      // 离店日自动 +1 天
      checkoutDate: '2027-01-10',
      // 结束断言
    })
  })

  // 用例：查询值来自数组时取第一项（?a=1&a=2 的常见形态）
  it('查询值来自数组时取第一项', () => {
    // 断言开始
    expect(
      // 同一参数出现多次，值为数组
      readRoomSearchQuery({
        // 入住日数组，取第一个
        checkinDate: ['2027-01-09', '2027-01-20'],
        // 离店日数组，只有一个值
        checkoutDate: ['2027-01-10'],
        // 人数数组
        guestCount: ['4'],
        // 页码数组
        page: ['3'],
        // 结束入参
      }),
      // 断言：都取数组第一项并正确解析
    ).toEqual({
      // 入住日取 2027-01-09
      checkinDate: '2027-01-09',
      // 离店日取 2027-01-10
      checkoutDate: '2027-01-10',
      // 人数 4
      guestCount: 4,
      // 页码 3
      page: 3,
      // 结束断言
    })
    // 结束用例
  })
  // 结束分组
})

// 分组：parseGuestCount 单值解析
describe('parseGuestCount', () => {
  // 用例：只在明确给出正整数时返回数字，其余一律 undefined（交给上层回退）
  it('只在明确给出正整数时返回数字', () => {
    // 未提供 → undefined
    expect(parseGuestCount(undefined)).toBeUndefined()
    // 空串 → undefined
    expect(parseGuestCount('')).toBeUndefined()
    // 0 不是有效入住人数
    expect(parseGuestCount('0')).toBeUndefined()
    // 负数非法
    expect(parseGuestCount('-1')).toBeUndefined()
    // 非数字非法
    expect(parseGuestCount('abc')).toBeUndefined()
    // 合法正整数正常解析
    expect(parseGuestCount('2')).toBe(2)
    // 数组形式取第一项后同样可解析
    expect(parseGuestCount(['3'])).toBe(3)
    // 结束用例
  })
})

// 分组：parsePage 页码解析
describe('parsePage', () => {
  // 用例：缺失或非法页码回到第 1 页
  it('缺失或非法页码回到第 1 页', () => {
    // 未提供 → 1
    expect(parsePage(undefined)).toBe(1)
    // 空串 → 1
    expect(parsePage('')).toBe(1)
    // 负数 → 1
    expect(parsePage('-2')).toBe(1)
    // 非数字 → 1
    expect(parsePage('abc')).toBe(1)
    // 合法页码正常解析
    expect(parsePage('4')).toBe(4)
    // 结束用例
  })
})

// 分组：parseCalendarDate 日历日解析
describe('parseCalendarDate', () => {
  // 用例：合法日期原样返回，非法日期使用调用方给的兜底值
  it('合法日期原样返回，非法日期使用回退值', () => {
    // 2027-02-28 合法，原样返回
    expect(parseCalendarDate('2027-02-28', '2027-01-01')).toBe('2027-02-28')
    // 2027-02-29 不存在（2027 非闰年），回退兜底值
    expect(parseCalendarDate('2027-02-29', '2027-01-01')).toBe('2027-01-01')
    // 未提供时回退兜底值
    expect(parseCalendarDate(undefined, '2027-01-01')).toBe('2027-01-01')
    // 结束用例
  })
})

// 分组：hasRoomSearchFilters 是否需要展示「清空筛选」
describe('hasRoomSearchFilters', () => {
  // 用例：只认日期和人数，页码不算筛选
  it('只认日期和人数，页码不算筛选', () => {
    // 只有页码 → 不算有筛选（翻页不算筛选）
    expect(hasRoomSearchFilters({ page: '2' })).toBe(false)
    // 同时给入住与离店日 → 算有筛选
    expect(hasRoomSearchFilters({ checkinDate: '2027-01-09', checkoutDate: '2027-01-10' })).toBe(
      // 断言结果为 true
      true,
      // 结束断言
    )
    // 只给人数别名 guests → 也算筛选
    expect(hasRoomSearchFilters({ guests: '2' })).toBe(true)
    // 人数以数组形式给出 → 也算筛选
    expect(hasRoomSearchFilters({ guestCount: ['2'] })).toBe(true)
    // 纯空白的日期视为未填写，不算筛选（避免出现「清空筛选」按钮却点不动）
    expect(hasRoomSearchFilters({ checkinDate: '   ' })).toBe(false)
    // 结束用例
  })
})
