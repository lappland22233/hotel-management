import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { DatabaseSync } from 'node:sqlite'

import { getDb } from './index.ts'
import { hasDataFix, runDataFix } from './data-fixes.ts'
import { isMainModule } from '../lib/is-main.ts'

const migrationsDir = fileURLToPath(new URL('../../migrations', import.meta.url))

/**
 * `ALTER TABLE <表> ADD [COLUMN] <列>`。
 * SQLite 没有 `ADD COLUMN IF NOT EXISTS`，迁移文件要在老库上可重复执行，
 * 因此执行前按 pragma_table_info 判断列是否已存在，已存在则跳过该语句。
 */
const ADD_COLUMN_PATTERN =
  /^\s*ALTER\s+TABLE\s+"?(\w+)"?\s+ADD\s+(?:COLUMN\s+)?"?(\w+)"?/i

function columnExists(db: DatabaseSync, table: string, column: string): boolean {
  const rows = db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{
    name: string
  }>
  return rows.some((row) => row.name.toLowerCase() === column.toLowerCase())
}

/**
 * 去掉语句开头的空白与注释（行注释、块注释）。
 * 迁移文件习惯在语句上方写注释，而注释会跟着下一条语句一起被切分出来；
 * 不剥离的话 `ALTER TABLE ...` 前的注释会让「列已存在则跳过」的判断失效。
 */
export function stripLeadingComments(statement: string): string {
  let text = statement
  for (;;) {
    const trimmed = text.replace(/^[\s;]+/, '')
    if (trimmed.startsWith('--')) {
      const end = trimmed.indexOf('\n')
      if (end === -1) {
        return ''
      }
      text = trimmed.slice(end + 1)
      continue
    }
    if (trimmed.startsWith('/*')) {
      const end = trimmed.indexOf('*/')
      if (end === -1) {
        return ''
      }
      text = trimmed.slice(end + 2)
      continue
    }
    return trimmed
  }
}

/**
 * 按分号拆分语句，跳过字符串字面量与注释中的分号。
 * 迁移文件里没有触发器（内部含分号），因此顶层拆分足够安全；
 * 拆分的目的是逐句判断 ALTER TABLE 是否已被应用过。
 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = []
  let current = ''
  let index = 0
  while (index < sql.length) {
    const char = sql[index]!
    const next = sql[index + 1]

    if (char === '-' && next === '-') {
      const end = sql.indexOf('\n', index)
      const stop = end === -1 ? sql.length : end
      current += sql.slice(index, stop)
      index = stop
      continue
    }
    if (char === '/' && next === '*') {
      const end = sql.indexOf('*/', index + 2)
      const stop = end === -1 ? sql.length : end + 2
      current += sql.slice(index, stop)
      index = stop
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      const quote = char
      let stop = index + 1
      while (stop < sql.length) {
        if (sql[stop] === quote) {
          if (sql[stop + 1] === quote) {
            stop += 2
            continue
          }
          stop += 1
          break
        }
        stop += 1
      }
      current += sql.slice(index, stop)
      index = stop
      continue
    }
    if (char === ';') {
      statements.push(current)
      current = ''
      index += 1
      continue
    }
    current += char
    index += 1
  }
  statements.push(current)
  return statements.filter((statement) => statement.trim() !== '')
}

/** 执行单个迁移文件；已存在的列自动跳过，使 004 / 006 这类增量迁移可重复执行。 */
export function applyMigrationSql(db: DatabaseSync, sql: string): void {
  for (const statement of splitSqlStatements(sql)) {
    const match = ADD_COLUMN_PATTERN.exec(stripLeadingComments(statement))
    if (match) {
      const [, table, column] = match
      if (table !== undefined && column !== undefined && columnExists(db, table, column)) {
        continue
      }
    }
    db.exec(statement)
  }
}

/**
 * 迁移文件顶部的指令：`-- migrate:no-transaction`。
 *
 * 语义：这份迁移不能套用默认的事务包装，执行器要先在事务外调整连接级 PRAGMA
 * （表重建需要 `PRAGMA foreign_keys = OFF`，否则 DROP TABLE 会按 ON DELETE
 * 级联删除子表数据，而该 PRAGMA 在事务内无效），再自行开启事务执行。
 * 指令只改变「事务与 PRAGMA 的开启顺序」，不放弃原子性：DDL 与迁移记录仍在
 * 同一个事务里，失败整体回滚。文件内不要再写 BEGIN/COMMIT。
 */
const REBUILD_DIRECTIVE = /^[ \t]*--[ \t]*migrate:no-transaction[ \t]*$/im

/** 迁移文件是否要求关闭外键约束执行（表重建类迁移）。 */
export function needsForeignKeysOff(sql: string): boolean {
  return REBUILD_DIRECTIVE.test(sql)
}

