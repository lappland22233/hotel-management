/*
 * 【测试目标详述】门店上下文 store（hotel-store.ts）在多门店系统中的行为：
 * 1) 可见范围：普通员工只能拿到所属门店；运维管理员可拿到多家门店；
 * 2) 默认门店：始终默认回落到会话中的 hotelId，避免进入后台就串店；
 * 3) 数据兼容：既接受分页包装 { items }，也接受裸数组，并跳过缺少 id 的脏数据；
 * 4) 缓存与刷新：已加载且未传 force 时复用同一份数据，不重复请求；
 * 5) 失败降级：加载失败只记录可展示的错误，当前门店仍能按会话兜底，重试可恢复；
 * 6) 切换门店：只允许切到可选列表内的门店，切换后触发刷新回调，重复选择不重复刷新。
 */
/**
 * 门店上下文测试。
 * 覆盖：普通员工只拿到本店、运维多店并按会话门店默认、切换生效与越权拒绝、
 * 加载失败保留可重试、切换后触发页面刷新回调。
 */
// 引入 vitest 原语与 vi（打桩 fetch、监听回调）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// 引入 nextTick：门店 ID 是响应式的，watch 回调需要跨过一个 tick 才触发
import { nextTick } from 'vue'

// 导入员工角色类型，保证登录夹具与业务类型一致
import type { StaffRole } from '@/features/auth/api/types'
// 导入会话模块的登录与重置（门店范围依赖会话里的 hotelId 与 role）
import { login, resetSession } from '@/features/auth/session'
// 导入被测门店 store 的全部对外接口
import {
  // currentHotel：取当前门店对象
  currentHotel,
  // currentHotelId：取当前门店 ID
  currentHotelId,
  // loadHotels：加载可见门店列表
  loadHotels,
  // resetHotelStore：重置为初始状态（用例隔离）
  resetHotelStore,
  // setCurrentHotel：切换当前门店
  setCurrentHotel,
  // useHotelStore：读响应式 store
  useHotelStore,
  // watchCurrentHotel：订阅门店切换回调
  watchCurrentHotel,
} from './hotel-store'

// 门店夹具 A：静安店
const hotelA = {
  // 门店 ID
  id: 'hotel-a',
  // 门店名称
  name: '静安店',
  // 门店地址（仅展示，不参与逻辑）
  address: '上海市静安区南京西路 1 号',
  // 酒店所在时区，决定 hotelToday 的口径
  timeZone: 'Asia/Shanghai',
  // 结算币种
  currency: 'CNY',
  // 启用状态
  enabled: true,
}

// 门店夹具 B：西湖店，用于验证多店切换
const hotelB = {
  // 门店 ID
  id: 'hotel-b',
  // 门店名称
  name: '西湖店',
  // 门店地址
  address: '杭州市西湖区北山街 2 号',
  // 时区
  timeZone: 'Asia/Shanghai',
  // 币种
  currency: 'CNY',
  // 启用状态
  enabled: true,
}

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

// 用一个 fetch stub 同时服务登录与门店列表，返回调用计数
/** 用一个 fetch stub 同时服务登录与门店列表，返回调用计数 */
// options 可控制门店列表内容或模拟失败
function stubFetch(options: { hotels?: unknown; failHotels?: boolean } = {}) {
  // 桩函数只识别门店列表接口，其余 URL 直接报错以暴露意外请求
  return vi.fn(async (input: string | URL) => {
    // 把入参统一转成字符串便于判断
    const url = String(input)
    // 命中门店列表接口
    if (url.includes('/admin/hotels')) {
      // 需要模拟网络失败
      if (options.failHotels) {
        // 抛 TypeError 模拟浏览器断网 / DNS 失败
        throw new TypeError('Failed to fetch')
        // 结束失败分支
      }
      // 返回给定门店数据，缺省为空列表
      return jsonResponse(options.hotels ?? { items: [] })
      // 结束门店接口分支
    }
    // 其他请求一律视为意外，抛出可读错误
    throw new Error(`未预期的请求：${url}`)
    // 结束桩函数
  })
  // 结束 stubFetch
}

// 建立会话；hotelId 即会话所属门店
/** 建立会话；`hotelId` 即会话所属门店 */
// role 决定可见门店范围，hotelId 决定默认门店
async function loginAs(role: StaffRole, hotelId: string): Promise<void> {
  // 替换全局 fetch 以返回登录响应
  vi.stubGlobal(
    // 指定替换的全局名
    'fetch',
    // 桩函数只处理这一次登录请求
    vi.fn(
      async () =>
        // 返回登录成功响应
        jsonResponse({
          // 用户信息带角色与所属门店（这是门店默认值的来源）
          user: { id: 's1', username: 'staff', displayName: '员工', role, hotelId },
          // CSRF 令牌，本文件不直接断言
          csrfToken: 'csrf-1',
          // 结束响应体
        }),
      // 结束桩函数
    ),
    // 结束 stubGlobal
  )
  // 调用真实 login，让会话进入已认证状态
  await login('staff', 'secret')
  // 结束 loginAs
}

