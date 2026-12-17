/**
 * 模块职责（http/auth.ts）：HTTP 鉴权 / 授权中间件与会话管理。
 *
 * 一、会话模型
 *   登录成功后服务端在 sessions 表插入一行（主键即 Cookie 值），客户端只持有 httpOnly Cookie。
 *   服务端凭 Cookie 反查会话 + 员工，属于「服务端状态化会话」：退出登录、改密、停用员工时
 *   直接 DELETE 对应行即可立即失效，不必等待令牌自然过期（这点优于无状态 JWT）。
 *
 * 二、身份对象
 *   sessions JOIN staff 的结果被映射成 StaffIdentity，其中两项是全局约束的来源：
 *   - role：RBAC 角色，决定可见菜单与可调用接口；
 *   - hotelId：酒店作用域（hotel_id），非 ops_admin 的所有数据访问都被限定在本店。
 *
 * 三、CSRF 防护（双保险）
 *   - assertSameOrigin：写请求若带 Origin，必须与 Host 严格同源或命中 trustedOrigins；
 *   - requireCsrf：请求头 X-CSRF-Token 必须与会话中的 csrf_token 恒定时间相等。
 *   两者互补：前者挡跨站表单，后者挡「无 Origin 但带 Cookie」的场景。
 *
 * 四、授权层级
 *   requireStaff（是否登录）→ requireCsrf（写请求令牌）→ requireRole / requirePermission（权限点）。
 *   所有失败统一抛 ApiError，由 http/errors.ts 的 errorHandler 输出稳定错误码（code 而非文案）。
 *
 * 约束：本模块只「读会话 + 判权限」，不写业务数据；中间件注册顺序见 app.ts，
 * 任何调用 getAuth 的处理器必须排在 requireStaff 之后。
 */
// node:crypto 的 timingSafeEqual：用于 CSRF 令牌的恒定时间比较，避免通过响应时间侧信道逐字节猜测令牌。
import { timingSafeEqual } from 'node:crypto'
// 仅引入类型：Request（读 Cookie / Header）、Response（写 Cookie、读写 res.locals）、RequestHandler（中间件签名）。
import type { Request, RequestHandler, Response } from 'express'

import { config } from '../config.ts'
// 运行配置：sessionCookieName（Cookie 名，多环境隔离）、cookieSecure（HTTPS 下下发 Secure）、trustedOrigins（CSRF 同源白名单）。
import { getDb } from '../db/index.ts'
// SQLite 连接的惰性单例访问器；会话状态存在库里，所以每次鉴权都要实时查询，不能缓存在内存中。
import { nowIso } from '../lib/date.ts'
// 统一时间来源（ISO 8601 / UTC）。过期判断是字符串比较，写库与比较必须同一格式才等价于时间比较。
import { hasPermission } from '../modules/shared/roles.ts'
// RBAC 判定表：角色 → 权限点集合，供 requirePermission 使用，避免把权限硬编码进各个路由。
import type { Permission, StaffRole } from '../modules/shared/roles.ts'
// 统一的业务错误工厂；鉴权失败抛 401/403 而不是直接 res.status()，保证响应体错误码与 API.md 契约一致。
import { errors } from './errors.ts'

// StaffIdentity：请求上下文里的员工快照，由 toStaffIdentity() 从 SQL 行映射而来。
// 三个用途：① 前端展示当前登录人；② 中间件据此做 RBAC 判定；③ 提供数据作用域 hotel_id。
// 刻意不包含 password_hash：从类型层面杜绝密码哈希被任何序列化路径带到响应体。
/** 对客户端展示的员工身份，不含密码与哈希。 */
// 对外暴露的员工身份对象（无敏感字段），登录后挂在 res.locals.auth.staff 上。
export interface StaffIdentity {
  // 员工主键（staff.id）：用于会话归属、created_by 审计、幂等键作用域。
  id: string
  // 登录名：仅用于展示与日志定位，鉴权依据始终是 id + role，不是用户名。
  username: string
  // 展示名：后台右上角与操作记录里的「操作人」列。
  displayName: string
  // RBAC 角色：ops_admin 可跨店；其余角色（如 front_desk / housekeeping）一律锁本店。
  role: StaffRole
  // 是否启用：停用后 readAuth 会清会话，等效于强制下线（详见 readAuth）。
  enabled: boolean
  /** 员工所属门店；非 ops_admin 的全部数据访问都限定为该门店。 */
  // 酒店作用域（hotel_id）：scope.ts 的 resolveHotelId 以它作为默认门店，所有 SQL 必须带上它做租户隔离。
  hotelId: string
}

