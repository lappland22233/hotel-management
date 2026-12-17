/**
 * 营收报表的计算核心（路由 reports.routes.ts 调用本文件）。
 *
 * 为什么单独成 service：报表口径复杂（房晚裁剪、跨币种换算、逐晚取整），
 * 且 JSON 端点与 CSV 导出必须严格同源，否则页面与导出文件会出现对不上的数字。
 *
 * 与外部世界的交互：
 * - 读：reservations（预订与房价）、room_types（房型币种与名称）、hotels（门店本币）、
 *       exchange_rates（汇率）；
 * - 写：无。本模块是纯只读计算，不会产生任何数据变更，也不写审计日志。
 * - 异常：区间非法 → 400；门店不存在 → 404；缺任一环节的汇率 → 400（绝不按 1:1 静默算错）。
 */
// getDb：只读查询用的 sqlite 连接。
import { getDb } from '../../db/index.ts'
// errors：构造 400 / 404 标准业务错误。
import { errors } from '../../http/errors.ts'
// centsToYuan：整数分 → 两位小数的元（CSV 输出用）；toCsvText：二维数组 → CSV 文本。
import { centsToYuan, toCsvText } from '../../lib/csv.ts'
// addDays：日期加减天；countNights：两日之间的房晚数；nightDates：展开区间内每个房晚日期。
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

// 报表区间上限（含首尾）：限制为一年，防止一次请求展开出超大数组把内存打爆。
export const MAX_REPORT_DAYS = 366

// 计入营收的预订状态：待入住、在住、已退房都算已售出；已取消不产生营收。
// as const 让元素类型收敛为字面量联合，供 SQL 占位符与类型推导共用。
const COUNTED_STATUSES = ['reserved', 'checked_in', 'checked_out'] as const

/**
 * 按日的营收明细（前端画连续曲线的数据源）。
 * date 为该房晚日期（YYYY-MM-DD），nights 为当晚卖出的房晚数，amountCents 为门店本币分。
 */
export interface RevenueByDate {
  // 房晚日期（YYYY-MM-DD）。
  date: string
  // 当天的房晚数（多笔预订可叠在同一天）。
  nights: number
  // 当天的营收金额，单位为门店本币的整数分。
  amountCents: number
}

/**
 * 按房型的营收明细（用于看哪个房型贡献最大）。
 * 字段名用 roomTypeId + roomTypeName，便于前端直接展示并支持按 id 下钻。
 */
export interface RevenueByRoomType {
  // 房型 id。
  roomTypeId: string
  // 房型名称（冗余取当前名称：首版不做历史名称快照）。
  roomTypeName: string
  // 该房型在区间内的房晚数。
  nights: number
  // 该房型的营收金额，单位为门店本币的整数分。
  amountCents: number
}

/**
 * 折算后的合计（仅在请求了 displayCurrency 且与门店本币不同时才有意义）。
 * 同时回传使用的汇率，让前端能解释金额是怎么来的，也便于日后核对汇率变动。
 */
export interface ConvertedTotal {
  // 目标币种（请求的 displayCurrency）。
  currency: string
  // 本次使用的「1 CNY 兑换目标币数量」。
  ratePerCny: number
  // 折算后的合计金额，单位为目标币种的整数分。
  totalCents: number
}

/**
 * 报表的完整响应体。
 * nights / reservations / totalCents 是汇总口径，byDate / byRoomType 是明细口径，
 * 三者由同一份聚合结果生成，因此必然自洽（totalCents 由 byDate 累加得出）。
 */
export interface RevenueReport {
  // 报表所属门店，前端据此确认数据范围（防止切店后误读）。
  hotelId: string
  // 金额口径币种：恒等于门店本币（hotels.currency）。
  currency: string
  // 统计起始日（含）。
  from: string
  // 统计截止日（含）。
  to: string
  // 区间内计入的总房晚数。
  nights: number
  // 区间内计入的预订笔数（按有交集且至少 1 个有效房晚计）。
  reservations: number
  // 门店本币合计金额（整数分），恒等于 byDate 各项之和。
  totalCents: number
  // 按日明细：from 到 to 每一天都有一项，无房晚的日期为 0。
  byDate: RevenueByDate[]
  // 按房型明细：按金额降序，便于直接展示 Top N。
  byRoomType: RevenueByRoomType[]
  // 折算合计：仅当请求了 displayCurrency 时存在。
  converted?: ConvertedTotal
}