/**
 * 迁移文件顶部的指令：`-- migrate:data-fix <name>`。
 *
 * 语义：这份迁移除了 SQL 还要跑一段 JS **数据修正**（见 `db/data-fixes.ts`）。
 * SQLite 没有 IANA 时区换算之类的能力，像「按门店时区把 `checked_in_at` 换算成
 * 当地日期」只能由 JS 做，所以把修正放在注册表里、由文件按名字声明。
 *
 * 取下第一个匹配（一个文件只做一件事，多写没有意义）。
 * 执行顺序是「执行 SQL（可以为空）→ 跑数据修正 → 记 `_migrations`」，
 * 三者同在一个事务内，任一步失败整体回滚。
 */
const DATA_FIX_DIRECTIVE = /^[ \t]*--[ \t]*migrate:data-fix[ \t]+(\S+)[ \t]*$/im

/** 迁移文件声明的数据修正名称；未声明返回 `undefined`。 */
export function parseDataFixDirective(sql: string): string | undefined {
  return DATA_FIX_DIRECTIVE.exec(sql)?.[1]
}

function recordMigration(db: DatabaseSync, file: string): void {
  db.prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)').run(
    file,
    new Date().toISOString(),
  )
}

/**
 * 需要关闭外键约束的迁移（文件顶部声明 `-- migrate:no-transaction`）。
 *
 * 顺序：事务外关 FK → 开事务 → 执行 SQL → 跑数据修正（若声明）→ 校验外键一致性
 * → 记迁移 → 提交；任一步失败整体回滚，最后无条件把 FK 恢复为 ON。
 * 迁移记录与 DDL、数据修正在同一事务内，所以「执行成功但没记账」或
 * 「记了账但 DDL / 数据未生效」都不会发生。返回数据修正更新的行数。
 */
function applyRebuildMigration(
  db: DatabaseSync,
  file: string,
  sql: string,
  dataFix: string | undefined,
): number {
  db.exec('PRAGMA foreign_keys = OFF')
  try {
    db.exec('BEGIN IMMEDIATE')
    applyMigrationSql(db, sql)
    const changed = dataFix === undefined ? 0 : runDataFix(db, dataFix, file)
    const violations = db
      .prepare('SELECT * FROM pragma_foreign_key_check')
      .all() as unknown as Array<Record<string, unknown>>
    if (violations.length > 0) {
      throw new Error(`重建后外键不一致：${JSON.stringify(violations.slice(0, 5))}`)
    }
    recordMigration(db, file)
    db.exec('COMMIT')
    return changed
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // 保留原始异常
    }
    throw new Error(`执行迁移 ${file} 失败`, { cause: error })
  } finally {
    db.exec('PRAGMA foreign_keys = ON')
  }
}

/**
 * 默认路径：一个事务包住「SQL → 数据修正 → 迁移记录」。
 * 数据修正的失败同样让 DDL 与记录一起回滚，不会留下「表改了但数据没修」的半成品。
 */
function applyTransactionMigration(
  db: DatabaseSync,
  file: string,
  sql: string,
  dataFix: string | undefined,
): number {
  db.exec('BEGIN IMMEDIATE')
  try {
    applyMigrationSql(db, sql)
    const changed = dataFix === undefined ? 0 : runDataFix(db, dataFix, file)
    recordMigration(db, file)
    db.exec('COMMIT')
    return changed
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // 保留原始异常
    }
    throw new Error(`执行迁移 ${file} 失败`, { cause: error })
  }
}

/**
 * 数据修正的结果落在日志里：提交成功后才打印，回滚的迁移不会出现「更新了 N 行」。
 * 更新 0 行（空库、或数据本来就对）不打日志，否则每个新库都会刷一行噪音。
 */
function logDataFix(file: string, name: string | undefined, changed: number): void {
  if (name === undefined || changed === 0) {
    return
  }
  console.log(`迁移 ${file} 数据修正 ${name}：更新 ${changed} 行`)
}

/**
 * 按文件名顺序执行未应用的迁移。
 * 已应用的迁移记录在 _migrations 中，空库和已有库都可重复运行。
 *
 * 每个文件的执行顺序固定为「SQL（可能为空）→ 数据修正（若声明）→ 记 _migrations」，
 * 数据修正与结构变更同事务：修正失败时该文件整体回滚，下次还会重跑。
 * 未知的数据修正名在执行任何 SQL 之前就抛错并指出文件名。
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
    const dataFix = parseDataFixDirective(sql)
    if (dataFix !== undefined && !hasDataFix(dataFix)) {
      // 声明了却没实现：属于迁移写错，不能静默跳过（否则该修的数据永远错着）
      throw new Error(`迁移 ${file} 声明了未知的数据修正：${dataFix}`)
    }
    const changed = needsForeignKeysOff(sql)
      ? applyRebuildMigration(db, file, sql, dataFix)
      : applyTransactionMigration(db, file, sql, dataFix)
    logDataFix(file, dataFix, changed)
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
