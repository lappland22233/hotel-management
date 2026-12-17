/*
 * 模块职责：SQL 迁移执行器（schema 演进 + 历史数据修正）。
 *
 * 核心机制：
 * - 迁移文件放在 `apps/api/migrations/*.sql`，按文件名（前缀编号）字典序执行；
 * - 已执行的文件名记录在 `_migrations` 表，因此在同一个库上可以反复运行；
 * - 每个迁移文件默认被包在一个写事务里：**结构变更 + 数据修正 + 迁移记录**
 *   三者同进同退，不会出现「表改了但数据没修」或「执行成功但没记账」；
 * - 特殊迁移可在文件顶部声明指令：
 *   `-- migrate:no-transaction` 表重建类迁移（需在事务外关闭外键约束）；
 *   `-- migrate:data-fix <name>` 需要 JS 参与的数据修正（如按门店时区回填日期）。
 *
 * 业务背景：老库升级必须安全 —— 房型、房间、预订、审计日志都有 hotel_id
 * 多门店作用域，重建表时若级联删错数据会直接导致预订丢失，故重建前后都要校验外键。
 */

// 读取迁移目录内容并按文件名排序执行
import { readdirSync, readFileSync } from 'node:fs'
// 拼接迁移文件的完整路径
import { join } from 'node:path'
// 把 import.meta.url 转成文件系统路径，从而定位 migrations 目录
import { fileURLToPath } from 'node:url'
// 仅导入类型：声明函数参数为 SQLite 连接（编译期擦除）
import type { DatabaseSync } from 'node:sqlite'

// 获取唯一的数据库连接（迁移完成后同一连接即为业务连接）
import { getDb } from './index.ts'
// 数据修正注册表：判断名字是否存在、并执行对应修正函数
import { hasDataFix, runDataFix } from './data-fixes.ts'
// 判断本文件是否被直接执行（用于支持 `node src/db/migrate.ts` 单独跑迁移）
import { isMainModule } from '../lib/is-main.ts'

/**
 * 迁移目录的绝对路径。
 * 以本文件的 URL 为基准向上两级（src/db → apps/api），
 * 保证与进程当前工作目录无关，容器内任意 cwd 都能找到迁移文件。
 */
const migrationsDir = fileURLToPath(new URL('../../migrations', import.meta.url))

/**
 * `ALTER TABLE <表> ADD [COLUMN] <列>`。
 * SQLite 没有 `ADD COLUMN IF NOT EXISTS`，迁移文件要在老库上可重复执行，
 * 因此执行前按 pragma_table_info 判断列是否已存在，已存在则跳过该语句。
 */
const ADD_COLUMN_PATTERN =
  // 允许行首空白、可选的引号包裹标识符、可选的 COLUMN 关键字，大小写不敏感
  /^\s*ALTER\s+TABLE\s+"?(\w+)"?\s+ADD\s+(?:COLUMN\s+)?"?(\w+)"?/i

/**
 * 判断某张表是否已经存在指定列。
 *
 * @param db 数据库连接
 * @param table 表名
 * @param column 列名
 * @returns 列已存在返回 true（该 ADD COLUMN 语句应跳过）
 *
 * 说明：pragma_table_info 是表值函数，用参数绑定的表名查询，
 * 列名比较统一转小写，避免建表时大小写不一致导致重复加列失败。
 */
function columnExists(db: DatabaseSync, table: string, column: string): boolean {
  // 查询该表的结构信息，只取列名
  const rows = db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{
    // 单列：列名
    name: string
  }>
  // 存在同名（忽略大小写）列即为已应用过
  return rows.some((row) => row.name.toLowerCase() === column.toLowerCase())
}

/**
 * 去掉语句开头的空白与注释（行注释、块注释）。
 * 迁移文件习惯在语句上方写注释，而注释会跟着下一条语句一起被切分出来；
 * 不剥离的话 `ALTER TABLE ...` 前的注释会让「列已存在则跳过」的判断失效。
 *
 * @param statement 单条 SQL（可能带前导注释）
 * @returns 去掉前导注释与空白的 SQL 文本；注释未闭合等异常情况返回空串
 *
 * 该函数被导出以便单元测试直接验证切分/剥离行为。
 */
