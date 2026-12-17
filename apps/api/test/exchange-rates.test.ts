/*
 * 测试文件：apps/api/test/exchange-rates.test.ts
 * 测试目标：验证汇率维护模块的权限边界、数据形状与数值校验。
 * 背景：汇率是全局配置（与酒店/门店无关），因此本文件的请求都不带 hotelId；
 *      受影响的是报表折算（把各币种金额换算为基准币种 CNY），所以精度与更新时间的正确性很关键。
 * 覆盖场景：
 *   1) 经理可读：返回 3 条种子汇率、按币种升序、不含基准币种 CNY、每条都带 updatedAt；
 *   2) 保洁（无报表/配置权限）读取 -> 403 FORBIDDEN；
 *   3) 写接口为运维独占：经理写 -> 403，运维写 -> 200，且再次读取能拿到新值与一致的 updatedAt；
 *   4) 数值校验：0、负数、超过 6 位小数、非数字 -> 400 VALIDATION_ERROR 并指出字段；
 *   5) 币种校验：基准币种 CNY 与非法长度代码 -> 400 且指出 currency 字段；
 *   6) 新增币种（GBP，路径参数小写）可落库、参与升序排列，6 位小数极限值无浮点噪声。
 * 约定：本文件仅补充中文注释，未改动任何测试代码、断言值与用例名称。
 */
// 引入 Node 内置断言（strict 变体）
import assert from 'node:assert/strict'
// 引入 node:test 的生命周期钩子与用例声明
import { after, before, describe, test } from 'node:test'

// 从测试支撑模块按需引入以下工具（多行 import 便于逐个说明）
import {
  // createClient：创建带独立 Cookie 罐的请求客户端，用于模拟不同登录身份的浏览器
  createClient,
  // login：封装 POST /auth/login，保存会话 Cookie 与 CSRF 令牌
  login,
  // prepareEnv：生成本次测试专用的临时数据目录并注入环境变量（数据库隔离）
  prepareEnv,
  // removeEnvDir：测试结束后递归删除临时目录
  removeEnvDir,
  // startServer：在随机端口启动真实 HTTP 服务，返回 baseUrl 与 close
  startServer,
} from './support.ts'
// 以 type-only 方式引入 Client 类型，仅用于变量类型标注（运行时不产生 import）
import type { Client } from './support.ts'

// 单条汇率的响应体形状
interface ExchangeRate {
  // currency：三位 ISO 币种代码（大写），例如 USD
  currency: string
  // ratePerCny：1 元人民币可兑换的目标币种数量（保留 6 位小数，用于报表折算）
  ratePerCny: number
  // updatedAt：最近一次修改时间，写入后回读必须与写响应一致
  updatedAt: string
}

// 汇率列表响应体形状
interface ExchangeRateList {
  // baseCurrency：基准币种，固定为 CNY，且不会出现在 rates 数组中
  baseCurrency: string
  // rates：非基准币种的汇率数组，按币种代码升序返回
  rates: ExchangeRate[]
}

// 统一错误响应体形状
interface ErrorBody {
  // code：机器可读错误码（如 FORBIDDEN / VALIDATION_ERROR）
  code: string
  // message：提示文案
  message: string
  // fieldErrors：字段级错误映射（字段名 -> 原因），前端据此在对应输入框下方提示
  fieldErrors?: Record<string, string>
}

// 文件级说明（原文保留）：权限矩阵、精度与取值校验、新增币种落库
/**
 * 汇率接口。
 * 覆盖：经理可读种子汇率、保洁只读被拒、写接口的运维独占、
 * 汇率精度与取值校验、以及新增币种的落库与回读。
 * 汇率是全局数据，与门店无关，因此这里的请求都不带 hotelId。
 */
