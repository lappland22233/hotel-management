/*
 * 【测试目标详述】管理后台接口封装层（admin-api.ts）的请求契约，全部通过 stub 全局 fetch 完成，不触网：
 * 1) 查询串构造：必填/可选筛选参数编码进 URL，空值（'' / undefined）必须省略；
 * 2) CSRF：所有写请求携带当前会话的 X-CSRF-Token，GET 不带；未登录时在客户端就抛 UNAUTHENTICATED；
 * 3) 幂等：四个业务动作（新建预订、取消、入住、退房）必须带 Idempotency-Key，网络重试复用同一键；
 * 4) HTTP 语义：创建用 POST、局部更新用 PATCH、路径中的资源 ID 必须 URL 编码；
 * 5) 错误映射：后端错误体与网络异常统一映射为 ApiError（含 fieldErrors / retryAfterSeconds）。
 */
/**
 * 管理后台接口封装测试。
 * 断言：写请求带 X-CSRF-Token、四个业务动作带 Idempotency-Key、查询参数编码、错误映射为 ApiError。
 */
// 引入 vitest 原语与 vi（打桩 fetch、清理全局替换）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 导入 ApiError 类型与统一错误码枚举，用于断言错误归一结果
import { ApiError, ErrorCode } from '@/shared/api-client'
// 导入会话模块的登录与重置：写请求的 CSRF 令牌来自会话内存状态
import { login, resetSession } from '@/features/auth/session'
// 导入被测的后台接口函数（房态、房型、预订、保洁、员工、审计日志）
import {
  cancelReservation,
  // 取消预订（业务动作，需幂等键）
  checkInReservation,
  // 办理入住（业务动作，需幂等键）
  checkOutReservation,
  // 办理退房（业务动作，需幂等键）
  createReservation,
  // 新建预订（业务动作，需幂等键）
  createRoomType,
  // 新建房型（普通写请求）
  fetchAuditLogs,
  // 查询审计日志
  fetchReservation,
  // 查询预订详情
  fetchReservations,
  // 查询预订列表
  fetchRoomStatus,
  // 查询房态看板
  fetchRoomTypes,
  // 查询房型列表
  markRoomClean,
  // 客房保洁完成（写请求）
  updateRoomType,
  // 更新房型（PATCH）
  updateStaff,
  // 更新员工（写请求）
} from './admin-api'

// 请求记录类型：保存每次 fetch 的 URL 与 init，供断言检查
interface FetchCall {
  // 请求地址（字符串化，便于 new URL 解析）
  url: string
  // 请求初始化参数（method / headers / body）
  init: RequestInit | undefined
}

// 用例级请求记录：stubFetch 把每次调用 push 进来，afterEach 前逐个断言
const calls: FetchCall[] = []

// 小工具：从请求头里取某个头的值，头可能以对象或 Headers 形式传入，故统一用 Headers 归一
function headerOf(call: FetchCall, name: string): string | null {
  // 用 Headers 构造器归一任意形式的 headers
  const headers = new Headers(call.init?.headers)
  // 返回目标头的值（不存在时为 null）
  return headers.get(name)
}

// 构造一个最小可用的假 Response：只实现被测代码用到的 ok / status / headers / json
function jsonResponse(body: unknown, status = 200): Response {
  // 返回对象字面量并断言为 Response，省去构造真实 Response 的样板
  return {
    // ok 由状态码推导，模拟 fetch 的真实语义
    ok: status >= 200 && status < 300,
    // 保留状态码，供错误映射逻辑判断 4xx/5xx
    status,
    // 空响应头（本文件的用例不依赖响应头）
    headers: new Headers(),
    // json 直接返回预设 body
    json: async () => body,
    // 类型断言：绕过 Response 的其余字段
  } as unknown as Response
}