/**
 * 报表查询入参（由路由层解析门店后传入）。
 * hotelId 必须来自请求上下文解析，不能直接信任客户端传值。
 */
export interface RevenueQuery {
  // 生效门店 id。
  hotelId: string
  // 起始日（含），YYYY-MM-DD。
  from: string
  // 截止日（含），YYYY-MM-DD。
  to: string
  // 可选展示币种；缺省则不做折算。
  displayCurrency?: string
}

/**
 * 一次查询取出的预订 + 房型快照行。
 * 房价与币种取房型**当前**值：首版没有分日价格与历史价（见文件头口径说明）。
 */
interface RevenueReservationRow {
  // 预订 id（仅用于排序稳定性，不对外暴露）。
  id: string
  // 房型 id：byRoomType 的分组键。
  room_type_id: string
  // 计划入住日（房晚展开的起点）。
  checkin_date: string
  // 计划离店日（房晚展开的终点，不含该日）。
  checkout_date: string
  // 房型当前房价（整数分，币种见 room_type_currency）。
  nightly_rate_cents: number
  // 房型币种：可能不同于门店本币，需要经 CNY 中转折算。
  room_type_currency: string
  // 房型名称（展示用）。
  room_type_name: string
}

// 门店币种查询结果：只要 id 与 currency 两列。
interface HotelCurrencyRow {
  // 门店 id。
  id: string
  // 门店本币（三位大写），报表的金额口径。
  currency: string
}

// 汇率行：rate_micro 为「1 CNY 兑换目标币数量 × 1e6」的整数。
interface ExchangeRateRow {
  // 币种（三位大写）。
  currency: string
  // 微单位整数汇率：用整数存储规避浮点误差。
  rate_micro: number
  // 最后更新时间（仅用于排查，计算不使用）。
  updated_at: string
}

/**
 * 起止日校验：合法日历日已由 schema 保证，这里只管顺序与跨度。
 * 区间含头含尾，`[from, to]` 共 `countNights(from, to) + 1` 天，因此 `from === to` 合法。
 */
// 与查询层分开校验的原因：service 也可能被内部直接调用（例如测试或未来的定时任务）。
export function assertReportRange(from: string, to: string): void {
  // 顺序校验：字符串比较等价于日期比较（格式固定为 YYYY-MM-DD）。
  if (from > to) {
    // 400，并把错误挂到 from 字段，前端可高亮对应输入框。
    throw errors.validation('起始日不能晚于截止日', { from: '起始日不能晚于截止日' })
  }
  // 天数按「含头含尾」计算：countNights 给的是差值，+1 才是天数。
  const days = countNights(from, to) + 1
  // 跨度上限：超过一年直接拒绝，避免一次请求展开过多房晚。
  if (days > MAX_REPORT_DAYS) {
    // 错误文案里带上具体上限值，便于前端提示用户缩短区间。
    throw errors.validation(`报表区间含首尾不能超过 ${MAX_REPORT_DAYS} 天`, {
      // 字段级错误挂到 to，前端可高亮截止日输入框
      to: `报表区间含首尾不能超过 ${MAX_REPORT_DAYS} 天`,
    })
  }
}

/** 门店本币；门店不存在时按 404 处理（不做静默兜底）。 */
// 不兜底成 CNY：猜错币种会让整份报表金额失真，且没有任何提示。
function hotelCurrency(hotelId: string): string {
  // 只取必要列（id / currency），避免整行读出带来无谓开销。
  const row = getDb().prepare('SELECT id, currency FROM hotels WHERE id = ?').get(hotelId) as
    | HotelCurrencyRow
    | undefined
  // 门店不存在（可能已被删除）时 404，而不是返回一份空报表。
  if (!row) {
    // 门店不存在：404，不猜测币种（猜错会让整份报表失真）
    throw errors.notFound('未找到该门店')
  }
  // 返回门店本币，作为整份报表的金额口径。
  return row.currency
}

