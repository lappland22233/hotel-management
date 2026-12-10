import { randomUUID } from 'node:crypto'

import { Router } from 'express'
import { z } from 'zod'

import { getAuth, requirePermission } from '../../http/auth.ts'
import { errors } from '../../http/errors.ts'
import { parseWith } from '../../http/validation.ts'
import { getDb } from '../../db/index.ts'
import { findHotel, findHotelRow, listHotels } from '../../db/hotels.ts'
import { nowIso } from '../../lib/date.ts'
import { toHotel } from '../shared/mappers.ts'
import type { Hotel, HotelRow } from '../shared/mappers.ts'
import { currencySchema, idParamsSchema, nonEmptyTextSchema } from '../shared/schemas.ts'

/**
 * 门店列表与维护。
 * 普通员工只看到所属门店，用于后台展示门店名与币种；
 * ops_admin 看到全部门店，作为 `hotelId` 切换的数据来源。
 * 新建与编辑仅运维管理员（`hotel:manage`）。
 */
export const adminHotelsRouter: Router = Router()

/** `Intl.DateTimeFormat` 能否接受该时区：能接受才是有效的 IANA 时区。 */
function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: value }).format(new Date())
    return true
  } catch {
    return false
  }
}

const timeZoneSchema = z
  .string()
  .trim()
  .min(1, '请填写时区')
  .max(100, '时区过长')
  .refine(isValidTimeZone, '时区必须是有效的 IANA 时区，例如 Asia/Shanghai')

/**
 * 门店写入字段。
 * `address` 可省略（默认空串），其余字段必填且严格校验：未知字段一律 400，
 * 避免调用方以为传了参数却没生效。
 */
const createHotelSchema = z.strictObject({
  name: nonEmptyTextSchema,
  address: z.string().trim().max(500, '地址不能超过 500 个字符').optional(),
  timeZone: timeZoneSchema,
  currency: currencySchema,
  enabled: z.boolean(),
})

const updateHotelSchema = createHotelSchema.partial()

/** 按 id 读取门店行；不存在返回 404。 */
function loadHotelRow(id: string): HotelRow {
  const row = findHotelRow(id)
  if (row === undefined) {
    throw errors.notFound('未找到该门店')
  }
  return row
}

/** 除该门店外是否还有启用中的门店：用于拦住「停用最后一家门店」。 */
function hasOtherEnabledHotel(id: string): boolean {
  const row = getDb()
    .prepare('SELECT COUNT(*) AS count FROM hotels WHERE enabled = 1 AND id <> ?')
    .get(id) as { count: number }
  return row.count > 0
}

/**
 * 该门店是否还有在途订单（`reserved` / `checked_in`）。
 *
 * 停用门店后不能再办理入住，但已售出的订单仍要靠员工退房或取消来结清；
 * 若放行停用，这些订单会卡在「门店已停用、写接口 404」的死角里，
 * 所以停用前必须先结清。
 */
function hasActiveStay(hotelId: string): boolean {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS count FROM reservations
        WHERE hotel_id = ? AND status IN ('reserved', 'checked_in')`,
    )
    .get(hotelId) as { count: number }
  return row.count > 0
}

adminHotelsRouter.get('/hotels', requirePermission('hotel:view'), (_req, res) => {
  const auth = getAuth(res)
  if (auth.staff.role === 'ops_admin') {
    res.json({ items: listHotels() })
    return
  }
  const own = findHotel(auth.staff.hotelId)
  if (own === undefined) {
    throw errors.notFound('未找到所属门店')
  }
  res.json({ items: [own] })
})

/**
 * 新建门店：`id` 由服务端生成，返回 201 `Hotel`。
 * 新门店的时区与币种立即生效；币种变更不会回溯已记录的历史金额（见 PATCH 注释）。
 */
adminHotelsRouter.post('/hotels', requirePermission('hotel:manage'), (req, res) => {
  const input = parseWith(createHotelSchema, req.body, '请检查门店信息')
  const id = randomUUID()
  const timestamp = nowIso()
  getDb()
    .prepare(
      `INSERT INTO hotels (id, name, address, time_zone, currency, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.name,
      input.address ?? '',
      input.timeZone,
      input.currency,
      input.enabled ? 1 : 0,
      timestamp,
      timestamp,
    )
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
adminHotelsRouter.patch('/hotels/:id', requirePermission('hotel:manage'), (req, res) => {
  const { id } = parseWith(idParamsSchema, req.params)
  const input = parseWith(updateHotelSchema, req.body, '请检查门店信息')
  const existing = loadHotelRow(id)

  if (input.enabled === false && existing.enabled === 1) {
    if (!hasOtherEnabledHotel(id)) {
      throw errors.invalidState('至少需要保留一家启用门店，不能停用最后一家门店')
    }
    if (hasActiveStay(id)) {
      throw errors.invalidState('该门店仍有未完成的预订或入住，请先结清后再停用')
    }
  }

  const assignments: string[] = []
  const params: Array<string | number> = []
  const push = (column: string, value: string | number): void => {
    assignments.push(`${column} = ?`)
    params.push(value)
  }

  if (input.name !== undefined) push('name', input.name)
  if (input.address !== undefined) push('address', input.address)
  if (input.timeZone !== undefined) push('time_zone', input.timeZone)
  if (input.currency !== undefined) push('currency', input.currency)
  if (input.enabled !== undefined) push('enabled', input.enabled ? 1 : 0)

  if (assignments.length > 0) {
    push('updated_at', nowIso())
    getDb()
      .prepare(`UPDATE hotels SET ${assignments.join(', ')} WHERE id = ?`)
      .run(...params, id)
  }

  const updated: Hotel = toHotel(loadHotelRow(id))
  res.json(updated)
})
