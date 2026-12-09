import { getDb } from '../../db/index.ts'
import { errors } from '../../http/errors.ts'
import { centsToYuan, toCsvText } from '../../lib/csv.ts'
import { addDays, countNights, nightDates } from '../../lib/date.ts'

/**
 * 营收报表。
 *
 * 口径（见 API.md「营收报表与导出」）：
 * - `reserved` / `checked_in` / `checked_out` 计入，`cancelled` 不计；
 * - 每个房晚的金额取该房型**当前**的 `nightly_rate_cents`（首版没有分日价格与历史价）；
 * - 区间**含头含尾** `[from, to]`：`from === to` 合法，只统计当天的房晚；
 *   房晚按入住日裁剪到 `nightDates(from, addDays(to, 1))`（等价于 `[from, to + 1)`），
 *   `byDate` 输出 `from` 到 `to` 的每一天（含 `to`），跨出 `to` 的预订只计到 `to` 当天；
 * - 币种：房型的 `currency` 可能不是本币，先按 `amountBase = amount / ratePerCny(currency)`
 *   折成本币（汇率表的基准币种是 CNY，`ratePerCny('CNY') = 1`），
 *   `byDate` / `byRoomType` / `totalCents` 一律是**本币分**；
 *   缺少房型币种的汇率时整单 400，绝不按 1:1 静默算错；
 * - `totalCents` 由 `byDate` 累加得出，`byRoomType` 与 `byDate` 同源，因此三者恒等。
 *
 * 实现上一次查出区间内的预订（`checkin_date < to + 1 AND checkout_date > from`，
 * 半开区间只为表达方便，对外语义仍是 `[from, to]`），
 * 再在内存里用 `nightDates` 展开聚合，避免逐日查询造成 N+1。
 */

export const MAX_REPORT_DAYS = 366

const COUNTED_STATUSES = ['reserved', 'checked_in', 'checked_out'] as const

export interface RevenueByDate {
  date: string
  nights: number
  amountCents: number
}

export interface RevenueByRoomType {
  roomTypeId: string
  roomTypeName: string
  nights: number
  amountCents: number
}

export interface ConvertedTotal {
  currency: string
  ratePerCny: number
  totalCents: number
}

export interface RevenueReport {
  hotelId: string
  currency: string
  from: string
  to: string
  nights: number
  reservations: number
  totalCents: number
  byDate: RevenueByDate[]
  byRoomType: RevenueByRoomType[]
  converted?: ConvertedTotal
}

export interface RevenueQuery {
  hotelId: string
  from: string
  to: string
  displayCurrency?: string
}

interface RevenueReservationRow {
  id: string
  room_type_id: string
  checkin_date: string
  checkout_date: string
  nightly_rate_cents: number
  room_type_currency: string
  room_type_name: string
}

interface HotelCurrencyRow {
  id: string
  currency: string
}

interface ExchangeRateRow {
  currency: string
  rate_micro: number
  updated_at: string
}

/**
 * 起止日校验：合法日历日已由 schema 保证，这里只管顺序与跨度。
 * 区间含头含尾，`[from, to]` 共 `countNights(from, to) + 1` 天，因此 `from === to` 合法。
 */
export function assertReportRange(from: string, to: string): void {
  if (from > to) {
    throw errors.validation('起始日不能晚于截止日', { from: '起始日不能晚于截止日' })
  }
  const days = countNights(from, to) + 1
  if (days > MAX_REPORT_DAYS) {
    throw errors.validation(`报表区间含首尾不能超过 ${MAX_REPORT_DAYS} 天`, {
      to: `报表区间含首尾不能超过 ${MAX_REPORT_DAYS} 天`,
    })
  }
}

/** 门店本币；门店不存在时按 404 处理（不做静默兜底）。 */
function hotelCurrency(hotelId: string): string {
  const row = getDb().prepare('SELECT id, currency FROM hotels WHERE id = ?').get(hotelId) as
    | HotelCurrencyRow
    | undefined
  if (!row) {
    throw errors.notFound('未找到该门店')
  }
  return row.currency
}

/**
 * 汇率：`rate_micro` 是「1 CNY 兑换的目标币数量 × 1,000,000」的整数。
 * 换算成小数时只做截断，不做四舍五入，保证展示值与设置值一致（最多 6 位小数）。
 */
function truncateRatePerCny(rateMicro: number): number {
  return Math.trunc(rateMicro) / 1_000_000
}

function findExchangeRate(currency: string): ExchangeRateRow | undefined {
  return getDb()
    .prepare('SELECT currency, rate_micro, updated_at FROM exchange_rates WHERE currency = ?')
    .get(currency) as ExchangeRateRow | undefined
}

/** 汇率表的基准币种：`ratePerCny('CNY') = 1`，自身不入库。 */
const BASE_CURRENCY = 'CNY'

/**
 * 房型金额折算到本币用的汇率。
 *
 * 先查缓存，再按「汇率表的基准币种 CNY 恒为 1、其它币种查汇率表」的规则取值；
 * 缺少某个币种的汇率时整单返回 400 并指出币种 —— 报表不允许按 1:1 静默算错。
 * 门店本币即汇率基准币种（首版所有门店都是 CNY），因此折出来的就是本币金额。
 */
function createBaseRateLookup(): (currency: string) => number {
  const cache = new Map<string, number>([[BASE_CURRENCY, 1]])
  return (currency: string): number => {
    const cached = cache.get(currency)
    if (cached !== undefined) {
      return cached
    }
    const row = findExchangeRate(currency)
    if (row === undefined) {
      throw errors.validation(`缺少 ${currency} 的汇率，无法生成报表`)
    }
    const rate = truncateRatePerCny(row.rate_micro)
    if (!(rate > 0)) {
      throw errors.validation(`缺少 ${currency} 的汇率，无法生成报表`)
    }
    cache.set(currency, rate)
    return rate
  }
}

