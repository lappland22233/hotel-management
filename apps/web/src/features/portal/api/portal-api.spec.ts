/*
 * 【测试目标详述】门户只读接口（portal-api.ts）的两种实现模式：
 * 1) mock 模式（默认，本地演示）：验证筛选语义（入住人数上限、可售结果、售罄保留）、分页上限、
 *    参数校验（离店日必须晚于入住日、人数 >= 1、日期合法）与「不泄露房号/住客/员工」；
 *    省略日期时不返回 available 字段，用于区分「未查询可售」与「确实售罄」两种状态；
 * 2) api 模式：列表与详情使用契约约定的查询字段（hotelId / 日期 / 人数 / 分页），
 *    扁平价格与布尔可售结果被原样解析；详情未指定人数时不发送 guestCount。
 */
// 引入 vitest 原语与 vi（stubEnv 切换数据源、resetModules 重新求值配置）
import { afterEach, describe, expect, it, vi } from 'vitest'

// 导入 ApiError 与错误码，用于断言校验错误形态
import { ApiError, ErrorCode } from '@/shared/api-client'

// 导入被测的两个门户接口：房型列表与房型详情
import { fetchRoomTypeDetail, fetchRoomTypes } from './portal-api'

// 在模块加载前把数据源固定为 mock（本文件前半部分测试 mock 实现）
vi.hoisted(() => {
  // 设置 VITE_PORTAL_DATA_SOURCE=mock
  vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'mock')
  // 结束 hoisted
})

/**
 * 门户查询接口的模拟数据测试。
 * 覆盖筛选、可售结果、参数校验与三态区分所需的返回值。
 */

// 基础查询夹具：一晚、两位客人
const baseQuery = {
  // 入住日
  checkinDate: '2026-12-09',
  // 离店日
  checkoutDate: '2026-12-10',
  // 人数
  guestCount: 2,
  // 结束夹具
}

