import { getDb } from '../../db/index.ts'
import { errors } from '../../http/errors.ts'
import { centsToYuan, toCsvText } from '../../lib/csv.ts'
import { addDays, nightDates } from '../../lib/date.ts'

/**
 * 营收报表。
 *
 * 口径（见 API.md「营收报表与导出」）：
 * - `reserved` / `checked_in` / `checked_out` 计入，`cancelled` 不计；
 * - 每个房晚的金额取该房型**当前**的 `nightly_rate_cents`（首版没有分日价格与历史价）；
 * - 房晚按入住日裁剪到 `[from, to)`：`to` 当天不计入，跨边界的预订只计落在区间内的房晚；
 * - `totalCents` 由 `byDate` 累加得出，`byRoomType` 与 `byDate` 同源，因此三者恒等。
 *
 * 实现上一次查出区间内的预订（`checkin_date < to AND checkout_date > from`），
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

/** 起止日校验：合法日历日已由 schema 保证，这里只管顺序与跨度。 */
export function assertReportRange(from: string, to: string): void {
  if (from > to) {
    throw errors.validation('起始日不能晚于截止日', { from: '起始日不能晚于截止日' })
  }
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000
  if (days > MAX_REPORT_DAYS) {
    throw errors.validation(`报表区间不能超过 ${MAX_REPORT_DAYS} 天`, {
      to: `报表区间不能超过 ${MAX_REPORT_DAYS} 天`,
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

/** 区间内的预订：半开区间裁剪，只要与 `[from, to)` 有交集就取出。 */
function loadRevenueReservations(hotelId: string, from: string, to: string): RevenueReservationRow[] {
  return getDb()
    .prepare(
      `SELECT r.id, r.room_type_id, r.checkin_date, r.checkout_date,
              t.nightly_rate_cents, t.name AS room_type_name
         FROM reservations r
         JOIN room_types t ON t.id = r.room_type_id
        WHERE r.hotel_id = ?
          AND r.status IN (${COUNTED_STATUSES.map(() => '?').join(', ')})
          AND r.checkin_date < ?
          AND r.checkout_date > ?
        ORDER BY r.checkin_date ASC, r.id ASC`,
    )
    .all(hotelId, ...COUNTED_STATUSES, to, from) as unknown as RevenueReservationRow[]
}

export function buildRevenueReport(query: RevenueQuery): RevenueReport {
  const { hotelId, from, to } = query
  assertReportRange(from, to)

  const currency = hotelCurrency(hotelId)
  const reservations = loadRevenueReservations(hotelId, from, to)

  // 区间内的每一天都出现在 byDate 里（无房晚的日期为 0），便于前端画连续曲线；
  // 天数上限由 assertReportRange 保证，不会展开出超大数组。
  const byDate: RevenueByDate[] = []
  const dateIndex = new Map<string, RevenueByDate>()
  for (let date = from; date < to; date = addDays(date, 1)) {
    const entry: RevenueByDate = { date, nights: 0, amountCents: 0 }
    byDate.push(entry)
    dateIndex.set(date, entry)
  }

  const byTypeIndex = new Map<string, RevenueByRoomType>()
  let nights = 0
  let countedReservations = 0

  for (const reservation of reservations) {
    const billed = nightDates(reservation.checkin_date, reservation.checkout_date).filter(
      (date) => date >= from && date < to,
    )
    if (billed.length === 0) {
      continue
    }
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
      dayEntry.amountCents += reservation.nightly_rate_cents
      typeEntry.nights += 1
      typeEntry.amountCents += reservation.nightly_rate_cents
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

  // 汇率只用于展示换算：没有汇率就不返回 converted，绝不按 1:1 静默换算。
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
 * 报表 CSV：单个文件，先「按日」明细，空行后「按房型」明细，再空行后汇总。
 * 金额单位为元并固定两位小数，表头为中文。
 */
export function revenueReportCsv(report: RevenueReport): string {
  const rows: Array<Array<string | number>> = [
    ['日期', '房晚数', '金额（元）'],
    ...report.byDate.map((entry) => [entry.date, entry.nights, centsToYuan(entry.amountCents)]),
    [],
    ['房型', '房晚数', '金额（元）'],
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
