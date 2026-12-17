/*
 * 【测试目标详述】路由守卫纯函数（router/guard.ts）的单元测试，不挂载组件、不发真实请求。
 * 1) isSafeRedirectPath / safeRedirectPath：登录回跳地址只允许站内 `/admin` 前缀，
 *    防范开放重定向（外部域名、协议相对地址 //host、路径穿越、前缀伪装 /administer）。
 * 2) loginLocation：把安全的 next 与失败原因 reason 组装进 /login 的 query。
 * 3) resolveAccess：把「路由 meta 要求」与「会话状态」两路输入归一为放行 / 去登录 / 403，
 *    覆盖匿名、会话恢复失败（网络不可用 vs 服务端 5xx）、角色不足、权限码缺失等分支。
 */
/**
 * 路由守卫逻辑测试。
 * 覆盖未登录跳转 `/login`、非 `/admin` 的 next 被丢弃、
 * 以及会话恢复失败时按原因（网络不可用 / 服务端故障）带上不同的 reason。
 */
// 引入 vitest 的测试原语：describe 组织用例、it 声明单条用例、expect 做断言
import { describe, expect, it } from 'vitest'

// 从被测模块导入四个纯函数：地址安全校验、安全回退、登录地址拼装、访问决策
import { isSafeRedirectPath, loginLocation, resolveAccess, safeRedirectPath } from './guard'

// 通用夹具：模拟一条「需要登录」的路由 meta 记录，供 resolveAccess 用例复用
const required = { requiresAuth: true }

// 分组一：回跳地址白名单校验，核心是防开放重定向
describe('isSafeRedirectPath', () => {
  // 用例：只放行以 /admin 开头且确属后台内部的路径
  it('只接受站内 /admin 开头的路径', () => {
    // 后台根路径属于站内，应放行
    expect(isSafeRedirectPath('/admin')).toBe(true)
    // 携带查询串的后台子路径同样放行（这些正是登录后要回跳的真实地址）
    expect(isSafeRedirectPath('/admin/reservations?status=reserved')).toBe(true)
    // 登录页本身不是回跳目标，返回 false 以免登录后死循环跳回登录页
    expect(isSafeRedirectPath('/login')).toBe(false)
    // 首页不在后台范围内，不作为回跳目标
    expect(isSafeRedirectPath('/')).toBe(false)
    // 绝对地址会跳到外部站点，属于开放重定向漏洞，必须拒绝
    expect(isSafeRedirectPath('https://evil.example.com/admin')).toBe(false)
    // 协议相对地址（//host）会被浏览器当成外部域名，同样必须拒绝
    expect(isSafeRedirectPath('//evil.example.com/admin')).toBe(false)
    // 前缀伪装：/administer 并不在 /admin 路径段下，不能因字符串前缀相似就放行
    expect(isSafeRedirectPath('/administer')).toBe(false)
  })

  // 用例：拒绝路径穿越与空值，避免用 ../ 逃逸出 /admin 目录
  it('拒绝路径穿越与空值', () => {
    // .. 可把路径解析回 /login，属于穿越攻击，拒绝
    expect(isSafeRedirectPath('/admin/../login')).toBe(false)
    // 反斜杠在部分环境会被当作分隔符，同样按穿越处理
    expect(isSafeRedirectPath('/admin\\..\\login')).toBe(false)
    // 空字符串不是有效目标，拒绝
    expect(isSafeRedirectPath('')).toBe(false)
    // null 表示调用方没有拿到 next 参数，回退为不安全
    expect(isSafeRedirectPath(null)).toBe(false)
    // undefined 与 null 同义，同样视为不安全
    expect(isSafeRedirectPath(undefined)).toBe(false)
  })
})

// 分组二：safeRedirectPath 的安全回退外壳
describe('safeRedirectPath', () => {
  // 用例：非法或缺失地址统一回退到后台首页，避免登录后无处可去
  it('非法地址回退到后台首页', () => {
    // 合法后台路径原样返回，保证用户回到原本想去的页面
    expect(safeRedirectPath('/admin/staff')).toBe('/admin/staff')
    // 外部绝对地址被替换成后台首页
    expect(safeRedirectPath('https://evil.example.com')).toBe('/admin')
    // undefined 视为未提供，回退后台首页
    expect(safeRedirectPath(undefined)).toBe('/admin')
  })
})

