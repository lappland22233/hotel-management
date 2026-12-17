/**
 * 员工账号与邀请码管理（后台权限体系的入口）。
 *
 * 角色模型（见 shared/roles.ts）：
 * - `ops_admin`（运维管理员）：跨门店，唯一能管理所有角色、管理门店、改汇率的角色；
 * - `manager`（经理）：本门店的管理者，可管理本店的业务角色（前台 / 保洁等）；
 * - 业务角色（BUSINESS_ROLES）：前台、保洁等，只能被经理或运维管理员管理。
 *
 * 三条安全护栏：
 * 1. **门店隔离**：所有按 id 的操作都先在本店范围内查找，跨店与不存在同样返回 404；
 * 2. **越权保护**：assertCanManageRole 保证「经理不能创建 / 提权 / 修改运维管理员」；
 * 3. **最后管理员保护**：不允许停用或降级最后一个启用中的 manager / ops_admin，
 *    否则系统会进入「无人可管理」的死锁状态。
 *
 * 另外，停用员工或改密码会立即失效其会话（deleteStaffSessions），避免旧凭据继续可用。
 */
// randomBytes：生成高熵邀请码；randomUUID：员工主键。
import { randomBytes, randomUUID } from 'node:crypto'
// Router：本模块的子路由实例。
import { Router } from 'express'
// z：请求体 / 查询参数校验。
import { z } from 'zod'

// deleteStaffSessions：停用 / 改密后清理会话；getAuth：取当前操作人；requirePermission：权限码校验。
import { deleteStaffSessions, getAuth, requirePermission } from '../../http/auth.ts'
// errors：构造 400 / 403 / 404 / 409 业务错误。
import { errors } from '../../http/errors.ts'
// assertHotelWritable：校验门店处于启用状态；resolveHotelId / resolveWritableHotelId：作用域解析。
import { assertHotelWritable, resolveHotelId, resolveWritableHotelId } from '../../http/scope.ts'
// parseWith：schema 校验，失败抛 400。
import { parseWith } from '../../http/validation.ts'
// getDb：直查 / 直写；withTransaction：新建员工时的原子写入。
import { getDb, withTransaction } from '../../db/index.ts'
// findHotel：按 id 判断门店是否存在（签发邀请码时用）。
import { findHotel } from '../../db/hotels.ts'
// usernameTaken：账号在门店内唯一性判断（与邀请注册复用同一实现）。
import { usernameTaken } from '../../db/staff.ts'
// nowIso：创建 / 更新时间戳。
import { nowIso } from '../../lib/date.ts'
// hashPassword：密码哈希（不落库明文）。
import { hashPassword } from '../../lib/password.ts'
// toInvite / toStaff：表行 → 对外 DTO。
import { toInvite, toStaff } from '../shared/mappers.ts'
// InviteRow / Staff / StaffRow：邀请码行、员工 DTO 与员工行类型（仅类型导入）。
import type { InviteRow, Staff, StaffRow } from '../shared/mappers.ts'
// BUSINESS_ROLES：业务角色集合；STAFF_ROLES：全部角色；canManageRole：角色管理边界判定。
import { BUSINESS_ROLES, STAFF_ROLES, canManageRole } from '../shared/roles.ts'
// StaffRole：角色字面量联合类型（仅类型导入）。
import type { StaffRole } from '../shared/roles.ts'
import {
  // hotelScopeShape：hotelId 参数（仅 ops_admin 生效）。
  hotelScopeShape,
  // idParamsSchema：:id 路径参数校验。
  idParamsSchema,
  // paginationSchema：page / pageSize 定义。
  paginationSchema,
  // toPagination：分页参数 → page / pageSize / offset。
  toPagination,
} from '../shared/schemas.ts'

// 角色枚举：把运行时数组转成 zod enum，保证传给 createStaffSchema 的角色一定在合法集合内。
// 类型断言成非空元组是为了让 z.enum 的类型推导正确（STAFF_ROLES 至少有一项）。
const roleSchema = z.enum(STAFF_ROLES as readonly [StaffRole, ...StaffRole[]])

/**
 * 新建员工的字段定义。
 * 账号字符集限制为字母 / 数字 / 点 / 下划线 / 连字符：便于登录输入，也避免奇怪字符导致日志与排查困难。
 */
