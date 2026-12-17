/*
 * 模块职责（public/hotels.routes.ts）
 * ---------------------------------------------------------------------------
 * 门户与登录页的公开门店列表（GET /public/hotels），无需登录。
 * 存在的原因：账号只在门店内唯一，同名账号可能存在于多家门店，登录时需先选门店；
 * 停用门店的运维也要能在登录页选中自己所属门店（以便登录后重新启用它）。
 * 因此只暴露最小字段集（id / name / enabled），地址、币种、时区等内部参数不对外。
 * 本接口无写操作、无会话依赖，是可缓存程度最高的只读接口之一（但仍不加缓存头，
 * 以保证门店启停后前端立刻拿到最新选择项）。
 */

// Express 路由工厂
import { Router } from 'express'
// Zod：解析并校验查询串（包含 includeDisabled 开关）
import { z } from 'zod'

// 统一解析封装：校验失败抛 400 并带 fieldErrors
import { parseWith } from '../../http/validation.ts'
// 数据库句柄：直接执行只读 SELECT（本接口无需事务）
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
// 公开门店路由实例：挂载到 /api/v1/public
export const publicHotelsRouter: Router = Router()

// 查询行结构：只 SELECT 三列，保证内部字段（address / time_zone / currency）不会外泄
interface PublicHotelRow {
  // 门店主键（登录时作为 hotelId 提交）
  id: string
  // 门店名称（下拉框展示）
  name: string
  // 是否启用：1 启用 / 0 停用
  enabled: number
}

/** 登录页选择项，与 API.md 的公开门店条目一致。 */
// 公开门店 DTO：enabled 转为真实布尔，前端据此把停用门店标记为不可选或加提示
export interface PublicHotel {
  // 门店主键
  id: string
  // 门店名称
  name: string
  // 是否启用（停用门店仅在 includeDisabled=true 时出现）
  enabled: boolean
}

/**
 * `includeDisabled` 只接受字符串查询参数：`true` / `1` 视为包含停用门店。
 * 其余取值（含缺省）都按「只返回启用门店」处理，保持旧调用不变；
 * 这里用非严格对象，未知查询参数照旧被忽略（该接口此前不解析查询串）。
 */
// 查询串校验：只有可选的开头开关；用 z.object 而非 strictObject 以兼容既有的多余参数
const hotelsQuerySchema = z.object({
  // 是否包含停用门店：字符串形态，兼容 "true" / "1"，其他值一律按 false 处理
  includeDisabled: z.string().trim().optional(),
})

// 获取公开门店列表：GET /public/hotels
// 无需登录、无副作用；只读一次 hotels 表
publicHotelsRouter.get('/hotels', (req, res) => {
  // 解析查询串：失败抛 400（提示检查查询条件）
  const query = parseWith(hotelsQuerySchema, req.query, '查询条件有误，请检查后重试')
  // 兼容两种真值写法：'true' 与 '1' 都表示「要包含停用门店」
  const includeDisabled = query.includeDisabled === 'true' || query.includeDisabled === '1'
  // 查询门店：只取 id / name / enabled 三列
  const rows = getDb()
    // 动态拼接 WHERE：包含停用门店时不加条件，否则只取 enabled = 1
    .prepare(
      `SELECT id, name, enabled FROM hotels
        ${includeDisabled ? '' : 'WHERE enabled = 1'}
        ORDER BY name ASC, created_at ASC, id ASC`,
    )
    // 无参数：条件片段由上面的三元表达式决定，不含用户输入，因此无注入风险
    .all() as unknown as PublicHotelRow[]
  // 行 → DTO：0/1 转真实布尔，前端据此渲染「停用」标记
  const items: PublicHotel[] = rows.map((row) => ({
    // 门店主键
    id: row.id,
    // 门店名称
    name: row.name,
    // 启用状态：0/1 → boolean
    enabled: row.enabled === 1,
  }))
  // 统一包成 { items } 形状，与其它列表接口保持一致（本接口不分页）
  res.json({ items })
})
