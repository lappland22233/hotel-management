/*
 * 模块职责：SQLite 连接管理与事务封装（整个 API 的数据访问底座）。
 *
 * 设计要点：
 * - 使用 Node 内置的 `node:sqlite`（DatabaseSync），同步 API：
 *   在单进程部署下，「读-判断-写」天然串行，不会出现两个请求同时卖出最后一间房；
 * - 连接为进程级单例，首次使用时惰性创建（便于测试指定 :memory: 库）；
 * - 连接建立时统一设置外键约束、忙等超时与 WAL 日志模式，
 *   保证多门店数据的引用完整性（hotel_id 外键）与崩溃后的可恢复性；
 * - 对外只暴露 `getDb` / `closeDb` / `withTransaction`，业务模块不自行开事务，
 *   从而保证「预订、房态、审计日志」的写入要么全成功要么全回滚。
 */

// 数据目录可能尚不存在（首次启动），需要递归创建
import { mkdirSync } from 'node:fs'
// 取数据库文件的所在目录，用于创建缺失的 data/ 目录
import { dirname } from 'node:path'
// Node 24 内置的同步 SQLite 驱动，无需任何原生模块编译
import { DatabaseSync } from 'node:sqlite'

// 运行配置：数据库文件路径（绝对路径或 :memory:）
import { config } from '../config.ts'

/**
 * SQLite 连接。
 * Node 24 内置 node:sqlite，无需原生依赖；同步 API 与单进程部署即可满足本项目。
 */
let database: DatabaseSync | null = null

/**
 * 获取进程级唯一的数据库连接（惰性创建）。
 *
 * @returns 已配置好 PRAGMA 的连接实例
 * @throws 数据目录无法创建、数据库文件损坏或被占用时由驱动抛出
 *
 * 副作用：首次调用会创建目录、打开/新建数据库文件，并设置连接级 PRAGMA。
 * 业务上意味着「任何数据访问都会自动确保库可用」，无需额外初始化步骤。
 */
export function getDb(): DatabaseSync {
  // 单例判断：只有首次调用（或 closeDb 之后）才真正建连
  if (!database) {
    // 内存库没有磁盘路径，不能也不需要创建目录（测试用 :memory: 时走这里跳过）
    if (config.databaseFile !== ':memory:') {
      // 递归创建 data/ 目录：首次启动时目录可能完全不存在
      mkdirSync(dirname(config.databaseFile), { recursive: true })
    }
    // 打开（或新建）数据库文件；:memory: 表示为本次进程私有内存库
    database = new DatabaseSync(config.databaseFile)
    // 开启外键约束：SQLite 默认关闭，不开的话 hotel_id 指向不存在的门店也不会报错，
    // 会造成跨门店脏数据与孤儿预订
    database.exec('PRAGMA foreign_keys = ON;')
    // 写锁冲突时最多等 5 秒再报 SQLITE_BUSY：避免并发写（如批量导入+前台入住）直接失败
    database.exec('PRAGMA busy_timeout = 5000;')
    // 磁盘库改用 WAL：读写不互相阻塞，且崩溃后可用日志恢复；内存库不支持 WAL 故跳过
    if (config.databaseFile !== ':memory:') {
      // WAL 模式写入的是 -wal 文件，需配合优雅退出时的 closeDb 才能完整落盘
      database.exec('PRAGMA journal_mode = WAL;')
    }
  }
  // 返回已就绪的连接（后续调用直接复用，避免频繁开关库带来的开销）
  return database
}

/**
 * 补充说明：
 * 副作用：关闭底层句柄并把单例置空，使下次 getDb 重新建连。
 * 正常关闭时驱动会做 WAL 检查点，未提交事务由 SQLite 自动回滚。
 */
/** 关闭连接，供测试或优雅退出使用。 */
export function closeDb(): void {
  // 未建连时无需动作（例如启动失败提前退出、测试未使用数据库）
  if (database) {
    // 关闭句柄：释放文件锁并完成 WAL 合并
    database.close()
    // 置空单例，保证状态与真实连接一致，避免拿到已关闭的连接
    database = null
  }
}

/**
 * 事务嵌套深度。
 * node:sqlite 的 DatabaseSync 没有 isTransaction 之类的只读属性，
 * 这里用模块级计数判断「是否已在外层事务中」，从而支持嵌套调用。
 */
let transactionDepth = 0

/**
 * 在一个写事务中执行。
 * 使用 BEGIN IMMEDIATE 立即取得写锁，配合同步驱动避免并发超卖。
 *
 * 支持嵌套：已有外层事务时内层不再 BEGIN，直接执行回调，
 * 提交与回滚都由最外层负责，因此任一深层抛错会让整笔事务回滚。
 *
 * **先取锁再计数**：`transactionDepth += 1` 必须放在 `BEGIN IMMEDIATE` 成功之后。
 * BEGIN 可能因写锁冲突（SQLITE_BUSY）直接抛错，此时并没有进入事务；
 * 若先加计数，失败后深度永久 > 0，后续所有调用都会误走「内层」分支，
 * 既不 BEGIN 也不 COMMIT/ROLLBACK，中途抛错时已写入的数据会残留。
 *
 * @param work 事务内要执行的回调，入参为当前连接（供其内联准备语句）
 * @returns 回调的返回值，便于把 INSERT 后的 id 或统计结果带出事务
 * @throws 回调抛出的原始异常（先回滚再原样抛出，不吞掉业务错误码）
 *
 * 业务含义：预订创建、入住/退房、房态变更、审计日志写入都包在这里，
 * 保证「房间状态、预订记录、审计流水」三者原子一致 —— 不会出现记了账却没改房态。
 */
export function withTransaction<T>(work: (db: DatabaseSync) => T): T {
  // 取连接；若尚未建连会顺带完成建连与 PRAGMA 设置
  const db = getDb()

  // 已处于外层事务中：本次只借用，不重复 BEGIN（SQLite 不支持嵌套 BEGIN）
  if (transactionDepth > 0) {
    // 内层只借用外层事务，不改变深度：提交/回滚仍归最外层
    return work(db)
  }

  // 立即取写锁：把「读库存→判断可售→写入预订」串行化，避免超卖
  db.exec('BEGIN IMMEDIATE')
  // BEGIN 已成功，此时才计入深度（失败时不会走到这里，避免深度泄漏）
  transactionDepth += 1
  // 用 try/finally 保证无论成功失败都会把深度还原
  try {
    // 执行业务回调；返回值可能是新建预订 id、更新行数等
    const result = work(db)
    // 全部成功才提交：到这一步上游的房态/审计写入才真正生效
    db.exec('COMMIT')
    // 把业务结果原样返回给调用方
    return result
  } catch (error) {
    // 任一步失败：整笔回滚，避免留下「房间已占但预订没建成」的半成品
    try {
      // 主动回滚事务
      db.exec('ROLLBACK')
    } catch {
      // 回滚失败时不覆盖原始异常
    }
    // 抛出原始异常，保留业务错误码，交由上层映射成 HTTP 响应
    throw error
  } finally {
    // 无论提交还是回滚都要递减深度，否则后续调用会误判为「仍在事务中」
    transactionDepth -= 1
  }
}
