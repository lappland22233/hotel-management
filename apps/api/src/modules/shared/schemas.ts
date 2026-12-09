import { z } from 'zod'

import { isValidLocalDate } from '../../lib/date.ts'

/** 酒店当地日历日。 */
export const localDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD')
  .refine((value) => isValidLocalDate(value), '不是有效的日历日')

/** 金额：非负安全整数分。 */
export const centsSchema = z
  .number()
  .int('金额必须是整数分')
  .min(0, '金额不能小于 0')
  .max(Number.MAX_SAFE_INTEGER, '金额超出可表示范围')

/** ISO 4217 三字母大写币种。 */
export const currencySchema = z
  .string()
  .regex(/^[A-Z]{3}$/, '币种应为三位大写字母')

export const nonEmptyTextSchema = z.string().trim().min(1, '不能为空').max(200, '内容过长')

export const idSchema = z.string().trim().min(1, '不能为空').max(200, '内容过长')

/** 路径参数中的资源 ID。 */
export const idParamsSchema = z.object({ id: idSchema })

/** 通用分页查询。pageSize 上限 100，与契约一致。 */
export const paginationSchema = z.strictObject({
  page: z.coerce.number().int('页码必须为正整数').min(1, '页码必须为正整数').optional(),
  pageSize: z.coerce
    .number()
    .int('每页数量必须为整数')
    .min(1, '每页数量必须为 1 至 100')
    .max(100, '每页数量必须为 1 至 100')
    .optional(),
})

export interface Pagination {
  page: number
  pageSize: number
  limit: number
  offset: number
}

/**
 * 门店范围参数。
 * 只有 ops_admin 用它切换门店，其他角色传入会被忽略并按本店处理（见 http/scope.ts）。
 * 写接口也接受同名请求体字段，因此请求体与查询串共用这一个片段。
 */
export const hotelScopeShape = {
  hotelId: z.string().trim().min(1, '门店标识不能为空').max(200, '内容过长').optional(),
}

export function toPagination(input: z.infer<typeof paginationSchema>): Pagination {
  const page = input.page ?? 1
  const pageSize = input.pageSize ?? 20
  return { page, pageSize, limit: pageSize, offset: (page - 1) * pageSize }
}