// 分组三：loginLocation 组装 /login 跳转目标（path + query）
describe('loginLocation', () => {
  // 用例：安全的 next 会被保留，登录成功后可按此回跳
  it('保留安全的 next 作为回跳目标', () => {
    // 断言：路径是 /login，且 query 里带上 next，供登录页读取并回跳
    expect(loginLocation('/admin/rooms')).toEqual({
      path: '/login',
      query: { next: '/admin/rooms' },
    })
  })

  // 用例：非 /admin 的 next 必须丢弃，只留下空的 query
  it('丢弃非 /admin 的 next', () => {
    // 门户路径不属于后台，丢弃后 query 为空对象（登录后走默认首页）
    expect(loginLocation('/portal/rooms')).toEqual({ path: '/login', query: {} })
    // 外部地址同样丢弃，避免被用作钓鱼跳转
    expect(loginLocation('https://evil.example.com')).toEqual({ path: '/login', query: {} })
  })

  // 用例：会话恢复时网络不可用，登录页需要展示对应提示
  it('会话恢复网络失败时附带 reason=unavailable', () => {
    // 断言：next 保留以便恢复后回跳，同时附带 reason=unavailable 让 UI 提示「无法连接服务」
    expect(loginLocation('/admin', 'unavailable')).toEqual({
      path: '/login',
      query: { next: '/admin', reason: 'unavailable' },
    })
  })

  // 用例：会话恢复时服务端故障也要保留原因，但语义与网络失败区分
  it('服务端故障时附带 reason=server', () => {
    // 断言：reason=server 让登录页提示「服务暂时不可用」，而不是让用户去排查本地网络
    expect(loginLocation('/admin/reservations', 'server')).toEqual({
      path: '/login',
      query: { next: '/admin/reservations', reason: 'server' },
    })
  })
})

// 分组四：resolveAccess 访问决策（路由守卫的核心分支表）
describe('resolveAccess', () => {
  // 用例：公开页面的 meta 没有 requiresAuth，任何人都可以进入
  it('公开页面无需登录', () => {
    // 断言：匿名会话下直接放行，不触发登录跳转（例如门户首页、登录页）
    expect(resolveAccess({ meta: {} }, { status: 'anonymous' })).toEqual({ allow: true })
  })

  // 用例：受保护页面在未登录或会话状态未知时引导去登录
  it('未登录访问受保护页面时引导登录', () => {
    // 断言：匿名访问受保护页面 -> 不放行且要求登录
    expect(resolveAccess({ meta: required }, { status: 'anonymous' })).toEqual({
      allow: false,
      kind: 'login',
    })
    // 断言：会话状态仍为 unknown（尚未完成恢复）也按未登录处理，避免闪现受保护内容
    expect(resolveAccess({ meta: required }, { status: 'unknown' })).toEqual({
      allow: false,
      kind: 'login',
    })
  })

  // 用例：会话恢复时网络不可用，按未登录处理并标记原因
  it('会话恢复网络失败时要求重新登录并标记原因 unavailable', () => {
    // 断言：不放行、去登录、reason=unavailable，供登录页提示「网络不可用」
    expect(resolveAccess({ meta: required }, { status: 'error', errorKind: 'network' })).toEqual({
      allow: false,
      kind: 'login',
      reason: 'unavailable',
    })
  })

  // 用例：会话恢复遇到服务端 5xx，同样不放行但原因不同
  it('会话恢复遇到服务端 5xx 时标记 reason=server', () => {
    // 拿到响应但服务端失败：不能提示「无法连接服务」，否则用户会去排查网络
    // 拿到响应但服务端失败：不能提示「无法连接服务」，否则用户会去排查网络
    // 断言：reason=server，与网络失败区分开，便于给出正确的排障指引
    expect(resolveAccess({ meta: required }, { status: 'error', errorKind: 'server' })).toEqual({
      allow: false,
      kind: 'login',
      reason: 'server',
    })
  })

  // 用例：已登录但角色不在允许列表内，应进入 403 而不是登录页
  it('已登录但角色不足时进入 403', () => {
    // 断言：meta 要求 manager/ops_admin，前台角色 front_desk 被判定为 forbidden
    expect(
      resolveAccess(
        { meta: { ...required, roles: ['manager', 'ops_admin'] } },
        { status: 'authenticated', role: 'front_desk' },
      ),
    ).toEqual({ allow: false, kind: 'forbidden' })
  })

  // 用例：已登录且角色命中允许列表，应放行
  it('已登录且角色满足时放行', () => {
    // 断言：manager 在允许角色内，返回 allow=true
    expect(
      resolveAccess(
        { meta: { ...required, roles: ['manager', 'ops_admin'] } },
        { status: 'authenticated', role: 'manager' },
      ),
    ).toEqual({ allow: true })
  })

  // 用例：角色够但缺少细粒度权限码时仍需拦截（权限码是更细的授权维度）
  it('缺少所需权限码时进入 403', () => {
    // 断言：前台缺少 audit:view 权限码，进入 403
    expect(
      resolveAccess(
        { meta: { ...required, permissions: ['audit:view'] } },
        { status: 'authenticated', role: 'front_desk' },
      ),
    ).toEqual({ allow: false, kind: 'forbidden' })

    // 断言：经理默认拥有 audit:view，放行；说明权限校验与角色校验是叠加关系
    expect(
      resolveAccess(
        { meta: { ...required, permissions: ['audit:view'] } },
        { status: 'authenticated', role: 'manager' },
      ),
    ).toEqual({ allow: true })
  })

  // 用例：保洁角色没有 reservation:view，无法进入预订页
  it('保洁没有预订权限，无法访问预订页', () => {
    // 断言：即使是已登录用户，缺权限码也一律 forbidden，体现最小权限原则
    expect(
      resolveAccess(
        { meta: { ...required, permissions: ['reservation:view'] } },
        { status: 'authenticated', role: 'housekeeping' },
      ),
    ).toEqual({ allow: false, kind: 'forbidden' })
  })
})
