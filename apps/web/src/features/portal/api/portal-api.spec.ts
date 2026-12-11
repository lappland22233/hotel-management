import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError, ErrorCode } from '@/shared/api-client'

import { fetchRoomTypeDetail, fetchRoomTypes } from './portal-api'

vi.hoisted(() => {
  vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'mock')
})

/**
 * 门户查询接口的模拟数据测试。
 * 覆盖筛选、可售结果、参数校验与三态区分所需的返回值。
 */

const baseQuery = {
  checkinDate: '2026-12-09',
  checkoutDate: '2026-12-10',
  guestCount: 2,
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
    const result = await fetchRoomTypes({ ...baseQuery, guestCount: 4 })

    expect(result.items.length).toBeGreaterThan(0)
    for (const item of result.items) {
      expect(item.capacity).toBeGreaterThanOrEqual(4)
    }
  })

  it('人数超过所有房型上限时返回空列表，用于区分无匹配房型', async () => {
    const result = await fetchRoomTypes({ ...baseQuery, guestCount: 10 })

    expect(result.items).toHaveLength(0)
    expect(result.total).toBe(0)
  })

  it('同一查询重复请求结果稳定', async () => {
    const first = await fetchRoomTypes(baseQuery)
    const second = await fetchRoomTypes(baseQuery)

    expect(second.items.map((item) => item.id)).toEqual(first.items.map((item) => item.id))
    expect(second.items.map((item) => item.available)).toEqual(
      first.items.map((item) => item.available),
    )
  })

  it('返回项含可售结果与参考价格，不含房号等敏感字段', async () => {
    const result = await fetchRoomTypes(baseQuery)
    const [first] = result.items

    expect(Object.keys(first ?? {}).sort()).toEqual([
      'amenities',
      'available',
      'bedType',
      'capacity',
      'currency',
      'description',
      'id',
      'imageUrls',
      'name',
      'nightlyRateCents',
    ])
    expect(first?.imageUrls.every((image) => typeof image === 'string')).toBe(true)
    expect(typeof first?.available === 'boolean').toBe(true)
    expect(first?.currency).toBe('CNY')
    expect(Number.isInteger(first?.nightlyRateCents)).toBe(true)

    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain('roomNumber')
    expect(serialized).not.toContain('guestName')
    expect(serialized).not.toContain('staff')
  })

  it('省略日期时不返回可售结果，日期缺一项时返回字段错误', async () => {
    const result = await fetchRoomTypes()
    expect(result.items.length).toBeGreaterThan(0)
    expect(result.items.every((room) => !Object.hasOwn(room, 'available'))).toBe(true)
    await expect(fetchRoomTypes({ checkinDate: baseQuery.checkinDate })).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_ERROR,
      fieldErrors: { checkoutDate: expect.any(String) },
    })
  })

  it('匹配房型在售罄日保留，available 为 false', async () => {
    const result = await fetchRoomTypes({
      ...baseQuery,
      checkinDate: '2026-12-11',
      checkoutDate: '2026-12-12',
    })
    expect(result.total).toBeGreaterThan(0)
    expect(result.items.every((room) => room.available === false)).toBe(true)
  })

  it('支持分页上限，total 保持为过滤后的完整数量', async () => {
    const first = await fetchRoomTypes({ ...baseQuery, pageSize: 1 })
    const last = await fetchRoomTypes({ ...baseQuery, pageSize: 100 })
    expect(first.items).toHaveLength(1)
    expect(first.total).toBe(last.items.length)
    await expect(fetchRoomTypes({ pageSize: 101 })).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_ERROR,
      fieldErrors: { pageSize: expect.any(String) },
    })
  })

  it('离店日不晚于入住日时抛出校验错误并附 fieldErrors', async () => {
    await expect(
      fetchRoomTypes({ ...baseQuery, checkoutDate: '2026-12-09' }),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_ERROR,
    })

    const error = await fetchRoomTypes({ ...baseQuery, checkoutDate: '2026-12-09' }).catch(
      (caught: unknown) => caught,
    )

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).fieldErrors.checkoutDate).toBe('离店日必须晚于入住日')
  })

  it('入住人数小于 1 时抛出校验错误', async () => {
    await expect(fetchRoomTypes({ ...baseQuery, guestCount: 0 })).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_ERROR,
    })
  })

  it('非法日期抛出校验错误', async () => {
    await expect(fetchRoomTypes({ ...baseQuery, checkinDate: '2026-02-30' })).rejects.toMatchObject(
      { code: ErrorCode.VALIDATION_ERROR },
    )
  })
})

