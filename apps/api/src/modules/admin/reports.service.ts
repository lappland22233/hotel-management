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
 * - 币种：`currency` 是**门店本币**（`hotels.currency`）。房型的 `currency` 可能与之不同，
 *   换算以 CNY 为中转（汇率表的基准币种是 CNY，`ratePerCny('CNY') = 1`）：
 *   `toCny(amount, cur) = amount / ratePerCny(cur)`、
 *   `fromCny(cny, cur) = cny * ratePerCny(cur)`，
 *   `amountBase = fromCny(toCny(amount, 房型币种), 门店本币)`；
 *   `byDate` / `byRoomType` / `totalCents` 一律是**门店本币分**，与 `currency` 同币种；
 *   缺少房型币种、门店本币或 `displayCurrency` 币种的汇率时整单 400，绝不按 1:1 静默算错；
 * - `displayCurrency` 的目标金额以本币金额为中转（**已展示的值**，不是未取整的中转值）：
 *   `converted.totalCents = round(totalCents / ratePerCny(本币) × ratePerCny(target))`；
 *   `target === 本币` 时严格等于 `totalCents`（先判等短路），避免同币种报表出现两个合计。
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

/** 币种 → 「1 CNY 兑换该币种的数量」。 */
type RatePerCny = (currency: string) => number

/**
 * 建一个带缓存的汇率查找器。
 *
 * 规则：汇率表的基准币种 CNY 恒为 1，其它币种查汇率表；
 * 缺少某个币种的汇率时整单返回 400 并指出币种 —— 报表不允许按 1:1 静默算错。
 * 房型币种、门店本币与展示币种都走这一个查找器，缺任何一环都会在这里抛错。
 */
function createRatePerCny(): RatePerCny {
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
 * 以 CNY 为中转的通用换算。
 *
 * 汇率语义是「1 CNY 兑换多少目标币」，所以：
 * - `toCny(amount, cur) = amount / ratePerCny(cur)`（外币 → CNY 用除法）；
 * - `fromCny(cny, cur) = cny * ratePerCny(cur)`（CNY → 目标币用乘法）。
 * 门店本币不是 CNY 时，`fromCny(toCny(amount, 房型币种), 门店本币)` 就是门店本币金额，
 * 这样 100 USD/晚的房型在 USD 门店仍然是 100 USD，而不会被当成 CNY 再标成 USD。
 */
function toCny(amountCents: number, currency: string, ratePerCny: RatePerCny): number {
  return amountCents / ratePerCny(currency)
}

function fromCny(cnyCents: number, currency: string, ratePerCny: RatePerCny): number {
  return cnyCents * ratePerCny(currency)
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

  // `currency` 必须是门店本币（hotels.currency），金额口径与它同币种。
  const currency = hotelCurrency(hotelId)
  const ratePerCny = createRatePerCny()
  // 先把门店本币的汇率解析一次：整份报表都按它计价，缺汇率要立刻 400，
  // 不能等到「恰好有房晚」时才报错（否则空报表会静默通过）。
  void ratePerCny(currency)
  const reservations = loadRevenueReservations(hotelId, from, to)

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

    // 每个房晚先按「房型币种 → CNY → 门店本币」折成本币分（缺汇率时抛 400），
    // 再按整数累加，保证 byDate / byRoomType / totalCents 三个口径恒等。
    const amountCnyPerNight = toCny(
      reservation.nightly_rate_cents,
      reservation.room_type_currency,
      ratePerCny,
    )
    const amountBasePerNight = Math.round(fromCny(amountCnyPerNight, currency, ratePerCny))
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

  // displayCurrency 从**本币金额**（已逐晚取整、即报表展示的合计）再折到目标币种：
  // amountTarget = round(toCny(totalCents, 本币) × ratePerCny(target))。
  // 必须用已展示的 totalCents 反算：`totalCents` 是逐晚取整后的累加，
  // 若改用未取整的中转总额，同一币种下两个合计会差 1 分（9.99 与 10.00）。
  // 同币种先判等短路，避免浮点误差让严格相等的两处合计对不上。
  // 缺少该币种的汇率时整单 400（与房型币种、门店本币缺汇率一致），
  // 绝不返回一个币种与金额不匹配的 converted。
  if (query.displayCurrency !== undefined) {
    const targetRatePerCny = ratePerCny(query.displayCurrency)
    report.converted = {
      currency: query.displayCurrency,
      ratePerCny: targetRatePerCny,
      totalCents:
        query.displayCurrency === currency
          ? totalCents
          : Math.round(toCny(totalCents, currency, ratePerCny) * targetRatePerCny),
    }
  }

  return report
}

/**
 * 报表 CSV：单个文件，先「按日」明细（`from` 到 `to` 含尾，逐日一行），
 * 空行后「按房型」明细，再空行后汇总。
 * 金额是**门店本币**整数分（已按汇率折算），输出为元并固定两位小数，表头注明本币：
 * 本币为 CNY 时沿用「金额（本币元）」，其它本币写成「金额（USD 元）」这类明确文案。
 */
export function revenueReportCsv(report: RevenueReport): string {
  const amountHeader =
    report.currency === BASE_CURRENCY ? '金额（本币元）' : `金额（${report.currency} 元）`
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
