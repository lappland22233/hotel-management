/*
 * 写事务（withTransaction）的深度计数与回滚语义测试。
 *
 * 测试目标：
 *   验证 `withTransaction` 的「事务深度」与「是否真的在 SQLite 事务里」严格一致，
 *   并保证任何一层抛错都会把已写入的数据全部回滚。
 *
 * 历史缺陷（为什么要写这个测试）：
 *   `withTransaction` 曾先 `transactionDepth += 1` 再 `BEGIN IMMEDIATE`。
 *   当 BEGIN 因写锁冲突（SQLITE_BUSY）抛错时，实际并未进入事务，
 *   但深度已经 +1 且没有对应的 finally 回滚计数，于是深度永久 > 0；
 *   之后所有调用都会误判为「已在外层事务中」的内层分支——既不 BEGIN，
 *   也不 COMMIT/ROLLBACK，导致中途抛错时已写入的数据残留（脏数据）。
 *
 * 覆盖场景：
 *   1. 第二个连接持写锁 → BEGIN 失败应抛错，且失败后深度归零
 *      （紧接着的事务必须能真正开启并在抛错后回滚）；
 *   2. 事务中途抛错 → 已写入的行被回滚；
 *   3. 锁释放后正常事务 → 正确 BEGIN 并提交两行；
 *   4. 嵌套调用任一层抛错 → 内外层写一起整体回滚（回归保护）。
 */
// 严格断言
import assert from 'node:assert/strict'
// Node 内置 SQLite：用第二个连接持写锁，制造真实的 SQLITE_BUSY
import { DatabaseSync } from 'node:sqlite'
// 测试钩子与用例
import { after, before, describe, test } from 'node:test'

// 测试基础设施（本文件不涉及 HTTP，只需要临时库）
import { prepareEnv, removeEnvDir } from './support.ts'

/**
 * 写事务的深度计数必须与「是否真的在事务里」严格一致。
 *
 * 历史缺陷：`withTransaction` 先 `transactionDepth += 1` 再 `BEGIN IMMEDIATE`。
 * BEGIN 因写锁冲突（SQLITE_BUSY）抛错时并没有进入事务，但计数已经 +1 且 finally 不会执行，
 * 于是深度永久 > 0：之后所有调用都误走「内层」分支，既不 BEGIN 也不 COMMIT/ROLLBACK，
 * 中途抛错时已写入的数据会残留。
 *
 * 这里用第二个 SQLite 连接持锁制造 BEGIN 失败，再验证：
 * 1. BEGIN 失败会抛错，且失败后事务深度已归零（下一笔事务仍能正确 BEGIN/ROLLBACK）；
 * 2. 事务中途抛错会回滚已写入的行；
 * 3. 失败后紧接着的正常事务能正确 COMMIT；
 * 4. 嵌套调用任一层抛错都整体回滚（回归）。
 */
