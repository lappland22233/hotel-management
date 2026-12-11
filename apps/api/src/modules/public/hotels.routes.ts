import { Router } from 'express'
import { z } from 'zod'

import { parseWith } from '../../http/validation.ts'
import { getDb } from '../../db/index.ts'

/**
 * 登录页的门店选择项（公开，无需登录）。
 *
 * 账号只在门店内唯一，同名账号可能存在于多家门店，登录时需要用 `hotelId` 指定门店。
 * 这里只暴露门店的 `id`、`name` 与 `enabled`：地址、币种、时区等内部参数不公开。
 *
 * 默认只列启用门店（门户正常选店）。`?includeDisabled=true` 时连停用门店一起返回：
 * 停用门店的运维登录后要能重新启用门店，而登录页此时拿不到它的 id —— 只有让它在
 * 候选里出现（并标记 `enabled: false`），运维才能选中自己所属的门店。
 * 排序固定为名称 → 创建时间 → id，保证同一份数据每次返回的顺序稳定。
 */
export const publicHotelsRouter: Router = Router()

interface PublicHotelRow {
  id: string
  name: string
  enabled: number
}

/** 登录页选择项，与 API.md 的公开门店条目一致。 */
export interface PublicHotel {
  id: string
  name: string
  enabled: boolean
}

/**
 * `includeDisabled` 只接受字符串查询参数：`true` / `1` 视为包含停用门店。
 * 其余取值（含缺省）都按「只返回启用门店」处理，保持旧调用不变；
 * 这里用非严格对象，未知查询参数照旧被忽略（该接口此前不解析查询串）。
 */
const hotelsQuerySchema = z.object({
  includeDisabled: z.string().trim().optional(),
})

publicHotelsRouter.get('/hotels', (req, res) => {
  const query = parseWith(hotelsQuerySchema, req.query, '查询条件有误，请检查后重试')
  const includeDisabled = query.includeDisabled === 'true' || query.includeDisabled === '1'
  const rows = getDb()
    .prepare(
      `SELECT id, name, enabled FROM hotels
        ${includeDisabled ? '' : 'WHERE enabled = 1'}
        ORDER BY name ASC, created_at ASC, id ASC`,
    )
    .all() as unknown as PublicHotelRow[]
  const items: PublicHotel[] = rows.map((row) => ({
    id: row.id,
    name: row.name,
    enabled: row.enabled === 1,
  }))
  res.json({ items })
})
