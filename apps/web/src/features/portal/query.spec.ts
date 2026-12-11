import { describe, expect, it } from 'vitest'

import { hotelToday } from '@/shared/hotel-date'

import { addDays } from './date'
import {
  DEFAULT_GUEST_COUNT,
  hasRoomSearchFilters,
  parseCalendarDate,
  parseGuestCount,
  parsePage,
  readRoomSearchQuery,
} from './query'

describe('readRoomSearchQuery', () => {
  it('空查询使用酒店今天、明天、默认人数和第 1 页', () => {
    const today = hotelToday()

    expect(readRoomSearchQuery({})).toEqual({
      checkinDate: today,
      checkoutDate: addDays(today, 1),
      guestCount: DEFAULT_GUEST_COUNT,
      page: 1,
    })
  })

  it('兼容大小写别名并读取页码', () => {
    expect(
      readRoomSearchQuery({
        checkInDate: '2027-01-09',
        checkOutDate: '2027-01-11',
        guests: '3',
        page: '2',
      }),
    ).toEqual({
      checkinDate: '2027-01-09',
      checkoutDate: '2027-01-11',
      guestCount: 3,
      page: 2,
    })
  })

  it('非法日期、人数和页码回退到默认值', () => {
    const today = hotelToday()

    expect(
      readRoomSearchQuery({
        checkinDate: '2026-02-30',
        checkoutDate: 'not-a-date',
        guestCount: '0',
        page: '0',
      }),
    ).toEqual({
      checkinDate: today,
      checkoutDate: addDays(today, 1),
      guestCount: DEFAULT_GUEST_COUNT,
      page: 1,
    })
  })

  it('只给出入住日时，离店日顺延一晚', () => {
    expect(readRoomSearchQuery({ checkinDate: '2027-01-09' })).toMatchObject({
      checkinDate: '2027-01-09',
      checkoutDate: '2027-01-10',
    })
  })

  it('查询值来自数组时取第一项', () => {
    expect(
      readRoomSearchQuery({
        checkinDate: ['2027-01-09', '2027-01-20'],
        checkoutDate: ['2027-01-10'],
        guestCount: ['4'],
        page: ['3'],
      }),
    ).toEqual({
      checkinDate: '2027-01-09',
      checkoutDate: '2027-01-10',
      guestCount: 4,
      page: 3,
    })
  })
})

describe('parseGuestCount', () => {
  it('只在明确给出正整数时返回数字', () => {
    expect(parseGuestCount(undefined)).toBeUndefined()
    expect(parseGuestCount('')).toBeUndefined()
    expect(parseGuestCount('0')).toBeUndefined()
    expect(parseGuestCount('-1')).toBeUndefined()
    expect(parseGuestCount('abc')).toBeUndefined()
    expect(parseGuestCount('2')).toBe(2)
    expect(parseGuestCount(['3'])).toBe(3)
  })
})

describe('parsePage', () => {
  it('缺失或非法页码回到第 1 页', () => {
    expect(parsePage(undefined)).toBe(1)
    expect(parsePage('')).toBe(1)
    expect(parsePage('-2')).toBe(1)
    expect(parsePage('abc')).toBe(1)
    expect(parsePage('4')).toBe(4)
  })
})

describe('parseCalendarDate', () => {
  it('合法日期原样返回，非法日期使用回退值', () => {
    expect(parseCalendarDate('2027-02-28', '2027-01-01')).toBe('2027-02-28')
    expect(parseCalendarDate('2027-02-29', '2027-01-01')).toBe('2027-01-01')
    expect(parseCalendarDate(undefined, '2027-01-01')).toBe('2027-01-01')
  })
})

describe('hasRoomSearchFilters', () => {
  it('只认日期和人数，页码不算筛选', () => {
    expect(hasRoomSearchFilters({ page: '2' })).toBe(false)
    expect(hasRoomSearchFilters({ checkinDate: '2027-01-09', checkoutDate: '2027-01-10' })).toBe(
      true,
    )
    expect(hasRoomSearchFilters({ guests: '2' })).toBe(true)
    expect(hasRoomSearchFilters({ guestCount: ['2'] })).toBe(true)
    expect(hasRoomSearchFilters({ checkinDate: '   ' })).toBe(false)
  })
})