const createStaffSchema = z.strictObject({
  // 登录账号：门店内唯一。
  username: z
    // 必须是字符串
    .string()
    // 去掉首尾空格
    .trim()
    // 非空：登录账号必填
    .min(1, '请输入账号')
    // 长度上限：防止超长账号拖慢日志排查
    .max(100, '账号过长')
    // 字符集限制：只允许字母、数字、点、下划线与连字符
    .regex(/^[A-Za-z0-9._-]+$/, '账号只能包含字母、数字、点、下划线与连字符'),
  // 显示姓名：后台界面展示用（登录仍用账号）。
  displayName: z.string().trim().min(1, '请输入姓名').max(100, '姓名过长'),
  // 角色：决定权限范围，需同时通过 assertCanManageRole 校验操作人的管理边界。
  role: roleSchema,
  // 是否启用：新建时即可停用（例如预建账号但暂不开放登录）。
  enabled: z.boolean(),
  /**
   * 密码只要求非空，不强制复杂度与长度策略（见 docs/roles-and-permissions.md）。
   * 上限 100 仅用于限制请求体规模。
   */
  password: z.string().min(1, '请输入密码').max(100, '密码过长'),
  // 门店范围参数：ops_admin 可指定为任意门店建号，经理只能建本店账号。
  ...hotelScopeShape,
})

/**
 * 编辑员工的字段定义。
 * 全部字段可选（PATCH 语义）；这里用独立 schema（而非 partial）是为了让 username 等
 * 字段的校验规则独立于「新建」——避免将来改动新建规则时意外影响编辑。
 */
const updateStaffSchema = z.strictObject({
  // 账号：修改时仍受唯一性约束（exceptId 排除自身）。
  username: z
    // 必须是字符串
    .string()
    // 去掉首尾空格
    .trim()
    // 非空：登录账号必填
    .min(1, '请输入账号')
    // 长度上限
    .max(100, '账号过长')
    // 字符集限制（与新建保持同一规则）
    .regex(/^[A-Za-z0-9._-]+$/, '账号只能包含字母、数字、点、下划线与连字符')
    // 可选：未传表示不修改账号
    .optional(),
  // 显示姓名。
  displayName: z.string().trim().min(1, '请输入姓名').max(100, '姓名过长').optional(),
  // 角色：改动时受 assertCanManageRole 双重约束（原角色与目标角色都要可控）。
  role: roleSchema.optional(),
  // 启用状态。
  enabled: z.boolean().optional(),
  // 密码：提供即重置（会清理该员工会话）。
  password: z.string().min(1, '请输入密码').max(100, '密码过长').optional(),
  // 门店范围参数（不能通过改门店来调动员工，见 PATCH 注释）。
  ...hotelScopeShape,
})

// 列表查询：门店范围 + 分页。
const listQuerySchema = z.strictObject({
  // 门店范围参数。
  ...hotelScopeShape,
  // 分页参数。
  ...paginationSchema.shape,
})

/** 邀请码请求体：角色必填，门店只对运维管理员生效（见 resolveInviteHotelId）。 */
const createInviteSchema = z.strictObject({
  // 被邀请人的角色：决定注册后能做什么，也决定谁能签发该邀请。
  role: roleSchema,
  // 门店范围参数：经理只能签发本店，运维管理员可指定任意已存在门店。
  ...hotelScopeShape,
})

/** 邀请码有效期：24 小时，一次性使用。 */
// 24 小时覆盖「今天发、明天用」的常见场景；一次性通过 used_at 保证。
const INVITE_TTL_MS = 24 * 60 * 60 * 1000

/**
 * 按 id 读取员工并校验门店归属。
 * 跨店与不存在同样返回 404，避免通过员工 id 探测其它门店的账号。
 */
// 单点收口：所有按 id 操作员工的地方都走这里。
function loadStaff(id: string, hotelId: string): StaffRow {
  // 按主键查整行。
  const row = getDb().prepare('SELECT * FROM staff WHERE id = ?').get(id) as StaffRow | undefined
  // 不存在或属于别家门店：统一 404（不暴露存在性）。
  if (!row || row.hotel_id !== hotelId) {
    // 不存在或跨店：统一 404，避免探测他店账号
    throw errors.notFound('未找到该员工')
  }
  // 返回属于当前门店的员工行。
  return row
}

/**
 * 账号在门店内唯一（见 005 迁移的 UNIQUE (hotel_id, username)）。
 * 判重逻辑放在 db/staff.ts，邀请注册复用同一实现。
 */

