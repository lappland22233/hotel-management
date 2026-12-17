/*
 * 公开门店列表接口测试（登录页门店选择器）。
 *
 * 测试目标：
 *   验证 `GET /public/hotels`（无需登录）的过滤与字段裁剪行为：
 *   - 默认只返回「启用」门店，供门户正常选店；
 *   - `?includeDisabled=true` 时把停用门店也返回，并统一带上 `enabled` 标记，
 *     以便运维登录后能选中并重新启用自己被停用的门店（否则拿不到门店 id，形成死锁）；
 *   - 未知或 false 取值等价于默认，保证旧客户端向后兼容；
 *   - 响应项严格只含 id / name / enabled，不泄露地址、时区、币种等内部信息。
 *
 * 安全要点：
 *   这是未认证的公开接口，字段最小化是硬要求；用 `Object.keys` 全等断言防止
 *   后续有人顺手加了 address / currency 等字段而无人察觉。
 */
// 严格断言
import assert from 'node:assert/strict'
// 测试钩子与用例
import { after, before, describe, test } from 'node:test'

// 测试基础设施
import { createClient, login, prepareEnv, removeEnvDir, startServer } from './support.ts'
// 仅类型引入
import type { Client } from './support.ts'

// 公开列表项：enabled 用可选，是为了断言"默认视图也带 enabled"时能区分 undefined
interface HotelItem {
  id: string
  name: string
  enabled?: boolean
}

// 管理端门店资源：enabled 必有
interface Hotel {
  id: string
  name: string
  enabled: boolean
}

/**
 * 登录页的公开门店列表。
 *
 * 默认只返回启用门店（门户正常选店）；`?includeDisabled=true` 时连停用门店一起返回，
 * 并统一带上 `enabled` 标记。停用门店的运维登录后要能重新启用门店，
 * 而登录页此时拿不到它的 id —— 只有让它在候选里出现，运维才能选中自己的门店。
 * 响应项只含 `id`、`name`、`enabled`，不暴露地址、币种、时区。
 */