// 安装 fetch stub；按顺序返回给定响应，默认返回空分页
/** 安装 fetch stub；按顺序返回给定响应，默认返回空分页 */
// handlers 按调用顺序消费，便于给多次调用配不同响应
function stubFetch(handlers: Array<(call: FetchCall) => Response | Promise<Response>> = []): void {
  // fetch 桩函数：记录调用并生成 FetchCall
  const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    // 把本次调用的 URL 与 init 存成 FetchCall
    const call: FetchCall = { url: String(input), init }
    // 累积到全局 calls，供断言
    calls.push(call)
    // 取出本次调用的响应工厂
    const handler = handlers.shift()
    // 若提供了 handler
    if (handler) {
      // 用 handler 生成响应（可返回 Promise，模拟慢请求）
      return handler(call)
      // 结束 if
    }
    // 未提供 handler 时的兜底：返回空分页结构，避免解构 undefined
    return jsonResponse({ items: [], total: 0, page: 1, pageSize: 20 })
    // 结束 fetchMock 定义
  })
  // 替换全局 fetch，使被测代码走桩函数
  vi.stubGlobal('fetch', fetchMock)
  // 结束 stubFetch
}

// 建立已认证会话，写入内存 CSRF 令牌
/** 建立已认证会话，写入内存 CSRF 令牌 */
// 登录辅助函数：先桩一次登录响应，再真正调用 login
async function loginAs(): Promise<void> {
  // 第一次 fetch 即登录请求，返回带用户与 CSRF 令牌的响应
  stubFetch([
    // 响应工厂
    () =>
      // 构造登录成功响应体
      jsonResponse({
        // 用户信息：角色为 manager，具备后台大部分权限
        user: { id: 's1', username: 'manager', displayName: '张经理', role: 'manager' },
        // CSRF 令牌写入会话，后续写请求从这里取值
        csrfToken: 'csrf-token-1',
        // 结束响应体
      }),
    // 结束 handlers 数组
  ])
  // 调用真实 login，让会话模块进入已认证状态并缓存 CSRF 令牌
  await login('manager', 'secret')
  // 清空调用记录，避免登录请求干扰后续断言
  calls.length = 0
  // 结束 loginAs
}

// 每个用例前把会话与调用记录清空，保证用例相互独立
beforeEach(() => {
  // 重置会话（清空用户与 CSRF 令牌）
  resetSession()
  // 清空请求记录
  calls.length = 0
  // 结束 beforeEach
})

// 每个用例后清理全局打桩，防止 fetch 泄漏到其他测试文件
afterEach(() => {
  // 还原所有 vi.stubGlobal 替换
  vi.unstubAllGlobals()
  // 重置会话，避免已登录状态影响后续用例
  resetSession()
  // 结束 afterEach
})

// 分组：房态查询的查询串构造
describe('fetchRoomStatus', () => {
  // 用例：必填日期与可选筛选要拼进查询串，空值不能出现
  it('把必填日期与可选筛选拼成查询参数，省略空值', async () => {
    // 先建立已登录会话（真实业务中房态查询也需登录）
    await loginAs()
    // 再安装业务请求的 stub（默认返回空分页）
    stubFetch()
    // 调用房态接口，覆盖空值与非空值两类筛选参数
    await fetchRoomStatus({
      // 必填：房态日期
      date: '2027-01-08',
      // 可选：房型筛选
      roomTypeId: 'deluxe-king',
      // 显式 undefined：楼层未选，必须被省略而不是拼成 "undefined"
      floor: undefined,
      // 可选：房态筛选
      status: 'available',
      // 分页页码
      page: 2,
      // 分页大小
      pageSize: 10,
      // 结束入参
    })

    // 取出本次请求记录
    const call = calls[0]
    // 断言：确实发起了请求（守住后续断言的类型安全）
    expect(call).toBeDefined()
    // 用占位 base 解析相对 URL，得到 pathname 与 searchParams
    const url = new URL(call!.url, 'http://localhost')
    // 断言：路径为后台房态接口
    expect(url.pathname).toBe('/api/v1/admin/room-status')
    // 断言：日期进入查询串
    expect(url.searchParams.get('date')).toBe('2027-01-08')
    // 断言：房型筛选进入查询串
    expect(url.searchParams.get('roomTypeId')).toBe('deluxe-king')
    // 断言：房态筛选进入查询串
    expect(url.searchParams.get('status')).toBe('available')
    // 断言：页码被字符串化后写入查询串
    expect(url.searchParams.get('page')).toBe('2')
    // 断言：分页大小写入查询串
    expect(url.searchParams.get('pageSize')).toBe('10')
    // 断言：floor 未出现在查询串，验证空值省略逻辑
    expect(url.searchParams.has('floor')).toBe(false)
  })

  // 用例：GET 请求不应携带 CSRF 头（避免把令牌暴露在幂等的读请求中）
  it('GET 请求不发送 CSRF 头', async () => {
    // 建立已登录会话，确保会话里有 CSRF 令牌可选
    await loginAs()
    // 安装业务请求 stub
    stubFetch()
    // 发起房态查询
    await fetchRoomStatus({ date: '2027-01-08' })
    // 断言：请求头中没有 X-CSRF-Token，读请求无需防跨站伪造
    expect(headerOf(calls[0]!, 'X-CSRF-Token')).toBeNull()
  })
})