// AuthContext：一次请求的完整认证结果，即 requireStaff 写入 res.locals.auth 的对象。
// 三个字段覆盖后续所有需要：身份（授权）、会话（踢人）、CSRF 令牌（写请求校验）。
export interface AuthContext {
  // 当前登录员工的身份快照（见 StaffIdentity）。
  staff: StaffIdentity
  // 服务端会话主键，与 Cookie 值相同；退出登录 / 改密踢人按它删行。
  sessionId: string
  // 该会话专属的 CSRF 令牌，requireCsrf 用它做恒定时间比对。
  csrfToken: string
}

// SessionJoinRow：sessions JOIN staff 的原始 SQL 行（snake_case），只在文件内部流转，不对外暴露。
interface SessionJoinRow {
  // sessions.id，会话主键，同时也是写进 Cookie 的值。
  session_id: string
  // 会话级 CSRF 令牌（登录时随机生成，随会话生命周期存在）。
  csrf_token: string
  // 过期时刻（ISO 字符串）；与 nowIso() 直接做字符串比较即可判定是否过期。
  expires_at: string
  // 会话归属员工 id。
  staff_id: string
  // 员工登录名。
  username: string
  // 员工展示名。
  display_name: string
  // 员工角色（随会话一起取回，省一次查询）。
  role: StaffRole
  // 启用标记：SQLite 没有布尔类型，用 0/1 表示，映射成 boolean 时必须显式 === 1。
  enabled: number
  // 员工所属门店，作为数据作用域的默认值。
  hotel_id: string
}

// 参数 sessionId：Cookie 里带的会话主键。
// 返回：命中的「会话 + 员工」联合行；未命中返回 undefined（调用方据此判定未登录）。
// 副作用：只读。刻意不在这里判断过期，交由 readAuth 统一处理，便于启动清理复用同一套语义。
// 为什么一次 JOIN 取完：避免「先查会话再查员工」两次往返，也避免员工被删后出现悬空会话（内连接天然过滤）。
/** 按会话 ID 读取会话与员工，不含过期判断。 */
function findSessionRow(sessionId: string): SessionJoinRow | undefined {
  // 取数据库连接后开始构造预处理语句。
  return getDb()
    // SQL 要点（模板字符串内不能写注释，故在此说明）：
    // - 一次 JOIN 取完「会话 + 员工」：省一次往返，也用内连接天然过滤掉「员工已删」的悬空会话；
    // - s.id 起别名 session_id，避免与 st.id 同名互相覆盖；
    // - 取 csrf_token 供 requireCsrf 比对，取 expires_at 供过期判断；
    // - 取员工身份字段（含 role 与 hotel_id）用于组装 StaffIdentity；
    // - 只有 ? 占位符，由后面的 .get(sessionId) 绑定参数，杜绝 SQL 注入。
    .prepare(
      `SELECT s.id AS session_id, s.csrf_token, s.expires_at,
              st.id AS staff_id, st.username, st.display_name, st.role, st.enabled, st.hotel_id
         FROM sessions s
         JOIN staff st ON st.id = s.staff_id
        WHERE s.id = ?`,
    )
    // 执行查询并做类型收窄：better-sqlite3 返回 unknown，这里断言成 SessionJoinRow | undefined。
    .get(sessionId) as SessionJoinRow | undefined
}

// 删除单个会话（退出登录、或 readAuth 发现会话失效时的惰性清理）。
// 参数 sessionId：要删除的会话主键。
// 副作用：DELETE 写库；删除不存在的行是幂等的（影响 0 行），因此调用方无需先查存在性。
export function deleteSession(sessionId: string): void {
  // 按主键删除，返回 void：调用方不关心是否真的删到了行。
  getDb().prepare('DELETE FROM sessions WHERE id = ?').run(sessionId)
}

/** 删除员工的会话；可保留当前会话，用于改密后不影响本次操作。 */
// 参数 staffId：目标员工；exceptSessionId：需要保留的会话（通常是当前请求自己那个）。
// 用途：改密 / 停用 / 删除员工后，踢掉该员工在其他设备上的登录态，避免旧会话继续可用。
export function deleteStaffSessions(staffId: string, exceptSessionId?: string): void {
  // 传了「要保留的会话」时，走带排除条件的分支。
  if (exceptSessionId) {
    // 取数据库连接。
    getDb()
      // 删除该员工除 exceptSessionId 之外的全部会话（<> 即「不等于」）。
      .prepare('DELETE FROM sessions WHERE staff_id = ? AND id <> ?')
      // 绑定顺序必须与 SQL 中 ? 出现的顺序一致：先 staff_id，再要排除的会话 id。
      .run(staffId, exceptSessionId)
    // 已处理完毕，提前返回，避免落到下面「全删」的分支。
    return
  }
  // 没有保留要求：直接删掉该员工的全部会话（强制全端下线，常用于员工被停用）。
  getDb().prepare('DELETE FROM sessions WHERE staff_id = ?').run(staffId)
}

