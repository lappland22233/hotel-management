/**
 * 门店（酒店）列表与维护。
 *
 * 系统是**多门店**架构：几乎每张业务表都带 hotel_id，员工的酒店归属决定其数据可见范围。
 * 本模块提供：
 * - GET   /hotels     门店列表（普通员工只看本店，运维管理员看全部，作为切店的数据来源）；
 * - POST  /hotels     新建门店（仅运维管理员）；
 * - PATCH /hotels/:id 编辑门店（仅运维管理员），含「不能停用最后一家」「有在途订单不能停用」两条业务护栏。
 *
 * 门店的时区决定「今天」的算法（房态、报表、入住窗口都用门店时区），
 * 门店的币种决定金额的记账口径，因此这两个字段的校验格外严格。
 */
// randomUUID：门店主键由服务端生成，避免可预测的 id 被枚举。
import { randomUUID } from 'node:crypto'

// Router：本模块的子路由实例。
import { Router } from 'express'
// z：请求体与参数校验。
import { z } from 'zod'

// getAuth：读取当前登录员工（用于按角色裁剪可见门店）；requirePermission：RBAC 校验。
import { getAuth, requirePermission } from '../../http/auth.ts'
// errors：构造 404 / 409 等标准业务错误。
import { errors } from '../../http/errors.ts'
// parseWith：schema 校验，失败时抛 400。
import { parseWith } from '../../http/validation.ts'
// getDb：直接执行 SQL 的连接（本模块的停用护栏需要聚合查询）。
import { getDb } from '../../db/index.ts'
// 门店数据访问层：findHotel 单店 DTO、findHotelRow 单店行、listHotels 全量 DTO 列表。
import { findHotel, findHotelRow, listHotels } from '../../db/hotels.ts'
// nowIso：创建 / 更新时间戳的统一格式。
import { nowIso } from '../../lib/date.ts'
// toHotel：数据库行 → 对外 DTO 的映射函数。
import { toHotel } from '../shared/mappers.ts'
// Hotel / HotelRow：对外 DTO 与表行类型，仅用于类型标注。
import type { Hotel, HotelRow } from '../shared/mappers.ts'
// currencySchema：三位大写币种校验；idParamsSchema：:id 参数校验；nonEmptyTextSchema：非空文本。
import { currencySchema, idParamsSchema, nonEmptyTextSchema } from '../shared/schemas.ts'

/**
 * 门店列表与维护。
 * 普通员工只看到所属门店，用于后台展示门店名与币种；
 * ops_admin 看到全部门店，作为 `hotelId` 切换的数据来源。
 * 新建与编辑仅运维管理员（`hotel:manage`）。
 */
// 子路由实例：路径为绝对路径（/hotels），由 admin 聚合路由挂载。
export const adminHotelsRouter: Router = Router()

/** `Intl.DateTimeFormat` 能否接受该时区：能接受才是有效的 IANA 时区。 */
// 不维护时区白名单，而是让运行时的 ICU 数据做权威判断，避免白名单过期。
function isValidTimeZone(value: string): boolean {
  // 用该时区格式化一次当前时间，非法时区会抛 RangeError
  try {
    // 尝试用该时区格式化一次当前时间：非法时区会抛 RangeError。
    new Intl.DateTimeFormat('en-CA', { timeZone: value }).format(new Date())
    // 没抛错即视为合法时区。
    return true
  // 抛错即说明不是合法的 IANA 时区名
  } catch {
    // 抛错说明不是有效的 IANA 时区名（如 Asia/Shanghai 之外的自造名字）。
    return false
  }
}

// 时区字段校验：先确保非空、长度合理，再交给 isValidTimeZone 做真实性判断。
const timeZoneSchema = z
  // 必须是字符串。
  .string()
  // 去掉首尾空格，避免 " Asia/Shanghai" 这类不可见差异导致时区失效。
  .trim()
  // 非空：门店必须有时区，否则「今天」无法计算。
  .min(1, '请填写时区')
  // 长度上限：IANA 时区名最长不会超过 100 字符，超长直接拒绝。
  .max(100, '时区过长')
  // 真实性校验，并在错误文案里给出示例，降低运维填错的概率。
  .refine(isValidTimeZone, '时区必须是有效的 IANA 时区，例如 Asia/Shanghai')

/**
 * 门店写入字段。
 * `address` 可省略（默认空串），其余字段必填且严格校验：未知字段一律 400，
 * 避免调用方以为传了参数却没生效。
 */
// 新建门店的完整字段集；strictObject 会拒绝任何未声明字段（防止拼写错误被静默忽略）。
const createHotelSchema = z.strictObject({
  // 门店名称：非空文本，用于后台顶栏展示与报表标题。
  name: nonEmptyTextSchema,
  // 门店地址：可省略，入库时以空串兜底。
  address: z.string().trim().max(500, '地址不能超过 500 个字符').optional(),
  // 门店时区：决定「今天」的算法（房态、报表区间、提前入住判断都依赖它）。
  timeZone: timeZoneSchema,
  // 门店本币：金额的记账口径，报表的 totalCents 就是这个币种的分。
  currency: currencySchema,
  // 是否启用：停用门店后其所有写接口返回 404，只能查历史数据对账。
  enabled: z.boolean(),
})