describe('fetchRoomTypeDetail', () => {
  it('返回详情字段', async () => {
    const detail = await fetchRoomTypeDetail('deluxe-king', baseQuery)

    expect(detail.id).toBe('deluxe-king')
    expect(detail.name).toBe('高级大床房')
    expect(detail.bedType).toBeTruthy()
    expect(detail.capacity).toBeGreaterThan(0)
    expect(detail.amenities.length).toBeGreaterThan(0)
    expect(detail.imageUrls.length).toBeGreaterThan(0)
    expect(detail.currency).toBe('CNY')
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

describe('真实接口模式', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('列表和详情使用契约查询字段，解析扁平价格与布尔可售结果', async () => {
    vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'api')
    vi.stubEnv('VITE_API_BASE_URL', '/api/v1')
    vi.stubEnv('VITE_HOTEL_ID', 'hotel-test')
    vi.stubEnv('VITE_HOTEL_TIME_ZONE', 'Asia/Shanghai')
    vi.resetModules()
    const portalApi = await import('../api/portal-api')
    const room = {
      id: 'king 1',
      name: '高级大床房',
      description: '适合双人入住',
      bedType: '1 张大床',
      capacity: 2,
      amenities: [],
      imageUrls: ['/images/king.jpg'],
      nightlyRateCents: 68000,
      currency: 'CNY',
      available: false,
    }
    const fetchStub = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ items: [room], total: 1, page: 1, pageSize: 20 }))
      .mockResolvedValueOnce(Response.json(room))
    vi.stubGlobal('fetch', fetchStub)

    await expect(portalApi.fetchRoomTypes(baseQuery)).resolves.toMatchObject({ items: [room] })
    await expect(portalApi.fetchRoomTypeDetail(room.id, baseQuery)).resolves.toEqual(room)

    const [listRequest, detailRequest] = fetchStub.mock.calls
    const listUrl = new URL(String(listRequest?.[0]), 'http://localhost')
    const detailUrl = new URL(String(detailRequest?.[0]), 'http://localhost')
    expect(listUrl.pathname).toBe('/api/v1/public/room-types')
    expect(detailUrl.pathname).toBe('/api/v1/public/room-types/king%201')
    const expectedFilters = {
      hotelId: 'hotel-test',
      checkinDate: baseQuery.checkinDate,
      checkoutDate: baseQuery.checkoutDate,
      guestCount: String(baseQuery.guestCount),
    }
    expect(Object.fromEntries(listUrl.searchParams)).toEqual({
      ...expectedFilters,
      page: '1',
      pageSize: '20',
    })
    expect(Object.fromEntries(detailUrl.searchParams)).toEqual(expectedFilters)
  })

  it('详情未指定人数时不发送 guestCount', async () => {
    vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'api')
    vi.stubEnv('VITE_API_BASE_URL', '/api/v1')
    vi.stubEnv('VITE_HOTEL_ID', 'hotel-test')
    vi.stubEnv('VITE_HOTEL_TIME_ZONE', 'Asia/Shanghai')
    vi.resetModules()
    const portalApi = await import('../api/portal-api')
    const room = {
      id: 'single-room',
      name: '单人房',
      description: '适合单人入住',
      bedType: '1 张单人床',
      capacity: 1,
      amenities: [],
      imageUrls: [],
      nightlyRateCents: 38000,
      currency: 'CNY',
      available: true,
    }
    const fetchStub = vi.fn().mockResolvedValueOnce(Response.json(room))
    vi.stubGlobal('fetch', fetchStub)

    const filters = {
      checkinDate: baseQuery.checkinDate,
      checkoutDate: baseQuery.checkoutDate,
    }
    await expect(portalApi.fetchRoomTypeDetail(room.id, filters)).resolves.toEqual(room)

    const detailUrl = new URL(String(fetchStub.mock.calls[0]?.[0]), 'http://localhost')
    expect(Object.fromEntries(detailUrl.searchParams)).toEqual({
      hotelId: 'hotel-test',
      ...filters,
    })
    expect(detailUrl.searchParams.has('guestCount')).toBe(false)
  })
})
