import { Router } from 'express'
import type { Request, Response } from 'express'
import { z } from 'zod'

import { requirePermission } from '../../http/auth.ts'
import { resolveHotelId } from '../../http/scope.ts'
import { parseWith } from '../../http/validation.ts'
import { currencySchema, hotelScopeShape, localDateSchema } from '../shared/schemas.ts'
import { buildRevenueReport, revenueReportCsv } from './reports.service.ts'
import type { RevenueReport } from './reports.service.ts'

/**
 * 营收报表与 CSV 导出（权限码 `report:view`）。
 *
 * 门店范围统一走 resolveHotelId：ops_admin 可用 hotelId 切换门店，
 * 其他角色传入的 hotelId 被忽略并按本店处理。
 */
const revenueQueryShape = {
  ...hotelScopeShape,
  from: localDateSchema,
  to: localDateSchema,
  /** 展示币种；缺该币种汇率时整单 400（见 reports.service），绝不按 1:1 换算。 */
  displayCurrency: currencySchema.optional(),
}

const revenueQuerySchema = z.strictObject(revenueQueryShape)

/** 导出固定 CSV，`format` 可省略；传其它值按未支持的参数处理（400）。 */
const revenueExportQuerySchema = z.strictObject({
  ...revenueQueryShape,
  format: z.literal('csv').optional(),
})

export const adminReportsRouter: Router = Router()

interface RevenueQueryValue {
  from: string
  to: string
  displayCurrency?: string
}

/** 解析门店范围并生成报表；两个端点共用同一套口径。 */
function reportFor(req: Request, res: Response, query: RevenueQueryValue): RevenueReport {
  return buildRevenueReport({
    hotelId: resolveHotelId(res, req),
    from: query.from,
    to: query.to,
    ...(query.displayCurrency === undefined ? {} : { displayCurrency: query.displayCurrency }),
  })
}

adminReportsRouter.get('/reports/revenue', requirePermission('report:view'), (req, res) => {
  const query = parseWith(revenueQuerySchema, req.query, '查询条件有误，请检查后重试')
  res.json(reportFor(req, res, query))
})

adminReportsRouter.get('/reports/revenue/export', requirePermission('report:view'), (req, res) => {
  const query = parseWith(revenueExportQuerySchema, req.query, '查询条件有误，请检查后重试')
  const report = reportFor(req, res, query)
  res.setHeader('Content-Type', 'text/csv; charset=utf-8')
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="revenue-${report.from}_${report.to}.csv"`,
  )
  res.send(revenueReportCsv(report))
})