// 分组：fetchRoomTypes 列表查询（mock 模式）
describe('fetchRoomTypes', () => {
  // 用例：返回分页结构 { items, total, page, pageSize }
  it('返回分页结构 { items, total, page, pageSize }', async () => {
    // 调用列表接口，带上分页参数
    const result = await fetchRoomTypes({ ...baseQuery, page: 1, pageSize: 20 })

    // 断言：返回对象含 items 字段
    expect(result).toHaveProperty('items')
    // 断言：含 total 字段
    expect(result).toHaveProperty('total')
    // 断言：页码原样回传，便于分页组件对齐
    expect(result.page).toBe(1)
    // 断言：分页大小原样回传
    expect(result.pageSize).toBe(20)
    // 断言：items 是数组
    expect(Array.isArray(result.items)).toBe(true)
    // 断言：total 等于本次返回条数（mock 数据量小于一页）
    expect(result.total).toBe(result.items.length)
  })

  // 用例：只返回入住人数上限满足条件的房型（筛选语义）
  it('只返回入住人数上限满足条件的房型', async () => {
    // 以 4 人查询
    const result = await fetchRoomTypes({ ...baseQuery, guestCount: 4 })

    // 断言：结果非空，说明存在可住 4 人的房型
    expect(result.items.length).toBeGreaterThan(0)
    // 遍历每个结果
    for (const item of result.items) {
      // 断言：容量 >= 4，保证不会把住不下的小房型推荐给用户
      expect(item.capacity).toBeGreaterThanOrEqual(4)
      // 结束循环
    }
  })

  // 用例：人数超过所有房型上限时返回空列表，用于区分「无匹配房型」
  it('人数超过所有房型上限时返回空列表，用于区分无匹配房型', async () => {
    // 以 10 人查询（超过全部房型容量）
    const result = await fetchRoomTypes({ ...baseQuery, guestCount: 10 })

    // 断言：结果为空
    expect(result.items).toHaveLength(0)
    // 断言：total 为 0，页面据此展示「无匹配房型」而不是加载失败
    expect(result.total).toBe(0)
  })

  // 用例：同一查询重复请求结果稳定（mock 数据不应随机变化）
  it('同一查询重复请求结果稳定', async () => {
    // 第一次查询
    const first = await fetchRoomTypes(baseQuery)
    // 第二次查询
    const second = await fetchRoomTypes(baseQuery)

    // 断言：两次返回的房型 ID 顺序一致
    expect(second.items.map((item) => item.id)).toEqual(first.items.map((item) => item.id))
    // 断言：两次的可售状态也一致
    expect(second.items.map((item) => item.available)).toEqual(
      // 可售状态影响「立即预订」按钮，不能抖动
      first.items.map((item) => item.available),
      // 结束断言
    )
  })

  // 用例：返回项含可售结果与参考价格，不含房号等敏感字段（门户面向公网，字段必须收敛）
  it('返回项含可售结果与参考价格，不含房号等敏感字段', async () => {
    // 查询列表
    const result = await fetchRoomTypes(baseQuery)
    // 取第一条数据
    const [first] = result.items

    // 断言：字段集合与契约精确一致，多一个字段都是泄露风险
    expect(Object.keys(first ?? {}).sort()).toEqual([
      // 设施
      'amenities',
      // 可售状态
      'available',
      // 床型
      'bedType',
      // 可住人数
      'capacity',
      // 币种
      'currency',
      // 描述
      'description',
      // ID
      'id',
      // 图片
      'imageUrls',
      // 名称
      'name',
      // 参考价（分）
      'nightlyRateCents',
      // 结束字段断言
    ])
    // 断言：图片均为字符串 URL
    expect(first?.imageUrls.every((image) => typeof image === 'string')).toBe(true)
    // 断言：可售状态是布尔值（而非字符串），前端判断更安全
    expect(typeof first?.available === 'boolean').toBe(true)
    // 断言：币种为 CNY
    expect(first?.currency).toBe('CNY')
    // 断言：价格是整数分，避免浮点金额
    expect(Number.isInteger(first?.nightlyRateCents)).toBe(true)

    // 序列化整个结果，做「敏感字段黑名单」检查
    const serialized = JSON.stringify(result)
    // 断言：没有房号
    expect(serialized).not.toContain('roomNumber')
    // 断言：没有住客姓名
    expect(serialized).not.toContain('guestName')
    // 断言：没有员工数据
    expect(serialized).not.toContain('staff')
    // 结束用例
  })

  // 用例：省略日期时不返回可售结果，日期缺一项时返回字段错误
  it('省略日期时不返回可售结果，日期缺一项时返回字段错误', async () => {
    // 不带任何条件查询
    const result = await fetchRoomTypes()
    // 断言：仍返回房型（纯展示场景）
    expect(result.items.length).toBeGreaterThan(0)
    // 断言：每项都没有 available 字段，区分「未查可售」与「售罄」
    expect(result.items.every((room) => !Object.hasOwn(room, 'available'))).toBe(true)
    // 只给入住日、缺离店日时应报字段错误
    await expect(fetchRoomTypes({ checkinDate: baseQuery.checkinDate })).rejects.toMatchObject({
      // 错误码为校验失败
      code: ErrorCode.VALIDATION_ERROR,
      // fieldErrors 明确指出 checkoutDate 有问题
      fieldErrors: { checkoutDate: expect.any(String) },
      // 结束断言
    })
    // 结束用例
  })

  // 用例：匹配房型在售罄日保留，available 为 false（售罄不应从列表消失）
  it('匹配房型在售罄日保留，available 为 false', async () => {
    // 查询 12-11 至 12-12
    const result = await fetchRoomTypes({
      // 沿用基础查询
      ...baseQuery,
      // 入住日改到售罄日
      checkinDate: '2026-12-11',
      // 离店日为次日
      checkoutDate: '2026-12-12',
      // 结束入参
    })
    // 断言：仍有匹配房型（可展示）
    expect(result.total).toBeGreaterThan(0)
    // 断言：所有结果的可售状态均为 false，页面据此展示「已订满」
    expect(result.items.every((room) => room.available === false)).toBe(true)
    // 结束用例
  })

  // 用例：支持分页上限，total 保持为过滤后的完整数量
  it('支持分页上限，total 保持为过滤后的完整数量', async () => {
    // 只取 1 条
    const first = await fetchRoomTypes({ ...baseQuery, pageSize: 1 })
    // 取 100 条（上限）
    const last = await fetchRoomTypes({ ...baseQuery, pageSize: 100 })
    // 断言：pageSize=1 时只返回 1 条
    expect(first.items).toHaveLength(1)
    // 断言：total 仍是完整数量，不受分页影响
    expect(first.total).toBe(last.items.length)
    // 超过上限 100 应报字段错误
    await expect(fetchRoomTypes({ pageSize: 101 })).rejects.toMatchObject({
      // 错误码为校验失败
      code: ErrorCode.VALIDATION_ERROR,
      // fieldErrors 指出 pageSize 超限
      fieldErrors: { pageSize: expect.any(String) },
      // 结束断言
    })
  })

  // 用例：离店日不晚于入住日时抛出校验错误并附 fieldErrors
  it('离店日不晚于入住日时抛出校验错误并附 fieldErrors', async () => {
    // 断言开始
    await expect(
      // 离店日改为与入住日相同
      fetchRoomTypes({ ...baseQuery, checkoutDate: '2026-12-09' }),
      // 断言：以校验错误拒绝
    ).rejects.toMatchObject({
      // 错误码为校验失败
      code: ErrorCode.VALIDATION_ERROR,
      // 结束断言
    })

    // 再次调用并捕获错误对象，检查字段级信息
    const error = await fetchRoomTypes({ ...baseQuery, checkoutDate: '2026-12-09' }).catch(
      // 用 catch 把 rejection 转成值
      (caught: unknown) => caught,
      // 断言为 ApiError 类型
    )
    // 结束调用

    // 断言：错误是 ApiError
    expect(error).toBeInstanceOf(ApiError)
    // 断言：fieldErrors 给出中文提示「离店日必须晚于入住日」
    expect((error as ApiError).fieldErrors.checkoutDate).toBe('离店日必须晚于入住日')
    // 结束用例
  })

  // 用例：入住人数小于 1 时抛出校验错误
  it('入住人数小于 1 时抛出校验错误', async () => {
    // 人数传 0
    await expect(fetchRoomTypes({ ...baseQuery, guestCount: 0 })).rejects.toMatchObject({
      // 断言：以校验错误拒绝
      code: ErrorCode.VALIDATION_ERROR,
      // 错误码为校验失败
    })
    // 结束断言
  })

  // 用例：非法日期抛出校验错误
  it('非法日期抛出校验错误', async () => {
    // 入住日传不存在的 2026-02-30
    await expect(fetchRoomTypes({ ...baseQuery, checkinDate: '2026-02-30' })).rejects.toMatchObject(
      // 断言：错误码为校验失败
      { code: ErrorCode.VALIDATION_ERROR },
      // 结束断言
    )
    // 结束分组
  })
})

