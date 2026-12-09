import { getDb } from './index.ts'
import { toHotel } from '../modules/shared/mappers.ts'
import type { Hotel, HotelRow } from '../modules/shared/mappers.ts'

/**
 * 门店（hotel）查询辅助。
 *
 * 门店是最外层的数据租户：房型、房间、预订、员工与审计日志都带 hotel_id。
 * 这里只放「读」的通用查询，写入与校验留给具体业务模块。
 */

/** 按 id 取门店行；不存在返回 undefined。 */
export function findHotelRow(id: string): HotelRow | undefined {
  return getDb().prepare('SELECT * FROM hotels WHERE id = ?').get(id) as HotelRow | undefined
}

/** 按 id 取门店；不存在返回 undefined。 */
export function findHotel(id: string): Hotel | undefined {
  const row = findHotelRow(id)
  return row === undefined ? undefined : toHotel(row)
}

/** 首家启用门店：按创建时间与 id 排序，作为公开门户的缺省门店。 */
export function findFirstEnabledHotelRow(): HotelRow | undefined {
  return getDb()
    .prepare('SELECT * FROM hotels WHERE enabled = 1 ORDER BY created_at ASC, id ASC LIMIT 1')
    .get() as HotelRow | undefined
}

/** 列出全部门店，按创建时间排序。 */
export function listHotelRows(): HotelRow[] {
  return getDb()
    .prepare('SELECT * FROM hotels ORDER BY created_at ASC, id ASC')
    .all() as unknown as HotelRow[]
}

/** 列出全部门店（HTTP 契约对象）。 */
export function listHotels(): Hotel[] {
  return listHotelRows().map(toHotel)
}
