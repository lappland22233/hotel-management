import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import {
  createClient,
  login,
  prepareEnv,
  removeEnvDir,
  startServer,
} from './support.ts'
import type { Client } from './support.ts'

interface ExchangeRate {
  currency: string
  ratePerCny: number
  updatedAt: string
}

interface ExchangeRateList {
  baseCurrency: string
  rates: ExchangeRate[]
}

interface ErrorBody {
  code: string
  message: string
  fieldErrors?: Record<string, string>
}

/**
 * 汇率接口。
 * 覆盖：经理可读种子汇率、保洁只读被拒、写接口的运维独占、
 * 汇率精度与取值校验、以及新增币种的落库与回读。
 * 汇率是全局数据，与门店无关，因此这里的请求都不带 hotelId。
 */
describe('汇率维护', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let manager: Client
  let housekeeping: Client
  let ops: Client

  async function signIn(username: string, password: string): Promise<Client> {
    const client = createClient(baseUrl)
    const response = await login(client, username, password)
    assert.equal(response.status, 200, `${username} 登录失败`)
    return client
  }

  async function readRates(client: Client): Promise<ExchangeRateList> {
    const response = await client.request<ExchangeRateList>('GET', '/admin/exchange-rates')
    assert.equal(response.status, 200, '读取汇率失败')
    return response.body
  }

  function rateOf(body: ExchangeRateList, currency: string): ExchangeRate {
    const found = body.rates.find((rate) => rate.currency === currency)
    assert.ok(found, `汇率列表缺少 ${currency}`)
    return found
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

    manager = await signIn('manager', 'Manager@2026')
    housekeeping = await signIn('housekeeping', 'HouseKeeping@2026')
    ops = await signIn('ops', 'OpsAdmin@2026')
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('经理可读取种子汇率：3 条、按币种升序、不含基准币种 CNY', async () => {
    const body = await readRates(manager)
    assert.equal(body.baseCurrency, 'CNY')
    assert.deepEqual(
      body.rates.map((rate) => rate.currency),
      ['EUR', 'JPY', 'USD'],
      '汇率应按币种升序且不含 CNY',
    )

    assert.equal(rateOf(body, 'USD').ratePerCny, 0.1392)
    assert.equal(rateOf(body, 'EUR').ratePerCny, 0.1286)
    assert.equal(rateOf(body, 'JPY').ratePerCny, 21.35)
    assert.equal(
      body.rates.some((rate) => rate.currency === 'CNY'),
      false,
      '基准币种不应出现在 rates 中',
    )
    for (const rate of body.rates) {
      assert.match(rate.currency, /^[A-Z]{3}$/)
      assert.ok(rate.updatedAt.length > 0, '每条汇率都应带回 updatedAt')
    }
  })

  test('保洁读汇率 403', async () => {
    const response = await housekeeping.request<ErrorBody>('GET', '/admin/exchange-rates')
    assert.equal(response.status, 403)
    assert.equal(response.body.code, 'FORBIDDEN')
  })

  test('经理写 403，运维写 200 且再次读取能拿到新值', async () => {
    const asManager = await manager.request<ErrorBody>('PUT', '/admin/exchange-rates/USD', {
      body: { ratePerCny: 0.15 },
    })
    assert.equal(asManager.status, 403)
    assert.equal(asManager.body.code, 'FORBIDDEN')

    const asOps = await ops.request<ExchangeRate>('PUT', '/admin/exchange-rates/USD', {
      body: { ratePerCny: 0.15 },
    })
    assert.equal(asOps.status, 200)
    assert.equal(asOps.body.currency, 'USD')
    assert.equal(asOps.body.ratePerCny, 0.15)

    const body = await readRates(manager)
    const usd = rateOf(body, 'USD')
    assert.equal(usd.ratePerCny, 0.15)
    assert.equal(usd.updatedAt, asOps.body.updatedAt, '回读的 updatedAt 应与写入响应一致')

    // 恢复种子值，避免后续用例读到被改动的汇率
    const restored = await ops.request<ExchangeRate>('PUT', '/admin/exchange-rates/USD', {
      body: { ratePerCny: 0.1392 },
    })
    assert.equal(restored.status, 200)
    assert.equal(restored.body.ratePerCny, 0.1392)
  })

  test('非法汇率与非法币种都返回 400 VALIDATION_ERROR', async () => {
    for (const ratePerCny of [0, -1, 0.1234567]) {
      const response = await ops.request<ErrorBody>('PUT', '/admin/exchange-rates/USD', {
        body: { ratePerCny },
      })
      assert.equal(response.status, 400, `ratePerCny=${ratePerCny} 应被拒绝`)
      assert.equal(response.body.code, 'VALIDATION_ERROR')
      assert.ok(response.body.fieldErrors?.ratePerCny, '应指出 ratePerCny 字段错误')
    }

    const notNumber = await ops.request<ErrorBody>('PUT', '/admin/exchange-rates/USD', {
      body: { ratePerCny: 'abc' },
    })
    assert.equal(notNumber.status, 400)
    assert.equal(notNumber.body.code, 'VALIDATION_ERROR')
    assert.ok(notNumber.body.fieldErrors?.ratePerCny)

    const baseCurrency = await ops.request<ErrorBody>('PUT', '/admin/exchange-rates/CNY', {
      body: { ratePerCny: 1 },
    })
    assert.equal(baseCurrency.status, 400)
    assert.equal(baseCurrency.body.code, 'VALIDATION_ERROR')
    assert.ok(baseCurrency.body.fieldErrors?.currency, '应指出 currency 字段错误')

    const badCode = await ops.request<ErrorBody>('PUT', '/admin/exchange-rates/US', {
      body: { ratePerCny: 1 },
    })
    assert.equal(badCode.status, 400)
    assert.ok(badCode.body.fieldErrors?.currency)

    // 校验失败不应留下任何写入
    const body = await readRates(manager)
    assert.equal(rateOf(body, 'USD').ratePerCny, 0.1392)
  })

  test('新增原本不存在的币种（GBP）后可读回', async () => {
    const created = await ops.request<ExchangeRate>('PUT', '/admin/exchange-rates/gbp', {
      body: { ratePerCny: 0.1098 },
    })
    assert.equal(created.status, 200, '路径参数应容忍小写并归一化为大写')
    assert.equal(created.body.currency, 'GBP')
    assert.equal(created.body.ratePerCny, 0.1098)

    const body = await readRates(manager)
    assert.deepEqual(
      body.rates.map((rate) => rate.currency),
      ['EUR', 'GBP', 'JPY', 'USD'],
      '新增币种应参与升序排列',
    )
    assert.equal(rateOf(body, 'GBP').ratePerCny, 0.1098)

    // 6 位小数的极限值应被精确保存，不带浮点噪声
    const precise = await ops.request<ExchangeRate>('PUT', '/admin/exchange-rates/GBP', {
      body: { ratePerCny: 0.123457 },
    })
    assert.equal(precise.status, 200)
    assert.equal(precise.body.ratePerCny, 0.123457)
  })
})
