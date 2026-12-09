/**
 * 公开门店列表（`GET /public/hotels`，无需登录）。
 *
 * 账号在门店内唯一、跨店可同名，因此登录前必须先确定门店：
 * 只有一家门店时直接带上它的 `id`，多家时由用户在下拉里选择。
 * 列表只含启用门店，形如 `{ items: [{ id, name }] }`。
 */
import { requestJson } from '@/shared/api-client'
import type { PublicHotel } from './types'

/**
 * 从响应体读取门店列表。
 * 契约是 `{ items: [...] }`，同时兼容裸数组（与 `hotel-store` 保持一致的容错），
 * 并过滤掉缺少 `id`/`name` 的脏数据，避免下拉里出现空选项。
 */
function readItems(body: unknown): PublicHotel[] {
  const list = Array.isArray(body)
    ? body
    : Array.isArray((body as { items?: unknown } | null)?.items)
      ? ((body as { items: unknown[] }).items ?? [])
      : []
  return list.filter(
    (item): item is PublicHotel =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as PublicHotel).id === 'string' &&
      (item as PublicHotel).id.length > 0 &&
      typeof (item as PublicHotel).name === 'string',
  )
}

/** 拉取启用门店；失败由调用方决定降级方式（登录页选择不阻塞登录） */
export async function fetchPublicHotels(): Promise<PublicHotel[]> {
  const body = await requestJson<unknown>('/public/hotels')
  return readItems(body)
}
