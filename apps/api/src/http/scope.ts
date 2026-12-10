import type { Request, Response } from 'express'

import { findFirstEnabledHotelRow, findHotelRow } from '../db/hotels.ts'
import { getAuth } from './auth.ts'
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
function requestedHotelId(req: Request): string | undefined {
  const query: unknown = (req.query as Record<string, unknown> | undefined)?.hotelId
  if (typeof query === 'string' && query.trim() !== '') {
    return query.trim()
  }
  const body: unknown = req.body
  if (body === null || typeof body !== 'object') {
    return undefined
  }
  const value = (body as Record<string, unknown>).hotelId
  if (typeof value === 'string' && value.trim() !== '') {
    return value.trim()
  }
  return undefined
}

/** 解析本次请求的数据范围门店。须在 requireStaff 之后调用。 */
export function resolveHotelId(res: Response, req: Request): string {
  const auth = getAuth(res)
  if (auth.staff.role !== 'ops_admin') {
    return auth.staff.hotelId
  }
  const requested = requestedHotelId(req)
  if (requested === undefined) {
    return auth.staff.hotelId
  }
  if (findHotelRow(requested) === undefined) {
    throw errors.notFound('未找到该门店')
  }
  return requested
}

/**
 * 断言门店存在且处于启用状态，否则 404。
 *
 * 用 404 而不是 409：停用门店对写接口而言「不可见」，与跨店资源一律 404 的口径一致，
 * 也不泄露该门店是停用还是不存在。
 */
export function assertHotelWritable(hotelId: string): void {
  const row = findHotelRow(hotelId)
  if (row === undefined || row.enabled !== 1) {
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
export function resolveWritableHotelId(res: Response, req: Request): string {
  const hotelId = resolveHotelId(res, req)
  assertHotelWritable(hotelId)
  return hotelId
}

/** 公开接口的门店解析：缺省取首家启用门店，保证门户原有调用不变。 */
export function resolvePublicHotelId(raw: string | undefined): string {
  if (raw !== undefined && raw.trim() !== '') {
    const id = raw.trim()
    const row = findHotelRow(id)
    // 停用门店不再对外展示，按不存在处理
    if (row === undefined || row.enabled !== 1) {
      throw errors.notFound('未找到该门店')
    }
    return id
  }
  const first = findFirstEnabledHotelRow()
  if (first === undefined) {
    throw errors.notFound('暂无可查询的门店')
  }
  return first.id
}