// 每个用例前重置会话与门店 store，保证用例互不干扰
beforeEach(() => {
  // 重置会话状态
  resetSession()
  // 重置门店上下文（清空列表、当前门店、loaded 与 error）
  resetHotelStore()
  // 结束 beforeEach
})

// 每个用例后清理全局替换与状态
afterEach(() => {
  // 还原 fetch 等全局替换
  vi.unstubAllGlobals()
  // 重置会话
  resetSession()
  // 重置门店上下文
  resetHotelStore()
  // 结束 afterEach
})

// 分组：loadHotels 的可见范围、兼容性与失败降级
describe('loadHotels', () => {
  // 用例：普通员工只看到所属门店，当前门店即本店
  it('普通员工只有所属门店，当前门店即本店', async () => {
    // 以前台角色登录，所属门店为 hotel-a
    await loginAs('front_desk', hotelA.id)
    // 门店列表接口只返回 hotel-a，模拟服务端已按权限过滤
    vi.stubGlobal('fetch', stubFetch({ hotels: { items: [hotelA] } }))

    // 触发门店加载
    await loadHotels()

    // 读取 store
    const store = useHotelStore()
    // 断言：只有 1 家门店，说明普通员工不会看到其他门店
    expect(store.hotels).toHaveLength(1)
    // 断言：门店 ID 与所属门店一致
    expect(store.hotels[0]?.id).toBe(hotelA.id)
    // 断言：当前门店 ID 为 hotel-a，进入后台即定位到本店
    expect(currentHotelId()).toBe(hotelA.id)
    // 断言：loaded=true，表示已成功加载过（后续可直接复用）
    expect(store.loaded).toBe(true)
    // 断言：error 为 null，加载成功不应残留错误
    expect(store.error).toBeNull()
  })

  // 用例：运维管理员能看到多家门店，默认门店取会话所属门店
  it('运维管理员拿到多家门店，默认取会话所属门店', async () => {
    // 以运维角色登录，会话所属门店为 hotel-b
    await loginAs('ops_admin', hotelB.id)
    // 门店列表返回两家门店
    vi.stubGlobal('fetch', stubFetch({ hotels: { items: [hotelA, hotelB] } }))

    // 触发门店加载
    await loadHotels()

    // 断言：门店列表为 2 家，运维拥有跨店权限
    expect(useHotelStore().hotels).toHaveLength(2)
    // 断言：默认门店为会话所属的 hotel-b，而不是列表第一项
    expect(currentHotelId()).toBe(hotelB.id)
    // 断言：currentHotel 的名称同步为西湖店，保证 UI 顶栏显示正确
    expect(currentHotel()?.name).toBe(hotelB.name)
  })

  // 用例：也接受不带分页包装的门店数组，并跳过脏数据
  it('也接受不带分页包装的门店数组，并跳过脏数据', async () => {
    // 以运维角色登录
    await loginAs('ops_admin', hotelA.id)
    // 返回裸数组，其中夹带一条缺少 id 的脏数据
    vi.stubGlobal('fetch', stubFetch({ hotels: [hotelA, { name: '缺少 ID' }, hotelB] }))

    // 触发门店加载
    await loadHotels()

    // 断言：只保留两个合法门店且顺序不变，脏数据被静默过滤而非导致整页崩溃
    expect(useHotelStore().hotels.map((hotel) => hotel.id)).toEqual([hotelA.id, hotelB.id])
  })

  // 用例：已加载且未强制刷新时复用同一份数据，不重复请求
  it('已加载且未强制刷新时复用同一份数据，不重复请求', async () => {
    // 以运维角色登录
    await loginAs('ops_admin', hotelA.id)
    // 保留 fetch mock 的引用，便于断言调用次数
    const fetchMock = stubFetch({ hotels: { items: [hotelA, hotelB] } })
    // 安装桩函数
    vi.stubGlobal('fetch', fetchMock)

    // 第一次加载：真正请求服务端
    await loadHotels()
    // 第二次加载：命中缓存，直接返回
    await loadHotels()
    // 断言：只请求了 1 次，避免每次进入页面都重复拉取
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // 显式传 force=true 强制刷新
    await loadHotels(true)
    // 断言：请求次数变为 2，说明刷新入口可用
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  // 用例：加载失败只记录可展示的错误，重试可恢复
  it('加载失败只记录可展示的错误，重试可恢复', async () => {
    // 以经理角色登录
    await loginAs('manager', hotelA.id)
    // 门店接口抛网络错误
    vi.stubGlobal('fetch', stubFetch({ failHotels: true }))

    // 触发门店加载（预期失败）
    await loadHotels()

    // 读取 store
    const store = useHotelStore()
    // 断言：error 有值，页面可展示「门店加载失败，请重试」
    expect(store.error).toBeTruthy()
    // 断言：loaded=false，表示从未成功加载，下次仍会重新请求
    expect(store.loaded).toBe(false)
    // 失败时仍能按会话兜底定位本店，业务请求不会因此不带 hotelId
    // 失败时仍能按会话兜底定位本店，业务请求不会因此不带 hotelId
    // 断言：当前门店仍为 hotel-a，保证后续业务请求不会丢失 hotelId
    expect(currentHotelId()).toBe(hotelA.id)

    // 换成正常返回的门店接口，模拟用户点击重试
    vi.stubGlobal('fetch', stubFetch({ hotels: { items: [hotelA] } }))
    // 强制重新加载
    await loadHotels(true)
    // 断言：error 被清空，重试成功
    expect(useHotelStore().error).toBeNull()
    // 断言：门店列表已就绪
    expect(useHotelStore().hotels).toHaveLength(1)
  })
})

// 分组：setCurrentHotel 的切换与回调节奏
describe('setCurrentHotel', () => {
  // 用例：切换到列表内的门店后 currentHotelId 立即变化
  it('切换到列表内的门店后 currentHotelId 变化', async () => {
    // 以运维角色登录（会话门店为 hotel-a）
    await loginAs('ops_admin', hotelA.id)
    // 返回两家门店
    vi.stubGlobal('fetch', stubFetch({ hotels: { items: [hotelA, hotelB] } }))
    // 先加载门店列表，否则列表为空无法切换
    await loadHotels()
    // 断言：切换前当前门店为 hotel-a
    expect(currentHotelId()).toBe(hotelA.id)

    // 断言：切换成功返回 true
    expect(setCurrentHotel(hotelB.id)).toBe(true)
    // 断言：当前门店 ID 变为 hotel-b
    expect(currentHotelId()).toBe(hotelB.id)
    // 断言：当前门店对象同步更新，顶栏展示的名称随之一致
    expect(currentHotel()?.name).toBe(hotelB.name)
  })

  // 用例：拒绝切换到不在可选列表内的门店（越权与非法输入）
  it('拒绝切换到不在可选列表内的门店', async () => {
    // 以运维角色登录
    await loginAs('ops_admin', hotelA.id)
    // 只返回 hotel-a，列表中没有 hotel-b 及其他门店
    vi.stubGlobal('fetch', stubFetch({ hotels: { items: [hotelA] } }))
    // 加载门店列表
    await loadHotels()

    // 断言：未知门店 ID 返回 false，说明 store 自身做白名单校验
    expect(setCurrentHotel('hotel-unknown')).toBe(false)
    // 断言：当前门店保持不变，杜绝通过伪造 ID 越权访问他人门店
    expect(currentHotelId()).toBe(hotelA.id)
    // 断言：纯空白 ID 同样被拒绝，防止脏输入污染当前门店
    expect(setCurrentHotel('  ')).toBe(false)
  })

  // 用例：切换门店触发刷新回调；重复选择同一门店不重复刷新
  it('切换门店会触发页面刷新回调，切换前的实时值不变则不触发', async () => {
    // 以运维角色登录
    await loginAs('ops_admin', hotelA.id)
    // 返回两家门店
    vi.stubGlobal('fetch', stubFetch({ hotels: { items: [hotelA, hotelB] } }))
    // 加载门店列表
    await loadHotels()

    // 创建回调 spy，模拟页面注册的「切换门店后刷新数据」逻辑
    const onHotelChange = vi.fn()
    // 订阅门店切换
    watchCurrentHotel(onHotelChange)

    // 切到 hotel-b
    setCurrentHotel(hotelB.id)
    // 等待响应式更新与 watch 回调执行
    await nextTick()
    // 断言：回调恰好被调用 1 次
    expect(onHotelChange).toHaveBeenCalledTimes(1)
    // 断言：回调收到新门店 ID，页面据此重新查询该门店的数据
    expect(onHotelChange).toHaveBeenCalledWith(hotelB.id)

    // 再次选择同一门店不应重复刷新
    // 再次选择同一门店不应重复刷新
    // 再次设置同一门店
    setCurrentHotel(hotelB.id)
    // 等待一个 tick
    await nextTick()
    // 断言：回调次数仍为 1，避免用户重复点击导致重复请求
    expect(onHotelChange).toHaveBeenCalledTimes(1)
  })
})