// 分组：fetchRoomTypeDetail 详情查询（mock 模式）
describe('fetchRoomTypeDetail', () => {
  // 用例：返回详情字段
  it('返回详情字段', async () => {
    // 查询高级大床房详情
    const detail = await fetchRoomTypeDetail('deluxe-king', baseQuery)

    // 断言：ID 与请求一致
    expect(detail.id).toBe('deluxe-king')
    // 断言：名称为「高级大床房」
    expect(detail.name).toBe('高级大床房')
    // 断言：床型非空
    expect(detail.bedType).toBeTruthy()
    // 断言：容量为正数
    expect(detail.capacity).toBeGreaterThan(0)
    // 断言：设施列表非空（详情页要展示配套）
    expect(detail.amenities.length).toBeGreaterThan(0)
    // 断言：图片列表非空（详情页要展示图集）
    expect(detail.imageUrls.length).toBeGreaterThan(0)
    // 断言：币种为 CNY
    expect(detail.currency).toBe('CNY')
  })

  // 用例：房型不存在时抛出 NOT_FOUND
  it('房型不存在时抛出 NOT_FOUND', async () => {
    // 查询不存在的房型
    await expect(fetchRoomTypeDetail('not-exist', baseQuery)).rejects.toMatchObject({
      // 断言：错误码为 NOT_FOUND，页面据此展示 404 而不是空详情
      code: ErrorCode.NOT_FOUND,
      // 结束断言
    })
  })

  // 用例：详情不含房号、住客资料或员工数据
  it('详情不含房号、住客资料或员工数据', async () => {
    // 查询详情
    const detail = await fetchRoomTypeDetail('deluxe-king', baseQuery)
    // 序列化详情做敏感字段检查
    const serialized = JSON.stringify(detail)

    // 断言：没有房号
    expect(serialized).not.toContain('roomNumber')
    // 断言：没有住客姓名
    expect(serialized).not.toContain('guestName')
    // 断言：没有员工数据
    expect(serialized).not.toContain('staff')
    // 结束用例
  })
  // 结束分组
})

