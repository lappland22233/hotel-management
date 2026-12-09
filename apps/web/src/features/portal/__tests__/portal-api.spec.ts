import { describe, expect, it } from 'vitest'

import { ApiError, ErrorCode } from '@/shared/api-client'

import { fetchRoomTypeDetail, fetchRoomTypes } from '../api/portal-api'

/**
 * 门户查询接口的模拟数据测试。
 * 覆盖筛选、可售结果、参数校验与三态区分所需的返回值。
 */

const baseQuery = {
  checkInDate: '2026-12-09',
  checkOutDate: '2026-12-10',
  guests: 2,
}

describe('fetchRoomTypes', () => {
  it('返回分页结构 { items, total, page, pageSize }', async () => {
    const result = await fetchRoomTypes({ ...baseQuery, page: 1, pageSize: 20 })

    expect(result).toHaveProperty('items')
    expect(result).toHaveProperty('total')
    expect(result.page).toBe(1)
    expect(result.pageSize).toBe(20)
    expect(Array.isArray(result.items)).toBe(true)
    expect(result.total).toBe(result.items.length)
  })

  it('只返回入住人数上限满足条件的房型', async () => {
    const result = await fetchRoomTypes({ ...baseQuery, guests: 4 })

    expect(result.items.length).toBeGreaterThan(0)
    for (const item of result.items) {
      expect(item.maxGuests).toBeGreaterThanOrEqual(4)
    }
  })

  it('人数超过所有房型上限时返回空列表，用于区分无匹配房型', async () => {
    const result = await fetchRoomTypes({ ...baseQuery, guests: 10 })

    expect(result.items).toHaveLength(0)
    expect(result.total).toBe(0)
  })

  it('同一查询重复请求结果稳定', async () => {
    const first = await fetchRoomTypes(baseQuery)
    const second = await fetchRoomTypes(baseQuery)

    expect(second.items.map((item) => item.id)).toEqual(first.items.map((item) => item.id))
    expect(second.items.map((item) => item.availability)).toEqual(
      first.items.map((item) => item.availability),
    )
  })

  it('返回项含可售结果与参考价格，不含房号等敏感字段', async () => {
    const result = await fetchRoomTypes(baseQuery)
    const [first] = result.items

    expect(first).toBeDefined()
    expect(first?.availability === 'available' || first?.availability === 'sold_out').toBe(true)
    expect(first?.price.currency).toBe('CNY')
    expect(first?.price.unit).toBe('night')
    expect(Number.isInteger(first?.price.amountCents)).toBe(true)

    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain('roomNumber')
    expect(serialized).not.toContain('guestName')
    expect(serialized).not.toContain('staff')
  })

  it('离店日不晚于入住日时抛出校验错误并附 fieldErrors', async () => {
    await expect(
      fetchRoomTypes({ ...baseQuery, checkOutDate: '2026-12-09' }),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    })

    const error = await fetchRoomTypes({ ...baseQuery, checkOutDate: '2026-12-09' }).catch(
      (caught: unknown) => caught,
    )

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).fieldErrors.checkOutDate).toBe('离店日必须晚于入住日')
  })

  it('入住人数小于 1 时抛出校验错误', async () => {
    await expect(fetchRoomTypes({ ...baseQuery, guests: 0 })).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    })
  })

  it('非法日期抛出校验错误', async () => {
    await expect(fetchRoomTypes({ ...baseQuery, checkInDate: '2026-02-30' })).rejects.toMatchObject(
      { code: ErrorCode.VALIDATION_FAILED },
    )
  })
})

describe('fetchRoomTypeDetail', () => {
  it('返回详情字段', async () => {
    const detail = await fetchRoomTypeDetail('deluxe-king', baseQuery)

    expect(detail.id).toBe('deluxe-king')
    expect(detail.name).toBe('高级大床房')
    expect(detail.bedType).toBeTruthy()
    expect(detail.maxGuests).toBeGreaterThan(0)
    expect(detail.amenities.length).toBeGreaterThan(0)
    expect(detail.images.length).toBeGreaterThan(0)
    expect(detail.price.currency).toBe('CNY')
  })

  it('房型不存在时抛出 NOT_FOUND', async () => {
    await expect(fetchRoomTypeDetail('not-exist', baseQuery)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    })
  })

  it('详情不含房号、住客资料或员工数据', async () => {
    const detail = await fetchRoomTypeDetail('deluxe-king', baseQuery)
    const serialized = JSON.stringify(detail)

    expect(serialized).not.toContain('roomNumber')
    expect(serialized).not.toContain('guestName')
    expect(serialized).not.toContain('staff')
  })
})
