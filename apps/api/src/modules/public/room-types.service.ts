import { getDb } from '../../db/index.ts'
import { errors } from '../../http/errors.ts'
import { isRoomTypeAvailable } from '../shared/availability.ts'
import { toPublicRoomType } from '../shared/mappers.ts'
import type { PublicRoomType, RoomTypeRow } from '../shared/mappers.ts'

/** 门户公开查询的筛选条件。日期要么同时提供，要么都不提供。 */
export interface RoomTypeFilters {
  checkinDate?: string
  checkoutDate?: string
  guestCount?: number
}

export interface PageResult<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

function hasDates(filters: RoomTypeFilters): boolean {
  return filters.checkinDate !== undefined && filters.checkoutDate !== undefined
}

export function listPublicRoomTypes(
  filters: RoomTypeFilters,
  page: number,
  pageSize: number,
  hotelId: string,
): PageResult<PublicRoomType> {
  const db = getDb()
  const conditions: string[] = ['enabled = 1', 'hotel_id = ?']
  const params: Array<string | number> = [hotelId]

  if (filters.guestCount !== undefined) {
    conditions.push('capacity >= ?')
    params.push(filters.guestCount)
  }
  const where = `WHERE ${conditions.join(' AND ')}`

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS count FROM room_types ${where}`)
    .get(...params) as { count: number }

  const rows = db
    .prepare(
      `SELECT * FROM room_types ${where}
        ORDER BY name ASC, id ASC
        LIMIT ? OFFSET ?`,
    )
    .all(...params, pageSize, (page - 1) * pageSize) as unknown as RoomTypeRow[]

  const withAvailability = hasDates(filters)
  const items = rows.map((row) =>
    toPublicRoomType(
      row,
      withAvailability
        ? isRoomTypeAvailable(
            row.id,
            hotelId,
            filters.checkinDate as string,
            filters.checkoutDate as string,
          )
        : undefined,
    ),
  )

  return { items, total: totalRow.count, page, pageSize }
}

export function getPublicRoomType(
  roomTypeId: string,
  filters: RoomTypeFilters,
  hotelId: string,
): PublicRoomType {
  const row = getDb()
    .prepare('SELECT * FROM room_types WHERE id = ? AND hotel_id = ? AND enabled = 1')
    .get(roomTypeId, hotelId) as RoomTypeRow | undefined

  if (!row) {
    throw errors.notFound('未找到该房型')
  }
  if (filters.guestCount !== undefined && row.capacity < filters.guestCount) {
    throw errors.notFound('该房型不支持所选入住人数')
  }

  return toPublicRoomType(
    row,
    hasDates(filters)
      ? isRoomTypeAvailable(
          row.id,
          hotelId,
          filters.checkinDate as string,
          filters.checkoutDate as string,
        )
      : undefined,
  )
}
