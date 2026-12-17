/**
 * 房型管理（酒店产品的基本单元：房价、容量、币种与图片都挂在房型上）。
 *
 * 五个端点：
 * - GET   /room-types         分页列表（前台 / 经理 / 运维都可看）；
 * - POST  /room-types         新建房型（经理及以上）；
 * - PATCH /room-types/:id     编辑房型（经理及以上），含「有在途订单不能停用」护栏；
 * - GET   /room-types/export  导出 CSV（按门店范围）；
 * - POST  /room-types/import  导入 CSV（支持 dryRun 预检）。
 *
 * 关键业务规则：
 * - 房型名称在**门店内**唯一（跨店可以同名），改名撞名返回 409 DUPLICATE_RESOURCE；
 * - 房型停用前必须没有 `reserved` / `checked_in` 的预订，否则已售出的库存无处安置；
 * - 房价以「整数分」存储，避免浮点误差；币种是房型自己的计价币种，报表会折算到门店本币。
 */
// randomUUID：新建房型时生成主键。
import { randomUUID } from 'node:crypto'
// Router：本模块的子路由实例。
import { Router } from 'express'
// z：请求体 / 查询参数校验。
import { z } from 'zod'

// requirePermission：读用 roomType:view，写用 roomType:manage。
import { requirePermission } from '../../http/auth.ts'
// errors：构造 404 / 409 业务错误。
import { errors } from '../../http/errors.ts'
// resolveHotelId：只读作用域；resolveWritableHotelId：写作用域（停用门店 404）。
import { resolveHotelId, resolveWritableHotelId } from '../../http/scope.ts'
// parseWith：schema 校验，失败抛 400。
import { parseWith } from '../../http/validation.ts'
// getDb：执行 SQL 的连接。
import { getDb } from '../../db/index.ts'
// nowIso：创建 / 更新时间戳。
import { nowIso } from '../../lib/date.ts'
// toAdminRoomType：表行 → 后台 DTO（含 amenities / imageUrls 的解析）。
import { toAdminRoomType } from '../shared/mappers.ts'
// RoomTypeRow：房型表行类型（仅类型导入）。
import type { RoomTypeRow } from '../shared/mappers.ts'
import {
  // centsSchema：金额（整数分）校验。
  centsSchema,
  // currencySchema：三位大写币种校验。
  currencySchema,
  // hotelScopeShape：hotelId 参数（仅 ops_admin 生效）。
  hotelScopeShape,
  // idParamsSchema：:id 路径参数校验。
  idParamsSchema,
  // nonEmptyTextSchema：非空文本（名称 / 床型）。
  nonEmptyTextSchema,
  // paginationSchema：page / pageSize 定义。
  paginationSchema,
  // toPagination：分页参数 → page / pageSize / offset。
  toPagination,
} from '../shared/schemas.ts'
import {
  // importRoomTypes：执行 CSV 导入（含 dryRun 回滚实现）。
  importRoomTypes,
  // parseRoomTypeCsv：解析并校验 CSV 表头 / 行结构。
  parseRoomTypeCsv,
  // roomTypesCsv：把房型行序列化成 CSV。
  roomTypesCsv,
} from './room-types-io.service.ts'
// ImportResult：导入统计结果类型（仅类型标注）。
import type { ImportResult } from './room-types-io.service.ts'

/**
 * 字符串列表字段（设施 / 图片地址）的校验器工厂。
 * 每项非空且不超过 120 字符，整体数量由 maxItems 控制，
 * 避免一次请求塞进几千个 URL 把响应体和详情页拖死。
 */
// 返回一个可复用的 zod 数组 schema；用工厂是为了让不同字段有各自的 maxItems。
const textListSchema = (maxItems: number) =>
  z
    // 元素：去空白后非空，长度 <= 120。
    .array(z.string().trim().min(1, '不能为空').max(120, '单项内容过长'))
    // 数量上限：设施 50 项、图片 20 张（见调用处）。
    .max(maxItems, '数量过多')

