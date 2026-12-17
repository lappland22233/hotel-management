/**
 * 模块职责（http/idempotency.ts）：写接口的幂等（Idempotency-Key）支持。
 *
 * 要解决的现实问题：客户端超时重试、用户双击提交、移动端弱网重发，都可能把「创建预订」
 * 这类写请求发多次；若不拦截就会产生重复订单、重复扣减库存。
 *
 * 机制（客户端驱动）：
 * 1. 客户端为每个「逻辑操作」生成唯一 Idempotency-Key，重试时复用同一个键；
 * 2. 服务端用「员工 + 门店 + HTTP 方法 + 路径 + 键」五元组定位历史记录；
 * 3. 命中且 request_hash 一致 → 原样回放上次的状态码与响应体，不再执行业务逻辑；
 * 4. 命中但 request_hash 不同 → 409 IDEMPOTENCY_CONFLICT（键被复用到别的操作，拒绝猜测意图）；
 * 5. 首次成功执行后调用 saveIdempotent 落库，供后续重试回放。
 *
 * 为什么 scope 里必须带 hotel_id：ops_admin 可以切换门店，同一个键在不同门店属于不同操作，
 * 不能把 A 店的结果回放给 B 店（见 006 迁移里 idempotency_keys 的唯一索引）。
 *
 * 注意：只有「成功响应」才落库；失败不记录，允许客户端用同一个键重试。
 */
// 只引类型：需要从请求头读 Idempotency-Key、从 URL 取路径。
import { createHash } from 'node:crypto'
import type { Request } from 'express'

// SHA-256 摘要用于计算请求内容指纹：不需要密钥，只回答「是不是同一份内容」。
import { getDb } from '../db/index.ts'
// 幂等记录持久化在 SQLite（idempotency_keys 表），进程重启后依然能防重复。
import { nowIso } from '../lib/date.ts'
// 记录创建时间（created_at），便于后续按时间清理过期幂等记录。
import { errors } from './errors.ts'
// 统一错误工厂：参数不合法抛 400，键被复用于不同内容抛 409。

// 请求头名。HTTP 头大小写不敏感，express 的 req.get 会做归一化匹配。
const HEADER_NAME = 'Idempotency-Key'
// 键长度上限 200：避免超长字符串撑大索引，也能拦住「把整段 payload 当键」的异常输入。
const MAX_KEY_LENGTH = 200

// StoredResult：命中幂等记录后要回放给客户端的结果，与当初那次成功响应完全一致。
interface StoredResult {
  // 当初成功响应的 HTTP 状态码（通常是 200 / 201）。
  status: number
  // 当初响应的 JSON 体（已反序列化，可直接交给 res.json 输出）。
  body: unknown
}

// IdempotencyRow：idempotency_keys 表的原始行（snake_case），只在文件内部使用。
interface IdempotencyRow {
  // 请求内容指纹（SHA-256 十六进制），用来判断「同键是否同内容」。
  request_hash: string
  // 落库时的响应状态码。
  status_code: number
  // 落库时的响应体 JSON 字符串，回放前需要 JSON.parse。
  response_body: string
}

/** 请求内容指纹：同一键只允许对应同一内容。 */
// 参数 body：已解析的请求体（undefined 按 null 处理，保证「空体」也有稳定指纹）。
// 返回：64 位十六进制 SHA-256。
// 说明：不做键序规范化——JSON.stringify 保留对象属性插入顺序，同一份原文重复计算结果稳定；
// 宁可对「键序被重排」的请求判为冲突，也不放过内容真正不同的请求。
export function requestHash(body: unknown): string {
  // ?? null：undefined 会被 JSON.stringify 变成 undefined 并让 update 抛错，这里固定成 "null"。
  return createHash('sha256').update(JSON.stringify(body ?? null)).digest('hex')
}

/** 读取并校验 Idempotency-Key；缺失或格式不合法时返回 400。 */
// 参数 req：写请求；返回：去空白后的幂等键；异常：缺失 / 空白 / 超长时抛 400 VALIDATION_ERROR。
// 为什么强制要求：宁可让调用方显式声明操作唯一性，也不做「缺省自动生成」——
// 自动生成等于每次重试都是新操作，幂等就彻底失效了。
export function requireIdempotencyKey(req: Request): string {
  // trim 去掉客户端或代理可能附加的空白；未带该头时得到 undefined。
  const key = req.get(HEADER_NAME)?.trim()
  // 空值（未传或只有空白）直接拒绝。
  if (!key) {
    // 400：明确告诉调用方缺的是哪个请求头。
    throw errors.validation('缺少 Idempotency-Key 请求头')
  }
  // 长度上限校验：超长键多半是客户端把整段 payload 当键。
  if (key.length > MAX_KEY_LENGTH) {
    // 400：提示过长而不是静默截断（截断会让不同请求撞到同一个键）。
    throw errors.validation('Idempotency-Key 过长')
  }
  // 返回原始键：区分大小写，按字节精确匹配。
  return key
}