/** 删除已过期的会话，由启动时和读取会话时调用。 */
export function purgeExpiredSessions(): void {
  // 删除 expires_at <= 当前时间 的会话行；由服务启动时与按需调用触发，防止 sessions 表无限增长。
  getDb().prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso())
}

// 把 SQL 行映射为对外暴露的 StaffIdentity。
// 参数 row：findSessionRow 返回的联合行；返回：纯展示 + 鉴权用途的对象。
// 注意：这里只挑白名单字段，password_hash 等敏感列不会进入内存对象，从源头避免泄露。
export function toStaffIdentity(row: SessionJoinRow): StaffIdentity {
  // 逐字段改名：DB 的 snake_case → 应用层的 camelCase。
  return {
    // 主键直接透传。
    id: row.staff_id,
    // 登录名直接透传（大小写保持原样，仅用于展示与日志）。
    username: row.username,
    // 展示名直接透传。
    displayName: row.display_name,
    // 角色直接透传：值域由 staff 表的 CHECK 约束保证。
    role: row.role,
    // 0/1 整数转 boolean：避免下游误用 0 的假值语义（如 if (enabled) 判错）。
    enabled: row.enabled === 1,
    // 门店 id 原样带出，作为后续所有查询的租户隔离条件。
    hotelId: row.hotel_id,
  }
}

/** 从 Cookie 读取并校验会话；过期或员工停用时清除会话并返回 null。 */
// 参数 req：当前请求（需已挂 cookie-parser，否则 req.cookies 为空）。
// 返回：认证成功的 AuthContext；未登录 / 会话不存在 / 已过期 / 员工停用 一律返回 null。
// 刻意不抛错：这是「探测型」函数，由 requireStaff 决定要不要转成 401，避免非认证路径被误伤。
export function readAuth(req: Request): AuthContext | null {
  // 从 cookie-parser 解析出的 cookies 里按配置的 Cookie 名取值；先判类型再用，防止伪造的数组 / 对象型 Cookie。
  const raw: unknown = (req.cookies as Record<string, unknown> | undefined)?.[config.sessionCookieName]
  // 缺失、非字符串或空串都视为未登录：直接返回，不查库（省一次 IO，也避免空串扫表）。
  if (typeof raw !== 'string' || raw.length === 0) {
    // 没有可用的会话 Cookie。
    return null
  }
  // 反查会话与员工；查不到（已退出、已被清理、Cookie 伪造）即视为未登录。
  const row = findSessionRow(raw)
  // 会话不存在。
  if (!row) {
    return null
  }
  // 过期判断用 ISO 字符串比较（格式统一，字典序即时间序）；同时要求员工仍处于启用状态。
  if (row.expires_at <= nowIso() || row.enabled !== 1) {
    // 顺手删掉这条过期会话（惰性清理），避免同一脏数据被反复命中。
    deleteSession(row.session_id)
    // 过期或员工被停用：返回 null，由 requireStaff 统一给出 401。
    return null
  }
  // 认证通过：组装上下文；csrfToken 随会话带出，供 requireCsrf 使用。
  return { staff: toStaffIdentity(row), sessionId: row.session_id, csrfToken: row.csrf_token }
}

// 登录成功时下发会话 Cookie。
// 参数 res：express 响应；sessionId：写入 sessions 表的会话主键；expiresAt：与库中 expires_at 一致的绝对过期时刻。
// 安全属性组合的意义：
// - httpOnly：JS 读不到 document.cookie，显著降低 XSS 窃取会话的风险；
// - sameSite=lax：跨站 POST 不携带 Cookie，是 CSRF 的第一道防线；
// - secure：仅 HTTPS 传输，本地 HTTP 开发无法使用，故由配置开关控制；
// - path=/：全站共享同一会话。
export function setSessionCookie(res: Response, sessionId: string, expiresAt: Date): void {
  // 通过 express 的 res.cookie 下发 Set-Cookie；Cookie 名来自配置，便于多环境并行时互不覆盖。
  res.cookie(config.sessionCookieName, sessionId, {
    // httpOnly：禁止脚本读取，前端只能通过接口探测登录态。
    httpOnly: true,
    // sameSite=lax：同站导航携带、跨站写请求不携带。
    sameSite: 'lax',
    // secure：是否仅限 HTTPS，由 config.cookieSecure 决定（见 config.ts）。
    secure: config.cookieSecure,
    // path=/：整个站点共享该 Cookie。
    path: '/',
    // expires：绝对过期时间，与库里 expires_at 保持一致，避免出现「Cookie 还在但会话已被清理」的错配。
    expires: expiresAt,
  })
}