/**
 * 汇率：`rate_micro` 是「1 CNY 兑换的目标币数量 × 1,000,000」的整数。
 * 换算成小数时只做截断，不做四舍五入，保证展示值与设置值一致（最多 6 位小数）。
 */
// 与 exchange-rates.routes 的读取逻辑保持一致（写入 round、读取 trunc，成对可逆）。
function truncateRatePerCny(rateMicro: number): number {
  // 先截断成整数再除，避免小数部分引入额外误差。
  return Math.trunc(rateMicro) / 1_000_000
}

/** 按币种查汇率行；不存在返回 undefined，由调用方决定是抛错还是使用默认值。 */
// 不在这里抛错：CNY 由调用方短路为 1，无需查表。
function findExchangeRate(currency: string): ExchangeRateRow | undefined {
  // 按币种查汇率行：不存在返回 undefined，由调用方决定是否抛错
  return getDb()
    // 只取计算所需的三列
    .prepare('SELECT currency, rate_micro, updated_at FROM exchange_rates WHERE currency = ?')
    // 查不到时返回 undefined
    .get(currency) as ExchangeRateRow | undefined
}

/** 汇率表的基准币种：`ratePerCny('CNY') = 1`，自身不入库。 */
// 与 exchange-rates.routes 的 BASE_CURRENCY 语义一致，两处常量的含义必须保持同步。
const BASE_CURRENCY = 'CNY'

/** 币种 → 「1 CNY 兑换该币种的数量」。 */
// 用函数类型描述「带缓存的查找器」，调用方无需关心缓存细节。
type RatePerCny = (currency: string) => number

/**
 * 建一个带缓存的汇率查找器。
 *
 * 规则：汇率表的基准币种 CNY 恒为 1，其它币种查汇率表；
 * 缺少某个币种的汇率时整单返回 400 并指出币种 —— 报表不允许按 1:1 静默算错。
 * 房型币种、门店本币与展示币种都走这一个查找器，缺任何一环都会在这里抛错。
 */