// 分组：真实接口模式（api）
describe('真实接口模式', () => {
  // 每个用例后还原环境变量与全局打桩
  afterEach(() => {
    // 还原 vi.stubEnv
    vi.unstubAllEnvs()
    // 还原 fetch 等全局替换
    vi.unstubAllGlobals()
  })

  // 用例：列表和详情使用契约查询字段，解析扁平价格与布尔可售结果
  it('列表和详情使用契约查询字段，解析扁平价格与布尔可售结果', async () => {
    // 切换到 api 模式
    vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'api')
    // 接口前缀
    vi.stubEnv('VITE_API_BASE_URL', '/api/v1')
    // 门店 ID（作为 hotelId 查询参数）
    vi.stubEnv('VITE_HOTEL_ID', 'hotel-test')
    // 酒店时区
    vi.stubEnv('VITE_HOTEL_TIME_ZONE', 'Asia/Shanghai')
    // 重新求值模块配置
    vi.resetModules()
    // 动态导入被测模块，使配置生效
    const portalApi = await import('../api/portal-api')
    // 后端返回的房型（扁平结构，含 available）
    const room = {
      // 房型 ID 带空格，用于验证 URL 编码
      id: 'king 1',
      // 名称
      name: '高级大床房',
      // 描述
      description: '适合双人入住',
      // 床型
      bedType: '1 张大床',
      // 容量
      capacity: 2,
      // 设施为空
      amenities: [],
      // 图片
      imageUrls: ['/images/king.jpg'],
      // 参考价（分）
      nightlyRateCents: 68000,
      // 币种
      currency: 'CNY',
      // 可售（false 表示已订满）
      available: false,
      // 结束房型夹具
    }
    // 桩函数：第一次返回列表页，第二次返回详情
    const fetchStub = vi
      // vi.fn 记录调用
      .fn()
      // 列表响应：一页一条
      .mockResolvedValueOnce(Response.json({ items: [room], total: 1, page: 1, pageSize: 20 }))
      // 详情响应：直接返回房型对象
      .mockResolvedValueOnce(Response.json(room))
    // 安装桩函数
    vi.stubGlobal('fetch', fetchStub)

    // 断言：列表查询 resolve 出后端原始结构
    await expect(portalApi.fetchRoomTypes(baseQuery)).resolves.toMatchObject({ items: [room] })
    // 断言：详情查询 resolve 出后端原始对象（扁平价格不需再嵌套）
    await expect(portalApi.fetchRoomTypeDetail(room.id, baseQuery)).resolves.toEqual(room)

    // 取出两次请求
    const [listRequest, detailRequest] = fetchStub.mock.calls
    // 解析列表请求 URL
    const listUrl = new URL(String(listRequest?.[0]), 'http://localhost')
    // 解析详情请求 URL
    const detailUrl = new URL(String(detailRequest?.[0]), 'http://localhost')
    // 断言：列表路径正确
    expect(listUrl.pathname).toBe('/api/v1/public/room-types')
    // 断言：详情路径中的空格被编码为 %20
    expect(detailUrl.pathname).toBe('/api/v1/public/room-types/king%201')
    // 契约约定的查询字段
    const expectedFilters = {
      // 门店 ID 透传，服务端据此限定数据
      hotelId: 'hotel-test',
      // 入住日
      checkinDate: baseQuery.checkinDate,
      // 离店日
      checkoutDate: baseQuery.checkoutDate,
      // 人数被字符串化（查询串只能是字符串）
      guestCount: String(baseQuery.guestCount),
      // 结束期望字段
    }
    // 断言：列表查询串包含契约字段与分页参数
    expect(Object.fromEntries(listUrl.searchParams)).toEqual({
      // 期望的筛选字段
      ...expectedFilters,
      // 页码
      page: '1',
      // 分页大小
      pageSize: '20',
      // 结束断言
    })
    // 断言：详情查询串只含筛选字段，不含分页参数
    expect(Object.fromEntries(detailUrl.searchParams)).toEqual(expectedFilters)
    // 结束用例
  })

  // 用例：详情未指定人数时不发送 guestCount
  it('详情未指定人数时不发送 guestCount', async () => {
    // 切换到 api 模式
    vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'api')
    // 接口前缀
    vi.stubEnv('VITE_API_BASE_URL', '/api/v1')
    // 门店 ID
    vi.stubEnv('VITE_HOTEL_ID', 'hotel-test')
    // 酒店时区
    vi.stubEnv('VITE_HOTEL_TIME_ZONE', 'Asia/Shanghai')
    // 重新求值模块配置
    vi.resetModules()
    // 动态导入被测模块
    const portalApi = await import('../api/portal-api')
    // 详情响应的房型
    const room = {
      // 房型 ID
      id: 'single-room',
      // 名称
      name: '单人房',
      // 描述
      description: '适合单人入住',
      // 床型
      bedType: '1 张单人床',
      // 容量 1
      capacity: 1,
      // 设施为空
      amenities: [],
      // 图片为空
      imageUrls: [],
      // 参考价
      nightlyRateCents: 38000,
      // 币种
      currency: 'CNY',
      // 可售
      available: true,
      // 结束房型夹具
    }
    // 桩函数只返回详情
    const fetchStub = vi.fn().mockResolvedValueOnce(Response.json(room))
    // 安装桩函数
    vi.stubGlobal('fetch', fetchStub)

    // 查询条件只给日期，不给人数
    const filters = {
      // 入住日
      checkinDate: baseQuery.checkinDate,
      // 离店日
      checkoutDate: baseQuery.checkoutDate,
      // 结束查询条件
    }
    // 断言：详情正常返回
    await expect(portalApi.fetchRoomTypeDetail(room.id, filters)).resolves.toEqual(room)

    // 解析详情请求 URL
    const detailUrl = new URL(String(fetchStub.mock.calls[0]?.[0]), 'http://localhost')
    // 断言：查询串为 hotelId 与日期
    expect(Object.fromEntries(detailUrl.searchParams)).toEqual({
      // 门店 ID
      hotelId: 'hotel-test',
      // 日期条件
      ...filters,
      // 结束断言
    })
    // 断言：没有 guestCount 参数，未指定就不发送（避免服务端按 0 人校验失败）
    expect(detailUrl.searchParams.has('guestCount')).toBe(false)
    // 结束用例
  })
  // 结束分组
})