/** 当前请求的具体路径，不含查询串。 */
// 为什么不用 req.path：在挂在子路由（如 /api/admin）里的处理器中，req.path 是相对路径，
// 而 originalUrl 是完整路径；用完整路径做幂等作用域，才能保证不同挂载点之间不串号。
// 去掉查询串的原因：查询串变化（如 ?_=时间戳）不代表业务操作不同。
export function idempotencyPath(req: Request): string {
  // split('?')[0] 取路径部分；?? req.path 兜底；toString() 确保结果一定是 string 而不是数组。
  return (req.originalUrl.split('?')[0] ?? req.path).toString()
}

/**
 * 查找已提交的结果。
 * 同员工 + 同门店 + 同方法 + 同路径 + 同键：内容一致返回原结果，内容不同返回 409。
 *
 * `hotelId` 进入作用域是必须的：`ops_admin` 切换门店后，同一个键属于新门店的新作用域，
 * 不能回放到另一家门店的旧结果（见 006 迁移）。
 */
// 参数：staffId / hotelId / method / path / key 组成五元作用域，hash 用于内容一致性判断。
// 返回：命中且内容一致 → StoredResult（调用方应直接回放，绝不能再执行业务）；
//       未命中 → null（该键的首次执行）；
//       命中但内容不同 → 抛 409 IDEMPOTENCY_CONFLICT。
// 副作用：只读查询。
export function findIdempotent(
  // 员工 id：不同员工即使撞名同名键也互相独立，避免跨用户串号。
  staffId: string,
  // 门店 id：ops_admin 切换门店后属于新作用域（对应唯一索引里的一列）。
  hotelId: string,
  // HTTP 方法：同路径的 GET 与 POST 是两个不同操作。
  method: string,
  // 具体路径（已去掉查询串）。
  path: string,
  // 客户端提供的幂等键。
  key: string,
  // 本次请求体的指纹，用于与库中的 request_hash 比对。
  hash: string,
): StoredResult | null {
  // 预处理并执行查询，命中行为 unknown，随后断言成 IdempotencyRow。
  const row = getDb()
    // SQL 要点（模板字符串内不能写注释，故在此说明）：
    // - SELECT 只取「判断 + 回放」必需的三列：request_hash、status_code、response_body；
    // - FROM idempotency_keys 是幂等记录表；
    // - WHERE 的五个条件正是该表的唯一索引（staff + hotel + method + path + key），
    //   与下方 INSERT ... ON CONFLICT 的冲突列完全一致，保证查与写的作用域不会错位；
    // - 全部用 ? 占位，由 .get(...) 绑定参数，杜绝 SQL 注入。
    .prepare(
      `SELECT request_hash, status_code, response_body
         FROM idempotency_keys
        WHERE staff_id = ? AND hotel_id = ? AND method = ? AND path = ? AND key = ?`,
    )
    // 绑定顺序必须与 WHERE 中 ? 出现顺序一致；无命中返回 undefined。
    .get(staffId, hotelId, method, path, key) as IdempotencyRow | undefined

  // 没有历史记录：这是该键的第一次执行。
  if (!row) {
    // 让调用方继续执行业务逻辑（执行成功后必须调 saveIdempotent 落库）。
    return null
  }
  // 键已存在但请求内容不同：客户端把同一个键用在了另一个操作上，属于客户端 bug。
  if (row.request_hash !== hash) {
    // 抛 409 而不是覆盖旧记录：覆盖会让先前发出的重试拿到错误结果。
    throw errors.idempotencyConflict()
  }
  // 内容一致：回放历史结果；JSON.parse 还原落库时 stringify 过的响应体。
  return { status: row.status_code, body: JSON.parse(row.response_body) as unknown }
}

/** 记录成功响应，供同键重试原样回放；作用域与 findIdempotent 一致（含门店）。 */
// 参数：作用域五元组 + hash + 本次成功响应的 status 与 body。
// 副作用：INSERT 写库；返回 void。
// 只在「业务执行成功」后调用：失败响应不落库，客户端才能用同一个键重试。
export function saveIdempotent(
  // 员工 id。
  staffId: string,
  // 门店 id。
  hotelId: string,
  // HTTP 方法。
  method: string,
  // 具体路径。
  path: string,
  // 客户端幂等键。
  key: string,
  // 请求体指纹，供 findIdempotent 判断「是否同一内容」。
  hash: string,
  // 本次响应的状态码（通常是 201）。
  status: number,
  // 本次响应的 JSON 体，落库前序列化。
  body: unknown,
): void {
  // 取数据库连接并执行写入（better-sqlite3 为同步 API，语句执行期间同步阻塞）。
  getDb()
    // SQL 要点（模板字符串内不能写注释，故在此说明）：
    // - INSERT 的列顺序与 VALUES 的 9 个占位符一一对应；
    // - 作用域五列 + request_hash + status_code + response_body + created_at；
    // - ON CONFLICT 命中同一个幂等键时 DO NOTHING：并发重试时两个请求可能同时通过
    //   findIdempotent，先落库者的结果才可信，后到者不覆盖；
    // - 全部参数化绑定，杜绝 SQL 注入。
    .prepare(
      `INSERT INTO idempotency_keys
         (staff_id, hotel_id, method, path, key, request_hash, status_code, response_body, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (staff_id, hotel_id, method, path, key) DO NOTHING`,
    )
    // 按占位符顺序绑定；body 经 JSON.stringify 序列化（调用方需保证其可序列化）。
    .run(staffId, hotelId, method, path, key, hash, status, JSON.stringify(body), nowIso())
}
