/*
 * 模块职责（auth/auth.service.ts）
 * ---------------------------------------------------------------------------
 * 员工认证与会话的核心业务实现（无 Express 依赖，可单测）：
 *   - createSession    生成 sessionId 与 CSRF 令牌并落库，登录与邀请注册共用；
 *   - authenticate     跨门店解析账号（同名账号可存在于多家门店）、等时校验密码、消歧；
 *   - sessionPayload   组装 GET /auth/session 的响应体；
 *   - 等时哈希与非短路的密码校验，避免用响应时间泄露「账号是否存在 / 是否停用」。
 * 安全要点：失败一律返回 INVALID_CREDENTIALS；停用账号参与密码校验但不进入可登录集合；
 * 会话 Cookie 与 CSRF 令牌分离，CSRF 令牌只出现在响应体中，不落 Cookie。
 */

// Node 加密：生成会话 ID / CSRF 令牌，以及为等时哈希生成随机种子
import { randomBytes } from 'node:crypto'

// 全局配置：会话有效期（小时）等
import { config } from '../../config.ts'
// 数据库：getDb 用于查询；withTransaction 保证会话写入的原子性
import { getDb, withTransaction } from '../../db/index.ts'
// 门店查询：登录时校验调用方给的 hotelId 是否真实存在
import { findHotel } from '../../db/hotels.ts'
// 密码工具：scrypt 哈希与恒定顺序的校验
import { hashPassword, verifyPassword } from '../../lib/password.ts'
// 统一错误工厂：invalidCredentials / validation / notFound
import { errors } from '../../http/errors.ts'
// 会话表清理：登录前顺手删除已过期会话，避免表无限增长
import { purgeExpiredSessions } from '../../http/auth.ts'
// 认证上下文的类型：requireStaff 注入的 staff 与 csrfToken
import type { AuthContext, StaffIdentity } from '../../http/auth.ts'
// 角色类型：会话用户需要返回 role，供前端渲染菜单
import type { StaffRole } from '../shared/roles.ts'

/** 会话中的员工资料，与 API.md 的 `Session.user` 一致，不含密码与哈希。 */
// 会话用户 DTO：只暴露前端渲染所需字段，绝不包含 password_hash
export interface SessionUser {
  // 员工主键
  id: string
  // 登录账号
  username: string
  // 显示姓名
  displayName: string
  // 岗位：前端据此决定菜单与按钮可见性
  role: StaffRole
  /** 员工所属门店；前端据此显示门店名并作为默认数据范围。 */
  // 所属门店：多酒店隔离下，前端默认查询范围就是它
  hotelId: string
}

/** 登录取到的会话信息：CSRF 令牌与会话 ID 只回给 HTTP 层，不落库到业务对象。 */
// 签发会话的结果：路由层用 sessionId 写 Cookie、用 csrfToken 写响应体、用 expiresAt 设过期
export interface IssuedSession {
  // 会话用户资料
  user: SessionUser
  // CSRF 令牌（双提交校验用，只在响应体返回）
  csrfToken: string
  // 会话 ID（写进 HttpOnly Cookie）
  sessionId: string
  // 会话过期时间（ISO 8601）
  expiresAt: string
}

/** `GET /auth/session` 的响应体。 */
// 会话恢复响应：与登录响应的公共部分同形，前端可复用同一状态管理逻辑
export interface SessionPayload {
  // 当前登录员工
  user: SessionUser
  // 当前会话的 CSRF 令牌
  csrfToken: string
}

// 登录查询行：包含 password_hash 与 enabled，二者都参与认证判定，但绝不外泄
interface LoginRow {
  // 员工主键
  id: string
  // 账号
  username: string
  // 显示姓名
  display_name: string
  // 岗位
  role: StaffRole
  // 密码哈希（scrypt 结果），仅用于内存比对
  password_hash: string
  // 是否启用：1 启用 / 0 停用（停用账号不进入可登录集合）
  enabled: number
  // 所属门店：同名跨店消歧时用
  hotel_id: string
}