// 每个报表请求建一个新实例：缓存只在单次请求内生效，避免汇率变更后读到过期值。
function createRatePerCny(): RatePerCny {
  // 预置 CNY = 1：基准币种不入库，必须由代码兜住。
  const cache = new Map<string, number>([[BASE_CURRENCY, 1]])
  // 返回闭包形式的查找器：同一币种在本次报表内只查一次库。
  return (currency: string): number => {
    // 命中缓存直接返回，避免逐条预订都查一次汇率表。
    const cached = cache.get(currency)
    // 命中缓存：直接返回（0 也是有效值，因此用 !== undefined 判断）
    if (cached !== undefined) {
      // 缓存命中即返回（注意 0 也是有效值，所以用 !== undefined 判断而不是真值判断）。
      return cached
    }
    // 未命中则查库。
    const row = findExchangeRate(currency)
    // 没有该币种的汇率：直接 400，绝不退化成 1:1。
    if (row === undefined) {
      // 缺该币种汇率：整单 400，绝不退化成 1:1
      throw errors.validation(`缺少 ${currency} 的汇率，无法生成报表`)
    }
    // 转成小数（截断到 6 位小数）。
    const rate = truncateRatePerCny(row.rate_micro)
    // 防御异常数据：0 / 负数 / 非有限值都会让除法结果无意义，按「缺汇率」处理。
    if (!(rate > 0)) {
      // 异常数据（0 / 负数 / 非有限）：同样按缺汇率处理
      throw errors.validation(`缺少 ${currency} 的汇率，无法生成报表`)
    }
    // 写入缓存，后续同币种直接复用。
    cache.set(currency, rate)
    // 返回汇率。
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
// 外币金额 → CNY 金额：除以「1 CNY 兑换该币种的数量」。
function toCny(amountCents: number, currency: string, ratePerCny: RatePerCny): number {
  // 外币 → CNY：除以「1 CNY 兑换该币种的数量」
  return amountCents / ratePerCny(currency)
}

// CNY 金额 → 目标币金额：乘以「1 CNY 兑换该币种的数量」。
function fromCny(cnyCents: number, currency: string, ratePerCny: RatePerCny): number {
  // CNY → 目标币：乘以「1 CNY 兑换该币种的数量」
  return cnyCents * ratePerCny(currency)
}

/**
 * 区间 `[from, to]` 内的预订：只要与区间有交集就取出。
 * SQL 用半开的 `checkin_date < to + 1 AND checkout_date > from` 表达含尾区间。
 */
// 一次查全区间（而非逐日查）：把聚合放到内存里做，避免 N+1 查询。
function loadRevenueReservations(hotelId: string, from: string, to: string): RevenueReservationRow[] {
  // 一次查出区间内的有效预订，避免逐日查询造成 N+1
  return getDb()
    .prepare(
      // INNER JOIN room_types：房价与币种来自房型；房型被硬删除的预订自然被排除（首版可接受）。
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
    // 参数顺序：门店 → 状态列表（动态占位符）→ to+1 → from。
    .all(hotelId, ...COUNTED_STATUSES, addDays(to, 1), from) as unknown as RevenueReservationRow[]
}

/**
 * 生成营收报表。
 *
 * 计算顺序（每一步都有业务理由）：
 * 1. 校验区间（顺序 + 跨度）；
 * 2. 取门店本币并**立即**解析其汇率 —— 空报表也要暴露「本币缺汇率」，不能等有房晚才报错；
 * 3. 一次查出与区间有交集的有效预订；
 * 4. 预铺 byDate（from..to 每天一项，值为 0），保证前端能画出连续曲线；
 * 5. 逐预订裁剪房晚到 [from, to]，逐晚折成门店本币分并累加到 byDate / byRoomType；
 * 6. totalCents 由 byDate 累加，三口径恒等；
 * 7. 可选：把合计折到 displayCurrency。
 */
export function buildRevenueReport(query: RevenueQuery): RevenueReport {
  // 解构查询参数：hotelId 来自请求上下文解析，from / to 已由 schema 保证格式。
  const { hotelId, from, to } = query
  // 第一步：区间校验（含头含尾的天数上限）。
  assertReportRange(from, to)

  // `currency` 必须是门店本币（hotels.currency），金额口径与它同币种。
  // 门店不存在时这里会抛 404。
  const currency = hotelCurrency(hotelId)
  // 建本次请求专用的汇率查找器（带缓存，避免逐条预订重复查库）。
  const ratePerCny = createRatePerCny()
  // 先把门店本币的汇率解析一次：整份报表都按它计价，缺汇率要立刻 400，
  // 不能等到「恰好有房晚」时才报错（否则空报表会静默通过）。
  // void 表示刻意丢弃返回值，只为触发一次校验（缺汇率会抛错）。
  void ratePerCny(currency)
  // 第三步：一次取出区间内所有计入营收的预订。
  const reservations = loadRevenueReservations(hotelId, from, to)

  // 区间含头含尾：`from` 到 `to` 的每一天都出现在 byDate 里（无房晚的日期为 0），
  // 便于前端画连续曲线；天数上限由 assertReportRange 保证，不会展开出超大数组。
  // nightDates 传入半开区间 [from, to+1)，展开结果正好是 from..to 的每一天。
  const windowNights = nightDates(from, addDays(to, 1))
  // 结果数组：直接按日期升序填充，顺序即为前端期望的展示顺序。
  const byDate: RevenueByDate[] = []
  // 日期 → 该项的索引：聚合时 O(1) 定位，避免每笔房晚线性查找。
  const dateIndex = new Map<string, RevenueByDate>()
  // 预铺每一天：即使没有预订，也要有这一天（值为 0）。
  for (const date of windowNights) {
    // 初始计数全为 0，随后由预订聚合累加。
    const entry: RevenueByDate = { date, nights: 0, amountCents: 0 }
    // 入数组（保持日期顺序）。
    byDate.push(entry)
    // 入索引，供后续按日期定位。
    dateIndex.set(date, entry)
  }

  // 房型 id → 聚合项的索引：按房型分组累加。
  const byTypeIndex = new Map<string, RevenueByRoomType>()
  // 总房晚数：逐晚累加，与 byDate 的 nights 之和一致。
  let nights = 0
  // 计入的预订笔数：至少有一个有效房晚的预订才算（完全在区间外的预订不计）。
  let countedReservations = 0

  // 逐笔预订展开房晚。
  for (const reservation of reservations) {
    // 房晚按入住日裁剪到 `[from, to]`：跨出 `to` 的只计到 `to` 当天
    // nightDates 返回 [checkin, checkout) 的每个日期，filter 再按报表区间裁剪。
    const billed = nightDates(reservation.checkin_date, reservation.checkout_date).filter(
      // 裁剪到报表区间：跨出 to 的房晚只计到 to 当天
      (date) => date >= from && date <= to,
    )
    // 与该区间完全没有交集（理论上 SQL 已排除，这里做防御）：跳过，不计入预订数。
    if (billed.length === 0) {
      // 与区间没有交集：跳过，不计入预订数
      continue
    }

    // 每个房晚先按「房型币种 → CNY → 门店本币」折成本币分（缺汇率时抛 400），
    // 再按整数累加，保证 byDate / byRoomType / totalCents 三个口径恒等。
    // 先折到 CNY（除法），再乘门店本币汇率。
    const amountCnyPerNight = toCny(
      // 房型币种：可能是外币，需要以 CNY 为中转折算
      reservation.nightly_rate_cents,
      reservation.room_type_currency,
      ratePerCny,
    )
    // 折算后立即取整：逐晚取整再累加，避免浮点误差在多次累加后放大；
    // 也让「报表展示的合计」= 逐晚金额之和，与 CSV 明细对得上。
    const amountBasePerNight = Math.round(fromCny(amountCnyPerNight, currency, ratePerCny))
    // 该预订有效，计为一笔；放在裁剪判断之后，避免把区间外预订算进来。
    countedReservations += 1

    // 取（或初始化）该房型的聚合项：房型名取房型当前名称。
    const typeEntry = byTypeIndex.get(reservation.room_type_id) ?? {
      // 房型 id（分组键）。
      roomTypeId: reservation.room_type_id,
      // 房型当前名称，供前端直接展示。
      roomTypeName: reservation.room_type_name,
      // 房晚数与金额从 0 开始累加。
      nights: 0,
      amountCents: 0,
    }
    // 回写索引：首次创建时生效，已存在时是同一个对象引用（幂等写入）。
    byTypeIndex.set(reservation.room_type_id, typeEntry)

    // 逐晚累加到「按日」与「按房型」两个维度。
    for (const date of billed) {
      // 取当天的聚合项；取不到说明日期越界（防御性跳过，正常不会发生）。
      const dayEntry = dateIndex.get(date)
      // 日期越界（防御性分支）：跳过，正常不会发生
      if (dayEntry === undefined) {
        // 进入下一个房晚
        continue
      }
      // 按日：房晚数 +1、金额累加本币分。
      dayEntry.nights += 1
      // 按日累加金额（门店本币分）
      dayEntry.amountCents += amountBasePerNight
      // 按房型：同样 +1 房晚与累加金额（与按日同源，因此两处合计必然一致）。
      typeEntry.nights += 1
      // 按房型同步累加，与按日同源，保证两处合计一致
      typeEntry.amountCents += amountBasePerNight
      // 全局房晚数 +1。
      nights += 1
    }
  }

  // 合计由 byDate 累加得出（而不是另算一遍）：这样「按日明细之和」与「合计」永远相等。
  const totalCents = byDate.reduce((sum, entry) => sum + entry.amountCents, 0)
  // 按房型明细排序：金额降序优先（谁贡献最大一目了然）；
  // 金额相同按名称、再按 id 兜底，保证输出顺序稳定（分页 / 快照比对不会抖动）。
  const byRoomType = [...byTypeIndex.values()].sort(
    // 金额降序：贡献最大的房型排在最前
    (left, right) =>
      right.amountCents - left.amountCents ||
      left.roomTypeName.localeCompare(right.roomTypeName) ||
      left.roomTypeId.localeCompare(right.roomTypeId),
  )

  // 组装报表主结构（converted 稍后按需补充）。
  const report: RevenueReport = {
    // 门店 id：前端确认数据范围。
    hotelId,
    // 金额口径：门店本币。
    currency,
    // 统计区间（含头含尾）。
    from,
    // 截止日（含）
    to,
    // 汇总口径：房晚数、预订笔数、门店本币合计。
    nights,
    // 预订笔数（至少有一个有效房晚才算）
    reservations: countedReservations,
    // 门店本币合计，由 byDate 累加得出
    totalCents,
    // 明细口径：按日（连续、含 0 值日期）与按房型（金额降序）。
    byDate,
    // 按房型明细（金额降序）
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
    // 解析目标币种汇率：缺汇率时在此抛 400，整单失败。
    const targetRatePerCny = ratePerCny(query.displayCurrency)
    // 挂上折算结果：包含目标币种、所用汇率与折算后的合计。
    report.converted = {
      // 目标币种码。
      currency: query.displayCurrency,
      // 所用汇率（1 CNY 兑换目标币数量），便于前端解释金额来源。
      ratePerCny: targetRatePerCny,
      // 同币种直接复用 totalCents（短路），不同币种才做一次往返换算并取整。
      totalCents:
        // 同币种直接复用合计，避免同一份报表出现两个不同的合计值
        query.displayCurrency === currency
          ? totalCents
          : Math.round(toCny(totalCents, currency, ratePerCny) * targetRatePerCny),
    }
  }

  // 返回完整报表。
  return report
}

/**
 * 报表 CSV：单个文件，先「按日」明细（`from` 到 `to` 含尾，逐日一行），
 * 空行后「按房型」明细，再空行后汇总。
 * 金额是**门店本币**整数分（已按汇率折算），输出为元并固定两位小数，表头注明本币：
 * 本币为 CNY 时沿用「金额（本币元）」，其它本币写成「金额（USD 元）」这类明确文案。
 */
// 结构化 CSV：分成三个区块（按日 / 按房型 / 合计），空行分隔，便于财务在 Excel 里分段阅读。
export function revenueReportCsv(report: RevenueReport): string {
  // 金额列表头：CNY 门店用通用文案，其它本币显式写出币种码，避免误读成人民币。
  const amountHeader =
    // 表头：CNY 门店用通用文案，其它本币显式写出币种码
    report.currency === BASE_CURRENCY ? '金额（本币元）' : `金额（${report.currency} 元）`
  // 二维数组：每个内层数组是一行，数值型单元格由 toCsvText 负责转义。
  const rows: Array<Array<string | number>> = [
    // 区块一表头：日期 / 房晚数 / 金额（与 byDate 的字段一一对应）。
    ['日期', '房晚数', amountHeader],
    // 区块一数据：from 到 to 的每一天（含 to），空日期的金额为 0.00。
    ...report.byDate.map((entry) => [entry.date, entry.nights, centsToYuan(entry.amountCents)]),
    // 空行：分隔区块，Excel 中表现为一个空行。
    [],
    // 区块二表头：按房型汇总。
    ['房型', '房晚数', amountHeader],
    // 区块二数据：按金额降序的房型明细。
    ...report.byRoomType.map((entry) => [
      // 房型名称（当前名称）。
      entry.roomTypeName,
      // 该房型房晚数。
      entry.nights,
      // 该房型金额（本币元，两位小数）。
      centsToYuan(entry.amountCents),
    ]),
    // 空行：分隔汇总区。
    [],
    // 汇总行：总房晚数与本币合计（与 JSON 的 nights / totalCents 严格一致）。
    ['合计', report.nights, centsToYuan(report.totalCents)],
  ]
  // 统一序列化：处理引号 / 逗号 / 换行转义，并加 BOM 便于 Excel 识别 UTF-8。
  return toCsvText(rows)
}