/**
 * 新建房型的字段定义。
 * 严格模式：未知字段一律 400，避免调用方以为传了参数却没生效。
 */
const createRoomTypeSchema = z.strictObject({
  // 名称：门店内唯一，也是前台识别房型的主要标签。
  name: nonEmptyTextSchema,
  // 床型：如「大床」「双床」，纯展示字段但必填。
  bedType: nonEmptyTextSchema,
  // 可住人数：1~20，下单时会与 guestCount 比较。
  capacity: z.number().int('容量必须为整数').min(1, '容量至少为 1').max(20, '容量不能超过 20'),
  // 房价（整数分/晚）：非负整数，避免小数误差。
  nightlyRateCents: centsSchema,
  // 计价币种：可为任意受支持币种，报表会按汇率折算到门店本币。
  currency: currencySchema,
  // 启用状态：停用的房型不能接新预订（历史预订仍可入住 / 退房）。
  enabled: z.boolean(),
  // 描述：可省略，入库时以空串兜底。
  description: z.string().max(1000, '描述不能超过 1000 字').optional(),
  // 设施列表：可省略，最多 50 项。
  amenities: textListSchema(50).optional(),
  // 图片地址列表：可省略，最多 20 张。
  imageUrls: textListSchema(20).optional(),
  // 门店范围参数。
  ...hotelScopeShape,
})

// 编辑用 schema：全部字段可选（PATCH 语义），只更新请求里出现的字段。
const updateRoomTypeSchema = createRoomTypeSchema.partial()

// 列表查询：只支持门店范围与分页，房型数量有限，不需要额外筛选。
const listQuerySchema = z.strictObject({
  // 门店范围参数。
  ...hotelScopeShape,
  // 分页参数。
  ...paginationSchema.shape,
})

/** 导出固定为 CSV：`format` 可省略，传其它值按未支持的参数处理（400）。 */
// 允许前端复用列表查询串（列表还带分页参数，导出端点不声明它们，多传会 400 —— 这是刻意收紧）。
const exportQuerySchema = z.strictObject({
  // 门店范围参数：导出范围与列表一致。
  ...hotelScopeShape,
  // 只支持 csv；缺省也按 csv 处理。
  format: z.literal('csv').optional(),
})

/**
 * 导入请求体。`content` 是整份 CSV 文本（含表头），`dryRun` 只校验不落库。
 * 未声明的字段一律 400，避免调用方以为传了参数却没生效。
 */
const importBodySchema = z.strictObject({
  // 必须显式声明格式，为将来支持 xlsx 留出扩展位（当前只接受 csv）。
  format: z.literal('csv'),
  // CSV 原文：非空，具体结构与内容校验交给 parseRoomTypeCsv。
  content: z.string().min(1, '请提供 CSV 内容'),
  // 是否只预检：true 时全部写入在事务内执行完后回滚，返回真实的统计结果。
  dryRun: z.boolean().optional(),
  // 门店范围参数。
  ...hotelScopeShape,
})

/**
 * 房型名称在门店内唯一（见 005 迁移的 UNIQUE (hotel_id, name)）。
 * 不同门店可以有同名房型，跨店重复不再算冲突。
 */
// exceptId 用于编辑场景排除自身，避免「不改名也报重名」。
function roomTypeNameTaken(name: string, hotelId: string, exceptId?: string): boolean {
  // id <> ? 配合 exceptId ?? ''：不传 exceptId 时用空串，不会误排除任何行。
  const row = getDb()
    // 按 (门店, 名称) 查询本店同名房型
    .prepare('SELECT id FROM room_types WHERE hotel_id = ? AND name = ? AND id <> ?')
    // 查询结果可能为空（名称未被占用）
    .get(hotelId, name, exceptId ?? '') as { id: string } | undefined
  // 查到行说明同名房型已存在。
  return row !== undefined
}

