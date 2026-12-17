/**
 * 营收报表路由（管理后台「营收统计」页 + CSV 导出）。
 *
 * 两个端点共用同一套查询参数与同一套计算入口（reports.service.buildRevenueReport），
 * 区别只在于输出格式：JSON 给页面渲染，CSV 给财务归档。
 *
 * 门店范围统一走 resolveHotelId：ops_admin 可用 hotelId 切换门店，
 * 其他角色（经理 / 前台）传入的 hotelId 会被忽略并按本店处理 —— 越权尝试不会报错，
 * 但也绝不会读到别家门店的数据。
 */
// Router：本模块的子路由实例（路径为绝对路径，由 admin 聚合路由挂载）。
import { Router } from 'express'
// Request / Response 为类型导入，仅用于给内部辅助函数标注参数类型。
import type { Request, Response } from 'express'
// z：查询参数校验（严格模式，拒绝未知参数）。
import { z } from 'zod'

// requirePermission：权限码 report:view（经理及以上可看营收）。
import { requirePermission } from '../../http/auth.ts'
// resolveHotelId：解析本次请求生效的门店作用域。
import { resolveHotelId } from '../../http/scope.ts'
// parseWith：schema 校验，失败抛 400 并带字段级错误。
import { parseWith } from '../../http/validation.ts'
// currencySchema：展示币种校验；hotelScopeShape：hotelId 参数；localDateSchema：YYYY-MM-DD 日期。
import { currencySchema, hotelScopeShape, localDateSchema } from '../shared/schemas.ts'
// 报表计算与 CSV 组装（口径细节全部集中在 service 里，路由只负责参数与响应）。
import { buildRevenueReport, revenueReportCsv } from './reports.service.ts'
// RevenueReport：报表结果类型，仅用于类型标注。
import type { RevenueReport } from './reports.service.ts'

/**
 * 营收报表与 CSV 导出（权限码 `report:view`）。
 *
 * 门店范围统一走 resolveHotelId：ops_admin 可用 hotelId 切换门店，
 * 其他角色传入的 hotelId 被忽略并按本店处理。
 */

// 两个端点共用的参数形态：从共用 schema 片段展开，保证列表与导出的校验规则永远一致。
const revenueQueryShape = {
  // 门店范围参数（hotelId）：仅 ops_admin 生效。
  ...hotelScopeShape,
  // 统计起始日（含）：必填，缺失无法确定区间。
  from: localDateSchema,
  // 统计截止日（含）：必填；与 from 同一天表示只统计当天房晚。
  to: localDateSchema,
  /** 展示币种；缺该币种汇率时整单 400（见 reports.service），绝不按 1:1 换算。 */
  // 可省略：省略时只返回门店本币口径的报表。
  displayCurrency: currencySchema.optional(),
}

// JSON 查询的严格校验：出现未声明参数直接 400，避免前端以为多传的条件生效了。
const revenueQuerySchema = z.strictObject(revenueQueryShape)

/** 导出固定 CSV，`format` 可省略；传其它值按未支持的参数处理（400）。 */
// 复用同一组参数，只额外允许 format=csv，让前端可直接复用列表页的查询串。
const revenueExportQuerySchema = z.strictObject({
  // 与 JSON 端点完全相同的统计参数。
  ...revenueQueryShape,
  // 只支持 csv；缺省也按 csv 处理。
  format: z.literal('csv').optional(),
})

// 子路由实例：由 admin 聚合路由挂载。
export const adminReportsRouter: Router = Router()

/**
 * 报表查询参数的内存形态。
 * 与 zod 校验结果结构一致；displayCurrency 可选，表示不要求折算。
 */
interface RevenueQueryValue {
  // 起始日（含）。
  from: string
  // 截止日（含）。
  to: string
  // 展示币种；缺省表示不折算，只输出门店本币金额。
  displayCurrency?: string
}

/** 解析门店范围并生成报表；两个端点共用同一套口径。 */
// 把「解析门店 → 调用 service」这两步收敛成一个函数，避免两个端点各自实现出现口径漂移。
function reportFor(req: Request, res: Response, query: RevenueQueryValue): RevenueReport {
  // 直接把参数交给 service；门店 id 由请求上下文解析，绝不从请求体 / 查询串里直接采信。
  return buildRevenueReport({
    // 生效门店：ops_admin 可切店，其余角色强制本店。
    hotelId: resolveHotelId(res, req),
    // 统计区间（含头含尾）。
    from: query.from,
    // 截止日（含）
    to: query.to,
    // 条件展开：未指定展示币种时完全不传该键，保持「未请求折算」的语义（而非传 undefined）。
    ...(query.displayCurrency === undefined ? {} : { displayCurrency: query.displayCurrency }),
  })
}

// GET /reports/revenue：JSON 形式的营收报表（页面渲染用）。
adminReportsRouter.get('/reports/revenue', requirePermission('report:view'), (req, res) => {
  // 校验查询参数；日期格式 / 区间顺序与跨度由 service 的 assertReportRange 二次把关。
  const query = parseWith(revenueQuerySchema, req.query, '查询条件有误，请检查后重试')
  // 计算结果直接作为响应体：字段包含 currency / from / to / nights / reservations /
  // totalCents / byDate / byRoomType，以及可选的 converted（折算后的合计）。
  res.json(reportFor(req, res, query))
})

// GET /reports/revenue/export：CSV 导出（财务归档 / 二次分析用）。
adminReportsRouter.get('/reports/revenue/export', requirePermission('report:view'), (req, res) => {
  // 使用导出 schema：允许 format=csv，其它格式一律 400。
  const query = parseWith(revenueExportQuerySchema, req.query, '查询条件有误，请检查后重试')
  // 先算出与 JSON 端点完全相同的报表对象，再序列化成 CSV —— 保证页面与文件数字一致。
  const report = reportFor(req, res, query)
  // CSV 类型 + utf-8 charset，避免中文表头乱码。
  res.setHeader('Content-Type', 'text/csv; charset=utf-8')
  // 文件名携带统计区间，便于财务按周期归档时快速识别。
  res.setHeader(
    // 响应头：attachment 触发下载，文件名包含统计区间
    'Content-Disposition',
    // 文件名形如 revenue-2024-01-01_2024-01-31.csv，便于按周期归档
    `attachment; filename="revenue-${report.from}_${report.to}.csv"`,
  )
  // 发送 CSV 文本（按日明细 + 空行 + 按房型明细 + 空行 + 合计）。
  res.send(revenueReportCsv(report))
})