/**
 * 账号不存在时使用的等时哈希。
 * 登录仍需执行一次 scrypt，避免用响应时间区分「账号不存在」与「密码错误」。
 */
// 等时哈希缓存：进程内只算一次（scrypt 很慢），复用同一个哈希保证耗时可预期
let decoyPasswordHash: string | undefined

// 取得等时哈希：首次调用时生成并缓存
// 返回：一个真实存在的 scrypt 哈希（对应随机密码，永远无法被猜中）
function decoyHash(): string {
  // 逻辑赋值：未初始化时才计算，之后直接复用，避免每次登录都多花一次 scrypt 时间
  decoyPasswordHash ??= hashPassword(randomBytes(32).toString('hex'))
  // 返回缓存的哈希
  return decoyPasswordHash
}

// 生成 32 字节随机令牌并做 base64url 编码：用于 sessionId 与 csrfToken
// 返回：URL 安全、无需转义的 43 字符随机串（约 256 位熵，不可猜测）
function newToken(): string {
  // 用 CSPRNG 而非 Math.random：会话凭据必须不可预测
  return randomBytes(32).toString('base64url')
}

// 建会话前查员工的行结构：刻意不含 password_hash（此处不需要、也不该拿到）
interface SessionStaffRow {
  // 员工主键
  id: string
  // 账号
  username: string
  // 显示姓名
  display_name: string
  // 岗位
  role: StaffRole
  // 所属门店
  hotel_id: string
}

/**
 * 为指定员工创建会话。
 *
 * 登录与邀请注册共用这一实现：会话 ID 与 CSRF 令牌都在服务端生成并落库，
 * 调用方只负责把 sessionId 写进 Cookie、把 csrfToken 放进响应体。
 */
