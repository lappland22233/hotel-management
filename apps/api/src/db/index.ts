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
 * 在一个写事务中执行。
 * 使用 BEGIN IMMEDIATE 立即取得写锁，配合同步驱动避免并发超卖。
 */
export function withTransaction<T>(work: (db: DatabaseSync) => T): T {
  const db = getDb()
  db.exec('BEGIN IMMEDIATE')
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
  }
}
