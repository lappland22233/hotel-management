import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { createClient, login, prepareEnv, removeEnvDir, startServer } from './support.ts'
import type { Client } from './support.ts'

interface HotelItem {
  id: string
  name: string
  enabled?: boolean
}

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
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let ops: Client
  let anonymous: Client

  const stamp = `${Date.now()}`

  async function createHotel(label: string): Promise<Hotel> {
    const created = await ops.request<Hotel>('POST', '/admin/hotels', {
      body: {
        name: `${label}-${stamp}`,
        address: '公开列表测试路 1 号',
        timeZone: 'Asia/Shanghai',
        currency: 'CNY',
        enabled: true,
      },
    })
    assert.equal(created.status, 201, `创建门店失败：${JSON.stringify(created.body)}`)
    return created.body
  }

  async function disableHotel(id: string): Promise<void> {
    const disabled = await ops.request<Hotel>('PATCH', `/admin/hotels/${id}`, {
      body: { enabled: false },
    })
    assert.equal(disabled.status, 200, `停用门店失败：${JSON.stringify(disabled.body)}`)
  }

  function publicHotels(query = ''): Promise<{ status: number; body: { items: HotelItem[] } }> {
    return anonymous.request<{ items: HotelItem[] }>('GET', '/public/hotels', {
      ...(query === '' ? {} : { query }),
    })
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

    ops = createClient(baseUrl)
    assert.equal((await login(ops, 'ops', 'OpsAdmin@2026')).status, 200)
    anonymous = createClient(baseUrl)
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('默认只返回启用门店，条目统一为 { id, name, enabled: true }', async () => {
    const hotel = await createHotel('默认隐藏门店')
    await disableHotel(hotel.id)

    const response = await publicHotels()
    assert.equal(response.status, 200, '公开接口不需要登录')
    const ids = response.body.items.map((item) => item.id)
    assert.equal(ids.includes(hotel.id), false, '默认可选门店里不含停用门店')
    assert.ok(ids.length >= 2, '演示数据的两家启用门店仍在列表里')
    for (const item of response.body.items) {
      assert.deepEqual(
        Object.keys(item).sort(),
        ['enabled', 'id', 'name'],
        '只暴露 id、name 与 enabled（地址、币种、时区不公开）',
      )
      assert.equal(item.enabled, true, '默认视图里所有门店都是启用的')
    }
  })

  test('includeDisabled=true 含停用门店并标记 enabled: false', async () => {
    const hotel = await createHotel('可选停用门店')
    await disableHotel(hotel.id)

    const response = await publicHotels('includeDisabled=true')
    assert.equal(response.status, 200, JSON.stringify(response.body))
    const disabledItem = response.body.items.find((item) => item.id === hotel.id)
    assert.ok(disabledItem, '停用门店出现在候选里，运维才能选中自己的门店')
    assert.equal(disabledItem.enabled, false, '停用门店必须标记为 enabled: false')
    assert.equal(disabledItem.name, hotel.name)

    const enabledIds = response.body.items.filter((item) => item.enabled === true).map((i) => i.id)
    assert.ok(enabledIds.includes('hotel-main'), '启用门店依旧带 enabled: true')
    assert.equal(
      response.body.items.some((item) => item.enabled === undefined),
      false,
      '每一项都要有 enabled 字段',
    )
  })

  test('includeDisabled=false / 未知取值等价于默认（向后兼容）', async () => {
    const hotel = await createHotel('兼容门店')
    await disableHotel(hotel.id)

    for (const query of ['includeDisabled=false', 'includeDisabled=maybe']) {
      const response = await publicHotels(query)
      assert.equal(response.status, 200, `${query} 不应报错`)
      assert.equal(
        response.body.items.map((item) => item.id).includes(hotel.id),
        false,
        `${query} 时仍只返回启用门店`,
      )
    }
  })
})
