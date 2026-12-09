import type { Request, Response } from 'express'

import { findHotel, findFirstEnabledHotelRow } from '../db/hotels.ts'
import { getAuth } from './auth.ts'
import { errors } from './errors.ts'

/**
 * 门店范围解析。
 *
 * 管理接口统一用 resolveHotelId：普通角色只能用所属门店（传入的 hotelId 一律忽略），
 * ops_admin 可以通过查询串或请求体的 hotelId 切换到其它门店。
 * 校验门店存在，避免把不存在的 id 当成空数据静默返回。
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
  if (findHotel(requested) === undefined) {
    throw errors.notFound('未找到该门店')
  }
  return requested
}

/** 公开接口的门店解析：缺省取首家启用门店，保证门户原有调用不变。 */
export function resolvePublicHotelId(raw: string | undefined): string {
  if (raw !== undefined && raw.trim() !== '') {
    const id = raw.trim()
    if (findHotel(id) === undefined) {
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
