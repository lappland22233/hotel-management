/*
 * 【测试目标详述】门店（hotel）上下文自动注入的契约：
 * 1) 已登录且已解析门店时，所有 admin-api 请求（GET 与写请求）都要带 hotelId 查询参数，
 *    且不能破坏业务自身的筛选参数与 CSRF 头；
 * 2) 切换门店后，后续请求立即使用新门店，避免数据串店（多门店 SaaS 的隔离底线）；
 * 3) 无请求体的写请求同样要带 hotelId；
 * 4) 门店未解析（未登录 / 未加载）时完全省略 hotelId，连问号都不拼，交由服务端按缺省规则处理。
 */
/**
 * `admin-api` 的门店参数注入测试。
 * 断言业务请求会自动带上 `hotelId`（GET 与写请求都放查询串），
 * 门店未解析时则省略该参数，交由服务端按本店处理。
 */
// 引入 vitest 原语与 vi（打桩 fetch）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 导入会话模块：登录以便拿到 CSRF 令牌
import { login, resetSession } from '@/features/auth/session'
// 导入门店状态的重置与切换工具，用于模拟多门店场景
import { resetHotelStore, setCurrentHotel } from '../hotel-store'
// 导入被测接口：房态查询、房型列表、新建房型、保洁完成
import { createRoomType, fetchRoomStatus, fetchRoomTypes, markRoomClean } from './admin-api'

// 请求记录类型：保存 URL 与 init
interface FetchCall {
  // 请求地址
  url: string
  // 请求初始化参数
  init: RequestInit | undefined
}

// 用例级请求记录
const calls: FetchCall[] = []

// 构造最小假 Response：只实现被测代码用到的字段
function jsonResponse(body: unknown, status = 200): Response {
  // 返回对象字面量
  return {
    // ok 由状态码推导
    ok: status >= 200 && status < 300,
    // 保留状态码
    status,
    // 空响应头
    headers: new Headers(),
    // json 返回预设 body
    json: async () => body,
    // 类型断言为 Response
  } as unknown as Response
}

// 安装统一的 fetch stub：记录每次调用并返回空分页
function stubFetch(): void {
  // 桩函数接收入参与 init
  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    // 记录本次请求的 URL（可能为 URL 对象，统一转字符串）与 init
    calls.push({ url: String(input), init })
    // 统一返回空分页结构，本文件不关心响应内容
    return jsonResponse({ items: [], total: 0, page: 1, pageSize: 20 })
    // 结束桩函数
  })
  // 替换全局 fetch
  vi.stubGlobal('fetch', fetchMock)
  // 结束 stubFetch
}

// 小工具：取出第 index 次请求并解析成 URL（base 仅用于解析相对路径）
function urlOf(index: number): URL {
  // 取出请求记录
  const call = calls[index]
  // 断言：该次请求存在，防止下标越界后拿到 undefined 造成误导性失败
  expect(call).toBeDefined()
  // 解析相对 URL 得到 pathname 与 searchParams
  return new URL(call!.url, 'http://localhost')
  // 结束 urlOf
}

// 建立已认证会话（含 CSRF 令牌与所属门店）
/** 建立已认证会话（含 CSRF 令牌与所属门店） */
// hotelId 由调用方指定，模拟运维账号属于某个门店
async function loginAs(hotelId: string): Promise<void> {
  // 替换全局 fetch 以返回登录响应
  vi.stubGlobal(
    // 指定替换的全局名
    'fetch',
    // 桩函数只处理这一次登录请求
    vi.fn(
      async () =>
        // 返回登录成功响应
        jsonResponse({
          // 用户信息带角色 ops_admin 与所属门店 hotelId
          user: { id: 's1', username: 'ops', displayName: '运维', role: 'ops_admin', hotelId },
          // CSRF 令牌用于后续写请求
          csrfToken: 'csrf-token-1',
          // 结束响应体
        }),
      // 结束桩函数
    ),
    // 结束 stubGlobal
  )
  // 调用真实 login，使会话进入已认证状态
  await login('ops', 'secret')
  // 清空调用记录，登录请求不参与后续断言
  calls.length = 0
  // 结束 loginAs
}

// 每个用例前重置会话与门店状态、清空请求记录，保证用例独立
beforeEach(() => {
  // 重置会话
  resetSession()
  // 重置门店上下文（清空当前门店）
  resetHotelStore()
  // 清空请求记录
  calls.length = 0
  // 结束 beforeEach
})