// 编辑用 schema：所有字段可选（PATCH 语义），只更新请求里出现过的字段。
const updateHotelSchema = createHotelSchema.partial()

/** 按 id 读取门店行；不存在返回 404。 */
// 返回「行」而不是 DTO：编辑逻辑需要判断 enabled 等原始数值字段。
function loadHotelRow(id: string): HotelRow {
  // 按主键查询门店。
  const row = findHotelRow(id)
  // 不存在则 404 —— 门店是几乎所有资源的根，找不到就不能继续。
  if (row === undefined) {
    // 门店不存在：404，而不是返回空数据让前端无从判断
    throw errors.notFound('未找到该门店')
  }
  // 返回原始行。
  return row
}

/** 除该门店外是否还有启用中的门店：用于拦住「停用最后一家门店」。 */
// 统计口径与门户/登录页一致：只要还有一家 enabled=1 的门店，公开查询就有数据可用。
function hasOtherEnabledHotel(id: string): boolean {
  // COUNT(*) 只关心「有没有」，因此取 count > 0 即可，不必取明细行。
  const row = getDb()
    // 统计除该门店外仍处于启用状态的门店数
    .prepare('SELECT COUNT(*) AS count FROM hotels WHERE enabled = 1 AND id <> ?')
    // 取 count 判断是否还有其它启用门店
    .get(id) as { count: number }
  // 大于 0 表示停用当前门店后仍有可用门店。
  return row.count > 0
}

/**
 * 该门店是否还有在途订单（`reserved` / `checked_in`）。
 *
 * 停用门店后不能再办理入住，但已售出的订单仍要靠员工退房或取消来结清；
 * 若放行停用，这些订单会卡在「门店已停用、写接口 404」的死角里，
 * 所以停用前必须先结清。
 */
// 注意：cancel / check-out 两个动作刻意放开了「门店启用」校验，正是为了给这里留出收尾出口。
function hasActiveStay(hotelId: string): boolean {
  // 在途 = 待入住（reserved）+ 在住（checked_in）两种状态。
  const row = getDb()
    // 统计该门店的在途订单（待入住 + 在住）
    .prepare(
      `SELECT COUNT(*) AS count FROM reservations
        WHERE hotel_id = ? AND status IN ('reserved', 'checked_in')`,
    )
    // 取 count 判断是否还有未结清订单
    .get(hotelId) as { count: number }
  // 大于 0 表示还有未结清的订单，不能停用。
  return row.count > 0
}

// GET /hotels：门店列表。权限码 hotel:view（全体后台员工都需要的上下文数据）。
adminHotelsRouter.get('/hotels', requirePermission('hotel:view'), (_req, res) => {
  // 取当前登录员工，按角色决定可见范围。
  const auth = getAuth(res)
  // 运维管理员需要全部门店作为「切换门店」的候选列表。
  if (auth.staff.role === 'ops_admin') {
    // 返回全部门店（含停用的，前端据此标注状态）。
    res.json({ items: listHotels() })
    // 提前返回，避免继续走到「只看本店」的分支。
    return
  }
  // 其他角色只看自己所属门店：后台顶栏的门店名与币种由此而来。
  const own = findHotel(auth.staff.hotelId)
  // 所属门店查不到（被删除等异常情况）时 404，而不是返回空列表让前端无从判断。
  if (own === undefined) {
    // 所属门店缺失（被删除等异常）：404 而不是返回空列表
    throw errors.notFound('未找到所属门店')
  }
  // 单元素数组：保持与运维管理员相同的响应结构，前端无需分支处理。
  res.json({ items: [own] })
})

/**
 * 新建门店：`id` 由服务端生成，返回 201 `Hotel`。
 * 新门店的时区与币种立即生效；币种变更不会回溯已记录的历史金额（见 PATCH 注释）。
 */