describe('公开门店列表（登录页门店选择）', () => {
  // 临时数据目录
  let dir = ''
  // 服务关闭函数
  let close: () => Promise<void>
  // 服务基地址
  let baseUrl = ''
  // 运维客户端：用于创建/停用门店（只有运维有门店级管理权限）
  let ops: Client
  // 匿名客户端：不带 Cookie，模拟登录页未登录状态
  let anonymous: Client

  // 每轮测试用同一时间戳做名称后缀，避免同名门店与历史数据冲突
  const stamp = `${Date.now()}`

  // 通过管理接口创建一个启用门店，并断言 201，确保准备数据真实落库
  async function createHotel(label: string): Promise<Hotel> {
    const created = await ops.request<Hotel>('POST', '/admin/hotels', {
      body: {
        // 名称带时间戳后缀，保证唯一（门店名通常有唯一约束或便于人工辨认）
        name: `${label}-${stamp}`,
        address: '公开列表测试路 1 号',
        timeZone: 'Asia/Shanghai',
        currency: 'CNY',
        // 先建为启用状态，再由 disableHotel 停用，模拟"曾经可用后又被停用"
        enabled: true,
      },
    })
    // 失败时把响应体打进断言消息，便于快速定位字段校验问题
    assert.equal(created.status, 201, `创建门店失败：${JSON.stringify(created.body)}`)
    return created.body
  }

  // 通过 PATCH 把门店停用，这是本测试的"被测前置条件"
  async function disableHotel(id: string): Promise<void> {
    const disabled = await ops.request<Hotel>('PATCH', `/admin/hotels/${id}`, {
      body: { enabled: false },
    })
    assert.equal(disabled.status, 200, `停用门店失败：${JSON.stringify(disabled.body)}`)
  }

  // 调用公开接口；query 为空时不拼接查询串（用展开运算符而非 undefined，避免 ?undefined）
  function publicHotels(query = ''): Promise<{ status: number; body: { items: HotelItem[] } }> {
    return anonymous.request<{ items: HotelItem[] }>('GET', '/public/hotels', {
      ...(query === '' ? {} : { query }),
    })
  }

  // 准备：隔离库 → 迁移 → 播种 → 起服务 → 运维登录 + 匿名客户端
  before(async () => {
    dir = prepareEnv()
    const [{ createApp }, { runMigrations }, { seedDemoData }] = await Promise.all([
      import('../src/app.ts'),
      import('../src/db/migrate.ts'),
      import('../src/db/seed.ts'),
    ])
    runMigrations()
    // 播种演示数据：包含 hotel-main 等两家启用门店，供"至少两家启用门店"断言使用
    seedDemoData()
    const server = await startServer(createApp())
    close = server.close
    baseUrl = server.baseUrl

    // 运维账号登录：门店增改需要系统级权限
    ops = createClient(baseUrl)
    assert.equal((await login(ops, 'ops', 'OpsAdmin@2026')).status, 200)
    // 匿名客户端：不登录，用于验证公开接口不要求认证
    anonymous = createClient(baseUrl)
  })

  // 收尾清理
  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  // 用例 1：默认视图的过滤规则与字段裁剪
  test('默认只返回启用门店，条目统一为 { id, name, enabled: true }', async () => {
    // 造一家门店再停用它，作为"不应出现在默认列表"的对照样本
    const hotel = await createHotel('默认隐藏门店')
    await disableHotel(hotel.id)

    // 不带任何查询参数，走默认行为
    const response = await publicHotels()
    // 200 且无需登录：公开接口不应返回 401
    assert.equal(response.status, 200, '公开接口不需要登录')
    const ids = response.body.items.map((item) => item.id)
    // 停用门店不能出现在默认可选列表，否则用户在登录页会选到不可用门店
    assert.equal(ids.includes(hotel.id), false, '默认可选门店里不含停用门店')
    // 演示数据至少有两家启用门店，保证列表不是"恰好空了也能通过"
    assert.ok(ids.length >= 2, '演示数据的两家启用门店仍在列表里')
    // 字段最小化断言：键集合必须恰好是 enabled/id/name
    // 多一个字段（如 address、currency、timeZone）就说明泄露了内部信息
    for (const item of response.body.items) {
      assert.deepEqual(
        Object.keys(item).sort(),
        ['enabled', 'id', 'name'],
        '只暴露 id、name 与 enabled（地址、币种、时区不公开）',
      )
      // 默认视图已过滤掉停用门店，因此每项都必须是启用
      assert.equal(item.enabled, true, '默认视图里所有门店都是启用的')
    }
  })

  // 用例 2：includeDisabled=true 的行为——停用门店可见且被正确标记
  test('includeDisabled=true 含停用门店并标记 enabled: false', async () => {
    // 再造一家并停用，验证它能以 enabled: false 出现
    const hotel = await createHotel('可选停用门店')
    await disableHotel(hotel.id)

    // 带上 includeDisabled=true 查询
    const response = await publicHotels('includeDisabled=true')
    // 失败时输出响应体，便于定位参数/序列化问题
    assert.equal(response.status, 200, JSON.stringify(response.body))
    const disabledItem = response.body.items.find((item) => item.id === hotel.id)
    // 这是本用例的核心业务理由：停用门店必须出现在候选里，
    // 否则运维无法在登录页选中自己被停用的门店来重新启用它
    assert.ok(disabledItem, '停用门店出现在候选里，运维才能选中自己的门店')
    // 标记必须明确为 false，前端据此置灰并提示"已停用"
    assert.equal(disabledItem.enabled, false, '停用门店必须标记为 enabled: false')
    // name 原样返回，供登录页展示
    assert.equal(disabledItem.name, hotel.name)

    // 启用门店在 includeDisabled 视图里仍要被正确标记为 true，
    // 不能出现"打开开关就全部一刀切"的实现
    const enabledIds = response.body.items.filter((item) => item.enabled === true).map((i) => i.id)
    assert.ok(enabledIds.includes('hotel-main'), '启用门店依旧带 enabled: true')
    // 每一项都必须带 enabled 字段（不允许 undefined），否则前端无法统一渲染
    assert.equal(
      response.body.items.some((item) => item.enabled === undefined),
      false,
      '每一项都要有 enabled 字段',
    )
  })

  // 用例 3：向后兼容——false 与非法取值都退化为默认行为
  test('includeDisabled=false / 未知取值等价于默认（向后兼容）', async () => {
    // 再造一家停用门店作为对照
    const hotel = await createHotel('兼容门店')
    await disableHotel(hotel.id)

    // 两种取值都应被安全忽略：显式 false，以及无法解析的 maybe
    // 期望"不报 400"，避免旧客户端或用户手改 URL 导致白屏
    for (const query of ['includeDisabled=false', 'includeDisabled=maybe']) {
      const response = await publicHotels(query)
      assert.equal(response.status, 200, `${query} 不应报错`)
      // 都等价于默认视图：停用门店不出现
      assert.equal(
        response.body.items.map((item) => item.id).includes(hotel.id),
        false,
        `${query} 时仍只返回启用门店`,
      )
    }
  })
})