// 分组：写请求的 CSRF 头（防跨站请求伪造）
describe('写请求 CSRF 头', () => {
  // 用例：新建房型必须带上当前会话的 CSRF 令牌
  it('createRoomType 携带当前会话的 X-CSRF-Token', async () => {
    // 建立已登录会话，拿到 csrf-token-1
    await loginAs()
    // 新建设置 201 响应，模拟创建成功
    stubFetch([() => jsonResponse({ id: 'rt1' }, 201)])
    // 调用新建房型接口，传入完整的房型表单
    await createRoomType({
      // 房型名称：高级大床房
      name: '高级大床房',
      // 床型描述
      bedType: '1 张大床',
      // 可住人数 2
      capacity: 2,
      // 每晚价格 68000 分（¥680）
      nightlyRateCents: 68000,
      // 币种 CNY
      currency: 'CNY',
      // 上架状态 true
      enabled: true,
      // 结束入参
    })

    // 断言：X-CSRF-Token 等于会话中的令牌，服务端据此校验来源
    expect(headerOf(calls[0]!, 'X-CSRF-Token')).toBe('csrf-token-1')
    // 断言：使用 POST 语义创建资源
    expect(calls[0]!.init?.method).toBe('POST')
    // 断言：新建房型不是需要幂等的业务动作，因此不带 Idempotency-Key
    expect(headerOf(calls[0]!, 'Idempotency-Key')).toBeNull()
  })

  // 用例：更新房型用 PATCH，且路径里的 ID 必须编码（房型 ID 可能含斜杠）
  it('updateRoomType 使用 PATCH 并编码路径 ID', async () => {
    // 建立已登录会话
    await loginAs()
    // 返回更新后的房型，ID 保留原样 'rt/1'
    stubFetch([() => jsonResponse({ id: 'rt/1' })])
    // 调用更新接口，ID 含斜杠 'rt/1'，验证编码
    await updateRoomType('rt/1', { enabled: false })

    // 断言：路径中的斜杠被编码成 %2F
    expect(new URL(calls[0]!.url, 'http://localhost').pathname).toBe(
      // 'rt/1' 若不编码会被服务端解析成两个路径段，导致路由不匹配
      '/api/v1/admin/room-types/rt%2F1',
      // 结束多行断言
    )
    // 断言：局部更新使用 PATCH
    expect(calls[0]!.init?.method).toBe('PATCH')
    // 断言：同样携带 CSRF 头
    expect(headerOf(calls[0]!, 'X-CSRF-Token')).toBe('csrf-token-1')
  })

  // 用例：其他写接口（保洁完成、员工更新）也要统一带 CSRF 头
  it('markRoomClean 与 updateStaff 同样带 CSRF 头', async () => {
    // 建立已登录会话
    await loginAs()
    // 两次调用各准备一个响应
    stubFetch([() => jsonResponse({ id: 'r1' }), () => jsonResponse({ id: 's1' })])
    // 保洁完成：标记房间已清洁
    await markRoomClean('r1')
    // 更新员工：禁用某账号
    await updateStaff('s1', { enabled: false })

    // 断言：保洁请求带 CSRF 头
    expect(headerOf(calls[0]!, 'X-CSRF-Token')).toBe('csrf-token-1')
    // 断言：员工更新请求带 CSRF 头（说明封装层统一注入而非逐接口手写）
    expect(headerOf(calls[1]!, 'X-CSRF-Token')).toBe('csrf-token-1')
  })

  // 用例：未登录时客户端直接拒绝，不发起无意义的请求
  it('未登录时直接抛 UNAUTHENTICATED，不发起请求', async () => {
    // 只安装 stub，不建立会话
    stubFetch()
    // 断言：调用以 ApiError 拒绝
    await expect(updateRoomType('rt1', { enabled: false })).rejects.toMatchObject({
      // 错误码为 UNAUTHENTICATED，页面据此跳转登录
      code: ErrorCode.UNAUTHENTICATED,
      // 结束断言
    })
    // 断言：一次请求都没有发出，避免后端记录大量 401
    expect(calls).toHaveLength(0)
  })
})

