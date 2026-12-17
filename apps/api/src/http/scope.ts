/**
 * 模块职责（http/scope.ts）：门店（hotel）作用域解析与可写性校验。
 *
 * 多租户隔离的核心：业务表都带 hotel_id，任何查询都必须先确定「本次请求作用于哪家门店」，
 * 否则就会越权读写其他门店的数据。
 *
 * 三条解析入口，对应三类接口：
 * - resolveHotelId（管理读）：非 ops_admin 强制使用自己所属门店；ops_admin 可用 hotelId 参数切换，
 *   且允许读停用门店的历史数据用于对账。
 * - resolveWritableHotelId（管理写）：在 resolveHotelId 之上再断言门店启用，停用门店一律 404；
 *   例外是 PATCH /admin/hotels/:id，它必须能在停用门店上执行（用于重新启用）。
 * - resolvePublicHotelId（门户公开读）：缺省取首家启用门店，显式指向停用门店按不存在处理。
 *
 * 统一用 404 而不是 403/409 表达「门店不可用」：既符合「资源不可见即不存在」的口径，
 * 也不泄露某门店是「停用」还是「不存在」。
 */
// 只引类型：Request 用于读查询串 / 请求体，Response 用于读取 res.locals.auth。
import type { Request, Response } from 'express'

// 门店查询：findHotelRow 精确查一家；findFirstEnabledHotelRow 取首家启用门店（门户缺省值）。
import { findFirstEnabledHotelRow, findHotelRow } from '../db/hotels.ts'
// 从 res.locals 取已认证身份（必须在 requireStaff 之后调用）。
import { getAuth } from './auth.ts'
// 统一错误工厂：门店不存在或已停用统一抛 404 NOT_FOUND。
import { errors } from './errors.ts'

/**
 * 门店范围解析。
 *
 * 管理接口统一用 resolveHotelId：普通角色只能用所属门店（传入的 hotelId 一律忽略），
 * ops_admin 可以通过查询串或请求体的 hotelId 切换到其它门店。
 * 校验门店存在，避免把不存在的 id 当成空数据静默返回。
 *
 * 停用门店（`enabled = false`）不能再接单：
 * - 公开接口（resolvePublicHotelId）显式指向停用门店返回 404；
 * - 管理写接口用 resolveWritableHotelId，指向停用门店一律 404；
 * - 管理读接口仍用 resolveHotelId，`ops_admin` 可以读停用门店的历史数据用于对账。
 */

/** 从查询串或请求体读取 hotelId；非字符串（数组、对象、数字）一律视为未提供。 */
// 参数 req：当前请求。返回：去空白后的 hotelId，或 undefined（未提供 / 类型不合法）。
// 只接受字符串：express 会把 ?hotelId=a&hotelId=b 解析成数组，JSON 里也可能是对象或数字；
// 这些值不能作为门店 id 使用，一律按「未提供」处理（而不是报错），让调用方走默认门店分支。
function requestedHotelId(req: Request): string | undefined {
  // 查询串优先：管理端列表页习惯用 ?hotelId=xxx 切换当前门店。
  const query: unknown = (req.query as Record<string, unknown> | undefined)?.hotelId
  // 只接受非空字符串；trim 后为空视为未提供。
  if (typeof query === 'string' && query.trim() !== '') {
    // 返回规范化后的查询串值。
    return query.trim()
  }
  // 查询串没给时再看请求体（写接口习惯把 hotelId 放在 JSON body 里）。
  const body: unknown = req.body
  // body 为 null 或非对象（字符串 / 数组等）时无法取字段。
  if (body === null || typeof body !== 'object') {
    // 视为未提供。
    return undefined
  }
  // 从请求体取 hotelId；类型同样是 unknown，需要显式收窄。
  const value = (body as Record<string, unknown>).hotelId
  // 与查询串口径一致：只接受非空字符串。
  if (typeof value === 'string' && value.trim() !== '') {
    // 返回规范化后的请求体值。
    return value.trim()
  }
  // 两处都没有合法值。
  return undefined
}

