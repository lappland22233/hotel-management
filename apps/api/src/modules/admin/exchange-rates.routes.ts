import { Router } from 'express'
import { z } from 'zod'

import { getDb } from '../../db/index.ts'
import { requirePermission } from '../../http/auth.ts'
import { errors } from '../../http/errors.ts'
import { parseWith } from '../../http/validation.ts'
import { nowIso } from '../../lib/date.ts'
import type { ExchangeRate, ExchangeRateRow } from '../shared/mappers.ts'

/**
 * 汇率维护（全局，与门店无关）。
 *
 * 汇率只用于展示与报表折算，入库金额始终是门店本币的整数分。
 * `rate_micro` 是「1 CNY 兑换的目标币数量 × 1,000,000」的整数，用整数存储避免浮点误差。
 * 因此这两个接口不解析 `hotelId`：基准币种恒为 CNY，汇率是全局唯一的一份。
 */

/** 基准币种：汇率表的语义基准，本身不入库也不出现在 rates 中。 */
const BASE_CURRENCY = 'CNY'

const MICRO = 1_000_000

/** 允许浮点比较的容差，远小于 1 个微单位，只吸收除法带来的表示误差。 */
const RATE_EPSILON = 1e-9

const UPDATE_MAX_MICRO = Number.MAX_SAFE_INTEGER

/** rate_micro → 小数：只做截断，不四舍五入，保证展示值与设置值一致（最多 6 位小数）。 */
function ratePerCnyFromMicro(rateMicro: number): number {
  return Math.trunc(rateMicro) / MICRO
}

/**
 * 正数且最多 6 位小数。
 * 用「×1e6 取整后再比回原值」判断小数位，避免浮点直接比较出噪声：
 * 0.1 + 0.2 之类的表示误差在容差内仍放行，0.1234567 这类真实第 7 位则被拒绝。
 */
const ratePerCnySchema = z
  .number({ error: '汇率必须是数字' })
  .refine((value) => Number.isFinite(value), '汇率必须是数字')
  .refine((value) => value > 0, '汇率必须大于 0')
  .refine(
    (value) => Math.abs(Math.round(value * MICRO) / MICRO - value) <= RATE_EPSILON,
    '汇率最多支持 6 位小数',
  )
  .refine((value) => Math.round(value * MICRO) <= UPDATE_MAX_MICRO, '汇率超出可表示范围')

const updateRateSchema = z.strictObject({ ratePerCny: ratePerCnySchema })

/** 路径参数先 trim / 大写化再校验，容忍 `usd`、` usd ` 这类书写差异。 */
function normalizeCurrency(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toUpperCase() : ''
}

/** 校验币种：三字母大写、非基准币种。 */
function parseCurrencyParam(raw: unknown): string {
  const currency = normalizeCurrency(raw)
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw errors.validation('币种应为三位大写字母', { currency: '币种应为三位大写字母' })
  }
  if (currency === BASE_CURRENCY) {
    throw errors.validation('基准币种 CNY 无需设置汇率', {
      currency: '基准币种 CNY 无需设置汇率',
    })
  }
  return currency
}

function listExchangeRateRows(): ExchangeRateRow[] {
  return getDb()
    .prepare(
      `SELECT currency, rate_micro, updated_at FROM exchange_rates
        WHERE currency <> ?
        ORDER BY currency ASC`,
    )
    .all(BASE_CURRENCY) as unknown as ExchangeRateRow[]
}

function findExchangeRateRow(currency: string): ExchangeRateRow | undefined {
  return getDb()
    .prepare('SELECT currency, rate_micro, updated_at FROM exchange_rates WHERE currency = ?')
    .get(currency) as ExchangeRateRow | undefined
}

function toRate(row: ExchangeRateRow): ExchangeRate {
  return {
    currency: row.currency,
    ratePerCny: ratePerCnyFromMicro(row.rate_micro),
    updatedAt: row.updated_at,
  }
}

/** 汇率维护：读取对经理与运维开放，写入仅运维（`hotel:manage`）。 */
export const adminExchangeRatesRouter: Router = Router()

adminExchangeRatesRouter.get('/exchange-rates', requirePermission('report:view'), (_req, res) => {
  res.json({ baseCurrency: BASE_CURRENCY, rates: listExchangeRateRows().map(toRate) })
})

adminExchangeRatesRouter.put(
  '/exchange-rates/:currency',
  requirePermission('hotel:manage'),
  (req, res) => {
    const currency = parseCurrencyParam(req.params.currency)
    const input = parseWith(updateRateSchema, req.body)

    const rateMicro = Math.round(input.ratePerCny * MICRO)
    const timestamp = nowIso()
    getDb()
      .prepare(
        `INSERT INTO exchange_rates (currency, rate_micro, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(currency) DO UPDATE SET
           rate_micro = excluded.rate_micro,
           updated_at = excluded.updated_at`,
      )
      .run(currency, rateMicro, timestamp)

    // 写后回读，返回库里真实落盘的值，避免把请求值当成结果回显。
    const stored = findExchangeRateRow(currency)
    if (stored === undefined) {
      throw errors.notFound('未找到该汇率')
    }
    res.json(toRate(stored))
  },
)