// 分组：业务动作的幂等键（防止重复提交造成重复下单/重复退房）
describe('业务动作的 Idempotency-Key', () => {
  // 用例：新建预订未显式给键时，封装层自动生成一个
  it('新建预订自动生成幂等键', async () => {
    // 建立已登录会话
    await loginAs()
    // 201 表示预订创建成功
    stubFetch([() => jsonResponse({ id: 'v1' }, 201)])
    // 调用新建预订，不传幂等键
    await createReservation({
      // 房型 ID
      roomTypeId: 'rt1',
      // 入住日
      checkinDate: '2027-01-08',
      // 离店日（两晚）
      checkoutDate: '2027-01-10',
      // 入住人数
      guestCount: 2,
      // 联系人姓名
      contactName: '张三',
      // 联系人电话
      contactPhone: '13800000000',
      // 结束入参
    })

    // 取出请求头中的幂等键
    const key = headerOf(calls[0]!, 'Idempotency-Key')
    // 断言：键存在（真值），说明自动生成了
    expect(key).toBeTruthy()
    // 断言：键非空字符串，服务端才能据此去重
    expect(key).not.toBe('')
    // 断言：同时仍带 CSRF 头，写请求的两类头都齐备
    expect(headerOf(calls[0]!, 'X-CSRF-Token')).toBe('csrf-token-1')
  })

  // 用例：网络重试必须复用同一个幂等键，服务端才不会重复创建
  it('网络重试复用同一幂等键', async () => {
    // 建立已登录会话
    await loginAs()
    // 两次调用各一个响应，模拟第一次超时重试成功
    stubFetch([() => jsonResponse({ id: 'v1' }), () => jsonResponse({ id: 'v1' })])
    // 显式指定固定幂等键，模拟调用方在重试时复用
    const key = 'fixed-key-123'
    // 同一个表单输入
    const input = {
      // 房型 ID
      roomTypeId: 'rt1',
      // 入住日
      checkinDate: '2027-01-08',
      // 离店日
      checkoutDate: '2027-01-10',
      // 人数
      guestCount: 2,
      // 联系人
      contactName: '张三',
      // 联系电话
      contactPhone: '13800000000',
      // 结束入参
    }
    // 第一次提交（如网络中断但服务端已处理）
    await createReservation(input, key)
    // 第二次提交，复用同一个键完成重试
    await createReservation(input, key)

    // 断言：第一次请求的幂等键为指定值
    expect(headerOf(calls[0]!, 'Idempotency-Key')).toBe(key)
    // 断言：第二次请求使用完全相同的键，服务端据此返回同一笔预订
    expect(headerOf(calls[1]!, 'Idempotency-Key')).toBe(key)
  })

  // 用例：取消 / 入住 / 退房三个房态动作都要带幂等键与 CSRF 头
  it('取消、入住与退房都带幂等键与 CSRF 头', async () => {
    // 建立已登录会话
    await loginAs()
    // 三次调用各准备一个响应
    stubFetch([
      // 取消预订响应
      () => jsonResponse({ id: 'v1' }),
      // 入住响应
      () => jsonResponse({ id: 'v1' }),
      // 退房响应
      () => jsonResponse({ id: 'v1' }),
      // 结束 handlers
    ])
    // 取消预订，指定幂等键
    await cancelReservation('v1', 'key-cancel')
    // 办理入住，需要指定房间 room-1 与幂等键
    await checkInReservation('v1', 'room-1', 'key-checkin')
    // 办理退房，指定幂等键
    await checkOutReservation('v1', 'key-checkout')

    // 断言：取消请求带自己的幂等键
    expect(headerOf(calls[0]!, 'Idempotency-Key')).toBe('key-cancel')
    // 断言：入住请求带自己的幂等键（不同动作不能共用同一个键）
    expect(headerOf(calls[1]!, 'Idempotency-Key')).toBe('key-checkin')
    // 断言：退房请求带自己的幂等键
    expect(headerOf(calls[2]!, 'Idempotency-Key')).toBe('key-checkout')
    // 遍历所有请求
    for (const call of calls) {
      // 断言：三个写请求都带 CSRF 头
      expect(headerOf(call, 'X-CSRF-Token')).toBe('csrf-token-1')
      // 结束循环
    }

    // 入住带 { roomId }
    // 入住带 { roomId }
    // 断言：入住请求体只含 roomId，说明「住哪间房」由前台在办理入住时决定
    expect(calls[1]!.init?.body).toBe(JSON.stringify({ roomId: 'room-1' }))
    // 断言：退房请求的路径
    expect(new URL(calls[2]!.url, 'http://localhost').pathname).toBe(
      // 路径以 /check-out 结尾，区分入住与退房两个动作
      '/api/v1/admin/reservations/v1/check-out',
      // 结束多行断言
    )
  })
})

