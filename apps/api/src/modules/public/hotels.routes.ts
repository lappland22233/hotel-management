import { Router } from 'express'

import { getDb } from '../../db/index.ts'

/**
 * 登录页的门店选择项（公开，无需登录）。
 *
 * 账号只在门店内唯一，同名账号可能存在于多家门店，登录时需要用 `hotelId` 指定门店。
 * 这里只暴露「启用门店」的 `id` 与 `name`：地址、币种、时区等内部参数不公开。
 * 排序固定为名称 → 创建时间 → id，保证同一份数据每次返回的顺序稳定。
 */
export const publicHotelsRouter: Router = Router()

interface PublicHotelRow {
  id: string
  name: string
}

publicHotelsRouter.get('/hotels', (_req, res) => {
  const items = getDb()
    .prepare(
      `SELECT id, name FROM hotels
        WHERE enabled = 1
        ORDER BY name ASC, created_at ASC, id ASC`,
    )
    .all() as unknown as PublicHotelRow[]
  res.json({ items })
})
