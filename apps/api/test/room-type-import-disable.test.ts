/*
 * 房型 CSV 导入的「停用校验」测试。
 *
 * 测试目标：
 *   验证 `POST /admin/room-types/import` 在遇到"把 enabled 从 true 改成 false"的行时，
 *   与 `PATCH /admin/room-types/:id` 使用**同一口径**的校验：
 *   若该房型还有 `reserved` / `checked_in` 的预订，则禁止停用，
 *   该行计入 `skipped` 并写入 `errors`（带行号），且这一行的其余字段也不做部分写入。
 *
 * 业务理由：
 *   停用一个还有在住/待住预订的房型，会让已有预订失去可售载体，
 *   必须让运营先处理这些预订，而不是静默下线。
 *
 * 覆盖场景：
 *   1. 停用有未完成预订的房型：skipped=1、errors 有行号与原因，
 *      同一行的 name/nightlyRateCents 等改动也不能被写入；
 *   2. dryRun（预检）与正式导入统计完全一致，且 dryRun 不改库；
 *   3. 已停用的房型重复导入 enabled=false 不属于"停用变更"，应正常更新。
 */
// 严格断言
import assert from 'node:assert/strict'
// 测试钩子与用例
import { after, before, describe, test } from 'node:test'

// 测试基础设施
import { createClient, login, prepareEnv, removeEnvDir, startServer } from './support.ts'
// 仅类型引入
import type { Client } from './support.ts'

// 精简的分页响应结构（本文件只需 items 与 total）
interface PageBody<T> {
  items: T[]
  total: number
}

// 房型：enabled 与 nightlyRateCents 用于验证"不落库"
interface AdminRoomType {
  id: string
  name: string
  enabled: boolean
  nightlyRateCents: number
}

// 导入结果：created/updated/skipped 计数 + 逐行错误（line 为 CSV 行号，表头算第 1 行）
interface ImportResult {
  created: number
  updated: number
  skipped: number
  errors: Array<{ line: number; message: string }>
}