// 分组：列表与详情查询
describe('列表与详情查询', () => {
  // 用例：预订列表只发送非空筛选，空字符串视为「不筛选」
  it('预订列表只发送非空筛选', async () => {
    // 建立已登录会话
    await loginAs()
    // 安装默认空分页响应的 stub
    stubFetch()
    // 按筛选条件查询预订列表
    const result = await fetchReservations({
      // 按状态筛选：已预订
      status: 'reserved',
      // 入住日起始
      checkinDateFrom: '2027-01-01',
      // 入住日结束传空串，必须被省略
      checkinDateTo: '',
      // 页码
      page: 1,
      // 分页大小
      pageSize: 20,
      // 结束入参
    })

    // 断言：返回值是服务端分页结构原样透传，封装层不改写数据结构
    expect(result).toEqual({ items: [], total: 0, page: 1, pageSize: 20 })
    // 解析请求 URL
    const url = new URL(calls[0]!.url, 'http://localhost')
    // 断言：status 进入查询串
    expect(url.searchParams.get('status')).toBe('reserved')
    // 断言：入住日起始进入查询串
    expect(url.searchParams.get('checkinDateFrom')).toBe('2027-01-01')
    // 断言：空串筛选被省略，避免后端把 '' 当成非法日期
    expect(url.searchParams.has('checkinDateTo')).toBe(false)
  })

  // 用例：详情接口按路径取资源，不应带任何查询串
  it('详情接口不使用查询串', async () => {
    // 建立已登录会话
    await loginAs()
    // 返回一条预订详情，含联系电话
    stubFetch([() => jsonResponse({ id: 'v1', contactPhone: '13800000000' })])
    // 调用详情接口
    const detail = await fetchReservation('v1')
    // 断言：详情数据被原样返回，页面可直接使用 contactPhone 显示联系信息
    expect(detail.contactPhone).toBe('13800000000')
    // 断言：URL 命中详情路径
    expect(calls[0]!.url).toContain('/api/v1/admin/reservations/v1')
    // 断言：不带查询串，避免缓存键与服务端路由不匹配
    expect(calls[0]!.url).not.toContain('?')
  })

  // 用例：房型列表与审计日志使用各自的路径与筛选
  it('房型与审计日志走对应路径', async () => {
    // 建立已登录会话
    await loginAs()
    // 两个接口各准备一个空分页响应
    stubFetch([
      // 房型列表响应
      () => jsonResponse({ items: [], total: 0, page: 1, pageSize: 20 }),
      // 审计日志响应
      () => jsonResponse({ items: [], total: 0, page: 1, pageSize: 20 }),
      // 结束 handlers
    ])
    // 按第 3 页取房型，验证分页参数透传
    await fetchRoomTypes({ page: 3, pageSize: 5 })
    // 按日期与资源类型筛选审计日志
    await fetchAuditLogs({ dateFrom: '2027-01-01', resourceType: 'room' })

    // 断言：房型接口路径正确
    expect(new URL(calls[0]!.url, 'http://localhost').pathname).toBe('/api/v1/admin/room-types')
    // 断言：审计日志接口路径正确
    expect(new URL(calls[1]!.url, 'http://localhost').pathname).toBe('/api/v1/admin/audit-logs')
    // 断言：审计日志的资源类型筛选进入查询串（后台安全审计定位的关键条件）
    expect(new URL(calls[1]!.url, 'http://localhost').searchParams.get('resourceType')).toBe('room')
  })
})