/** 解析本次请求的数据范围门店。须在 requireStaff 之后调用。 */
// 参数 res：用于 getAuth（须在 requireStaff 之后）；req：用于读取 hotelId 参数。
// 返回：本次请求生效的 hotel_id —— 后续所有 SQL 都必须带上它做租户隔离。
// 异常：ops_admin 指定了不存在的门店 → 404；普通角色永远不会因外部传参而抛错（参数被忽略）。
export function resolveHotelId(res: Response, req: Request): string {
  // 取当前员工身份（未认证会抛 401）。
  const auth = getAuth(res)
  // 非 ops_admin：数据作用域被硬锁定为自己所属门店。
  if (auth.staff.role !== 'ops_admin') {
    // 直接返回本店；外部传入的 hotelId 一律忽略，这是防越权的关键一行。
    return auth.staff.hotelId
  }
  // ops_admin 可以切换门店：读取请求里指定的 hotelId。
  const requested = requestedHotelId(req)
  // 未指定：回到自己所属门店，保证行为可预期。
  if (requested === undefined) {
    // 使用默认门店。
    return auth.staff.hotelId
  }
  // 校验目标门店真实存在，避免把不存在的 id 当成「空数据」静默返回，掩盖前端传参错误。
  if (findHotelRow(requested) === undefined) {
    // 门店不存在 → 404。
    throw errors.notFound('未找到该门店')
  }
  // 存在：返回请求指定的门店。
  return requested
}

/**
 * 断言门店存在且处于启用状态，否则 404。
 *
 * 用 404 而不是 409：停用门店对写接口而言「不可见」，与跨店资源一律 404 的口径一致，
 * 也不泄露该门店是停用还是不存在。
 */
// 参数 hotelId：待校验门店。通过时返回 void；门店不存在或 enabled = 0 时抛 404 NOT_FOUND。
// 副作用：只读查询。供写接口在落库前把关，是「不往停用门店写数据」的最后一道门。
export function assertHotelWritable(hotelId: string): void {
  // 查门店行。
  const row = findHotelRow(hotelId)
  // 不存在，或存在但已停用（SQLite 无布尔类型，用 0/1 表示）。
  if (row === undefined || row.enabled !== 1) {
    // 两种情况都回 404，不区分，避免探测门店是否被停用。
    throw errors.notFound('未找到该门店')
  }
}

/**
 * 写接口的门店范围解析：先按 resolveHotelId 拿到门店，再断言它可写。
 *
 * - `ops_admin` 显式指定停用门店 → 404（读接口仍可查）；
 * - 普通角色所属门店被停用 → 404（本店已不能接单）。
 * `PATCH /admin/hotels/:id` 不能用它：停用门店必须还能被重新启用。
 */
// 参数同 resolveHotelId；返回：可写的门店 id。
// 顺序很重要：先解析作用域（决定「看哪家店」），再断言可写（决定「能不能动它」）。
export function resolveWritableHotelId(res: Response, req: Request): string {
  // 第一步：确定作用域门店（含 ops_admin 的切换逻辑）。
  const hotelId = resolveHotelId(res, req)
  // 第二步：停用门店不允许任何写入（也覆盖「本店员工所属门店被停用」的情形）。
  assertHotelWritable(hotelId)
  // 返回校验通过的门店 id，调用方直接把它写进 INSERT / UPDATE 的 hotel_id。
  return hotelId
}

/** 公开接口的门店解析：缺省取首家启用门店，保证门户原有调用不变。 */
// 参数 raw：门户请求里的 hotelId（URL / 查询串，可能为空）。返回：可对外展示的启用门店 id。
// 异常：指定门店不存在或已停用 → 404；系统内一家启用门店都没有 → 404。
// 缺省行为很关键：门户的老调用不带 hotelId，必须仍能拿到「首家启用门店」，保持向后兼容。
export function resolvePublicHotelId(raw: string | undefined): string {
  // 显式指定了非空门店 id。
  if (raw !== undefined && raw.trim() !== '') {
    // 规范化（去首尾空白）。
    const id = raw.trim()
    // 查门店，确认其存在。
    const row = findHotelRow(id)
    // 停用门店不再对外展示，按不存在处理
    // 不存在或已停用：对外一律当不存在处理（停用门店不再展示，也不泄露其存在）。
    if (row === undefined || row.enabled !== 1) {
      // 404：与「跨店资源一律 404」的口径一致。
      throw errors.notFound('未找到该门店')
    }
    // 合法且启用：采用请求指定的门店。
    return id
  }
  // 未指定：取首家启用门店作为默认（排序规则由 db/hotels.ts 保证稳定）。
  const first = findFirstEnabledHotelRow()
  // 一家启用门店都没有：门户没有任何可展示内容。
  if (first === undefined) {
    // 用 404 表达「暂无可查询的门店」，前端可提示运营去后台启用门店。
    throw errors.notFound('暂无可查询的门店')
  }
  // 返回默认门店 id。
  return first.id
}
