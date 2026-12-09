import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { config } from '../config.ts'

/**
 * SQLite 连接。
 * Node 24 内置 node:sqlite，无需原生依赖；同步 API 与单进程部署即可满足本项目。
 */
let database: DatabaseSync | null = null

export function getDb(): DatabaseSync {
  if (!database) {
    if (config.databaseFile !== ':memory:') {
      mkdirSync(dirname(config.databaseFile), { recursive: true })
    }
    database = new DatabaseSync(config.databaseFile)
    database.exec('PRAGMA foreign_keys = ON;')
    database.exec('PRAGMA busy_timeout = 5000;')
    if (config.databaseFile !== ':memory:') {
      database.exec('PRAGMA journal_mode = WAL;')
    }
  }
  return database
}

/** 关闭连接，供测试或优雅退出使用。 */
export function closeDb(): void {
  if (database) {
    database.close()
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
 */
export function withTransaction<T>(work: (db: DatabaseSync) => T): T {
  const db = getDb()

  if (transactionDepth > 0) {
    // 内层只借用外层事务，不改变深度：提交/回滚仍归最外层
    return work(db)
  }

  db.exec('BEGIN IMMEDIATE')
  transactionDepth += 1
  try {
    const result = work(db)
    db.exec('COMMIT')
    return result
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // 回滚失败时不覆盖原始异常
    }
    throw error
  } finally {
    transactionDepth -= 1
  }
}
