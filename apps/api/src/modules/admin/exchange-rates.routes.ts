/**
 * 汇率维护（管理后台的「汇率设置」）。
 *
 * 业务背景：系统内金额一律以「门店本币的整数分」入库，跨币种只发生在**展示与报表折算**，
 * 因此汇率是一张与门店无关的全局表：基准币种恒为 CNY，每个币种记录
 * 「1 CNY 能换多少该币种」×1,000,000 的整数（`rate_micro`），用整数存储规避浮点误差。
 *
 * 端点：
 * - GET /exchange-rates：读取全部非基准币种汇率（报表 / 展示需要）；
 * - PUT /exchange-rates/:currency：新增或更新某币种汇率（仅运维管理员）。
 */
// Router：本模块的子路由实例。
import { Router } from 'express'
// z：请求体与路径参数的校验库。
import { z } from 'zod'

// getDb：读写 exchange_rates 表的 sqlite 连接。
import { getDb } from '../../db/index.ts'
// requirePermission：RBAC 校验，读取用 report:view，写入用 hotel:manage。
import { requirePermission } from '../../http/auth.ts'
// errors：构造 400 / 404 等标准业务错误。
import { errors } from '../../http/errors.ts'
// parseWith：schema + 数据 → 校验后的值，失败抛 400。
import { parseWith } from '../../http/validation.ts'
// nowIso：更新时间的统一格式（ISO 8601），便于前端展示与排序。
import { nowIso } from '../../lib/date.ts'
// ExchangeRate：对外 DTO 类型；ExchangeRateRow：数据库行类型（仅类型导入）。
import type { ExchangeRate, ExchangeRateRow } from '../shared/mappers.ts'

/**
 * 汇率维护（全局，与门店无关）。
 *
 * 汇率只用于展示与报表折算，入库金额始终是门店本币的整数分。
 * `rate_micro` 是「1 CNY 兑换的目标币数量 × 1,000,000」的整数，用整数存储避免浮点误差。
 * 因此这两个接口不解析 `hotelId`：基准币种恒为 CNY，汇率是全局唯一的一份。
 */

/** 基准币种：汇率表的语义基准，本身不入库也不出现在 rates 中。 */
// 语义：其他币种的 rate 都是相对 CNY 的，因此 CNY 自身的汇率恒为 1，无需存储。
const BASE_CURRENCY = 'CNY'

// 微单位换算系数：1 个货币单位 = 1,000,000 个 micro，支持最多 6 位小数。
const MICRO = 1_000_000

/** 允许浮点比较的容差，远小于 1 个微单位，只吸收除法带来的表示误差。 */
// 1e-9 远小于一个 micro（1e-6），因此不会把真实的第 7 位小数误判为合法。
const RATE_EPSILON = 1e-9

// 可表示上限：rate_micro 必须落在 JS 安全整数范围内，否则序列化会丢精度。
const UPDATE_MAX_MICRO = Number.MAX_SAFE_INTEGER

/** rate_micro → 小数：只做截断，不四舍五入，保证展示值与设置值一致（最多 6 位小数）。 */
// 用截断而非 round：写入时已做 Math.round，读取再 round 会引入二次取整误差。
function ratePerCnyFromMicro(rateMicro: number): number {
  // trunc 后除以 MICRO：还原为最多 6 位小数
  return Math.trunc(rateMicro) / MICRO
}

/**
 * 正数且最多 6 位小数。
 * 用「×1e6 取整后再比回原值」判断小数位，避免浮点直接比较出噪声：
 * 0.1 + 0.2 之类的表示误差在容差内仍放行，0.1234567 这类真实第 7 位则被拒绝。
 */
