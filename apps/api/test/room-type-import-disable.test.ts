import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { createClient, login, prepareEnv, removeEnvDir, startServer } from './support.ts'
import type { Client } from './support.ts'

interface PageBody<T> {
  items: T[]
  total: number
}

interface AdminRoomType {
  id: string
  name: string
  enabled: boolean
  nightlyRateCents: number
}

interface ImportResult {
  created: number
  updated: number
  skipped: number
  errors: Array<{ line: number; message: string }>
}

const HEADER =
  'id,name,bedType,capacity,currency,nightlyRateCents,enabled,description,amenities,imageUrls'

/**
 * CSV 导入的停用校验（与 `PATCH /admin/room-types/:id` 同一口径）。
 *
 * 某行把 `enabled` 从 true 改成 false、而该房型还有 `reserved` / `checked_in` 的预订时：
 * 该行计入 `skipped` 并记入 `errors`（含行号），且这一行的其余字段也不做部分写入。
 * `dryRun` 与正式导入使用同一段代码，结果必须一致且不改库。
 */
describe('房型导入的停用校验', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let manager: Client
  let freeRoomTypeId = ''

  const stamp = `${Date.now()}`
  const freeRoomTypeName = `无预订房型-${stamp}`

  function row(values: {
    id?: string
    name: string
    bedType?: string
    capacity?: number
    currency?: string
    nightlyRateCents?: number
    enabled?: string
  }): string {
    return [
      values.id ?? '',
      values.name,
      values.bedType ?? '1 张 1.8 米大床',
      String(values.capacity ?? 2),
      values.currency ?? 'CNY',
      String(values.nightlyRateCents ?? 50_000),
      values.enabled ?? 'true',
      '',
      '',
      '',
    ].join(',')
  }

  function csv(...rows: string[]): string {
    return [`${HEADER}\r\n`, ...rows.map((line) => `${line}\r\n`)].join('')
  }

  async function roomTypes(): Promise<PageBody<AdminRoomType>> {
    const response = await manager.request<PageBody<AdminRoomType>>('GET', '/admin/room-types', {
      query: 'pageSize=100',
    })
    assert.equal(response.status, 200)
    return response.body
  }

  async function importCsv(content: string, dryRun?: boolean): Promise<ImportResult> {
    const response = await manager.request<ImportResult>('POST', '/admin/room-types/import', {
      body: {
        format: 'csv',
        content,
        ...(dryRun === undefined ? {} : { dryRun }),
      },
    })
    assert.equal(response.status, 200, `导入失败：${JSON.stringify(response.body)}`)
    return response.body
  }

  before(async () => {
    dir = prepareEnv()
    const [{ createApp }, { runMigrations }, { seedDemoData }] = await Promise.all([
      import('../src/app.ts'),
      import('../src/db/migrate.ts'),
      import('../src/db/seed.ts'),
    ])
    runMigrations()
    seedDemoData()
    const server = await startServer(createApp())
    close = server.close
    baseUrl = server.baseUrl

    manager = createClient(baseUrl)
    assert.equal((await login(manager, 'manager', 'Manager@2026')).status, 200)

    // 无任何预订的房型：用于验证「没有未完成预订时可以停用」
    const created = await manager.request<AdminRoomType>('POST', '/admin/room-types', {
      body: {
        name: freeRoomTypeName,
        bedType: '1 张 1.5 米大床',
        capacity: 1,
        nightlyRateCents: 42_000,
        currency: 'CNY',
        enabled: true,
      },
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    freeRoomTypeId = created.body.id
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('停用有未完成预订的房型：skipped=1 且该行其余字段不写入', async () => {
    // deluxe-king 在演示数据里有 checked_in 预订
    const result = await importCsv(
      csv(
        row({
          id: 'deluxe-king',
          name: `改名后的高级大床房-${stamp}`,
          nightlyRateCents: 99_900,
          enabled: 'false',
        }),
      ),
    )

    assert.equal(result.created, 0)
    assert.equal(result.updated, 0, '整行跳过，不做部分更新')
    assert.equal(result.skipped, 1)
    assert.equal(result.errors.length, 1)
    assert.equal(result.errors[0]?.line, 2, '错误带行号（表头为第 1 行）')
    assert.match(result.errors[0]?.message ?? '', /仍有未完成的预订或入住，不能停用/)

    const listed = await roomTypes()
    const king = listed.items.find((item) => item.id === 'deluxe-king')
    assert.equal(king?.enabled, true, '房型必须保持启用')
    assert.equal(king?.name, '高级大床房', '同一行的其它字段也不能被写入')
    assert.equal(king?.nightlyRateCents, 68_000, '金额同样不能被部分写入')
  })

  test('dryRun 与正式导入结论一致，且不落库', async () => {
    const content = csv(
      row({ id: 'deluxe-twin', name: '豪华双床房', nightlyRateCents: 88_800, enabled: 'false' }),
      row({ id: freeRoomTypeId, name: freeRoomTypeName, enabled: 'false' }),
    )

    const preview = await importCsv(content, true)
    assert.equal(preview.skipped, 1, '有预订的那行被跳过')
    assert.equal(preview.updated, 1, '无预订的那行可以更新')
    assert.equal(preview.errors[0]?.line, 2)

    // dryRun 之后数据库没有任何变化
    let listed = await roomTypes()
    assert.equal(listed.items.find((item) => item.id === 'deluxe-twin')?.enabled, true)
    assert.equal(listed.items.find((item) => item.id === freeRoomTypeId)?.enabled, true)
    assert.equal(listed.items.find((item) => item.id === freeRoomTypeId)?.nightlyRateCents, 42_000)

    // 正式导入：统计与 dryRun 完全一致，只把无预订的房型停用
    const applied = await importCsv(content)
    assert.deepEqual(
      { created: applied.created, updated: applied.updated, skipped: applied.skipped },
      { created: preview.created, updated: preview.updated, skipped: preview.skipped },
      'dryRun 与正式导入的统计必须一致',
    )

    listed = await roomTypes()
    const free = listed.items.find((item) => item.id === freeRoomTypeId)
    assert.equal(free?.enabled, false, '没有未完成预订的房型可以停用')
    assert.equal(listed.items.find((item) => item.id === 'deluxe-twin')?.enabled, true)
  })

  test('已停用的房型重复导入 enabled=false 不算停用变更，正常更新', async () => {
    // 上一步已把 freeRoomTypeId 停用；再次导入同样的 false 不应被拦截
    const result = await importCsv(
      csv(row({ id: freeRoomTypeId, name: freeRoomTypeName, enabled: 'false' })),
    )
    assert.equal(result.skipped, 0)
    assert.equal(result.updated, 1)
    assert.deepEqual(result.errors, [])
  })
})