/**
 * 区间 `[from, to]` 内的预订：只要与区间有交集就取出。
 * SQL 用半开的 `checkin_date < to + 1 AND checkout_date > from` 表达含尾区间。
 */
function loadRevenueReservations(hotelId: string, from: string, to: string): RevenueReservationRow[] {
  return getDb()
    .prepare(
      `SELECT r.id, r.room_type_id, r.checkin_date, r.checkout_date,
              t.nightly_rate_cents, t.currency AS room_type_currency, t.name AS room_type_name
         FROM reservations r
         JOIN room_types t ON t.id = r.room_type_id
        WHERE r.hotel_id = ?
          AND r.status IN (${COUNTED_STATUSES.map(() => '?').join(', ')})
          AND r.checkin_date < ?
          AND r.checkout_date > ?
        ORDER BY r.checkin_date ASC, r.id ASC`,
    )
    .all(hotelId, ...COUNTED_STATUSES, addDays(to, 1), from) as unknown as RevenueReservationRow[]
}

export function buildRevenueReport(query: RevenueQuery): RevenueReport {
  const { hotelId, from, to } = query
  assertReportRange(from, to)

  const currency = hotelCurrency(hotelId)
  const reservations = loadRevenueReservations(hotelId, from, to)
  const baseRate = createBaseRateLookup()

  // 区间含头含尾：`from` 到 `to` 的每一天都出现在 byDate 里（无房晚的日期为 0），
  // 便于前端画连续曲线；天数上限由 assertReportRange 保证，不会展开出超大数组。
  const windowNights = nightDates(from, addDays(to, 1))
  const byDate: RevenueByDate[] = []
  const dateIndex = new Map<string, RevenueByDate>()
  for (const date of windowNights) {
    const entry: RevenueByDate = { date, nights: 0, amountCents: 0 }
    byDate.push(entry)
    dateIndex.set(date, entry)
  }

  const byTypeIndex = new Map<string, RevenueByRoomType>()
  let nights = 0
  let countedReservations = 0

  for (const reservation of reservations) {
    // 房晚按入住日裁剪到 `[from, to]`：跨出 `to` 的只计到 `to` 当天
    const billed = nightDates(reservation.checkin_date, reservation.checkout_date).filter(
      (date) => date >= from && date <= to,
    )
    if (billed.length === 0) {
      continue
    }

    // 每房晚先折成本币分（缺汇率时抛 400），再按整数累加，保证三个口径恒等
    const rate = baseRate(reservation.room_type_currency)
    const amountBasePerNight = Math.round(reservation.nightly_rate_cents / rate)
    countedReservations += 1

    const typeEntry = byTypeIndex.get(reservation.room_type_id) ?? {
      roomTypeId: reservation.room_type_id,
      roomTypeName: reservation.room_type_name,
      nights: 0,
      amountCents: 0,
    }
    byTypeIndex.set(reservation.room_type_id, typeEntry)

    for (const date of billed) {
      const dayEntry = dateIndex.get(date)
      if (dayEntry === undefined) {
        continue
      }
      dayEntry.nights += 1
      dayEntry.amountCents += amountBasePerNight
      typeEntry.nights += 1
      typeEntry.amountCents += amountBasePerNight
      nights += 1
    }
  }

  const totalCents = byDate.reduce((sum, entry) => sum + entry.amountCents, 0)
  const byRoomType = [...byTypeIndex.values()].sort(
    (left, right) =>
      right.amountCents - left.amountCents ||
      left.roomTypeName.localeCompare(right.roomTypeName) ||
      left.roomTypeId.localeCompare(right.roomTypeId),
  )

  const report: RevenueReport = {
    hotelId,
    currency,
    from,
    to,
    nights,
    reservations: countedReservations,
    totalCents,
    byDate,
    byRoomType,
  }

  // displayCurrency 从本币再折算：amountTarget = amountBase * ratePerCny(target)。
  // 没有该币种汇率就不返回 converted（前端提示「未设置汇率，暂按本币显示」），绝不按 1:1 换算。
  if (query.displayCurrency !== undefined) {
    const rate = findExchangeRate(query.displayCurrency)
    if (rate !== undefined) {
      const ratePerCny = truncateRatePerCny(rate.rate_micro)
      report.converted = {
        currency: rate.currency,
        ratePerCny,
        totalCents: Math.round(totalCents * ratePerCny),
      }
    }
  }

  return report
}

/**
 * 报表 CSV：单个文件，先「按日」明细（`from` 到 `to` 含尾，逐日一行），
 * 空行后「按房型」明细，再空行后汇总。
 * 金额是**门店本币**整数分（已按汇率折算），输出为元并固定两位小数，表头注明本币。
 */
export function revenueReportCsv(report: RevenueReport): string {
  const amountHeader = '金额（本币元）'
  const rows: Array<Array<string | number>> = [
    ['日期', '房晚数', amountHeader],
    ...report.byDate.map((entry) => [entry.date, entry.nights, centsToYuan(entry.amountCents)]),
    [],
    ['房型', '房晚数', amountHeader],
    ...report.byRoomType.map((entry) => [
      entry.roomTypeName,
      entry.nights,
      centsToYuan(entry.amountCents),
    ]),
    [],
    ['合计', report.nights, centsToYuan(report.totalCents)],
  ]
  return toCsvText(rows)
}