// 权限码 hotel:manage：新建门店属于平台级操作，只有运维管理员拥有。
adminHotelsRouter.post('/hotels', requirePermission('hotel:manage'), (req, res) => {
  // 校验请求体；第二个参数是错误总提示。
  const input = parseWith(createHotelSchema, req.body, '请检查门店信息')
  // 主键：服务端生成，客户端不能指定（避免与已有门店冲突或猜测 id）。
  const id = randomUUID()
  // 创建与更新时间取同一时刻：新建记录两者相同是预期行为。
  const timestamp = nowIso()
  // 写入门店行。
  getDb()
    // 插入门店：列顺序固定，enabled 以 0/1 存储
    .prepare(
      // 列顺序固定；enabled 以 0/1 存储（sqlite 无布尔类型）。
      `INSERT INTO hotels (id, name, address, time_zone, currency, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    // 逐参数绑定
    .run(
      // 主键由服务端生成
      id,
      // 名称（已校验非空）。
      input.name,
      // 地址缺省为空串：允许门店暂不填地址，但列保持非空语义。
      input.address ?? '',
      // 时区（已校验为合法 IANA 时区）。
      input.timeZone,
      // 本币（三位大写），决定该店所有金额的记账口径。
      input.currency,
      // 布尔转 0/1 存储。
      input.enabled ? 1 : 0,
      // created_at 与 updated_at 同为当前时间。
      timestamp,
      // 创建时间（与 updated_at 取同一时刻）
      timestamp,
    )
  // 回读数据库中的行再映射成 DTO：保证响应字段与落库结果完全一致（含默认值）。
  res.status(201).json(toHotel(loadHotelRow(id)))
})

/**
 * 编辑门店：`Partial<HotelInput>`，只改提供的字段。
 *
 * 停用最后一家启用门店返回 409 `INVALID_STATE`：门户与登录页都依赖「至少一家启用门店」，
 * 全部门店停用会让公开查询与门店选择无可用数据。
 *
 * 店内还有在途订单（`reserved` / `checked_in`）时同样 409 `INVALID_STATE`：
 * 停用后不能再办理入住，这些订单只能靠 `cancel` / `check-out` 结清
 * （这两个动作不要求门店启用），先让员工按流程收尾再停用。
 *
 * 修改 `currency` 只影响之后录入的金额（入库金额始终是录入时的门店本币整数分），
 * 已有预订、报表与历史账单不会按新币种回溯换算。
 *
 * 这里刻意**不做** `resolveWritableHotelId` 的停用校验：停用的门店必须还能被编辑，
 * 否则一旦停用就无法重新启用（其余写接口都要求门店处于启用状态）。
 */
// 权限码 hotel:manage：门店资料只允许运维管理员修改。
adminHotelsRouter.patch('/hotels/:id', requirePermission('hotel:manage'), (req, res) => {
  // 校验路径参数并取出门店 id。
  const { id } = parseWith(idParamsSchema, req.params)
  // 校验请求体（全部字段可选），未知字段直接 400。
  const input = parseWith(updateHotelSchema, req.body, '请检查门店信息')
  // 先确认门店存在（不存在则 404），并拿到当前的 enabled 值用于状态变化判断。
  const existing = loadHotelRow(id)

  // 只在「本次要把启用门店改成停用」时才做停用护栏；重复停用或启用操作无需校验。
  if (input.enabled === false && existing.enabled === 1) {
    // 护栏一：不能停用最后一家启用门店，否则门户与公开查询会无数据可用。
    if (!hasOtherEnabledHotel(id)) {
      // 护栏一：至少保留一家启用门店
      throw errors.invalidState('至少需要保留一家启用门店，不能停用最后一家门店')
    }
    // 护栏二：店内还有在途订单时不允许停用，避免订单被困在「门店已停用」的死角。
    if (hasActiveStay(id)) {
      // 护栏二：在途订单必须先结清再停用
      throw errors.invalidState('该门店仍有未完成的预订或入住，请先结清后再停用')
    }
  }

  // 动态 SET 片段：只把请求里出现的字段拼进 SQL，未提供的字段保持原值。
  const assignments: string[] = []
  // 与占位符一一对应的参数数组，顺序必须与 assignments 一致。
  const params: Array<string | number> = []
  // 小工具：追加一个 `列 = ?` 片段与对应参数，减少重复代码与顺序出错的可能。
  const push = (column: string, value: string | number): void => {
    // 列名来自代码常量，不是用户输入，因此直接内插是安全的。
    assignments.push(`${column} = ?`)
    // 值一律走占位符绑定。
    params.push(value)
  }

  // 逐字段判断「有传入才更新」：undefined 表示本次不修改该字段。
  if (input.name !== undefined) push('name', input.name)
  // 地址：可省略，未传则保持原值
  if (input.address !== undefined) push('address', input.address)
  // 时区：未传则保持原值
  if (input.timeZone !== undefined) push('time_zone', input.timeZone)
  // 本币：未传则保持原值
  if (input.currency !== undefined) push('currency', input.currency)
  // enabled 布尔转 0/1。
  if (input.enabled !== undefined) push('enabled', input.enabled ? 1 : 0)

  // 只有确实有字段要改时才执行 UPDATE，避免无意义的写事务与 updated_at 抖动。
  if (assignments.length > 0) {
    // 顺带刷新 updated_at，反映最后一次真实修改时间。
    push('updated_at', nowIso())
    // WHERE id = ? 精确定位单条门店记录。
    getDb()
      // 按主键更新单条门店记录
      .prepare(`UPDATE hotels SET ${assignments.join(', ')} WHERE id = ?`)
      // 参数顺序：SET 值 → id
      .run(...params, id)
  }

  // 回读并映射成 DTO 返回，保证响应反映落库后的真实状态。
  const updated: Hotel = toHotel(loadHotelRow(id))
  // 返回更新后的门店 DTO
  res.json(updated)
})
