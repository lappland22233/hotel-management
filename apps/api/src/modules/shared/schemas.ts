/*
 * 模块职责（shared/schemas.ts）
 * ---------------------------------------------------------------------------
 * 跨资源复用的 Zod 校验片段（「契约原语」）：
 *   - 门店当地日历日、金额（整数分）、ISO 4217 币种、非空文本、资源 ID；
 *   - 通用分页查询（page / pageSize，上限 100）与分页结果结构；
 *   - 门店作用域参数片段 `hotelScopeShape`（多酒店隔离：ops_admin 用它切换门店）。
 * 各路由的请求校验器都由这些片段拼装而成，保证同一语义的字段在所有接口上
 * 规则一致（同样的正则、同样的上限、同样的中文提示文案）。
 */

// 运行时校验库：所有外部输入（请求体 / 查询串 / 路径参数）都必须经它校验后才进入业务层
import { z } from 'zod'

// 日历日判定：仅匹配 YYYY-MM-DD 还不够，需要排除 2024-02-30 这类不存在的日期
import { isValidLocalDate } from '../../lib/date.ts'

/** 酒店当地日历日。 */
// 门店当地日期（YYYY-MM-DD）：库存按「房晚」计算，日期必须是真实日历日，
// 且全程使用门店时区语义（不做 UTC 换算），避免跨时区门店差一天导致超卖
export const localDateSchema = z
  // 必须是字符串
  .string()
  // 先做格式正则校验，给出明确的中文提示（比自定义 refine 的错误更易读）
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD')
  // 再做语义校验：月份 1-12、日与月份/闰年匹配，挡掉「格式对但日期不存在」的输入
  .refine((value) => isValidLocalDate(value), '不是有效的日历日')

/** 金额：非负安全整数分。 */
// 金额统一用「分」的整数表示，禁止浮点，避免 0.1+0.2 之类的精度误差；
// 上限取 Number.MAX_SAFE_INTEGER，保证与数据库 INTEGER 及 JS 数字都能无损互转
export const centsSchema = z
  // 必须是数字（不做 coerce，金额不允许从字符串隐式转换，防止 "12abc" 之类的意外通过）
  .number()
  // 必须是整数分
  .int('金额必须是整数分')
  // 不允许负数（退款/折扣在业务上单独建模，不靠负金额表达）
  .min(0, '金额不能小于 0')
  // 不超过 JS 安全整数范围，否则排序与比较会失真
  .max(Number.MAX_SAFE_INTEGER, '金额超出可表示范围')

/** ISO 4217 三字母大写币种。 */
// 币种代码（如 CNY / USD）：统一大写三位字母，便于与汇率表按主键直接匹配
export const currencySchema = z
  // 必须是字符串
  .string()
  // 严格三位大写字母，避免 'cny' / 'CNYX' 之类脏值进入数据库后无法匹配汇率
  .regex(/^[A-Z]{3}$/, '币种应为三位大写字母')

// 通用非空文本：先 trim 再判长度，防止「全是空格」通过非空校验；
// 上限 200 与数据库列宽保持一致，超长在入口拦截而不是让数据库报错
export const nonEmptyTextSchema = z.string().trim().min(1, '不能为空').max(200, '内容过长')

// 通用资源 ID：与 nonEmptyTextSchema 同规则（当前 ID 为 UUID 字符串），
// 单独命名是为了语义清晰，将来若 ID 形态变化只需改这一处
export const idSchema = z.string().trim().min(1, '不能为空').max(200, '内容过长')

/** 路径参数中的资源 ID。 */
// 路径参数 `/:id` 的校验器：Express 的 req.params 均为字符串，包成对象后交给 parseWith
export const idParamsSchema = z.object({ id: idSchema })

/** 通用分页查询。pageSize 上限 100，与契约一致。 */
// 分页查询参数：查询串里的值都是字符串，因此用 coerce 转数字；
// 用 strictObject 拒绝未声明的查询参数，避免拼错的参数被静默忽略（如 pageSzie）
export const paginationSchema = z.strictObject({
  // 页码：缺省时由 toPagination 补 1；必须为正整数
  page: z.coerce.number().int('页码必须为正整数').min(1, '页码必须为正整数').optional(),
  // 每页数量：缺省时补 20；上限 100 防止单次查询拖垮数据库与响应体
  pageSize: z.coerce
    // 查询串是字符串，先转成数字再校验
    .number()
    // 必须为整数
    .int('每页数量必须为整数')
    // 至少 1 条
    .min(1, '每页数量必须为 1 至 100')
    // 至多 100 条，与 API 契约一致
    .max(100, '每页数量必须为 1 至 100')
    // 可选：缺省时由 toPagination 补默认值
    .optional(),
})

// 分页结果接口：Zod 校验后的归一化分页参数（page/pageSize 已补默认值，limit/offset 供 SQL 使用）
export interface Pagination {
  // 当前页码，从 1 开始（对外展示用）
  page: number
  // 每页条数（对外展示用）
  pageSize: number
  // SQL LIMIT 值，等于 pageSize（单独命名以便 SQL 拼接处语义明确）
  limit: number
  // SQL OFFSET 值，等于 (page - 1) * pageSize
  offset: number
}

/**
 * 门店范围参数。
 * 只有 ops_admin 用它切换门店，其他角色传入会被忽略并按本店处理（见 http/scope.ts）。
 * 写接口也接受同名请求体字段，因此请求体与查询串共用这一个片段。
 */
// 门店作用域片段（不是完整 schema，而是可 spread 的字段对象）：
// 通过「展开进 zod.strictObject」的方式让列表/详情的查询串与写接口请求体共用同一套规则，
// 保证 hotelId 的校验文案与长度上限处处一致
export const hotelScopeShape = {
  // 目标门店 ID：可选；省略时按「当前登录员工所属门店」或「首家启用门店」解析（见 scope.ts）
  hotelId: z.string().trim().min(1, '门店标识不能为空').max(200, '内容过长').optional(),
}

// 把 Zod 解析后的分页参数归一化：补默认值并预先算好 SQL 的 LIMIT / OFFSET
// 参数 input：paginationSchema 的解析结果（page / pageSize 均可能缺失）
// 返回：四个字段齐全的 Pagination；无副作用、不抛错
export function toPagination(input: z.infer<typeof paginationSchema>): Pagination {
  // 页码缺省为第 1 页
  const page = input.page ?? 1
  // 每页条数缺省为 20 条
  const pageSize = input.pageSize ?? 20
  // 组装结果：limit 与 pageSize 同值，offset 由页码换算，避免各调用方各写一遍公式
  return { page, pageSize, limit: pageSize, offset: (page - 1) * pageSize }
}