// 退出登录时清除会话 Cookie；属性必须与 setSessionCookie 完全一致，否则浏览器不会覆盖同名 Cookie。
export function clearSessionCookie(res: Response): void {
  // clearCookie 会下发同名、已过期的 Set-Cookie，浏览器随即删除它。
  res.clearCookie(config.sessionCookieName, {
    // httpOnly 与写入时保持一致。
    httpOnly: true,
    // sameSite 与写入时保持一致。
    sameSite: 'lax',
    // secure 与写入时保持一致（HTTP 下为 false，HTTPS 下为 true）。
    secure: config.cookieSecure,
    // path 必须与写入时一致，浏览器按「名 + path + domain」匹配后才执行删除。
    path: '/',
  })
}

/**
 * 写请求来源校验：浏览器带上 Origin 时必须与当前 Host 严格同源，
 * 或命中 config.trustedOrigins 白名单。
 *
 * 白名单里的来源等同于信任它代为转发的同源请求：Vite 等开发代理只改 Host、
 * 保留浏览器 Origin，后端看到的 Host 与 Origin 必然不同源，需显式声明。
 * 生产同源部署无需配置该项，留空即只允许严格同源。
 * 没有 Origin 的请求（如服务端调用、curl）由 CSRF 令牌继续保护。
 */
// 校验失败统一抛 errors.csrfInvalid()（403 CSRF_INVALID）；通过时返回 void，无副作用。
// 该函数只做「来源」判断，令牌校验由 requireCsrf 负责，两者职责不重叠。
export function assertSameOrigin(req: Request): void {
  // 读取浏览器自动附加的 Origin 头：跨域请求必带，现代浏览器对同源 POST 也会带。
  const origin = req.get('Origin')
  // 没有 Origin：多是非浏览器调用（curl、服务端互调、部分原生客户端）。
  if (!origin) {
    // 这类请求不存在「浏览器自动携带 Cookie」的前提，改由 requireCsrf 的令牌兜底，这里先放行。
    return
  }

  // 把 Origin 解析成 URL 对象；解析失败说明传了非法值，直接按 CSRF 攻击处理。
  let parsed: URL
  // try/catch 包裹 URL 构造：非法的 Origin 字符串会让 new URL 抛错。
  try {
    // URL 构造器会做格式校验，非法字符串在此抛 TypeError，由下方 catch 兜住。
    parsed = new URL(origin)
  // 解析失败（非法 Origin 字符串）：按 CSRF 攻击处理。
  } catch {
    // 形如 "abc" 的非法 Origin：拒绝。
    throw errors.csrfInvalid()
  }
  // 非 http/https 或不可序列化为来源（如 file:、null）一律拒绝
  // 归一化为「协议 + 主机 + 端口」的 origin 串，便于与 Host 做等值比较。
  const normalized = parsed.origin
  // "null"（file:、沙箱 iframe、部分隐私模式）以及非 http(s) 协议一律拒绝。
  if (normalized === 'null' || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    // 不可信来源，直接拒绝。
    throw errors.csrfInvalid()
  }

  // 取当前请求的 Host（含端口）；反向代理部署需保证 Host 被正确透传，否则会误判跨源。
  const host = req.get('Host')
  // 严格同源判定：协议 + 主机 + 端口完全一致才通过（生产同源部署的正常路径）。
  if (host && parsed.host === host) {
    // 同源，放行。
    return
  }

  // 非同源时再看白名单：Vite 等开发代理只改 Host、保留浏览器 Origin，必须显式登记，否则本地开发全被拦。
  if (config.trustedOrigins.includes(normalized)) {
    // 命中白名单，视为可信的同源代理。
    return
  }

  // 既不同源也不在白名单：拒绝（典型是跨站伪造的写请求）。
  throw errors.csrfInvalid()
}