/** 仍处于启用状态的某角色数量，用于保护最后一个经理与运维管理员。 */
// exceptId 用于「编辑当前员工」时把它自己排除，从而判断「除他之外还有没有同角色的人」。
function enabledRoleCount(role: StaffRole, exceptId?: string): number {
  // 只统计启用中的账号；exceptId ?? '' 保证不传时不排除任何行。
  const row = getDb()
    // 统计同角色的启用账号数
    .prepare('SELECT COUNT(*) AS count FROM staff WHERE role = ? AND enabled = 1 AND id <> ?')
    // 取 count 作为结果
    .get(role, exceptId ?? '') as { count: number }
  // 返回同角色的启用账号数。
  return row.count
}

/**
 * 最后一个启用中 manager / ops_admin 的保护判断。
 * 停用或降级都会让该角色消失，导致无人可管理，返回 409 INVALID_STATE。
 */
function assertNotLastEnabledRole(existing: StaffRow, nextRole: StaffRole, nextEnabled: boolean): void {
  // 只在「确实会让该角色少一个启用账号」时才需要检查：
  // 原先是启用状态 + 角色变了或要停用 + 原角色是受保护角色（经理 / 运维管理员）。
  const leavingRole =
    // 原本是启用状态
    existing.enabled === 1 &&
    // 并且角色变了或要停用
    (nextRole !== existing.role || !nextEnabled) &&
    // 且原角色是受保护角色（经理 / 运维管理员）
    (existing.role === 'manager' || existing.role === 'ops_admin')
  // 不属于上述情形（例如改姓名、改密码、给本就不启用的人改资料）直接放行。
  if (!leavingRole) {
    // 不属于「让受保护角色消失」的情形：直接放行
    return
  }
  // 除他之外没有同角色的启用账号 → 这次改动会让该角色彻底消失。
  if (enabledRoleCount(existing.role, existing.id) === 0) {
    // 中文角色名：让错误提示直接面向使用者，而不是暴露角色码。
    const label = existing.role === 'manager' ? '经理' : '运维管理员'
    // 409：状态冲突（不是参数错误，而是当前系统状态下不允许）。
    throw errors.invalidState(`系统至少需要保留一个启用中的${label}账号`)
  }
}

/** 经理只能查看与维护业务角色，运维管理员可管理全部角色。 */
// 统一出口：越权统一返回 403 FORBIDDEN，文案区分「运维管理员账号」与「该角色」。
function assertCanManageRole(actorRole: StaffRole, targetRole: StaffRole): void {
  // canManageRole 集中定义角色边界，避免各接口各写一套判断。
  if (!canManageRole(actorRole, targetRole)) {
    // 403：越权，统一由 canManageRole 判定
    throw errors.forbidden(`${targetRole === 'ops_admin' ? '运维管理员账号' : '该角色'}仅能由运维管理员管理`)
  }
}

/**
 * 邀请码的门店归属。
 *
 * - 经理（及其它非运维角色）：只能签发本店。显式传入其它门店按 **404** 处理，
 *   与「跨店资源一律 404」保持一致，不泄露目标门店是否存在（403 的语义是
 *   「无权限」，这里更接近「本店内没有这个门店」）。
 * - 运维管理员：可用 `hotelId` 指定任意已存在的门店，缺省为本店。
 */
function resolveInviteHotelId(
  // 操作人角色。
  actorRole: StaffRole,
  // 操作人所属门店。
  actorHotelId: string,
  // 请求中显式指定的门店（可能为 undefined）。
  requested: string | undefined,
): string {
  // 非运维管理员分支。
  if (actorRole !== 'ops_admin') {
    // 指定了别家门店 → 404（不泄露存在性）。
    if (requested !== undefined && requested !== actorHotelId) {
      // 非运维管理员指定了别家门店：404，不泄露存在性
      throw errors.notFound('未找到该门店')
    }
    // 未指定或指定本店：固定签发本店邀请码。
    return actorHotelId
  }
  // 运维管理员未指定门店：默认签发本店邀请码。
  if (requested === undefined) {
    // 非运维管理员：固定签发本店
    return actorHotelId
  }
  // 运维管理员指定了门店：必须真实存在，避免签发指向不存在门店的邀请码。
  if (findHotel(requested) === undefined) {
    // 运维管理员指定的门店不存在：404
    throw errors.notFound('未找到该门店')
  }
  // 使用指定门店。
  return requested
}

/** 员工账号管理：经理只能管理业务角色，运维管理员管理全部角色。 */
// 子路由实例：由 admin 聚合路由挂载。
export const adminStaffRouter: Router = Router()