/**
 * 该房型当前未完成的预订数（reserved + checked_in）。
 * 用于停用护栏：还有客人要住 / 正在住的房型不能直接下架。
 */
function activeReservationCount(roomTypeId: string): number {
  // 只统计在途状态：已退房 / 已取消不计。
  const row = getDb()
    // 统计该房型上的在途预订数
    .prepare(
      `SELECT COUNT(*) AS count FROM reservations
        WHERE room_type_id = ? AND status IN ('reserved', 'checked_in')`,
    )
    // 取 count 作为结果
    .get(roomTypeId) as { count: number }
  // 返回计数（> 0 即不能停用）。
  return row.count
}

/** 按 id 读取房型并校验门店归属；跨店与不存在同样返回 404。 */
// 单点收口：所有需要「按 id 操作房型」的地方都走这里，避免漏掉门店校验。
function loadRoomType(id: string, hotelId: string): RoomTypeRow {
  // 按主键查整行。
  const row = getDb().prepare('SELECT * FROM room_types WHERE id = ?').get(id) as
    | RoomTypeRow
    | undefined
  // 不存在或属于别家门店：统一 404，不泄露存在性。
  if (!row || row.hotel_id !== hotelId) {
    // 不存在或跨店：统一 404，不泄露存在性
    throw errors.notFound('未找到该房型')
  }
  // 返回属于当前门店的房型行。
  return row
}

/** 房型管理：查看对全部员工开放，维护仅经理与运维管理员。 */
// 子路由实例：由 admin 聚合路由挂载。
export const adminRoomTypesRouter: Router = Router()

// GET /room-types：分页列表。权限码 roomType:view。
adminRoomTypesRouter.get('/room-types', requirePermission('roomType:view'), (req, res) => {
  // 校验门店范围与分页参数。
  const query = parseWith(listQuerySchema, req.query)
  // 分页换算。
  const { page, pageSize, offset } = toPagination(query)
  // 门店作用域：读操作不校验门店启用（可查停用门店的历史房型用于对账）。
  const hotelId = resolveHotelId(res, req)
  // 复用同一连接执行两次查询。
  const db = getDb()
  // 总数用于分页器。
  const total = (
    // 统计本店房型总数
    db.prepare('SELECT COUNT(*) AS count FROM room_types WHERE hotel_id = ?').get(hotelId) as {
      // 房型数量。
      count: number
    }
  ).count
  // 当前页数据：按名称升序，便于前台按字母 / 拼音浏览。
  const rows = db
    // 当前页查询：按名称升序，便于前台按字母 / 拼音浏览
    .prepare(
      'SELECT * FROM room_types WHERE hotel_id = ? ORDER BY name ASC, id ASC LIMIT ? OFFSET ?',
    )
    // 参数：门店、pageSize、offset
    .all(hotelId, pageSize, offset) as unknown as RoomTypeRow[]
  // 映射成后台 DTO（含 amenities / imageUrls 的 JSON 解析）并返回统一列表结构。
  res.json({ items: rows.map(toAdminRoomType), total, page, pageSize })
})

