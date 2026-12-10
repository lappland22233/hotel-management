import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { after, before, describe, test } from 'node:test'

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
  let dir = ''
  let databaseFile = ''
  let locker: DatabaseSync | undefined

  /** 探针表：直接读写，不经过业务表，避免与迁移/种子数据耦合。 */
  const PROBE_TABLE = 'tx_lock_probe'

  const probeCount = async (id: string): Promise<number> => {
    const { getDb } = await import('../src/db/index.ts')
    const row = getDb()
      .prepare(`SELECT COUNT(*) AS count FROM ${PROBE_TABLE} WHERE id = ?`)
      .get(id) as { count: number }
    return row.count
  }

  before(async () => {
    dir = prepareEnv()
    const [{ config }, { getDb, withTransaction }, { runMigrations }] = await Promise.all([
      import('../src/config.ts'),
      import('../src/db/index.ts'),
      import('../src/db/migrate.ts'),
    ])
    runMigrations()
    databaseFile = config.databaseFile

    const db = getDb()
    db.exec(`CREATE TABLE IF NOT EXISTS ${PROBE_TABLE} (id TEXT PRIMARY KEY)`)
    // 缩短锁等待，避免用例在 SQLITE_BUSY 上干等 5 秒
    db.exec('PRAGMA busy_timeout = 50')

    // 第二个连接指向同一个库文件，用来制造真实的写锁冲突
    locker = new DatabaseSync(databaseFile)
    locker.exec('PRAGMA busy_timeout = 50')

    // 触发一次真实的 withTransaction，确保模块已初始化
    withTransaction(() => undefined)
  })

  after(async () => {
    locker?.close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('第二种连接持有写锁时 BEGIN IMMEDIATE 失败并抛错，且不残留事务深度', async () => {
    const { withTransaction } = await import('../src/db/index.ts')
    assert.ok(locker, '需要第二个连接来持锁')

    locker.exec('BEGIN IMMEDIATE')
    try {
      assert.throws(
        () => withTransaction((db) => db.prepare(`INSERT INTO ${PROBE_TABLE} (id) VALUES (?)`).run('begin-failed')),
        /lock|busy/i,
        '写锁冲突应在 BEGIN IMMEDIATE 处抛错',
      )
    } finally {
      locker.exec('ROLLBACK')
    }

    // 若深度被错误地留在 > 0，下面的内层分支不会 BEGIN，抛错后这行会残留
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

  test('事务中途抛错时已写入的行被回滚', async () => {
    const { withTransaction } = await import('../src/db/index.ts')

    assert.throws(() =>
      withTransaction((db) => {
        db.prepare(`INSERT INTO ${PROBE_TABLE} (id) VALUES (?)`).run('mid-throw')
        throw new Error('模拟业务校验失败')
      }),
    )

    assert.equal(await probeCount('mid-throw'), 0, '回滚后该行不应存在')
  })

  test('释放写锁后的正常事务能正确 BEGIN 并提交两行', async () => {
    const { withTransaction } = await import('../src/db/index.ts')

    withTransaction((db) => {
      db.prepare(`INSERT INTO ${PROBE_TABLE} (id) VALUES (?)`).run('commit-a')
      db.prepare(`INSERT INTO ${PROBE_TABLE} (id) VALUES (?)`).run('commit-b')
    })

    assert.equal(await probeCount('commit-a'), 1)
    assert.equal(await probeCount('commit-b'), 1)
  })

  test('嵌套事务：内层抛错时外层写入也整体回滚', async () => {
    const { withTransaction } = await import('../src/db/index.ts')

    assert.throws(() =>
      withTransaction((db) => {
        db.prepare(`INSERT INTO ${PROBE_TABLE} (id) VALUES (?)`).run('nested-outer')
        withTransaction((inner) => {
          inner.prepare(`INSERT INTO ${PROBE_TABLE} (id) VALUES (?)`).run('nested-inner')
          throw new Error('内层失败')
        })
      }),
    )

    assert.equal(await probeCount('nested-outer'), 0, '外层写入必须跟着回滚')
    assert.equal(await probeCount('nested-inner'), 0)
  })
})
