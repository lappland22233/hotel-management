import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { getDb } from './index.ts'
import { isMainModule } from '../lib/is-main.ts'

const migrationsDir = fileURLToPath(new URL('../../migrations', import.meta.url))

/**
 * 按文件名顺序执行未应用的迁移。
 * 已应用的迁移记录在 _migrations 中，空库和已有库都可重复运行。
 */
export function runMigrations(): string[] {
  const db = getDb()
  db.exec(`
    CREATE TABLE IF NOT EXISTS _migrations (
      name TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `)

  const appliedRows = db.prepare('SELECT name FROM _migrations ORDER BY name').all() as Array<{
    name: string
  }>
  const applied = new Set(appliedRows.map((row) => row.name))

  const files = readdirSync(migrationsDir)
    .filter((name) => name.endsWith('.sql'))
    .sort((left, right) => left.localeCompare(right))

  const executed: string[] = []
  for (const file of files) {
    if (applied.has(file)) {
      continue
    }
    const sql = readFileSync(join(migrationsDir, file), 'utf8')
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(sql)
      db.prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)').run(
        file,
        new Date().toISOString(),
      )
      db.exec('COMMIT')
    } catch (error) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // 保留原始异常
      }
      throw new Error(`执行迁移 ${file} 失败`, { cause: error })
    }
    executed.push(file)
  }
  return executed
}

if (isMainModule(import.meta.url)) {
  const executed = runMigrations()
  if (executed.length === 0) {
    console.log('数据库已是最新状态，无需迁移')
  } else {
    console.log(`已执行迁移：${executed.join(', ')}`)
  }
}