// CSV 表头：列顺序必须与 row() 拼出的字段顺序严格一致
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
  // 临时数据目录
  let dir = ''
  // 服务关闭函数
  let close: () => Promise<void>
  // 服务基地址
  let baseUrl = ''
  // 经理客户端：房型管理与导入需要经理权限
  let manager: Client
  // before 阶段创建的"无任何预订"的房型 id（用于对照验证允许停用）
  let freeRoomTypeId = ''

  // 本轮时间戳：保证房型名唯一，重复运行不冲突
  const stamp = `${Date.now()}`
  // 对照房型名称（需要在多个用例中保持一致）
  const freeRoomTypeName = `无预订房型-${stamp}`

  // 按表头列序拼一行 CSV；所有可选字段都给默认值，用例只写关心的差异
  // 注意：值里不能含逗号（本文件不涉及含逗号的名称，故无需转义处理）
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
      // id 为空表示新增（有 id 表示更新既有房型）
      values.id ?? '',
      values.name,
      values.bedType ?? '1 张 1.8 米大床',
      // 数值统一转字符串，保证拼出的 CSV 类型正确
      String(values.capacity ?? 2),
      values.currency ?? 'CNY',
      String(values.nightlyRateCents ?? 50_000),
      // enabled 用字符串 'true'/'false'，与服务端按字符串解析的约定一致
      values.enabled ?? 'true',
      // description / amenities / imageUrls 本文件用空值即可
      '',
      '',
      '',
    ].join(',')
  }

  // 拼完整 CSV：表头 + 若干行，行尾统一 CRLF（Excel 兼容）
  function csv(...rows: string[]): string {
    return [`${HEADER}\r\n`, ...rows.map((line) => `${line}\r\n`)].join('')
  }

  // 读取房型列表（pageSize=100 一次取全），用于断言导入是否落库
  async function roomTypes(): Promise<PageBody<AdminRoomType>> {
    const response = await manager.request<PageBody<AdminRoomType>>('GET', '/admin/room-types', {
      query: 'pageSize=100',
    })
    assert.equal(response.status, 200)
    return response.body
  }

  // 调用导入接口：dryRun 为 undefined 时不传该字段（走正式导入）
  // 用展开运算而不是 dryRun: undefined，避免 JSON 序列化出 null 改变语义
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

  // 准备：隔离库 → 迁移 → 播种 → 起服务 → 登录经理 → 建一个"干净"房型作为对照
  before(async () => {
    dir = prepareEnv()
    // 本文件不需要日期工具，故只加载三个模块
    const [{ createApp }, { runMigrations }, { seedDemoData }] = await Promise.all([
      import('../src/app.ts'),
      import('../src/db/migrate.ts'),
      import('../src/db/seed.ts'),
    ])
    runMigrations()
    // 播种演示数据：deluxe-king 带 checked_in 预订、deluxe-twin 为普通房型
    seedDemoData()
    const server = await startServer(createApp())
    close = server.close
    baseUrl = server.baseUrl

    manager = createClient(baseUrl)
    assert.equal((await login(manager, 'manager', 'Manager@2026')).status, 200)

    // 无任何预订的房型：用于验证「没有未完成预订时可以停用」
    // 这个房型是反向对照——如果所有房型都被拒，就说明校验条件写错了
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

  // 收尾清理
  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  // 用例 1：停用被拒 → 整行跳过（不允许"部分成功"）
  test('停用有未完成预订的房型：skipped=1 且该行其余字段不写入', async () => {
    // deluxe-king 在演示数据里有 checked_in 预订
    // 同一行还夹带了"改名"和"改价"，用来验证这些改动也不会被部分写入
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

    // 没有新建
    assert.equal(result.created, 0)
    // 也没有更新：整行被跳过，不做部分更新
    assert.equal(result.updated, 0, '整行跳过，不做部分更新')
    // 记为跳过
    assert.equal(result.skipped, 1)
    // 并给出 1 条错误说明
    assert.equal(result.errors.length, 1)
    // 行号必须是 2（表头占第 1 行），前端据此定位到具体行
    assert.equal(result.errors[0]?.line, 2, '错误带行号（表头为第 1 行）')
    // 错误文案要说明业务原因，运营才知道先处理预订再停用
    assert.match(result.errors[0]?.message ?? '', /仍有未完成的预订或入住，不能停用/)

    // 落库校验：房型必须仍然是启用状态
    const listed = await roomTypes()
    const king = listed.items.find((item) => item.id === 'deluxe-king')
    assert.equal(king?.enabled, true, '房型必须保持启用')
    // 同一行的其它字段也不能被写入：name 保持种子数据里的原名
    assert.equal(king?.name, '高级大床房', '同一行的其它字段也不能被写入')
    // 价格同样不能被部分写入（99900 未落库）
    assert.equal(king?.nightlyRateCents, 68_000, '金额同样不能被部分写入')
  })

  // 用例 2：dryRun 与正式导入同源同结果
  test('dryRun 与正式导入结论一致，且不落库', async () => {
    // 两行：第 1 行是有预订的 deluxe-twin（应被跳过），第 2 行是无预订的房型（应可更新）
    const content = csv(
      row({ id: 'deluxe-twin', name: '豪华双床房', nightlyRateCents: 88_800, enabled: 'false' }),
      row({ id: freeRoomTypeId, name: freeRoomTypeName, enabled: 'false' }),
    )

    // 预检：只统计不写库
    const preview = await importCsv(content, true)
    assert.equal(preview.skipped, 1, '有预订的那行被跳过')
    assert.equal(preview.updated, 1, '无预订的那行可以更新')
    // 被跳过的是 CSV 第 2 行
    assert.equal(preview.errors[0]?.line, 2)

    // dryRun 之后数据库没有任何变化
    // 依次验证：deluxe-twin 仍启用、对照房型仍启用、对照房型价格未被改成 50000（row 默认值）
    let listed = await roomTypes()
    assert.equal(listed.items.find((item) => item.id === 'deluxe-twin')?.enabled, true)
    assert.equal(listed.items.find((item) => item.id === freeRoomTypeId)?.enabled, true)
    assert.equal(listed.items.find((item) => item.id === freeRoomTypeId)?.nightlyRateCents, 42_000)

    // 正式导入：统计与 dryRun 完全一致，只把无预订的房型停用
    // 这是"预检可信"的核心保证：用户看到的预览就是最终结果
    const applied = await importCsv(content)
    assert.deepEqual(
      { created: applied.created, updated: applied.updated, skipped: applied.skipped },
      { created: preview.created, updated: preview.updated, skipped: preview.skipped },
      'dryRun 与正式导入的统计必须一致',
    )

    // 落库校验：对照房型被停用，deluxe-twin 仍启用
    listed = await roomTypes()
    const free = listed.items.find((item) => item.id === freeRoomTypeId)
    assert.equal(free?.enabled, false, '没有未完成预订的房型可以停用')
    assert.equal(listed.items.find((item) => item.id === 'deluxe-twin')?.enabled, true)
  })

  // 用例 3：重复导入相同的 enabled=false 不构成"停用变更"，不应被拦
  test('已停用的房型重复导入 enabled=false 不算停用变更，正常更新', async () => {
    // 上一步已把 freeRoomTypeId 停用；再次导入同样的 false 不应被拦截
    // 否则"重复导入同一份 CSV"就成了不可重放的操作（幂等性被破坏）
    const result = await importCsv(
      csv(row({ id: freeRoomTypeId, name: freeRoomTypeName, enabled: 'false' })),
    )
    // 没有跳过
    assert.equal(result.skipped, 0)
    // 计为一次正常更新（字段值与现值相同也算成功执行）
    assert.equal(result.updated, 1)
    // 没有任何错误
    assert.deepEqual(result.errors, [])
  })
})