// 链式 refine：每一条都追加一个失败原因，前端可逐条提示。
const ratePerCnySchema = z
  // 基础类型必须是数字（缺省错误文案覆盖 NaN 的默认提示）。
  .number({ error: '汇率必须是数字' })
  // 显式拦掉 NaN / Infinity：JSON 里可能出现 null（转数字后为 NaN）。
  .refine((value) => Number.isFinite(value), '汇率必须是数字')
  // 汇率必须为正：0 或负数会让报表除法产生 Infinity / 负数金额。
  .refine((value) => value > 0, '汇率必须大于 0')
  // 小数位校验：×1e6 取整后与原值相差不超过容差，说明第 7 位起没有有效数字。
  .refine(
    // 小数位校验：×1e6 取整后与原值之差不超过容差
    (value) => Math.abs(Math.round(value * MICRO) / MICRO - value) <= RATE_EPSILON,
    // 超过 6 位有效小数：拒绝，避免存取不一致
    '汇率最多支持 6 位小数',
  )
  // 上限校验：换算成 micro 后必须仍是安全整数，避免存储溢出。
  .refine((value) => Math.round(value * MICRO) <= UPDATE_MAX_MICRO, '汇率超出可表示范围')

// PUT 请求体：只允许 ratePerCny 一个字段，多传字段直接 400（避免拼写错误被静默忽略）。
const updateRateSchema = z.strictObject({ ratePerCny: ratePerCnySchema })

/** 路径参数先 trim / 大写化再校验，容忍 `usd`、` usd ` 这类书写差异。 */
// 非字符串（理论上不会出现）统一返回空串，交给后续正则校验统一报错。
function normalizeCurrency(raw: unknown): string {
  // 非字符串按空串处理，交给后续正则统一报错
  return typeof raw === 'string' ? raw.trim().toUpperCase() : ''
}

/** 校验币种：三字母大写、非基准币种。 */
// 币种码是 ISO 4217 风格的三字母大写，这里只做形态校验，不维护币种白名单（避免限制业务扩展）。
function parseCurrencyParam(raw: unknown): string {
  // 先归一化：去空格 + 转大写，让 usd / USD / " usd " 都能被接受。
  const currency = normalizeCurrency(raw)
  // 形态校验：必须是三位大写字母。
  if (!/^[A-Z]{3}$/.test(currency)) {
    // 400：错误挂在 currency 字段上，前端可高亮路径参数。
    throw errors.validation('币种应为三位大写字母', { currency: '币种应为三位大写字母' })
  }
  // 基准币种不需要也不允许设置汇率（它恒为 1），显式拒绝避免表中出现 CNY 行。
  if (currency === BASE_CURRENCY) {
    // 基准币种恒为 1，不允许也不需要在表中维护
    throw errors.validation('基准币种 CNY 无需设置汇率', {
      // 字段级错误挂到 currency，前端可定位到路径参数
      currency: '基准币种 CNY 无需设置汇率',
    })
  }
  // 返回归一化后的币种，后续直接作为主键使用。
  return currency
}

/**
 * 读取全部汇率（排除基准币种 CNY）。
 * 按币种字母序返回，保证同一份数据每次输出的顺序稳定，便于前端与人工比对。
 */
function listExchangeRateRows(): ExchangeRateRow[] {
  // 读取全部汇率
  return getDb()
    // 排除基准币种 CNY，按字母序保证输出稳定
    .prepare(
      // WHERE currency <> ? 排除 CNY：基准币种不入库，即使历史误插也不会返回给前端。
      `SELECT currency, rate_micro, updated_at FROM exchange_rates
        WHERE currency <> ?
        ORDER BY currency ASC`,
    )
    // 绑定基准币种参数
    .all(BASE_CURRENCY) as unknown as ExchangeRateRow[]
}

/** 按币种读取单条汇率；不存在返回 undefined 由调用方决定如何处理。 */
// 写入后回读用这个函数，保证返回的是库里真实落盘的值。
function findExchangeRateRow(currency: string): ExchangeRateRow | undefined {
  // 按币种读取单条汇率（写入后回读用）
  return getDb()
    // 只取计算与回显所需的列
    .prepare('SELECT currency, rate_micro, updated_at FROM exchange_rates WHERE currency = ?')
    // 不存在时返回 undefined，由调用方决定如何处理
    .get(currency) as ExchangeRateRow | undefined
}

