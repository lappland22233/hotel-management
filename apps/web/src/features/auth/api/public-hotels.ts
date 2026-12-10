/**
 * 公开门店列表（`GET /public/hotels`，无需登录）。
 *
 * 账号在门店内唯一、跨店可同名，因此登录前必须先确定门店：
 * 只有一家门店时直接带上它的 `id`，多家时由用户在下拉里选择。
 * 列表默认只含启用门店，形如 `{ items: [{ id, name, enabled }] }`；
 * 登录页需要 `includeDisabled=true` 才能在「停用门店的运维 / 启用门店的同名前台同密码」场景里
 * 指定归属——否则下拉里根本没有那家停用门店，服务端只能回 400 要求选店，形成死循环。
 */
import { requestJson } from '@/shared/api-client'
import type { PublicHotel } from './types'

/** 查询参数：默认只含启用门店，登录页需要把停用门店也列出来 */
export interface PublicHotelQuery {
  /** 是否包含停用门店（对应 `?includeDisabled=true`） */
  includeDisabled?: boolean
}

/**
 * 从响应体读取门店列表。
 * 契约是 `{ items: [...] }`，同时兼容裸数组（与 `hotel-store` 保持一致的容错），
 * 并过滤掉缺少 `id`/`name` 的脏数据，避免下拉里出现空选项。
 * `enabled` 缺省时按启用处理：老版本响应（只列启用门店）没有该字段，退化成「全部启用」才是正确语义。
 */
function readItems(body: unknown): PublicHotel[] {
  const list = Array.isArray(body)
    ? body
    : Array.isArray((body as { items?: unknown } | null)?.items)
      ? ((body as { items: unknown[] }).items ?? [])
      : []
  return list
    .filter(
      (item): item is PublicHotel =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as PublicHotel).id === 'string' &&
        (item as PublicHotel).id.length > 0 &&
        typeof (item as PublicHotel).name === 'string',
    )
    .map((item) => ({ id: item.id, name: item.name, enabled: item.enabled !== false }))
}

/**
 * 拉取公开门店；失败由调用方决定降级方式（登录页选择不阻塞登录）。
 * `includeDisabled: true` 时把停用门店也一起取回，仅供登录页区分同名同密码账号。
 */
export async function fetchPublicHotels(options: PublicHotelQuery = {}): Promise<PublicHotel[]> {
  const body = await requestJson<unknown>('/public/hotels', {
    query: options.includeDisabled ? { includeDisabled: 'true' } : undefined,
  })
  return readItems(body)
}