// GET /staff：员工列表。权限码 staff:view。
adminStaffRouter.get('/staff', requirePermission('staff:view'), (req, res) => {
  // 取当前操作人，用于按角色裁剪可见的员工角色范围。
  const auth = getAuth(res)
  // 校验门店范围与分页参数。
  const query = parseWith(listQuerySchema, req.query)
  // 分页换算（offset 已包含在 toPagination 的返回值里）。
  const { page, pageSize, offset } = toPagination(query)
  // 门店作用域：经理只能看本店员工。
  const hotelId = resolveHotelId(res, req)

  // 可见角色范围：运维管理员能看到全部角色（含其它运维管理员），经理只能看到业务角色。
  // 用展开复制成普通数组，才能交给 spread 生成占位符与参数列表。
  const roleFilter = auth.staff.role === 'ops_admin' ? [...STAFF_ROLES] : [...BUSINESS_ROLES]
  // 动态占位符：IN (?, ?, ...)，数量由角色集合长度决定。
  const placeholders = roleFilter.map(() => '?').join(', ')

  // 复用同一连接执行两次查询。
  const db = getDb()
  // 总数：与列表使用完全相同的角色过滤条件，避免分页错位。
  const total = (
    // 统计可见范围内的员工数
    db
      // 角色过滤与列表保持一致，避免分页错位
      .prepare(
        `SELECT COUNT(*) AS count FROM staff WHERE hotel_id = ? AND role IN (${placeholders})`,
      )
      // 参数：门店 + 可见角色集合
      .get(hotelId, ...roleFilter) as { count: number }
  ).count
  // 当前页数据：按角色 → 账号排序，便于按岗位浏览。
  const rows = db
    // 当前页查询：按角色 → 账号排序
    .prepare(
      `SELECT * FROM staff WHERE hotel_id = ? AND role IN (${placeholders})
        ORDER BY role ASC, username ASC, id ASC
        LIMIT ? OFFSET ?`,
    )
    // 参数：门店 + 可见角色 + 分页参数
    .all(hotelId, ...roleFilter, pageSize, offset) as unknown as StaffRow[]

  // 返回统一列表结构（toStaff 会剔除 password_hash 等敏感字段）。
  res.json({ items: rows.map(toStaff), total, page, pageSize })
})