export function stripLeadingComments(statement: string): string {
  // 用局部变量迭代，避免修改入参
  let text = statement
  // 无限循环：一段语句前面可能连续堆叠多条注释与分号
  for (;;) {
    // 先剥掉行首空白与多余分号（空语句残留）
    const trimmed = text.replace(/^[\s;]+/, '')
    // 情况一：行注释（-- 到行尾）
    if (trimmed.startsWith('--')) {
      // 找到行注释的结束位置
      const end = trimmed.indexOf('\n')
      // 整段都是注释（没有换行）：没有可执行内容
      if (end === -1) {
        // 返回空串，调用方会当作无 SQL 跳过
        return ''
      }
      // 丢弃这一行注释，从下一行继续剥离
      text = trimmed.slice(end + 1)
      // 回到循环开头，可能还有更多注释
      continue
    }
    // 情况二：块注释（/* ... */）
    if (trimmed.startsWith('/*')) {
      // 找到块注释的结束标记
      const end = trimmed.indexOf('*/')
      // 未闭合的块注释：视为异常，返回空串（不把半截注释当 SQL 执行）
      if (end === -1) {
        // 返回空串，避免执行残缺语句
        return ''
      }
      // 丢掉整个块注释，保留其后的内容
      text = trimmed.slice(end + 2)
      // 继续检查是否还有后续注释
      continue
    }
    // 既不是空白也不是注释：这就是语句正文
    return trimmed
  }
}

/**
 * 按分号拆分语句，跳过字符串字面量与注释中的分号。
 * 迁移文件里没有触发器（内部含分号），因此顶层拆分足够安全；
 * 拆分的目的是逐句判断 ALTER TABLE 是否已被应用过。
 *
 * @param sql 整个迁移文件的 SQL 文本
 * @returns 语句数组（已过滤纯空白项，注释仍保留在各语句头部）
 */
export function splitSqlStatements(sql: string): string[] {
  // 累积拆分结果
  const statements: string[] = []
  // 当前正在累积的语句文本
  let current = ''
  // 扫描游标
  let index = 0
  // 逐字符扫描，遇到分隔符/字符串/注释时整段跳过
  while (index < sql.length) {
    // 当前字符
    const char = sql[index]!
    // 下一个字符（用于识别双字符分隔标记与转义引号）
    const next = sql[index + 1]

    // 行注释：吞到行尾，注释内的分号不能当语句分隔符
    if (char === '-' && next === '-') {
      // 找行尾位置
      const end = sql.indexOf('\n', index)
      // 没有换行则吞到文本末尾
      const stop = end === -1 ? sql.length : end
      // 原样保留注释（后续交给 stripLeadingComments 剥离）
      current += sql.slice(index, stop)
      // 游标前移到行尾（换行符由后续循环正常累积）
      index = stop
      // 继续扫描
      continue
    }
    // 块注释：吞到 */ 结束，注释内的分号同样不算分隔符
    if (char === '/' && next === '*') {
      // 从 /* 之后找结束标记
      const end = sql.indexOf('*/', index + 2)
      // 未闭合则吞到末尾（后续执行会因语法错误暴露问题）
      const stop = end === -1 ? sql.length : end + 2
      // 原样保留块注释
      current += sql.slice(index, stop)
      // 游标跳到注释之后
      index = stop
      // 继续扫描
      continue
    }
    // 字符串字面量：单引号（SQL 字符串）、双引号与反引号（标识符）都要整体跳过
    if (char === "'" || char === '"' || char === '`') {
      // 记录当前引号类型，只认同种引号作为结束符
      const quote = char
      // 从引号后开始找闭合位置
      let stop = index + 1
      // 逐字符寻找闭合引号
      while (stop < sql.length) {
        // 遇到同种引号：可能是结束符，也可能是转义（'' 表示一个单引号）
        if (sql[stop] === quote) {
          // 连续两个同种引号属于转义，不算结束
          if (sql[stop + 1] === quote) {
            // 跳过转义对，继续找真正的结束引号
            stop += 2
            // 继续内层循环
            continue
          }
          // 单个引号：字符串到此结束
          stop += 1
          // 跳出内层循环
          break
        }
        // 普通字符，继续
        stop += 1
      }
      // 把整个字面量原样并入当前语句（其中的分号不会被误切）
      current += sql.slice(index, stop)
      // 游标移到字面量之后
      index = stop
      // 继续扫描
      continue
    }
    // 顶层分号：语句结束，落盘到结果数组
    if (char === ';') {
      // 收集当前语句（可能为空，后面统一过滤）
      statements.push(current)
      // 重置累积缓冲
      current = ''
      // 跳过该分号
      index += 1
      // 继续扫描下一条语句
      continue
    }
    // 普通字符：累积到当前语句
    current += char
    // 游标前移
    index += 1
  }
  // 文件末尾可能没有分号，把最后一段也收进结果
  statements.push(current)
  // 过滤纯空白项（例如文件末尾多写的分号产生的空语句）
  return statements.filter((statement) => statement.trim() !== '')
}