/** 数据库行 → 对外 DTO：把整数 micro 还原成最多 6 位小数，字段名转成 camelCase。 */
// 对外不暴露 rate_micro，避免前端误把整数当小数用（差 6 个数量级）。
function toRate(row: ExchangeRateRow): ExchangeRate {
  // 映射成对外 DTO：整数 micro → 小数，字段名转 camelCase
  return {
    // 币种码（三位大写）。
    currency: row.currency,
    // 小数形式的「1 CNY 兑换该币种数量」。
    ratePerCny: ratePerCnyFromMicro(row.rate_micro),
    // 最后更新时间，前端据此判断汇率是否过期。
    updatedAt: row.updated_at,
  }
}

/** 汇率维护：读取对经理与运维开放，写入仅运维（`hotel:manage`）。 */
// 子路由实例：路径为绝对路径，由 admin 聚合路由统一挂载。
export const adminExchangeRatesRouter: Router = Router()

// GET /exchange-rates：读取全量汇率。用 report:view 权限——汇率只服务于报表与展示。
adminExchangeRatesRouter.get('/exchange-rates', requirePermission('report:view'), (_req, res) => {
  // 与门店无关，因此直接读全局表；响应里带上基准币种，前端无需硬编码 CNY。
  res.json({ baseCurrency: BASE_CURRENCY, rates: listExchangeRateRows().map(toRate) })
})

// PUT /exchange-rates/:currency：新增或更新。写操作要求 hotel:manage（实质上是运维管理员的专属权限）。
adminExchangeRatesRouter.put(
  // 路径含币种参数；同一币种再次 PUT 即为更新，语义上是幂等的「设置」。
  '/exchange-rates/:currency',
  // 权限码：改汇率会影响所有门店的报表金额，因此不能开放给经理。
  requirePermission('hotel:manage'),
  // PUT 处理器：先校验路径币种，再校验请求体
  (req, res) => {
    // 解析并规范化路径中的币种（大写化 + 三位字母校验 + 非基准币种校验）。
    const currency = parseCurrencyParam(req.params.currency)
    // 校验请求体：ratePerCny 必须是正数且最多 6 位小数。
    const input = parseWith(updateRateSchema, req.body)

    // 转成整数 micro：写入时四舍五入，读取时截断，二者配合保证 6 位小数内可逆。
    const rateMicro = Math.round(input.ratePerCny * MICRO)
    // 记录本次更新时间，供前端展示「汇率最后更新于」。
    const timestamp = nowIso()
    // UPSERT：币种是主键，存在则更新、不存在则插入，避免先查后写的竞态。
    getDb()
      // UPSERT 语句：以 currency 为主键，存在则更新
      .prepare(
        // ON CONFLICT(currency) 依赖 currency 的唯一约束；更新时同时刷新 rate_micro 与时间戳。
        `INSERT INTO exchange_rates (currency, rate_micro, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(currency) DO UPDATE SET
           rate_micro = excluded.rate_micro,
           updated_at = excluded.updated_at`,
      )
      // 参数顺序与占位符一致：币种、micro、时间戳
      .run(currency, rateMicro, timestamp)

    // 写后回读，返回库里真实落盘的值，避免把请求值当成结果回显。
    // 同时暴露「写入成功但读不到」这种极不可能的异常，而不是返回一个虚构的响应。
    const stored = findExchangeRateRow(currency)
    // 理论上 UPSERT 后必然存在；兜底 404 保证响应永远反映真实状态。
    if (stored === undefined) {
      // 兜底分支：UPSERT 之后读不到属于异常状态，不返回虚构数据
      throw errors.notFound('未找到该汇率')
    }
    // 返回规范化后的汇率（小数形式 + 更新时间）。
    res.json(toRate(stored))
  },
)