// 创建会话：生成凭据 → 落库 → 返回会话信息
// 参数 staffId：已通过认证（或刚注册）的员工 ID
// 返回：IssuedSession（user 从库里重新读，保证返回的是最新资料）
// 异常：员工不存在 → 404
// 副作用：向 sessions 表插入一条记录（带过期时间）
export function createSession(staffId: string): IssuedSession {
  // 查员工资料：不信任调用方传进来的对象，统一以库为准（角色可能刚被改过）
  const row = getDb()
    // 显式列名，绝不 SELECT *，避免 password_hash 之类字段被带到上层
    .prepare('SELECT id, username, display_name, role, hotel_id FROM staff WHERE id = ?')
    // 同步取单行
    .get(staffId) as SessionStaffRow | undefined
  // 员工已被删除（如邀请注册与删档并发）：无法建会话
  if (!row) {
    // 404：调用方拿到明确错误，而不是一个指向空用户的非法会话
    throw errors.notFound('未找到该员工')
  }

  // 会话 ID：写进 HttpOnly Cookie，服务端凭它查会话
  const sessionId = newToken()
  // CSRF 令牌：随响应体返回，写请求时由前端放进头部做双提交校验
  const csrfToken = newToken()
  // 会话创建时刻
  const createdAt = new Date()
  // 过期时刻 = 现在 + 配置的 TTL（小时换算成毫秒）
  const expiresAt = new Date(createdAt.getTime() + config.sessionTtlHours * 60 * 60 * 1000)

  // 用事务包裹插入：即使将来扩展成多表写入，也能保证原子性
  withTransaction((db) => {
    // 插入会话记录：id、staff_id、csrf_token、过期与创建时间全部 ISO 字符串，便于字符串比较
    db.prepare(
      `INSERT INTO sessions (id, staff_id, csrf_token, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    // 参数顺序与占位符严格对应
    ).run(sessionId, row.id, csrfToken, expiresAt.toISOString(), createdAt.toISOString())
  })

  // 返回给路由层：user 用于响应体，sessionId 写 Cookie，csrfToken 给前端
  return {
    // 会话用户资料：以库中最新数据为准
    user: {
      // 主键
      id: row.id,
      // 账号
      username: row.username,
      // 显示姓名
      displayName: row.display_name,
      // 岗位
      role: row.role,
      // 所属门店
      hotelId: row.hotel_id,
    },
    // CSRF 令牌
    csrfToken,
    // 会话 ID
    sessionId,
    // 过期时间（ISO 字符串，路由层转 Date 用于 Cookie Max-Age）
    expiresAt: expiresAt.toISOString(),
  }
}

// 认证上下文 → 会话用户 DTO：字段重命名（displayName / hotelId）并剔除多余信息
// 参数 staff：requireStaff 注入的员工身份
// 返回：对外可安全暴露的用户资料
export function toSessionUser(staff: StaffIdentity): SessionUser {
  // 逐字段映射：只挑必要字段，避免把内部字段（如 enabled）意外透出
  return {
    // 主键
    id: staff.id,
    // 账号
    username: staff.username,
    // 显示姓名：camelCase 转换
    displayName: staff.displayName,
    // 岗位
    role: staff.role,
    // 所属门店
    hotelId: staff.hotelId,
  }
}

/**
 * 校验账号密码并创建会话。
 * 失败统一返回 INVALID_CREDENTIALS，不区分账号不存在、密码错误与账号停用。
 *
 * 账号只在门店内唯一（见 005 迁移的 UNIQUE (hotel_id, username)），所以同一用户名
 * 可能对应多家门店的账号（**含已停用门店** —— 停用门店的运维仍需从登录页登录去
 * 重新启用门店）。解析规则以「密码匹配的账号**集合**」为准（见 API.md「数据范围与酒店参数」）：
 * - 按用户名收集全部门店的候选（含停用门店），逐个校验密码且不短路
 *   （每个候选只跑一次 scrypt，时序不因命中位置而不同；停用账号同样参与校验，但不计入集合）；
 * - `|M| = 0` → 401，不泄露账号分布（也不泄露哪家门店有同名账号）；
 * - `|M| = 1` → 直接登录该账号并返回其真实 `hotelId`；`hotelId` 只作提示，
 *   **不覆盖**唯一结果（前端自动提交的门店往往只是「首家启用门店」）；
 * - `|M| > 1` → `hotelId` 命中其中恰好一个时登录该账号，否则 400 `VALIDATION_ERROR`
 *   （`fieldErrors.hotelId`）由前端选门店；
 * - `hotelId` 指向不存在的门店返回 400 `VALIDATION_ERROR`（`fieldErrors.hotelId`）。
 *
 * 「指定门店命中即登录」的老口径会让同名同密码的停用门店运维被登录成启用门店的前台，
 * 停用门店就再也打不开了，因此这里一律先算完整集合再决定。
 * 登录本身**不检查门店启用状态**（能不能写由各管理接口判定）。
 */
// 认证入口：校验凭据并签发会话
// 参数 username/password：用户输入；hotelId：可选的门店提示（同名跨店时才决定结果）
// 返回：IssuedSession
// 异常：401 INVALID_CREDENTIALS（统一口径）、400 VALIDATION_ERROR（门店不存在 / 需选门店）
// 副作用：清理过期会话、删除…（本函数不删除）；成功时写入一条 sessions 记录
export function authenticate(
  // 账号
  username: string,
  // 明文密码
  password: string,
  // 可选门店提示
  hotelId?: string,
): IssuedSession {
  // 顺手清理过期会话：登录是低频操作，放这里不会造成压力，又能控制表增长
  purgeExpiredSessions()

  // hotelId 若给出就必须真实存在：否则前端拿着旧门店选择提交会得到含糊的 401
  if (hotelId !== undefined && findHotel(hotelId) === undefined) {
    // 400 + 字段错误，前端据此刷新门店列表并提示重新选择
    throw errors.validation('未找到该门店，请重新选择', {
      // 定位到门店选择控件
      hotelId: '未找到该门店，请重新选择',
    })
  }

  // 按用户名收集全部门店的候选账号（含停用门店，理由见上方注释）
  const candidates = loginCandidates(username)
  // 账号完全不存在：也要跑一次 scrypt，否则「不存在」会明显快于「密码错误」
  if (candidates.length === 0) {
    // 等时哈希校验（必然失败，只为消耗与真实校验相当的时间）
    verifyPassword(password, decoyHash())
    // 与密码错误完全相同的 401，避免账号枚举
    throw errors.invalidCredentials()
  }

  // 每个候选都跑一次密码校验（不短路），再用「匹配 + 启用」筛出可登录的账号集合 M：
  // 短路会让响应时间暴露「账号是否存在 / 是否停用 / 命中在第几位」。
  const matches: LoginRow[] = []
  // 遍历所有候选（顺序稳定：created_at, id）
  for (const candidate of candidates) {
    // 恒定成本地校验密码：无论前一条是否命中都要算，保证时序不泄露信息
    const verified = verifyPassword(password, candidate.password_hash)
    // 只有「密码正确 且 账号启用」才进入可登录集合；停用账号参与校验但不计入
    if (verified && candidate.enabled === 1) {
      // 收进集合 M
      matches.push(candidate)
    }
  }

  // M 为空：账号不存在 / 密码错误 / 账号已停用，三者同一响应
  if (matches.length === 0) {
    // 401，不透露具体原因
    throw errors.invalidCredentials()
  }
  // M 只有一个：唯一确定，直接登录（hotelId 只作提示，不能拿来短路或覆盖）
  if (matches.length === 1) {
    // 唯一匹配：hotelId 只作提示，不能把它当作「先命中」的短路条件
    return createSession(matches[0]!.id)
  }

  // 同名且密码相同的账号确实无法区分，才需要前端指定门店
  if (hotelId !== undefined) {
    // 在集合 M 内按门店过滤
    const scoped = matches.filter((candidate) => candidate.hotel_id === hotelId)
    // 恰好命中一个：用它登录（多命中说明同店还有同名同密码的脏数据，仍无法判定）
    if (scoped.length === 1) {
      // 取唯一命中项创建会话
      return createSession(scoped[0]!.id)
    }
  }
  // 无法唯一确定：要求前端显式选择门店（fieldErrors.hotelId 驱动门店下拉）
  throw errors.validation('该账号在多家门店存在，请选择门店', {
    // 字段级提示
    hotelId: '该账号在多家门店存在，请选择门店',
  })
}

/** 按用户名跨店收集候选账号（含停用门店：停用门店的员工同样需要登录）。 */
// 查询同名账号的全部候选（可能跨门店、可能含停用账号）
// 参数 username：精确匹配（大小写敏感的既有数据，不做模糊与大小写归一）
// 返回：按创建时间与 id 稳定排序的候选行；无则空数组
function loginCandidates(username: string): LoginRow[] {
  // 同步查询：显式列出所需列（含 password_hash，因为要在此层完成校验）
  return getDb()
    // 不按 hotel_id 过滤：同名账号可能分布在多家门店，需要全部候选才能正确消歧
    .prepare(
      `SELECT id, username, display_name, role, password_hash, enabled, hotel_id
         FROM staff
        WHERE username = ?
        ORDER BY created_at ASC, id ASC`,
    )
    // 固定排序（created_at, id）保证多次调用候选顺序一致，时序差异只取决于候选数量
    .all(username) as unknown as LoginRow[]
}

/** 由已认证上下文组装 `GET /auth/session` 的响应。 */
// 组装会话恢复响应：把中间件注入的上下文转成对外 DTO
// 参数 auth：requireStaff 注入的 { staff, csrfToken }
// 返回：SessionPayload（前端刷新后重新同步用户与令牌）
export function sessionPayload(auth: AuthContext): SessionPayload {
  // 用户资料走 toSessionUser 统一映射，令牌直接透出（它本就是给前端的）
  return { user: toSessionUser(auth.staff), csrfToken: auth.csrfToken }
}