/** 认证中间件：要求有效会话，把身份挂到 res.locals.auth。 */
// 用法：在路由前挂 requireStaff（如 router.use(requireStaff)），后续处理器即可用 getAuth 取身份。
// 失败时把 401 交给统一错误中间件，而不是自己 res.json，保证错误体格式全局一致。
export const requireStaff: RequestHandler = (req, res, next) => {
  // 读 Cookie → 查库 → 校验过期与启用状态。
  const auth = readAuth(req)
  // 未认证（无 Cookie / 会话不存在 / 已过期 / 员工停用）。
  if (!auth) {
    // 中止本次中间件链：只调用 next(err)，绝不能既 next(err) 又 next()。
    next(errors.unauthenticated())
    return
  }
  // 认证结果挂到 res.locals：express 官方的请求级上下文容器，约定用于传递请求内共享数据。
  res.locals.auth = auth
  // 继续后续中间件 / 路由处理器。
  next()
}

/** 读取已认证身份；只能在 requireStaff 之后调用。 */
// 参数 res：从 res.locals.auth 读 requireStaff 写入的上下文；返回：AuthContext。
// 若缺失说明中间件顺序写错（漏挂 requireStaff），此时抛 401 而非返回空对象，便于尽早暴露问题。
export function getAuth(res: Response): AuthContext {
  // 读取请求级容器中的认证上下文（类型为 any，需显式收窄）。
  const auth = res.locals.auth as AuthContext | undefined
  // 兜底判空：只有漏挂 requireStaff 或跨中间件误用才会命中。
  if (!auth) {
    // 按「未登录」处理（而不是 500），对客户端语义更准确，也不会泄露服务端实现错误。
    throw errors.unauthenticated()
  }
  return auth
}

/** 校验写请求的 CSRF 令牌。 */
// 校验方式：请求头 X-CSRF-Token 与会话中保存的服务端令牌做恒定时间比较，长度不同直接失败。
// 为什么需要：sameSite=lax 已挡住大部分跨站 POST，但老浏览器 / 子域场景仍需「双提交令牌」兜底。
// 前提：必须挂在 requireStaff 之后，否则拿不到会话里的 csrf_token。
export const requireCsrf: RequestHandler = (req, res, next) => {
  // 先取当前会话身份；未认证时会在这里抛 401（顺序不能反）。
  const auth = getAuth(res)
  // 令牌由前端从登录响应中取到后放进自定义请求头；自定义头跨站无法伪造，因为会触发 CORS 预检。
  const header = req.get('X-CSRF-Token')
  // 转成 Buffer：timingSafeEqual 只接受等长 Buffer 作为入参。
  const provided = Buffer.from(header ?? '', 'utf8')
  // 服务端的期望值（会话创建时随机生成）。
  const expected = Buffer.from(auth.csrfToken, 'utf8')
  // 长度不等必须短路（timingSafeEqual 对不等长会直接抛错）；长度相等再做恒定时间比较，防止时序侧信道逐字节猜测。
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    // 令牌不匹配：403 CSRF_INVALID，提示用户刷新页面以获取新令牌。
    next(errors.csrfInvalid())
    return
  }
  // 校验通过，放行到路由处理器。
  next()
}

/** 角色校验中间件。 */
// 参数 roles：允许访问的角色列表（命中任一即通过）；返回：可直接挂到路由上的中间件。
// 适用于「粗粒度角色」场景；需要按权限点控制时请用 requirePermission（与角色解耦）。
export function requireRole(...roles: StaffRole[]): RequestHandler {
  // 返回闭包：把允许的角色列表固化在中间件里，路由处写成 requireRole('ops_admin') 即可。
  return (_req, res, next) => {
    // 复用 getAuth：保证未认证时返回 401 而不是 403，避免把「没登录」误报成「没权限」。
    const auth = getAuth(res)
    // 当前角色不在允许列表内。
    if (!roles.includes(auth.staff.role)) {
      // 交给统一错误中间件输出 403 FORBIDDEN。
      next(errors.forbidden())
      return
    }
    // 角色匹配，放行。
    next()
  }
}

/** 权限校验中间件：拥有任一所需权限即可通过。 */
// 参数 permissions：所需权限点（OR 语义，拥有任一即可）；返回：中间件。
// 与 requireRole 的区别：权限点与角色解耦，将来调整「角色 → 权限」矩阵时无需改路由代码。
export function requirePermission(...permissions: Permission[]): RequestHandler {
  // 闭包固化所需权限点。
  return (_req, res, next) => {
    // 取当前身份（未认证抛 401）。
    const auth = getAuth(res)
    // some 即 OR 语义：只要命中一个权限点就通过。
    if (!permissions.some((permission) => hasPermission(auth.staff.role, permission))) {
      // 权限不足：403 FORBIDDEN。
      next(errors.forbidden())
      return
    }
    // 权限满足，放行。
    next()
  }
}