// POST /staff：新建员工。权限码 staff:manage。
adminStaffRouter.post('/staff', requirePermission('staff:manage'), (req, res) => {
  // 取当前操作人，用于角色管理边界校验。
  const auth = getAuth(res)
  // 校验请求体。
  const input = parseWith(createStaffSchema, req.body, '请检查员工信息')
  // 写作用域（停用门店不能新增员工）。
  const hotelId = resolveWritableHotelId(res, req)
  // 越权保护：经理不能创建运维管理员（或其它超出其管理边界的角色）。
  assertCanManageRole(auth.staff.role, input.role)
  // 账号门店内唯一。
  if (usernameTaken(input.username, hotelId)) {
    // 账号已被占用：409
    throw errors.duplicateResource('账号已存在')
  }

  // 主键由服务端生成。
  const id = randomUUID()
  // 创建与更新时间同一时刻。
  const timestamp = nowIso()
  // 事务包裹插入：为将来同时写「操作日志 / 初始设置」预留原子边界。
  withTransaction((db) => {
    // 插入员工：密码只存哈希，绝不落库明文。
    db.prepare(
      `INSERT INTO staff (
         id, hotel_id, username, display_name, role, password_hash, enabled, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      // 主键与门店归属。
      id,
      // 门店归属
      hotelId,
      // 账号与显示姓名。
      input.username,
      // 显示姓名
      input.displayName,
      // 角色（已通过管理边界校验）。
      input.role,
      // 密码哈希（不可逆），比明文安全且仍可校验。
      hashPassword(input.password),
      // 布尔转 0/1。
      input.enabled ? 1 : 0,
      // 创建 / 更新时间。
      timestamp,
      // 创建时间（与 updated_at 相同）
      timestamp,
    )
  })
  // 回读并返回 201 + DTO（toStaff 不含密码字段）。
  res.status(201).json(toStaff(loadStaff(id, hotelId)))
})

// PATCH /staff/:id：编辑员工。权限码 staff:manage。
adminStaffRouter.patch('/staff/:id', requirePermission('staff:manage'), (req, res) => {
  // 取当前操作人（决定管理边界，也用于「改自己密码时保留当前会话」）。
  const auth = getAuth(res)
  // 校验路径参数。
  const { id } = parseWith(idParamsSchema, req.params)
  // 校验请求体（部分字段）。
  const input = parseWith(updateStaffSchema, req.body, '请检查员工信息')
  // 写作用域（停用门店 404）。
  const hotelId = resolveWritableHotelId(res, req)
  // 只能在本次门店范围内找到目标员工：经理无法改动其它门店的账号，
  // 员工的门店归属不随 PATCH 改变（跨店调动留待专门接口）。
  const existing = loadStaff(id, hotelId)

  // 目标本身是运维管理员时，只有运维管理员可以改动
  // 先校验「原角色是否可管理」，防止经理通过改他人资料提权。
  assertCanManageRole(auth.staff.role, existing.role)
  // 角色提权/降级到目标角色同样受管理边界约束
  // 再校验「目标角色是否可管理」，防止经理把业务账号提成运维管理员。
  if (input.role !== undefined && input.role !== existing.role) {
    // 越权保护：经理不能签发运维管理员邀请
    assertCanManageRole(auth.staff.role, input.role)
  }

  // 变更后的角色与启用状态：用于「最后一个管理员」保护判断。
  const nextRole = input.role ?? existing.role
  // 变更后的启用状态（未传则沿用现值）
  const nextEnabled = input.enabled ?? existing.enabled === 1
  // 若这次改动会让某个受保护角色消失，直接 409。
  assertNotLastEnabledRole(existing, nextRole, nextEnabled)

  // 改账号：只有真的改了才查重（exceptId 排除自身）。
  if (
    // 只有真的改了账号才需要查重
    input.username !== undefined &&
    // 账号确实变了
    input.username !== existing.username &&
    // 且被本店其它员工占用
    usernameTaken(input.username, hotelId, id)
  ) {
    // 409：提示换一个账号
    throw errors.duplicateResource('账号已存在')
  }

  // 动态 SET 片段：只拼请求里出现的字段。
  const assignments: string[] = []
  // 与占位符一一对应的参数数组。
  const params: Array<string | number> = []
  // 小工具：追加 `列 = ?` 与参数。
  const push = (column: string, value: string | number): void => {
    // 列名为代码常量，值走占位符绑定。
    assignments.push(`${column} = ?`)
    // 值一律走占位符绑定
    params.push(value)
  }

  // 逐字段判断是否更新。
  if (input.username !== undefined) push('username', input.username)
  // 显示姓名：未传则不改
  if (input.displayName !== undefined) push('display_name', input.displayName)
  // 角色：未传则不改
  if (input.role !== undefined) push('role', input.role)
  // 布尔转 0/1。
  if (input.enabled !== undefined) push('enabled', input.enabled ? 1 : 0)
  // 改密码：只写哈希值，避免明文进入数据库与备份。
  if (input.password !== undefined) push('password_hash', hashPassword(input.password))

  // 有实际变更才执行 UPDATE。
  if (assignments.length > 0) {
    // 刷新 updated_at。
    push('updated_at', nowIso())
    // 按主键定位单条员工记录。
    getDb()
      // 按主键更新单条员工记录
      .prepare(`UPDATE staff SET ${assignments.join(', ')} WHERE id = ?`)
      // 参数：SET 值 → id
      .run(...params, id)
  }

  // 停用或改密后立即失效该员工的会话；改自己密码时保留当前会话。
  // 停用：该员工所有会话全部清理，避免旧 cookie 继续可用。
  if (input.enabled === false) {
    // 停用：清理该员工的全部会话，旧 cookie 立即失效
    deleteStaffSessions(id)
  // 改密：清理其它会话（改自己的密码时保留当前会话）
  } else if (input.password !== undefined) {
    // 改密：清理该员工其它会话；若改的是自己的密码，保留当前 sessionId（否则管理员会被自己踢下线）。
    deleteStaffSessions(id, id === auth.staff.id ? auth.sessionId : undefined)
  }

  // 回读并返回最新 DTO（不含敏感字段）。
  const updated: Staff = toStaff(loadStaff(id, hotelId))
  // 返回更新后的员工 DTO
  res.json(updated)
})

/**
 * 签发一次性邀请码（`staff:manage`）。
 * 码本身不需要口令学强度：它是随机生成的 24 字节 base64url（192 位熵），
 * 24 小时有效、注册成功即置 `used_at`，因此不落库明文之外的任何派生数据。
 */
adminStaffRouter.post('/staff/invites', requirePermission('staff:manage'), (req, res) => {
  // 取当前操作人（决定可签发的角色与门店）。
  const auth = getAuth(res)
  // 校验请求体（角色 + 可选门店）。
  const input = parseWith(createInviteSchema, req.body, '请检查邀请信息')
  // 与创建员工的边界一致：经理不能签发 ops_admin 邀请（403 FORBIDDEN）
  assertCanManageRole(auth.staff.role, input.role)
  // 解析邀请码归属门店：经理锁本店，运维管理员可指定任意已存在门店。
  const hotelId = resolveInviteHotelId(auth.staff.role, auth.staff.hotelId, input.hotelId)
  // 签发邀请码是写操作：停用门店不能再新增员工
  // 否则会签出一批注册后立刻不可用的邀请码。
  assertHotelWritable(hotelId)

  // 邀请码：24 字节随机数转 base64url，192 位熵，不可猜测且可直接放进 URL。
  const code = randomBytes(24).toString('base64url')
  // 当前时间作为签发时间。
  const createdAt = new Date()
  // 过期时间 = 签发时间 + 24 小时。
  const expiresAt = new Date(createdAt.getTime() + INVITE_TTL_MS)

  // 写入邀请码记录：used_at 初始为 NULL（未使用）。
  getDb()
    // 写入邀请码记录
    .prepare(
      `INSERT INTO staff_invites (code, role, hotel_id, created_by, expires_at, used_at, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?)`,
    )
    .run(
      // 邀请码（主键）。
      code,
      // 注册后获得的角色。
      input.role,
      // 邀请码归属门店（决定新员工的门店）。
      hotelId,
      // 签发人：便于追责「这个邀请码是谁发的」。
      auth.staff.id,
      // 过期时间与签发时间（统一用 ISO 文本，便于字符串比较）。
      expiresAt.toISOString(),
      // 创建时间（ISO 文本，便于字符串比较）
      createdAt.toISOString(),
    )

  // 回读刚写入的记录（保证响应字段与落库一致）。
  const row = getDb().prepare('SELECT * FROM staff_invites WHERE code = ?').get(code) as
    // 查询结果可能为 undefined
    | InviteRow
    // 兜底分支：不返回构造出来的假数据
    | undefined
  // 理论不可能失败；兜底 404 而不是返回构造出来的假数据。
  if (row === undefined) {
    // 兜底 404
    throw errors.notFound('未找到该邀请码')
  }
  // 返回 201 + 邀请码 DTO（含 code / role / expiresAt 等）。
  res.status(201).json(toInvite(row))
})

/**
 * 列出可用邀请码（`staff:manage`）：未使用且未过期，不分页，便于前端复制。
 * 经理只能看到本店的业务角色邀请，运维管理员可用 hotelId 切换门店并看到全部角色。
 */
adminStaffRouter.get('/staff/invites', requirePermission('staff:manage'), (req, res) => {
  // 取当前操作人（决定是否追加角色过滤）。
  const auth = getAuth(res)
  // 门店作用域：经理固定本店，运维管理员可切店。
  const hotelId = resolveHotelId(res, req)

  // 基础条件：本店 + 未使用 + 未过期。
  const conditions = ['hotel_id = ?', 'used_at IS NULL', 'expires_at > ?']
  // 参数：门店 + 当前时间（与 ISO 文本比较，等价于时间比较）。
  const params: Array<string | number> = [hotelId, nowIso()]
  // 非运维管理员只能看到业务角色的邀请（看不到运维管理员的邀请码）。
  if (auth.staff.role !== 'ops_admin') {
    // 动态占位符 + 参数展开，保持与条件一致的顺序。
    conditions.push(`role IN (${BUSINESS_ROLES.map(() => '?').join(', ')})`)
    // 绑定业务角色列表
    params.push(...BUSINESS_ROLES)
  }

  // 查询：按签发时间倒序（最新的在最前），同时间按 code 升序保证稳定。
  const rows = getDb()
    // 查询可用邀请码
    .prepare(
      `SELECT * FROM staff_invites
        WHERE ${conditions.join(' AND ')}
        ORDER BY created_at DESC, code ASC`,
    )
    // 参数：门店 + 当前时间（+ 业务角色）
    .all(...params) as unknown as InviteRow[]

  // 不分页，直接把数组作为响应体（邀请码数量很少，前端一次展示即可）。
  res.json(rows.map(toInvite))
})