// POST /room-types：新建房型。权限码 roomType:manage（经理及以上）。
adminRoomTypesRouter.post('/room-types', requirePermission('roomType:manage'), (req, res) => {
  // 校验请求体。
  const input = parseWith(createRoomTypeSchema, req.body)
  // 写作用域：停用门店不能新增房型（404）。
  const hotelId = resolveWritableHotelId(res, req)
  // 名称唯一性检查：提前拦下，给出 409 而不是让数据库抛唯一约束错误。
  if (roomTypeNameTaken(input.name, hotelId)) {
    // 名称已被占用：409
    throw errors.duplicateResource('房型名称已存在')
  }
  // 主键由服务端生成。
  const id = randomUUID()
  // 创建与更新时间同一时刻。
  const timestamp = nowIso()
  // 插入房型行。
  getDb()
    // 插入房型：列顺序固定
    .prepare(
      `INSERT INTO room_types (
         id, hotel_id, name, description, bed_type, capacity, amenities, image_urls,
         nightly_rate_cents, currency, enabled, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    // 逐参数绑定
    .run(
      // 主键与门店归属。
      id,
      // 门店归属
      hotelId,
      // 名称、描述（缺省为空串）、床型、容量。
      input.name,
      // 描述缺省为空串
      input.description ?? '',
      // 床型
      input.bedType,
      // 容量
      input.capacity,
      // 列表字段以 JSON 文本落库，缺省为空数组。
      JSON.stringify(input.amenities ?? []),
      // 图片地址缺省为空数组
      JSON.stringify(input.imageUrls ?? []),
      // 房价（整数分）与币种。
      input.nightlyRateCents,
      // 计价币种
      input.currency,
      // 布尔转 0/1。
      input.enabled ? 1 : 0,
      // 创建 / 更新时间。
      timestamp,
      // 创建时间（与 updated_at 相同）
      timestamp,
    )
  // 回读并返回 201 + DTO。
  res.status(201).json(toAdminRoomType(loadRoomType(id, hotelId)))
})

/**
 * 编辑房型：`Partial<RoomTypeInput>`，只改提供的字段。
 *
 * 两条业务护栏：
 * 1. 改名撞到本店其它房型 → 409 DUPLICATE_RESOURCE（门店内唯一）；
 * 2. 把启用的房型改成停用，但仍有 `reserved` / `checked_in` 的预订 → 409 INVALID_STATE，
 *    否则已售出的库存会失去归属（客人来了没有这个房型可住）。
 *    与 CSV 导入的停用校验同一口径。
 *
 * 注意：修改房价只影响之后的统计（报表按房型当前房价计算，见 reports.service）。
 */
adminRoomTypesRouter.patch(
  // 单条资源的修改路径。
  '/room-types/:id',
  // 写权限：经理及以上。
  requirePermission('roomType:manage'),
  // 编辑处理器：先校验冲突与护栏，再动态更新
  (req, res) => {
    // 校验路径参数。
    const { id } = parseWith(idParamsSchema, req.params)
    // 校验请求体（部分字段）。
    const input = parseWith(updateRoomTypeSchema, req.body)
    // 写作用域（停用门店 404）。
    const hotelId = resolveWritableHotelId(res, req)
    // 读既有行（同时完成门店归属校验）。
    const existing = loadRoomType(id, hotelId)

    // 改名冲突检查：只有「真的改名」时才需要查重（用 exceptId 排除自身）。
    if (
      // 只有真的改名才需要查重
      input.name !== undefined &&
      // 名称确实变了
      input.name !== existing.name &&
      // 且被本店其它房型占用
      roomTypeNameTaken(input.name, hotelId, id)
    ) {
      // 409：前端提示换一个名称。
      throw errors.duplicateResource('房型名称已存在')
    }
    // 停用护栏：从启用改为停用时，必须没有在途预订。
    if (input.enabled === false && existing.enabled === 1 && activeReservationCount(id) > 0) {
      // 停用护栏：该房型仍有在途预订
      throw errors.invalidState('该房型仍有未完成的预订或入住，不能停用')
    }

    // 动态 SET 片段：只拼请求里出现的字段。
    const assignments: string[] = []
    // 与占位符一一对应的参数数组。
    const params: Array<string | number> = []
    // 小工具：追加 `列 = ?` 与参数，减少重复与错位风险。
    const push = (column: string, value: string | number): void => {
      // 列名来自代码常量，值走占位符绑定。
      assignments.push(`${column} = ?`)
      // 值一律走占位符绑定
      params.push(value)
    }

    // 逐字段判断是否更新：undefined 表示本次不改该字段。
    if (input.name !== undefined) push('name', input.name)
    // 描述：未传则不改
    if (input.description !== undefined) push('description', input.description)
    // 床型：未传则不改
    if (input.bedType !== undefined) push('bed_type', input.bedType)
    // 容量：未传则不改
    if (input.capacity !== undefined) push('capacity', input.capacity)
    // 列表字段需序列化成 JSON 文本再入库。
    if (input.amenities !== undefined) push('amenities', JSON.stringify(input.amenities))
    // 图片地址：序列化成 JSON 文本
    if (input.imageUrls !== undefined) push('image_urls', JSON.stringify(input.imageUrls))
    // 房价（整数分）
    if (input.nightlyRateCents !== undefined) push('nightly_rate_cents', input.nightlyRateCents)
    // 计价币种
    if (input.currency !== undefined) push('currency', input.currency)
    // 布尔转 0/1。
    if (input.enabled !== undefined) push('enabled', input.enabled ? 1 : 0)

    // 有实际变更才执行 UPDATE，避免无意义的写入。
    if (assignments.length > 0) {
      // 刷新 updated_at，反映最后一次真实修改。
      push('updated_at', nowIso())
      // 按主键定位单条房型。
      getDb()
        // 按主键更新单条房型记录
        .prepare(`UPDATE room_types SET ${assignments.join(', ')} WHERE id = ?`)
        // 参数：SET 值 → id
        .run(...params, id)
    }
    // 回读并返回最新 DTO。
    res.json(toAdminRoomType(loadRoomType(id, hotelId)))
  },
)

/**
 * 房型导出。
 * 范围与列表一致（resolveHotelId），列固定、金额为整数分、`amenities` / `imageUrls`
 * 用 `|` 连接；`text/csv; charset=utf-8` 且带 BOM，便于 Excel 正确识别中文。
 */
adminRoomTypesRouter.get('/room-types/export', requirePermission('roomType:view'), (req, res) => {
  // 校验查询参数（只允许 hotelId 与 format=csv）。
  parseWith(exportQuerySchema, req.query, '查询条件有误，请检查后重试')
  // 门店作用域：与列表一致，确保导出的就是页面上看到的那批数据。
  const hotelId = resolveHotelId(res, req)
  // 全量取回（导出不分页），排序与列表一致。
  const rows = getDb()
    // 导出取全量（不分页），排序与列表一致
    .prepare('SELECT * FROM room_types WHERE hotel_id = ? ORDER BY name ASC, id ASC')
    // 参数：门店
    .all(hotelId) as unknown as RoomTypeRow[]

  // CSV 响应类型（带 charset 防中文乱码）。
  res.setHeader('Content-Type', 'text/csv; charset=utf-8')
  // 固定文件名：导出的文件可以直接改完再导入，形成闭环。
  res.setHeader('Content-Disposition', 'attachment; filename="room-types.csv"')
  // 序列化并发送（列顺序由 ROOM_TYPE_CSV_COLUMNS 固定）。
  res.send(roomTypesCsv(rows))
})

/**
 * 房型导入：`{ format: 'csv', content, dryRun? }`。
 *
 * 逐行校验，非法行只跳过自身并记入 `errors`；正式导入在一个事务内完成，
 * `dryRun` 用事务回滚实现，两者统计口径一致。导入本身是写请求，
 * 成功与否的审计口径沿用审计中间件（成功记一条写操作）。
 */
adminRoomTypesRouter.post('/room-types/import', requirePermission('roomType:manage'), (req, res) => {
  // 校验请求体：必须有 content，format 只能是 csv。
  const input = parseWith(importBodySchema, req.body, '请检查导入内容')
  // 写作用域：停用门店不能导入（404）。
  const hotelId = resolveWritableHotelId(res, req)
  // 先做结构校验（表头 / 行数）：结构不对整单 400，不进入逐行处理。
  const parsed = parseRoomTypeCsv(input.content)
  // 执行导入：dryRun 缺省为 false（正式导入）。
  const result: ImportResult = importRoomTypes(hotelId, parsed, input.dryRun ?? false)
  // 返回统计结果：created / updated / skipped / errors。
  res.json(result)
})