// 分组：错误映射（后端错误与网络异常统一为 ApiError）
describe('错误映射', () => {
  // 用例：校验错误要保留字段级错误，供表单逐项高亮
  it('把校验错误映射为带 fieldErrors 的 ApiError', async () => {
    // 建立已登录会话
    await loginAs()
    // 模拟后端 400 校验失败
    stubFetch([
      // 响应工厂
      () =>
        // 构造错误体
        jsonResponse(
          // 错误码：校验失败
          {
            // 总体提示
            code: 'VALIDATION_ERROR',
            // 字段级错误：离店日必须晚于入住日
            message: '请检查填写内容',
            // 结束错误体
            fieldErrors: { checkoutDate: '离店日必须晚于入住日' },
            // 结束 jsonResponse 参数
          },
          // HTTP 400
          400,
          // 结束 jsonResponse 调用
        ),
      // 结束 handlers
    ])

    // 用 catch 把 rejection 转成值，便于逐条断言错误对象
    const error = await fetchRoomTypes().catch((caught: unknown) => caught)
    // 断言：抛出的是 ApiError 实例，页面可统一处理
    expect(error).toBeInstanceOf(ApiError)
    // 断言：错误码归一为 VALIDATION_ERROR
    expect((error as ApiError).code).toBe(ErrorCode.VALIDATION_ERROR)
    // 断言：fieldErrors 原样保留，表单可精确标注出错字段
    expect((error as ApiError).fieldErrors).toEqual({ checkoutDate: '离店日必须晚于入住日' })
  })

  // 用例：429 限流要映射为 RATE_LIMITED 并带可用的等待秒数
  it('把 429 映射为 RATE_LIMITED 并带等待秒数', async () => {
    // 建立已登录会话
    await loginAs()
    // 自定义 fetch 桩：直接返回 429 响应
    const fetchMock = vi.fn(async () => {
      // 直接返回对象字面量而非真实 Response
      return {
        // 失败响应
        ok: false,
        // 状态 429 表示限流
        status: 429,
        // Retry-After 头给出 30 秒等待窗口
        headers: new Headers({ 'Retry-After': '30' }),
        // 错误体带限流码与提示
        json: async () => ({ code: 'RATE_LIMITED', message: '请求过于频繁' }),
        // 类型断言为 Response
      } as unknown as Response
      // 结束桩函数
    })
    // 替换全局 fetch
    vi.stubGlobal('fetch', fetchMock)

    // 调用房态接口并捕获错误
    const error = (await fetchRoomStatus({ date: '2027-01-08' }).catch(
      // catch 把 rejection 转成值
      (caught: unknown) => caught,
      // 断言为 ApiError 类型
    )) as ApiError
    // 断言：错误码归一为 RATE_LIMITED
    expect(error.code).toBe(ErrorCode.RATE_LIMITED)
    // 断言：结构化等待秒数为 30，页面据此禁用按钮并倒计时
    expect(error.retryAfterSeconds).toBe(30)
    // 断言：提示文案包含 30，用户能直接看到还要等多久
    expect(error.message).toContain('30')
  })

  // 用例：网络层异常要映射为 NETWORK_ERROR，与业务错误区分
  it('网络失败映射为 NETWORK_ERROR', async () => {
    // 建立已登录会话
    await loginAs()
    // 替换全局 fetch
    vi.stubGlobal(
      // 指定替换的全局名
      'fetch',
      // 桩函数模拟浏览器网络失败
      vi.fn(async () => {
        // fetch 在断网 / DNS 失败时抛 TypeError
        throw new TypeError('Failed to fetch')
        // 结束桩函数
      }),
      // 结束 stubGlobal
    )

    // 调用房态接口并捕获错误
    const error = (await fetchRoomStatus({ date: '2027-01-08' }).catch(
      // catch 把 rejection 转成值
      (caught: unknown) => caught,
      // 断言为 ApiError
    )) as ApiError
    // 断言：错误码为 NETWORK_ERROR，页面可提示检查网络而不是「表单填写有误」
    expect(error.code).toBe(ErrorCode.NETWORK_ERROR)
  })
})