// 汇率维护主测试组：通过三个不同角色的客户端验证读写权限差异与数据一致性
describe('汇率维护', () => {
  // dir：本次测试的隔离临时目录
  let dir = ''
  // close：HTTP 服务关闭函数
  let close: () => Promise<void>
  // baseUrl：随机端口服务的根地址
  let baseUrl = ''
  // manager：酒店经理会话（可读不可写汇率）
  let manager: Client
  // housekeeping：客房保洁会话（无汇率读权限，用于验证 403）
  let housekeeping: Client
  // ops：运维会话（唯一拥有汇率写权限的角色）
  let ops: Client

  // 辅助函数 signIn：登录并校验成功，返回已持有会话的客户端，避免每个用例重复写登录代码
  async function signIn(username: string, password: string): Promise<Client> {
    // 每个角色用独立客户端，保证 Cookie 罐不串味
    const client = createClient(baseUrl)
    // 调用登录接口（内部同时保存会话 Cookie 与 CSRF 令牌，后续 PUT 才能通过 CSRF 校验）
    const response = await login(client, username, password)
    // 断言登录成功：前置失败时用带用户名的消息报错，便于定位是哪个角色登录不了
    assert.equal(response.status, 200, `${username} 登录失败`)
    // 返回已登录客户端供用例使用
    return client
  }

  // 辅助函数 readRates：以指定身份读取汇率列表并断言成功，返回响应体
  async function readRates(client: Client): Promise<ExchangeRateList> {
    // GET /admin/exchange-rates：读接口，无需 CSRF 令牌（客户端会自动处理）
    const response = await client.request<ExchangeRateList>('GET', '/admin/exchange-rates')
    // 断言读取成功 200：若权限配置错误会在这里先暴露
    assert.equal(response.status, 200, '读取汇率失败')
    // 返回列表响应体，供各用例做字段断言
    return response.body
  }

  // 辅助函数 rateOf：按币种代码从列表中取出单条汇率，找不到即失败
  function rateOf(body: ExchangeRateList, currency: string): ExchangeRate {
    // 线性查找目标币种
    const found = body.rates.find((rate) => rate.currency === currency)
    // 断言存在：缺失时给出明确消息（例如「汇率列表缺少 USD」）
    assert.ok(found, `汇率列表缺少 ${currency}`)
    // 返回该条汇率
    return found
  }

  // before：一次性的环境准备 + 三个角色登录（登录耗时较大，放在 before 里只做一次）
  before(async () => {
    // 创建隔离临时目录并注入数据库等环境变量
    dir = prepareEnv()
    // 并行动态导入应用、迁移器与种子脚本（须在环境变量设置之后执行）
    const [{ createApp }, { runMigrations }, { seedDemoData }] = await Promise.all([
      // createApp：装配中间件（鉴权/CSRF）与路由
      import('../src/app.ts'),
      // runMigrations：建表，含 exchange_rate 表
      import('../src/db/migrate.ts'),
      // seedDemoData：写入种子汇率（USD/EUR/JPY）与各角色账号
      import('../src/db/seed.ts'),
    ])
    // 执行迁移建表
    runMigrations()
    // 灌入种子数据（汇率初始值是本文件断言的基础）
    seedDemoData()
    // 启动真实 HTTP 服务
    const server = await startServer(createApp())
    // 记录关闭函数
    close = server.close
    // 记录根地址
    baseUrl = server.baseUrl

    // 登录经理角色（拥有报表/配置读权限，但无汇率写权限）
    manager = await signIn('manager', 'Manager@2026')
    // 登录客房保洁角色（没有任何后台配置权限）
    housekeeping = await signIn('housekeeping', 'HouseKeeping@2026')
    // 登录运维角色（唯一可写汇率的角色）
    ops = await signIn('ops', 'OpsAdmin@2026')
  })

  // after：释放服务、数据库连接与临时目录
  after(async () => {
    // 关闭 HTTP 服务
    await close()
    // 动态导入数据库模块以取得 closeDb
    const { closeDb } = await import('../src/db/index.ts')
    // 关闭 SQLite 连接句柄
    closeDb()
    // 删除临时目录
    removeEnvDir(dir)
  })

  // 用例 1：经理读取种子汇率的数据形状——基准币种、排序、条数、精度与 updatedAt
  test('经理可读取种子汇率：3 条、按币种升序、不含基准币种 CNY', async () => {
    // 以经理身份读取汇率列表
    const body = await readRates(manager)
    // 断言 baseCurrency 为 CNY：所有报表金额都以人民币为基准折算
    assert.equal(body.baseCurrency, 'CNY')
    // 提取所有币种代码并整体比较（顺序敏感：接口必须返回稳定升序，前端才能直接渲染）
    assert.deepEqual(
      // 把列表映射成纯币种代码数组
      body.rates.map((rate) => rate.currency),
      // 期望：恰好 EUR/JPY/USD 三条且为升序
      ['EUR', 'JPY', 'USD'],
      // 断言消息解释排序与基准币种两条规则
      '汇率应按币种升序且不含 CNY',
    )

    // 断言 USD 汇率为 0.1392（1 CNY ≈ 0.1392 USD）：数值必须与种子/数据库存储完全一致，不能被四舍五入
    assert.equal(rateOf(body, 'USD').ratePerCny, 0.1392)
    // 断言 EUR 汇率为 0.1286
    assert.equal(rateOf(body, 'EUR').ratePerCny, 0.1286)
    // 断言 JPY 汇率为 21.35（日元金额大，是用来说明「每元人民币换多少目标币」的好例子）
    assert.equal(rateOf(body, 'JPY').ratePerCny, 21.35)
    // 单独验证基准币种不出现在 rates 中（否则报表折算会自我循环）
    assert.equal(
      // 检查是否存在 CNY 条目
      body.rates.some((rate) => rate.currency === 'CNY'),
      // 期望值为 false
      false,
      // 断言消息说明基准币种被排除的业务原因
      '基准币种不应出现在 rates 中',
    )
    // 逐条校验通用字段约束：币种格式与更新时间
    for (const rate of body.rates) {
      // 断言币种为三位大写字母：与 ISO 4217 对齐，避免脏数据导致折算匹配失败
      assert.match(rate.currency, /^[A-Z]{3}$/)
      // 断言 updatedAt 非空：前端要展示「最后更新时间」，缺失说明查询没带上该列
      assert.ok(rate.updatedAt.length > 0, '每条汇率都应带回 updatedAt')
    }
  })

  // 用例 2：保洁角色（无后台配置权限）读取汇率必须被拒，避免全量配置对低权限员工暴露
  test('保洁读汇率 403', async () => {
    // 用保洁会话直接请求汇率读接口
    const response = await housekeeping.request<ErrorBody>('GET', '/admin/exchange-rates')
    // 断言 403：身份已认证但角色无权限
    assert.equal(response.status, 403)
    // 断言错误码 FORBIDDEN，前端可据此隐藏入口而不是报「登录失效」
    assert.equal(response.body.code, 'FORBIDDEN')
  })

  // 用例 3：写接口角色隔离——经理 403，运维 200，写后回读一致
  test('经理写 403，运维写 200 且再次读取能拿到新值', async () => {
    // 经理尝试修改 USD 汇率（越权写）
    const asManager = await manager.request<ErrorBody>('PUT', '/admin/exchange-rates/USD', {
      // 只提交 ratePerCny 字段
      body: { ratePerCny: 0.15 },
    })
    // 断言 403：经理虽有报表读权限，但汇率写权限仅限运维
    assert.equal(asManager.status, 403)
    // 断言错误码 FORBIDDEN，区分「权限不足」与「参数非法」
    assert.equal(asManager.body.code, 'FORBIDDEN')

    // 运维修改同一汇率，请求体与上面完全相同，唯一变量是角色，从而确认差异只来自鉴权
    const asOps = await ops.request<ExchangeRate>('PUT', '/admin/exchange-rates/USD', {
      // 新的汇率值 0.15
      body: { ratePerCny: 0.15 },
    })
    // 断言 200：写入成功
    assert.equal(asOps.status, 200)
    // 断言响应回显的币种为 USD（路径参数归一化为大写）
    assert.equal(asOps.body.currency, 'USD')
    // 断言响应中的新值等于提交值
    assert.equal(asOps.body.ratePerCny, 0.15)

    // 用经理身份重新读取，验证写入已持久化（而非只在响应里回显）
    const body = await readRates(manager)
    // 取出 USD 条目
    const usd = rateOf(body, 'USD')
    // 断言读到的值已是 0.15
    assert.equal(usd.ratePerCny, 0.15)
    // 断言 updatedAt 与写响应完全一致：证明响应里的时间就是落库的时间，前端无需再请求一次
    assert.equal(usd.updatedAt, asOps.body.updatedAt, '回读的 updatedAt 应与写入响应一致')

    // 恢复种子值，避免后续用例读到被改动的汇率
    // 运维把 USD 恢复为种子值，维护用例之间的独立性（后续用例会断言 0.1392）
    const restored = await ops.request<ExchangeRate>('PUT', '/admin/exchange-rates/USD', {
      // 恢复为初始的 0.1392
      body: { ratePerCny: 0.1392 },
    })
    // 断言恢复成功
    assert.equal(restored.status, 200)
    // 断言恢复后的值正确，确保隔离有效
    assert.equal(restored.body.ratePerCny, 0.1392)
  })

  // 用例 4：非法汇率与非法币种都应被 400 拒绝，并指明具体字段（前端做表单级提示）
  test('非法汇率与非法币种都返回 400 VALIDATION_ERROR', async () => {
    // 逐个尝试边界/非法值：0（无意义）、-1（负数）、0.1234567（超过 6 位小数精度上限）
    for (const ratePerCny of [0, -1, 0.1234567]) {
      // 运维提交非法汇率（唯一有写权限的角色，排除权限干扰）
      const response = await ops.request<ErrorBody>('PUT', '/admin/exchange-rates/USD', {
        // 请求体只放待校验的字段
        body: { ratePerCny },
      })
      // 断言 400：输入非法属于客户端错误，而不是 500 或静默接受
      assert.equal(response.status, 400, `ratePerCny=${ratePerCny} 应被拒绝`)
      // 断言错误码 VALIDATION_ERROR
      assert.equal(response.body.code, 'VALIDATION_ERROR')
      // 断言 fieldErrors 明确指向 ratePerCny，前端可精确高亮该输入框
      assert.ok(response.body.fieldErrors?.ratePerCny, '应指出 ratePerCny 字段错误')
    }

    // 非数字类型（字符串 'abc'）应被 schema 类型校验拦住
    const notNumber = await ops.request<ErrorBody>('PUT', '/admin/exchange-rates/USD', {
      // 故意提交字符串以触发类型错误
      body: { ratePerCny: 'abc' },
    })
    // 断言 400
    assert.equal(notNumber.status, 400)
    // 断言错误码 VALIDATION_ERROR，与数值越界同码（都属参数校验）
    assert.equal(notNumber.body.code, 'VALIDATION_ERROR')
    // 断言错误定位到 ratePerCny 字段
    assert.ok(notNumber.body.fieldErrors?.ratePerCny)

    // 基准币种 CNY 不允许被设置汇率（1 CNY = 1 CNY，是可换算关系而不是可配置项）
    const baseCurrency = await ops.request<ErrorBody>('PUT', '/admin/exchange-rates/CNY', {
      // 即使提交数学上正确的 1 也应被拒绝
      body: { ratePerCny: 1 },
    })
    // 断言 400
    assert.equal(baseCurrency.status, 400)
    // 断言错误码 VALIDATION_ERROR
    assert.equal(baseCurrency.body.code, 'VALIDATION_ERROR')
    // 断言 fieldErrors 指向 currency 字段（而非 ratePerCny）
    assert.ok(baseCurrency.body.fieldErrors?.currency, '应指出 currency 字段错误')

    // 币种代码长度非法（US 只有两位）
    const badCode = await ops.request<ErrorBody>('PUT', '/admin/exchange-rates/US', {
      // 提交任意合法数值，确保拒绝原因只在币种上
      body: { ratePerCny: 1 },
    })
    // 断言 400
    assert.equal(badCode.status, 400)
    // 断言错误指向 currency 字段，说明校验发生在路径参数层
    assert.ok(badCode.body.fieldErrors?.currency)

    // 校验失败不应留下任何写入
    // 校验失败后回读：确认上述所有被拒请求都没有留下任何写入（无部分成功）
    const body = await readRates(manager)
    // 断言 USD 仍是种子值 0.1392
    assert.equal(rateOf(body, 'USD').ratePerCny, 0.1392)
  })

  // 用例 5：新增原本不存在的币种（GBP）应可创建并读回，同时验证精度与路径参数归一化
  test('新增原本不存在的币种（GBP）后可读回', async () => {
    // 用运维身份 PUT 一个不存在的币种；路径参数故意用小写 gbp 检验归一化
    const created = await ops.request<ExchangeRate>('PUT', '/admin/exchange-rates/gbp', {
      // 新币种汇率 0.1098
      body: { ratePerCny: 0.1098 },
    })
    // 断言 200：PUT 语义为 upsert，不存在时创建
    assert.equal(created.status, 200, '路径参数应容忍小写并归一化为大写')
    // 断言回显币种为大写 GBP：路径参数必须归一化，否则大小写会产生两条重复汇率
    assert.equal(created.body.currency, 'GBP')
    // 断言数值正确落库
    assert.equal(created.body.ratePerCny, 0.1098)

    // 重新读取列表，验证新增项确实进入结果集
    const body = await readRates(manager)
    // 整体比较币种序列：新增 GBP 后仍须保持升序（EUR/GBP/JPY/USD）
    assert.deepEqual(
      // 映射出币种数组
      body.rates.map((rate) => rate.currency),
      // 期望的升序结果
      ['EUR', 'GBP', 'JPY', 'USD'],
      // 断言消息说明新增币种应参与排序而非被追加到末尾
      '新增币种应参与升序排列',
    )
    // 断言 GBP 的值为提交的 0.1098
    assert.equal(rateOf(body, 'GBP').ratePerCny, 0.1098)

    // 6 位小数的极限值应被精确保存，不带浮点噪声
    // 6 位小数极限值：验证金额精度列（DECIMAL/定点数）没有被浮点截断或引入噪声
    const precise = await ops.request<ExchangeRate>('PUT', '/admin/exchange-rates/GBP', {
      // 提交 0.123457（正好 6 位小数，是允许的上限）
      body: { ratePerCny: 0.123457 },
    })
    // 断言 200：恰好在边界内应通过
    assert.equal(precise.status, 200)
    // 断言读回值与提交值逐位相等：若用浮点存储会出现 0.12345699999 之类的偏差
    assert.equal(precise.body.ratePerCny, 0.123457)
  })
})