/** 执行单个迁移文件；已存在的列自动跳过，使 004 / 006 这类增量迁移可重复执行。 */
export function applyMigrationSql(db: DatabaseSync, sql: string): void {
  // 逐条执行：拆分后才能对每条 ADD COLUMN 单独判断是否已应用
  for (const statement of splitSqlStatements(sql)) {
    // 先剥离前导注释，再匹配「加列」模式（注释会让正则失配）
    const match = ADD_COLUMN_PATTERN.exec(stripLeadingComments(statement))
    // 命中说明这是一条 ADD COLUMN 语句
    if (match) {
      // 取出表名与列名（正则捕获组，可能为 undefined）
      const [, table, column] = match
      // 两者都拿到且该列已存在：说明本次迁移已被应用过
      if (table !== undefined && column !== undefined && columnExists(db, table, column)) {
        // 跳过该语句，避免 "duplicate column name" 报错中断整个迁移
        continue
      }
    }
    // 正常执行语句（CREATE TABLE / ALTER TABLE / INSERT / UPDATE 等）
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
  // 只认独占一行的指令注释，避免正文里偶然出现同样的词被误判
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
  // 取第一个捕获组（修正名）；没有指令时为 undefined
  return DATA_FIX_DIRECTIVE.exec(sql)?.[1]
}

/**
 * 记录一个迁移文件已执行（写 `_migrations`）。
 *
 * @param db 数据库连接
 * @param file 迁移文件名（作为主键，保证同一文件不会被执行两次）
 *
 * 说明：写入时间用 UTC ISO 字符串，便于跨时区部署时对齐排查。
 * 该调用必须与 DDL 处于同一事务，否则会出现「结构已改但没记账 → 重启后重跑」。
 */
function recordMigration(db: DatabaseSync, file: string): void {
  // 主键冲突会直接抛错，等于对重复执行做兜底保护
  db.prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)').run(
    // 迁移文件名
    file,
    // 执行时间（UTC ISO 8601）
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
 *
 * @param db 数据库连接
 * @param file 迁移文件名（用于记录与错误信息）
 * @param sql 迁移文件的 SQL 文本
 * @param dataFix 需要在该文件后执行的数据修正名（未声明为 undefined）
 * @returns 数据修正实际更新的行数（无修正时为 0）
 * @throws 迁移 SQL、数据修正或外键校验失败时抛错，并带上文件名作为 cause 上下文
 */
function applyRebuildMigration(
  db: DatabaseSync,
  file: string,
  sql: string,
  dataFix: string | undefined,
): number {
  // 在事务外关闭外键：表重建（DROP + CREATE + RENAME）时避免 DROP TABLE 级联清空子表数据；
  // 该 PRAGMA 在事务内设置无效，所以必须先于 BEGIN
  db.exec('PRAGMA foreign_keys = OFF')
  // finally 中会无条件恢复 FK，保证连接不会带着「外键已关闭」的状态继续服务
  try {
    // 立即取写锁，避免重建过程中有其它写入插进来
    db.exec('BEGIN IMMEDIATE')
    // 执行结构性 SQL（建临时表、搬数据、改名等）
    applyMigrationSql(db, sql)
    // 需要时执行 JS 数据修正（如按门店时区回填入住日期），行数用于日志
    const changed = dataFix === undefined ? 0 : runDataFix(db, dataFix, file)
    // 重建后必须校验外键一致性：关掉 FK 的窗口里可能搬错/漏搬数据
    const violations = db
      .prepare('SELECT * FROM pragma_foreign_key_check')
      .all() as unknown as Array<Record<string, unknown>>
    // 存在悬空引用（如房间指向不存在的房型/门店）时绝不能提交
    if (violations.length > 0) {
      // 只回显前 5 条，避免错误信息过长；具体信息足以定位问题表
      throw new Error(`重建后外键不一致：${JSON.stringify(violations.slice(0, 5))}`)
    }
    // 记账：与 DDL 同事务，保证「要么都生效，要么都不生效」
    recordMigration(db, file)
    // 全部成功才提交
    db.exec('COMMIT')
    // 返回数据修正行数，供调用方打日志
    return changed
  } catch (error) {
    // 任一步失败：回滚，避免留下半重建的表结构
    try {
      // 主动回滚
      db.exec('ROLLBACK')
    } catch {
      // 保留原始异常
    }
    // 包装错误并附上文件名，方便运维定位是哪个迁移失败
    throw new Error(`执行迁移 ${file} 失败`, { cause: error })
  } finally {
    // 无论成败都必须恢复外键约束，否则后续业务写入会失去引用完整性保护
    db.exec('PRAGMA foreign_keys = ON')
  }
}

/**
 * 默认路径：一个事务包住「SQL → 数据修正 → 迁移记录」。
 * 数据修正的失败同样让 DDL 与记录一起回滚，不会留下「表改了但数据没修」的半成品。
 *
 * @param db 数据库连接
 * @param file 迁移文件名
 * @param sql 迁移文件的 SQL 文本
 * @param dataFix 需要执行的数据修正名（未声明为 undefined）
 * @returns 数据修正实际更新的行数（无修正时为 0）
 * @throws 任一步失败时抛错，事务已回滚，错误信息附带文件名
 */
function applyTransactionMigration(
  db: DatabaseSync,
  file: string,
  sql: string,
  dataFix: string | undefined,
): number {
  // 立即取写锁：迁移期间不允许其它写入并发，避免结构变更与业务写入交叉
  db.exec('BEGIN IMMEDIATE')
  // 用 try 包住，保证失败时会回滚
  try {
    // 执行结构性 SQL（建表/加列/建索引等）
    applyMigrationSql(db, sql)
    // 需要时执行 JS 数据修正，与 DDL 同事务
    const changed = dataFix === undefined ? 0 : runDataFix(db, dataFix, file)
    // 记账：与 DDL、数据修正同事务，杜绝「改了结构但重启后又跑一次」
    recordMigration(db, file)
    // 三步都成功才提交
    db.exec('COMMIT')
    // 返回修正行数用于日志
    return changed
  } catch (error) {
    // 失败：整笔回滚，保持库结构与数据一致
    try {
      // 主动回滚
      db.exec('ROLLBACK')
    } catch {
      // 保留原始异常
    }
    // 附带文件名重新抛出，便于定位失败的迁移
    throw new Error(`执行迁移 ${file} 失败`, { cause: error })
  }
}

/**
 * 数据修正的结果落在日志里：提交成功后才打印，回滚的迁移不会出现「更新了 N 行」。
 * 更新 0 行（空库、或数据本来就对）不打日志，否则每个新库都会刷一行噪音。
 *
 * @param file 迁移文件名，便于在日志中定位
 * @param name 数据修正名（未声明时 undefined）
 * @param changed 实际更新行数
 */
function logDataFix(file: string, name: string | undefined, changed: number): void {
  // 没声明修正、或没有实际改动：无需输出
  if (name === undefined || changed === 0) {
    // 直接返回，避免空库/新库产生噪音日志
    return
  }
  // 输出可审计的修正结果：运维能看出这次迁移动了多少历史数据
  console.log(`迁移 ${file} 数据修正 ${name}：更新 ${changed} 行`)
}

/**
 * 按文件名顺序执行未应用的迁移。
 * 已应用的迁移记录在 _migrations 中，空库和已有库都可重复运行。
 *
 * 每个文件的执行顺序固定为「SQL（可能为空）→ 数据修正（若声明）→ 记 _migrations」，
 * 数据修正与结构变更同事务：修正失败时该文件整体回滚，下次还会重跑。
 * 未知的数据修正名在执行任何 SQL 之前就抛错并指出文件名。
 *
 * @returns 本次实际执行的迁移文件名数组（空数组表示库已是最新）
 * @throws 任一迁移失败、或声明了未注册的数据修正时抛错（启动阶段即失败，不带病服务）
 */
export function runMigrations(): string[] {
  // 取全局连接：迁移与后续业务读写共用同一连接，避免多连接下的锁竞争
  const db = getDb()
  // 迁移台账表：记录已执行的文件名，是「可重复运行」的基础（首次运行自动建表）
  db.exec(`
    CREATE TABLE IF NOT EXISTS _migrations (
      name TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `)

  // 读出已应用的迁移文件名
  const appliedRows = db.prepare('SELECT name FROM _migrations ORDER BY name').all() as Array<{
    // 单列：迁移文件名
    name: string
  }>
  // 转成 Set：判断是否已应用时 O(1)，迁移文件数量增长后依然高效
  const applied = new Set(appliedRows.map((row) => row.name))

  // 读取迁移目录下的 .sql 文件
  const files = readdirSync(migrationsDir)
    // 只处理 SQL 文件，避免目录里的说明文档被误执行
    .filter((name) => name.endsWith('.sql'))
    // 按文件名排序：迁移文件以数字前缀编号，字典序即执行顺序
    .sort((left, right) => left.localeCompare(right))

  // 记录本次实际执行了哪些文件，供启动日志与测试断言
  const executed: string[] = []
  // 串行执行：迁移之间存在依赖（后面的迁移假设前面的表已存在）
  for (const file of files) {
    // 已应用过就跳过，保证幂等
    if (applied.has(file)) {
      // 进入下一个迁移文件
      continue
    }
    // 读取文件内容（迁移文件是小体积 SQL 文本，一次性读入即可）
    const sql = readFileSync(join(migrationsDir, file), 'utf8')
    // 解析是否需要 JS 数据修正（如按门店时区回填入住日期）
    const dataFix = parseDataFixDirective(sql)
    // 声明了修正名必须在注册表里存在
    if (dataFix !== undefined && !hasDataFix(dataFix)) {
      // 声明了却没实现：属于迁移写错，不能静默跳过（否则该修的数据永远错着）
      throw new Error(`迁移 ${file} 声明了未知的数据修正：${dataFix}`)
    }
    // 重建类迁移要关外键、整表搬运；普通迁移走默认的事务包装
    const changed = needsForeignKeysOff(sql)
      ? applyRebuildMigration(db, file, sql, dataFix)
      : applyTransactionMigration(db, file, sql, dataFix)
    // 提交成功后再打修正日志：回滚的迁移不会出现「更新了 N 行」的误导信息
    logDataFix(file, dataFix, changed)
    // 记录本次执行过的文件
    executed.push(file)
  }
  // 返回本次执行清单（空数组代表无需迁移）
  return executed
}

// 直接执行本文件时（`node src/db/migrate.ts`）跑一次迁移，便于部署脚本单独调用
if (isMainModule(import.meta.url)) {
  // 执行所有待应用迁移
  const executed = runMigrations()
  // 无待应用项：提示已是最新，避免运维误以为命令没生效
  if (executed.length === 0) {
    // 明确输出「无需迁移」
    console.log('数据库已是最新状态，无需迁移')
  } else {
    // 输出本次执行的迁移文件清单，便于审计与回滚定位
    console.log(`已执行迁移：${executed.join(', ')}`)
  }
}