// 每个用例后清理打桩与状态，避免影响其他测试
afterEach(() => {
  // 还原所有 vi.stubGlobal 替换
  vi.unstubAllGlobals()
  // 重置会话
  resetSession()
  // 重置门店上下文
  resetHotelStore()
  // 结束 afterEach
})

// 分组：hotelId 自动注入
describe('hotelId 自动注入', () => {
  // 用例：GET 请求带当前门店，且不影响原有的业务筛选参数
  it('GET 请求带上当前门店，且不影响原有筛选参数', async () => {
    // 以运维账号登录，所属门店为 hotel-a
    await loginAs('hotel-a')
    // 安装业务请求 stub
    stubFetch()

    // 查询房态，带业务筛选参数（日期与房态）
    await fetchRoomStatus({ date: '2027-01-08', status: 'available' })

    // 解析第 0 次请求的 URL
    const url = urlOf(0)
    // 断言：路径仍为原房态接口，注入 hotelId 未改变路径
    expect(url.pathname).toBe('/api/v1/admin/room-status')
    // 断言：hotelId=hotel-a 自动注入，服务端据此限定数据范围
    expect(url.searchParams.get('hotelId')).toBe('hotel-a')
    // 断言：原有 date 参数保留，说明注入是追加而非覆盖
    expect(url.searchParams.get('date')).toBe('2027-01-08')
    // 断言：原有 status 参数保留，两者互不干扰
    expect(url.searchParams.get('status')).toBe('available')
  })

  // 用例：切换门店后，写请求也把 hotelId 放查询串，并保留 CSRF 头
  it('切换门店后，写请求也把 hotelId 放查询串并保留 CSRF 头', async () => {
    // 先以 hotel-a 登录，得到一个已认证会话
    await loginAs('hotel-a')
    // 把当前门店切到 hotel-b，模拟顶栏切换门店
    setCurrentHotel('hotel-b')
    // 安装业务请求 stub
    stubFetch()

    // 在 hotel-b 下新建房型
    await createRoomType({
      // 房型名称
      name: '高级大床房',
      // 床型描述
      bedType: '1 张大床',
      // 可住人数
      capacity: 2,
      // 每晚价格（分）
      nightlyRateCents: 68000,
      // 币种
      currency: 'CNY',
      // 上架状态
      enabled: true,
      // 结束入参
    })

    // 解析第 0 次请求的 URL
    const url = urlOf(0)
    // 断言：依然是 POST 写请求
    expect(calls[0]!.init?.method).toBe('POST')
    // 断言：注入的是切换后的 hotel-b，而不是登录时的 hotel-a，保证不串店
    expect(url.searchParams.get('hotelId')).toBe('hotel-b')
    // 断言：写请求同时保留 CSRF 头，说明两类头注入互不覆盖
    expect(new Headers(calls[0]!.init?.headers).get('X-CSRF-Token')).toBe('csrf-token-1')
  })

  // 用例：没有请求体的写请求也要带 hotelId
  it('无请求体的写请求同样带 hotelId', async () => {
    // 以 hotel-a 登录
    await loginAs('hotel-a')
    // 安装业务请求 stub
    stubFetch()

    // 保洁完成接口没有 body，只有路径参数
    await markRoomClean('room-1')

    // 断言：hotelId=hotel-a 被注入，说明注入逻辑不依赖请求体
    expect(urlOf(0).searchParams.get('hotelId')).toBe('hotel-a')
  })

  // 用例：门店未解析时要彻底省略 hotelId，不拼接查询串
  it('门店未解析时省略 hotelId，不拼接查询串', async () => {
    // 未登录、未加载门店：门店上下文为空
    // 未登录、未加载门店：门店上下文为空
    // 只安装业务 stub，不登录，门店上下文保持为空
    stubFetch()

    // 调用房型列表（无任何筛选参数）
    await fetchRoomTypes()

    // 断言：URL 精确等于路径本身，没有多余查询串
    expect(calls[0]!.url).toBe('/api/v1/admin/room-types')
    // 断言：连问号都不出现，避免出现 ?hotelId=undefined 之类的脏参数
    expect(calls[0]!.url).not.toContain('?')
  })
})
