/**
 * 公开门店列表（`GET /public/hotels`，无需登录）。
 *
 * 账号在门店内唯一、跨店可同名，因此登录前必须先确定门店：
 * 只有一家门店时直接带上它的 `id`，多家时由用户在下拉里选择。
 * 列表默认只含启用门店，形如 `{ items: [{ id, name, enabled }] }`；
 * 登录页需要 `includeDisabled=true` 才能在「停用门店的运维 / 启用门店的同名前台同密码」场景里
 * 指定归属——否则下拉里根本没有那家停用门店，服务端只能回 400 要求选店，形成死循环。
 */

/*
 * 模块补充说明（auth/api/public-hotels.ts）：
 * 1. 登录页唯一的数据依赖：登录前拿不到会话，只能通过公开接口获取门店列表；
 * 2. readItems 负责响应形状归一化（{ items } 或裸数组）与脏数据过滤，并对缺失 enabled 做兼容；
 * 3. fetchPublicHotels 只传必要查询参数：不需要停用门店时连参数都不发，保持 URL 简洁。
 */
// 引入统一请求客户端：自动处理错误归一化与查询参数拼接
import { requestJson } from '@/shared/api-client'
// 引入公开门店类型，保证返回结构与登录页下拉框所需字段一致
import type { PublicHotel } from './types'

/** 查询参数：默认只含启用门店，登录页需要把停用门店也列出来 */
// 单一可选参数，保持接口简单
export interface PublicHotelQuery {
  /** 是否包含停用门店（对应 `?includeDisabled=true`） */
  // 仅在登录页需要区分「同名同密码不同门店」时才置 true
  includeDisabled?: boolean
}

/**
 * 从响应体读取门店列表。
 * 契约是 `{ items: [...] }`，同时兼容裸数组（与 `hotel-store` 保持一致的容错），
 * 并过滤掉缺少 `id`/`name` 的脏数据，避免下拉里出现空选项。
 * `enabled` 缺省时按启用处理：老版本响应（只列启用门店）没有该字段，退化成「全部启用」才是正确语义。
 */
// 入参：原始响应体；返回：已清洗、已补默认值的门店数组
function readItems(body: unknown): PublicHotel[] {
  // 三态归一：数组直用、{ items } 取 items、其他情况空数组
  const list = Array.isArray(body)
    ? body
    : Array.isArray((body as { items?: unknown } | null)?.items)
      ? ((body as { items: unknown[] }).items ?? [])
      : []
  // 先过滤结构非法项（保障下拉可渲染），再补齐 enabled 默认值
  return (
    list
      .filter(
        (item): item is PublicHotel =>
          // 必须是对象
          typeof item === 'object' &&
          // 排除 null
          item !== null &&
          // id 必须是字符串
          typeof (item as PublicHotel).id === 'string' &&
          // id 不能为空，否则无法作为下拉值提交
          (item as PublicHotel).id.length > 0 &&
          // name 必须是字符串，保证有可展示文案
          typeof (item as PublicHotel).name === 'string',
      )
      // 归一化 enabled：只有显式 false 才算停用，缺省视为启用（兼容老响应）
      .map((item) => ({ id: item.id, name: item.name, enabled: item.enabled !== false }))
  )
}

/**
 * 拉取公开门店；失败由调用方决定降级方式（登录页选择不阻塞登录）。
 * `includeDisabled: true` 时把停用门店也一起取回，仅供登录页区分同名同密码账号。
 */
// 入参：查询选项（是否包含停用门店）；返回：清洗后的门店数组
export async function fetchPublicHotels(options: PublicHotelQuery = {}): Promise<PublicHotel[]> {
  // 请求公开接口；响应体用 unknown 接收，交给 readItems 做结构归一
  const body = await requestJson<unknown>('/public/hotels', {
    // 只有需要停用门店时才传参数，避免与其他门店列表请求的 URL 形态不一致
    query: options.includeDisabled ? { includeDisabled: 'true' } : undefined,
  })
  // 归一化并返回可用门店列表
  return readItems(body)
}
