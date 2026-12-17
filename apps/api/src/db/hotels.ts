/*
 * 模块职责：门店（hotel）的基础只读查询辅助。
 *
 * 门店是多租户模型的最外层作用域：房型、房间、预订单、员工账号、审计日志
 * 全部带 `hotel_id`，任何跨门店读取都会破坏数据隔离（如 A 店前台看到 B 店房态）。
 * 因此这里只提供「读」的通用能力，写入与业务校验留给各自模块，
 * 避免通用层承担权限判断而出现两套规则。
 */

// 获取全局唯一连接：所有查询复用同一 SQLite 连接与事务语义
import { getDb } from './index.ts'
// 行 → HTTP 契约对象的映射器：隔离数据库列名（snake_case）与接口字段（camelCase）
import { toHotel } from '../modules/shared/mappers.ts'
// 仅导入类型：HotelRow 为数据库行结构，Hotel 为对外返回结构
import type { Hotel, HotelRow } from '../modules/shared/mappers.ts'

/**
 * 门店（hotel）查询辅助。
 *
 * 门店是最外层的数据租户：房型、房间、预订、员工与审计日志都带 hotel_id。
 * 这里只放「读」的通用查询，写入与校验留给具体业务模块。
 */

/** 按 id 取门店行；不存在返回 undefined。 */
export function findHotelRow(id: string): HotelRow | undefined {
  // 主键精确查询：返回整行便于调用方读取 enabled / time_zone / currency 等字段，
  // 例如登录时校验账号所属门店是否已被停用
  return getDb().prepare('SELECT * FROM hotels WHERE id = ?').get(id) as HotelRow | undefined
}

/** 按 id 取门店；不存在返回 undefined。 */
export function findHotel(id: string): Hotel | undefined {
  // 先取数据库行：不存在时直接返回 undefined，避免对 undefined 做映射
  const row = findHotelRow(id)
  // 存在则映射成 HTTP 契约对象（字段名转 camelCase，金额/布尔做规范化）
  return row === undefined ? undefined : toHotel(row)
}

/** 首家启用门店：按创建时间与 id 排序，作为公开门户的缺省门店。 */
export function findFirstEnabledHotelRow(): HotelRow | undefined {
  // enabled = 1 过滤已停用门店：停用门店不应再出现在公开门户的可预订列表里
  // 排序用 created_at 再补 id，保证结果稳定（同一时刻创建时也有确定顺序）
  return getDb()
    .prepare('SELECT * FROM hotels WHERE enabled = 1 ORDER BY created_at ASC, id ASC LIMIT 1')
    .get() as HotelRow | undefined
}

/** 列出全部门店，按创建时间排序。 */
export function listHotelRows(): HotelRow[] {
  // 后台管理需要看到包括停用门店在内的全部记录，因此不加 enabled 过滤
  return getDb()
    .prepare('SELECT * FROM hotels ORDER BY created_at ASC, id ASC')
    .all() as unknown as HotelRow[]
}

/** 列出全部门店（HTTP 契约对象）。 */
export function listHotels(): Hotel[] {
  // 复用行查询后统一映射，保证字段命名与单条查询完全一致
  return listHotelRows().map(toHotel)
}