describe('写事务：BEGIN 失败不残留深度，抛错必须回滚', () => {
  // 临时数据目录
  let dir = ''
  // 数据库文件路径（从 config 取，确保与 getDb 打开的是同一个文件）
  let databaseFile = ''
  // 持锁用的第二个连接；可能未初始化，故用 undefined 联合类型
  let locker: DatabaseSync | undefined

  /** 探针表：直接读写，不经过业务表，避免与迁移/种子数据耦合。 */
  // 独立小表，只含一个 id 主键，专门用来观察事务是否回滚
  const PROBE_TABLE = 'tx_lock_probe'

  // 查询探针表中某 id 的行数：0 表示已回滚，1 表示已提交
  // 用 COUNT(*) 而不是 get() 是否返回行，避免"查不到就 undefined"的语义歧义
  const probeCount = async (id: string): Promise<number> => {
    // 每次动态 import 以拿到当前的数据库单例
    const { getDb } = await import('../src/db/index.ts')
    const row = getDb()
      .prepare(`SELECT COUNT(*) AS count FROM ${PROBE_TABLE} WHERE id = ?`)
      .get(id) as { count: number }
    return row.count
  }

  // 准备：隔离库 → 迁移 → 建探针表 → 把锁等待调短 → 建持锁连接 → 预热事务
  before(async () => {
    dir = prepareEnv()
    // 并行加载配置、db 模块（含 withTransaction）、迁移执行器
    const [{ config }, { getDb, withTransaction }, { runMigrations }] = await Promise.all([
      import('../src/config.ts'),
      import('../src/db/index.ts'),
      import('../src/db/migrate.ts'),
    ])
    // 跑迁移，确保数据库文件真实存在且可写
    runMigrations()
    // 从 config 取实际使用的库文件路径，保证持锁连接与应用连接指向同一文件
    databaseFile = config.databaseFile

    const db = getDb()
    // 建探针表（幂等建表，便于重复运行）
    db.exec(`CREATE TABLE IF NOT EXISTS ${PROBE_TABLE} (id TEXT PRIMARY KEY)`)
    // 缩短锁等待，避免用例在 SQLITE_BUSY 上干等 5 秒
    // 50ms 足够确认"拿不到锁"，又不会让测试变慢
    db.exec('PRAGMA busy_timeout = 50')

    // 第二个连接指向同一个库文件，用来制造真实的写锁冲突
    locker = new DatabaseSync(databaseFile)
    // 持锁连接同样缩短等待，避免它自己的 BEGIN 也长时间阻塞
    locker.exec('PRAGMA busy_timeout = 50')

    // 触发一次真实的 withTransaction，确保模块已初始化
    // （部分实现把事务深度存在模块级变量里，先跑一次可避免"首次调用"特殊路径干扰）
    withTransaction(() => undefined)
  })

  // 收尾：先释放持锁连接（否则应用连接可能无法提交/关闭），再关单例、删目录
  after(async () => {
    locker?.close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  // 用例 1：BEGIN 失败不应污染事务深度（历史缺陷的回归测试）
  test('第二种连接持有写锁时 BEGIN IMMEDIATE 失败并抛错，且不残留事务深度', async () => {
    // 取被测函数
    const { withTransaction } = await import('../src/db/index.ts')
    // 防御断言：没有持锁连接就无法构造 SQLITE_BUSY 场景
    assert.ok(locker, '需要第二个连接来持锁')

    // 第二个连接抢到写锁（RESERVED 锁），让后续 BEGIN IMMEDIATE 必然失败
    locker.exec('BEGIN IMMEDIATE')
    try {
      // 期望 withTransaction 抛错，错误信息应体现锁冲突（lock / busy）
      // 重点：此时不应把事务深度 +1 而回不来
      assert.throws(
        () => withTransaction((db) => db.prepare(`INSERT INTO ${PROBE_TABLE} (id) VALUES (?)`).run('begin-failed')),
        /lock|busy/i,
        '写锁冲突应在 BEGIN IMMEDIATE 处抛错',
      )
    } finally {
      // 无论断言结果如何都要释放锁，否则后续用例全部无法写库
      locker.exec('ROLLBACK')
    }

    // 若深度被错误地留在 > 0，下面的内层分支不会 BEGIN，抛错后这行会残留
    // 这里先写一行再抛错：深度正常时整笔被回滚（count=0）；
    // 深度残留时不会 BEGIN，写入直接落盘（count=1），测试即失败
    assert.throws(() =>
      withTransaction((db) => {
        db.prepare(`INSERT INTO ${PROBE_TABLE} (id) VALUES (?)`).run('after-fail-throw')
        throw new Error('模拟事务中途失败')
      }),
    )
    assert.equal(
      await probeCount('after-fail-throw'),
      0,
      'BEGIN 失败后紧接着的事务必须真的开启并回滚，不能因为深度残留变成「内层」',
    )
  })

  // 用例 2：单层事务中途抛错必须回滚
  test('事务中途抛错时已写入的行被回滚', async () => {
    const { withTransaction } = await import('../src/db/index.ts')

    // 先插入再抛错，模拟"业务校验在写库之后才发现失败"
    assert.throws(() =>
      withTransaction((db) => {
        db.prepare(`INSERT INTO ${PROBE_TABLE} (id) VALUES (?)`).run('mid-throw')
        throw new Error('模拟业务校验失败')
      }),
    )

    // 回滚后该行不应存在：若 count=1，说明 withTransaction 只吞了错误没回滚
    assert.equal(await probeCount('mid-throw'), 0, '回滚后该行不应存在')
  })

  // 用例 3：正常路径——能 BEGIN 并 COMMIT
  test('释放写锁后的正常事务能正确 BEGIN 并提交两行', async () => {
    const { withTransaction } = await import('../src/db/index.ts')

    // 一个事务内写两行，验证提交是整笔生效（不是逐行自动提交）
    withTransaction((db) => {
      db.prepare(`INSERT INTO ${PROBE_TABLE} (id) VALUES (?)`).run('commit-a')
      db.prepare(`INSERT INTO ${PROBE_TABLE} (id) VALUES (?)`).run('commit-b')
    })

    // 两行都应持久化：若只 commit 了第一条，说明 COMMIT 逻辑有问题
    assert.equal(await probeCount('commit-a'), 1)
    assert.equal(await probeCount('commit-b'), 1)
  })

  // 用例 4：嵌套事务的原子性——内层失败必须连外层一起回滚
  test('嵌套事务：内层抛错时外层写入也整体回滚', async () => {
    const { withTransaction } = await import('../src/db/index.ts')

    // 外层先写一行，然后进入内层再写一行并抛错；
    // 正确的实现应让整个外层事务回滚（内层不应真的开新事务，
    // 也不应把内层当成 savepoint 后仅回滚内层而保留外层写入）
    assert.throws(() =>
      withTransaction((db) => {
        db.prepare(`INSERT INTO ${PROBE_TABLE} (id) VALUES (?)`).run('nested-outer')
        withTransaction((inner) => {
          inner.prepare(`INSERT INTO ${PROBE_TABLE} (id) VALUES (?)`).run('nested-inner')
          throw new Error('内层失败')
        })
      }),
    )

    // 外层写入必须跟着回滚：若为 1，说明内层被误当成"已在外层事务里"而
    // 没有向上传播错误/没有回滚外层
    assert.equal(await probeCount('nested-outer'), 0, '外层写入必须跟着回滚')
    // 内层写入同样不应存在
    assert.equal(await probeCount('nested-inner'), 0)
  })
})
