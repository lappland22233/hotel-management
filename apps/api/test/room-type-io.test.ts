/*
 * 房型 CSV 导入 / 导出的往返测试。
 *
 * 测试目标：
 *   验证 `GET /admin/room-types/export` 与 `POST /admin/room-types/import` 构成一对
 *   可往返（round-trip）的契约：导出什么就能原样导入回来，且语义不丢。
 *
 * 覆盖场景：
 *   1. 导出格式：UTF-8 BOM、Content-Type=text/csv; charset=utf-8、固定表头列序、
 *      行数与列表 total 一致、含逗号的描述整体加引号、列表列用 `|` 连接、
 *      金额为整数分、enabled 输出 true/false、空列表导出为空列；
 *   2. 往返导入：导出内容原样导入 → created=0、全部按 id 更新、errors=[]，
 *      描述与数组字段原样还原；
 *   3. 新增：id 为空按 name 新建，id 由服务端生成；
 *   4. 逐行容错：非法行只跳过该行并记录准确行号，其余行照常处理；
 *   5. 表结构校验：缺必需列 / 未知列 / 重复列 / 空内容 / 空表头 / 非 csv 格式都 400；
 *   6. 行数上限：单次最多 500 数据行，501 行 400；
 *   7. dryRun 用事务回滚：统计与正式导入一致但完全不落库；
 *   8. 跨店同名隔离：导入只影响目标门店，不会改到别的门店的同名房型；
 *   9. 权限与审计：经理可导入、保洁 403、未登录 401；导出只需 roomType:view；
 *      正式导入会被记为一条成功写操作的审计日志。
 *
 * 说明：所有断言都基于「真实 HTTP + 真实数据库」。
 */
// 严格断言
import assert from 'node:assert/strict'
// 测试钩子与用例
import { after, before, describe, test } from 'node:test'

// 测试基础设施：含 requestRaw（用于校验 CSV 的 BOM 与 CRLF）
import {
  createClient,
  login,
  prepareEnv,
  removeEnvDir,
  startServer,
} from './support.ts'
// 类型引入：Client 用于客户端变量，RawResponse 用于 exportRaw 的返回类型
import type { Client, RawResponse } from './support.ts'

// 精简分页结构
interface PageBody<T> {
  items: T[]
  total: number
}

// 统一错误体：fieldErrors 用于断言错误挂在哪个字段（如 content）
interface ErrorBody {
  code: string
  message: string
  fieldErrors?: Record<string, string>
}

// 房型完整结构：包含描述、数组字段与金额，用于验往返后语义不丢
interface AdminRoomType {
  id: string
  name: string
  description: string
  bedType: string
  capacity: number
  currency: string
  nightlyRateCents: number
  enabled: boolean
  amenities: string[]
  imageUrls: string[]
}

// 导入结果统计与逐行错误
interface ImportResult {
  created: number
  updated: number
  skipped: number
  errors: Array<{ line: number; message: string }>
}

// 第二家门店 id：用于验证跨店同名隔离
const RIVERSIDE = 'hotel-riverside'

/** 契约规定的固定列顺序，导出与导入共用。 */
// 导入端按表头名匹配列，因此顺序是契约的一部分（导出的顺序即导入的期望顺序）
const HEADER =
  'id,name,bedType,capacity,currency,nightlyRateCents,enabled,description,amenities,imageUrls'

// 描述里含半角逗号：专门用来验证导出时的引号转义
const SEPARATOR_NAME = '含逗号描述房型'
// 停用房型：验证 enabled=false 的导出与空列表列的导出
const DISABLED_NAME = '停用测试房型'

/**
 * 房型 CSV 导入导出。
 *
 * 所有断言都基于「真实 HTTP + 真实数据库」，导入用导出的内容原样往返，
 * 覆盖 BOM、转义、逐行跳过、行数上限、dryRun 回滚与跨店同名隔离。
 */
describe('房型导入导出', () => {
  // 临时数据目录
  let dir = ''
  // 服务关闭函数
  let close: () => Promise<void>
  // 服务基地址
  let baseUrl = ''
  // 经理：可导入导出，且能看审计
  let manager: Client
  // 保洁：无导入权限，但有 roomType:view（可导出）
  let housekeeping: Client
  // 运维：可为任意门店导入
  let ops: Client
  // 匿名：未登录，用于断言 401
  let anonymous: Client
  // before 阶段创建的"含逗号描述"房型 id
  let separatorId = ''

  // 拼 CSV 行的入参类型；capacity/nightlyRateCents 允许字符串以便构造非法值
  interface RowValues {
    id?: string
    name: string
    bedType?: string
    capacity?: number | string
    currency?: string
    nightlyRateCents?: number | string
    enabled?: string
    description?: string
    amenities?: string
    imageUrls?: string
  }

  /** 拼一行 CSV；测试数据本身不含逗号，需要引号的用例单独构造。 */
  // 按 HEADER 的列序输出 10 个字段，缺失项填默认值
  function row(values: RowValues): string {
    return [
      // id 为空 = 新增
      values.id ?? '',
      values.name,
      values.bedType ?? '1 张 1.8 米大床',
      String(values.capacity ?? 2),
      values.currency ?? 'CNY',
      String(values.nightlyRateCents ?? 50_000),
      values.enabled ?? 'true',
      values.description ?? '',
      values.amenities ?? '',
      values.imageUrls ?? '',
    ].join(',')
  }

  // 拼完整 CSV：表头 + 各行，行尾统一 CRLF
  function csv(...rows: string[]): string {
    return [`${HEADER}\r\n`, ...rows.map((line) => `${line}\r\n`)].join('')
  }

  // 登录辅助：断言 200，环境问题在准备阶段暴露
  async function signIn(username: string, password: string): Promise<Client> {
    const client = createClient(baseUrl)
    const response = await login(client, username, password)
    assert.equal(response.status, 200, `${username} 登录失败`)
    return client
  }

  // 用 requestRaw 导出：默认以经理身份、format=csv
  // 用原始字节而非 text()，才能断言 BOM 与 CRLF（fetch 的 text() 会吞掉 BOM）
  async function exportRaw(client: Client = manager, query = 'format=csv'): Promise<RawResponse> {
    const raw = await client.requestRaw('GET', '/admin/room-types/export', { query })
    // 失败时截取前 200 字符作为提示，避免把整份 CSV 塞进错误信息
    assert.equal(raw.status, 200, `导出失败：${raw.text.slice(0, 200)}`)
    return raw
  }

  // 取导出文本（含 BOM），供"原样导入"用例使用
  async function exportText(): Promise<string> {
    return (await exportRaw()).text
  }

  /** 导出内容去掉 BOM 后的数据行（不含表头）。 */
  // 用于计算"有多少条既有房型"、以及校验行号计算
  function dataLines(text: string): string[] {
    // 剥 BOM 后按 CRLF 切行
    const lines = text.replace(/^\uFEFF/, '').split('\r\n')
    // 去掉结尾换行产生的空元素
    lines.pop()
    // slice(1) 丢掉表头，只留数据行
    return lines.slice(1)
  }

  // 读取房型列表：默认经理、pageSize=100；可传 ops 与 hotelId 查询他店
  async function roomTypes(client: Client = manager, query = 'pageSize=100'): Promise<PageBody<AdminRoomType>> {
    const response = await client.request<PageBody<AdminRoomType>>('GET', '/admin/room-types', {
      query,
    })
    assert.equal(response.status, 200)
    return response.body
  }

  // 调用导入接口：dryRun/hotelId 为 undefined 时不传对应字段
  // 用条件展开而不是传 undefined，避免序列化出 null 改变服务端语义
  async function importCsv(
    client: Client,
    content: string,
    options: { dryRun?: boolean; hotelId?: string } = {},
  ): Promise<ImportResult> {
    const response = await client.request<ImportResult>('POST', '/admin/room-types/import', {
      body: {
        format: 'csv',
        content,
        ...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }),
        ...(options.hotelId === undefined ? {} : { hotelId: options.hotelId }),
      },
    })
    assert.equal(response.status, 200, `导入失败：${JSON.stringify(response.body)}`)
    return response.body
  }

  // 准备：隔离库 → 迁移 → 播种 → 起服务 → 四个角色登录 → 造两条专用测试房型
  before(async () => {
    dir = prepareEnv()
    const [{ createApp }, { runMigrations }, { seedDemoData }] = await Promise.all([
      import('../src/app.ts'),
      import('../src/db/migrate.ts'),
      import('../src/db/seed.ts'),
    ])
    runMigrations()
    // 播种 4 条演示房型（含 deluxe-king），后续断言 total=6 依赖这个基数
    seedDemoData()
    const server = await startServer(createApp())
    close = server.close
    baseUrl = server.baseUrl

    // 四个角色各建一个客户端
    manager = await signIn('manager', 'Manager@2026')
    housekeeping = await signIn('housekeeping', 'HouseKeeping@2026')
    ops = await signIn('ops', 'OpsAdmin@2026')
    // 匿名客户端不登录
    anonymous = createClient(baseUrl)

    // 描述含半角逗号：导出行必须整体加引号，导入后原样还原
    // 同时带上多元素数组（amenities / imageUrls），验证列表列的分隔与还原
    const created = await manager.request<AdminRoomType>('POST', '/admin/room-types', {
      body: {
        name: SEPARATOR_NAME,
        bedType: '2 张 1.2 米单人床',
        capacity: 2,
        nightlyRateCents: 52_000,
        currency: 'CNY',
        enabled: true,
        description: '近地铁, 含早餐',
        amenities: ['免费无线网络', '含早餐'],
        imageUrls: ['/images/a.jpg', '/images/b.jpg'],
      },
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    separatorId = created.body.id

    // 一条停用房型：空描述 + 空数组，用于验证导出时输出空列
    const disabled = await manager.request<AdminRoomType>('POST', '/admin/room-types', {
      body: {
        name: DISABLED_NAME,
        bedType: '1 张 1.5 米大床',
        capacity: 1,
        nightlyRateCents: 30_000,
        currency: 'CNY',
        enabled: false,
      },
    })
    assert.equal(disabled.status, 201)
  })

  // 收尾清理
  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  // 用例 1：导出格式的逐项契约
  test('导出：BOM、固定表头、数据行数与 | 分隔的列表列、enabled 为 true/false', async () => {
    const raw = await exportRaw()
    // Content-Type 必须是 text/csv，前端/浏览器据此触发下载而不是内联渲染
    assert.match(raw.headers.get('content-type') ?? '', /text\/csv/)
    // charset 必须是 utf-8，否则 Excel 打开中文会乱码
    assert.match(raw.headers.get('content-type') ?? '', /charset=utf-8/i)
    // BOM 字节必须是 EF BB BF：Excel 靠它识别 UTF-8
    assert.deepEqual([...raw.bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], 'CSV 应带 UTF-8 BOM')
    // 解码后的文本首字符应为 \uFEFF（保住 BOM 才做得到）
    assert.ok(raw.text.startsWith('\uFEFF'))

    // 剥 BOM 并按 CRLF 切行，去掉末尾空元素
    const lines = raw.text.replace(/^\uFEFF/, '').split('\r\n')
    lines.pop()
    // 表头必须与契约列序完全一致（顺序是导入依赖的契约）
    assert.equal(lines[0], HEADER, '表头与契约的列顺序一致')

    // 导出行数必须与列表 total 一致，否则会出现"导出的东西和看到的不一样"
    const list = await roomTypes()
    assert.equal(lines.length - 1, list.total, '导出行数与列表 total 一致')
    // 4 条演示数据 + 2 条测试数据
    assert.equal(list.total, 6, '4 条演示数据 + 2 条测试数据')

    // 逗号描述整体加引号；列表列用 | 连接
    // 若不加引号，CSV 解析会把"近地铁, 含早餐"切成两列，导致列错位
    assert.ok(raw.text.includes('"近地铁, 含早餐"'), '含逗号的描述必须加引号')
    // 定位到含逗号描述的房型行（用 id 前缀匹配，避免全文搜索误命中）
    const separator = lines.find((line) => line.startsWith(`${separatorId},`))
    assert.ok(separator, '应能定位到含逗号描述的房型行')
    // 数组字段用 | 连接，避免与 CSV 的逗号分隔符冲突
    assert.ok(separator.includes('免费无线网络|含早餐'))
    // imageUrls 是最后一列，因此可以用 endsWith 精确断言
    assert.ok(separator.endsWith('/images/a.jpg|/images/b.jpg'))

    // 金额是整数分，启用状态输出 true/false
    const king = lines.find((line) => line.startsWith('deluxe-king,'))
    assert.ok(king, '应能定位到演示房型 deluxe-king')
    // 68000 分 = 680 元；此处断言完整片段 ',2,CNY,68000,true,' 以同时验证列序
    assert.ok(king.includes(',2,CNY,68000,true,'), '金额为整数分，enabled 为 true')
    // 演示房型的多元素 amenities 用 | 连接
    assert.ok(king.includes('免费无线网络|独立卫浴|空调|迷你吧|电热水壶|吹风机'))

    // 停用房型同样要导出（导入导出是"全量备份"语义，不能只导启用的）
    const disabled = lines.find((line) => line.includes(`,${DISABLED_NAME},`))
    assert.ok(disabled, '停用房型同样导出')
    // enabled 输出 false
    assert.ok(disabled.includes(',30000,false,'), 'enabled 为 false')
    // 空描述 + 空 amenities + 空 imageUrls → 行尾连续空列（以 ',,' 结尾）
    assert.ok(disabled.endsWith(',,'), '空列表与空描述导出为空列')
  })

  // 用例 2：往返导入（导出内容原样导入）
  test('导出的内容原样导入：created=0、全部按 id 更新、errors=[]', async () => {
    // 记录导入前的房型数量
    const before = (await roomTypes()).total
    const content = await exportText()
    const result = await importCsv(manager, content)

    // 严格断言整个统计对象：没有新增、全部更新、零跳过、零错误
    // 若出现 created>0，说明导出里丢了 id 列或导入没有按 id 匹配
    assert.deepEqual(result, { created: 0, updated: before, skipped: 0, errors: [] })

    // 数量不变：往返不产生重复房型
    const after = await roomTypes()
    assert.equal(after.total, before, '往返导入不新增房型')
    // 描述原样还原：证明引号转义与反转义都正确
    const separator = after.items.find((item) => item.id === separatorId)
    assert.equal(separator?.description, '近地铁, 含早餐', '描述原样还原')
    // 数组字段往返后仍是数组（而不是被拼成 'a|b' 的字符串）
    assert.deepEqual(separator?.amenities, ['免费无线网络', '含早餐'])
    assert.deepEqual(separator?.imageUrls, ['/images/a.jpg', '/images/b.jpg'])
  })

  test('描述以减号开头时，导出加公式前缀，原样导入后数据库仍是原文', async () => {
    const name = '公式前缀往返房型'
    const created = await importCsv(
      manager,
      csv(row({ name, description: '- 含早餐' })),
    )
    assert.equal(created.created, 1)
    assert.deepEqual(created.errors, [])

    const exported = await exportText()
    const line = dataLines(exported).find((item) => item.includes(`,${name},`))
    assert.ok(line, '导出应包含刚写入的房型')
    assert.ok(line.includes("'- 含早餐"), '导出仍给公式触发字符加前导单引号')

    const roundTrip = await importCsv(manager, exported)
    assert.deepEqual(roundTrip.errors, [])
    const stored = (await roomTypes()).items.find((item) => item.name === name)
    assert.equal(stored?.description, '- 含早餐', '原样导入后描述不得多出单引号')
  })

  // 用例 3：id 为空 → 新建
  test('新增一行（id 为空）按 name 新建：created=1', async () => {
    const before = (await roomTypes()).total
    // 只给 name/description/amenities，其余走 row() 的默认值
    const result = await importCsv(
      manager,
      csv(row({ name: '导入新增房型', description: '批量导入', amenities: '空调|书桌' })),
    )

    assert.equal(result.created, 1)
    assert.equal(result.updated, 0)
    assert.equal(result.skipped, 0)
    assert.deepEqual(result.errors, [])

    // 总数 +1，且能按 name 找到新记录
    const after = await roomTypes()
    assert.equal(after.total, before + 1)
    const created = after.items.find((item) => item.name === '导入新增房型')
    assert.ok(created)
    // id 必须由服务端生成（客户端不能指定自己的主键）
    assert.notEqual(created.id, '', 'id 由服务端生成')
    // 列表列按 | 切分成数组
    assert.deepEqual(created.amenities, ['空调', '书桌'])
    // 未提供的字段使用 row() 默认值 50000 分
    assert.equal(created.nightlyRateCents, 50_000)
  })

  // 用例 4：逐行容错与行号准确性
  test('非法行只跳过该行并记录行号，其余行照常处理', async () => {
    // 用当前全量导出作为"合法行"的基础，再追加一行非法行
    const content = await exportText()
    const rowCount = dataLines(content).length
    // 容量超出 1~20：只有这一行被跳过
    const invalid = row({ name: '容量非法的房型', capacity: 0 })
    const result = await importCsv(manager, `${content}${invalid}\r\n`)

    // 其余行照常更新（数量应等于原有数据行数）
    assert.equal(result.updated, rowCount, '其余行照常更新')
    assert.equal(result.created, 0)
    // 只跳过 1 行
    assert.equal(result.skipped, 1)
    assert.equal(result.errors.length, 1)
    // 行号 = 数据行数 + 2：表头占第 1 行，非法行在第 rowCount+2 行
    assert.equal(result.errors[0]?.line, rowCount + 2, '表头是第 1 行，非法行紧随最后一条数据')

    // 逐列校验：币种、金额、enabled、name 各一条
    // 分四类非法值，确保每一列的校验都被覆盖（而不是只校验了某几列）
    const cases = [
      row({ name: '币种非法', currency: 'cny' }),
      row({ name: '金额非法', nightlyRateCents: -1 }),
      row({ name: '状态非法', enabled: 'yes' }),
      row({ name: '床型为空', bedType: '' }),
    ]
    const many = await importCsv(manager, csv(...cases))
    assert.equal(many.created, 0)
    assert.equal(many.skipped, cases.length)
    // 行号从第 2 行开始递增：每行一个错误，且顺序与 CSV 一致
    assert.deepEqual(
      many.errors.map((error) => error.line),
      [2, 3, 4, 5],
      '行号从第 2 行开始递增',
    )
  })

  // 用例 5：表头缺列
  test('缺必需列返回 400 VALIDATION_ERROR 且 fieldErrors.content', async () => {
    // 表头里删掉 currency 列，数据行仍按原列序写（从而少了币种值）
    const withoutCurrency = 'id,name,bedType,capacity,nightlyRateCents,enabled,description,amenities,imageUrls\r\n'
    const response = await manager.request<ErrorBody>('POST', '/admin/room-types/import', {
      body: { format: 'csv', content: `${withoutCurrency},测试房型,大床,2,50000,true,,,` },
    })
    assert.equal(response.status, 400)
    assert.equal(response.body.code, 'VALIDATION_ERROR')
    // 错误必须挂在 content 字段上，前端才知道高亮文件内容区
    assert.ok(response.body.fieldErrors?.content, '错误应挂在 content 字段上')
    // 提示里点出缺失的列名，便于用户修复表头
    assert.match(response.body.fieldErrors?.content ?? '', /currency/)
  })

  // 用例 6：其它表结构层面的非法输入
  test('未知列、重复列、空内容与空格式都返回 400', async () => {
    // 未知列：多出 extra 列，服务端不做"忽略未知列"的宽松处理
    const unknown = await manager.request<ErrorBody>('POST', '/admin/room-types/import', {
      body: { format: 'csv', content: `${HEADER},extra\r\n${row({ name: '未知列' })},x` },
    })
    assert.equal(unknown.status, 400)
    assert.ok(unknown.body.fieldErrors?.content)

    // 重复列：name 出现两次，无法确定以哪一列为准，直接拒绝
    const duplicated = await manager.request<ErrorBody>('POST', '/admin/room-types/import', {
      body: { format: 'csv', content: `${HEADER},name\r\n${row({ name: '重复列' })},x` },
    })
    assert.equal(duplicated.status, 400)

    // 完全空内容
    const empty = await manager.request<ErrorBody>('POST', '/admin/room-types/import', {
      body: { format: 'csv', content: '' },
    })
    assert.equal(empty.status, 400)
    assert.equal(empty.body.code, 'VALIDATION_ERROR')

    // 只有空行（没有表头）
    const blankHeader = await manager.request<ErrorBody>('POST', '/admin/room-types/import', {
      body: { format: 'csv', content: '\r\n' },
    })
    assert.equal(blankHeader.status, 400)

    // 不支持的 format：当前只支持 csv，json 直接 400
    // 明确拒绝比"静默按 csv 解析"更安全，否则用户会得到莫名其妙的解析错误
    const wrongFormat = await manager.request<ErrorBody>('POST', '/admin/room-types/import', {
      body: { format: 'json', content: 'a' },
    })
    assert.equal(wrongFormat.status, 400)
    assert.equal(wrongFormat.body.code, 'VALIDATION_ERROR')
  })

  // 用例 7：行数上限的边界值
  test('单次最多 500 数据行：500 行放行、501 行返回 400', async () => {
    // 生成 count 行"批量房型-N"，用 dryRun 校验，避免真的写入 500 条数据
    const buildRows = (count: number): string[] =>
      Array.from({ length: count }, (_unused, index) => row({ name: `批量房型-${index + 1}` }))

    // 恰好 500 行（不含表头）是允许的上限
    const allowed = await importCsv(manager, csv(...buildRows(500)), { dryRun: true })
    assert.equal(allowed.created, 500, '500 行（不含表头）是允许的上限')
    assert.equal(allowed.skipped, 0)

    // 501 行超出上限：必须在解析前就拦下（否则大文件会拖垮服务）
    const overflow = await manager.request<ErrorBody>('POST', '/admin/room-types/import', {
      body: { format: 'csv', content: csv(...buildRows(501)), dryRun: true },
    })
    assert.equal(overflow.status, 400)
    assert.equal(overflow.body.code, 'VALIDATION_ERROR')
    assert.ok(overflow.body.fieldErrors?.content)
  })

  // 用例 8：dryRun 的事务回滚语义
  test('dryRun 用事务回滚：统计与正式导入一致但不落库', async () => {
    // 同时包含"新建"与"更新"两类操作，确保两类都被回滚
    const before = await roomTypes()
    const content = csv(
      row({ name: 'dryRun 新建房型' }),
      row({ id: separatorId, name: SEPARATOR_NAME, description: 'dryRun 改过的描述' }),
    )

    const preview = await importCsv(manager, content, { dryRun: true })
    // 统计必须真实反映"如果正式执行会发生什么"
    assert.equal(preview.created, 1)
    assert.equal(preview.updated, 1)

    // 落库校验：总数不变（新建被回滚）
    const after = await roomTypes()
    assert.equal(after.total, before.total, 'dryRun 不新增房型')
    // 新建的房型不存在
    assert.equal(
      after.items.some((item) => item.name === 'dryRun 新建房型'),
      false,
      'dryRun 新建的房型不应存在',
    )
    // 更新也被回滚：描述仍是原值
    const separator = after.items.find((item) => item.id === separatorId)
    assert.equal(separator?.description, '近地铁, 含早餐', 'dryRun 的修改必须回滚')
  })

  // 用例 9：多门店隔离
  test('同名房型按门店隔离：导入只影响本次门店', async () => {
    const sharedName = '跨店同名单人房'
    // 先在 hotel-main 建一条同名房型
    const created = await manager.request<AdminRoomType>('POST', '/admin/room-types', {
      body: {
        name: sharedName,
        bedType: '1 张 1.5 米大床',
        capacity: 1,
        nightlyRateCents: 40_000,
        currency: 'CNY',
        enabled: true,
      },
    })
    assert.equal(created.status, 201)

    // 运维把同名房型导入另一家门店：应新建，而不是改到 hotel-main 的那条
    // 若实现按 name 全局匹配，就会把 hotel-main 的房型价格改成 50000（跨店数据污染）
    const imported = await importCsv(ops, csv(row({ name: sharedName })), { hotelId: RIVERSIDE })
    assert.equal(imported.created, 1)
    assert.equal(imported.updated, 0)

    // 本店仍只有一条同名房型，且未被改写
    const mainTypes = await roomTypes()
    const mainMatches = mainTypes.items.filter((item) => item.name === sharedName)
    assert.equal(mainMatches.length, 1, '本店仍只有一条同名房型')
    assert.equal(mainMatches[0]?.id, created.body.id, '本店房型没有被跨店导入改写')
    // 价格仍是本店自己的 40000（未被导入的默认 50000 覆盖）
    assert.equal(mainMatches[0]?.nightlyRateCents, 40_000)

    // 另一家门店各自拥有一条，且 id 不同（不同门店是不同资源）
    const riverside = await roomTypes(ops, `hotelId=${RIVERSIDE}&pageSize=100`)
    const riversideMatches = riverside.items.filter((item) => item.name === sharedName)
    assert.equal(riversideMatches.length, 1, '另一家门店各自拥有一条')
    assert.notEqual(riversideMatches[0]?.id, created.body.id, '两家门店的 id 不同')
    // 河畔分店那条用的是导入行里的默认价 50000
    assert.equal(riversideMatches[0]?.nightlyRateCents, 50_000)

    // 经理导入自己的同名房型：走更新而不是新建
    // 说明匹配逻辑是 (hotel_id, name) 而非全局 name
    const updated = await importCsv(manager, csv(row({ name: sharedName, nightlyRateCents: 45_000 })))
    assert.equal(updated.updated, 1)
    assert.equal(updated.created, 0)
  })

  // 用例 10：权限、导出权限差异与审计留痕
  test('权限与参数校验：经理可导入，保洁 403，未登录 401，format 只支持 csv', async () => {
    const content = csv(row({ name: '权限测试房型' }))

    // 保洁调用导入：403 FORBIDDEN（导入属于房型维护，超出其权限）
    const forbidden = await housekeeping.request<ErrorBody>('POST', '/admin/room-types/import', {
      body: { format: 'csv', content },
    })
    assert.equal(forbidden.status, 403)
    assert.equal(forbidden.body.code, 'FORBIDDEN')

    // 未登录：401（先认证再鉴权，因此不是 403）
    const unauthenticated = await anonymous.request<ErrorBody>('POST', '/admin/room-types/import', {
      body: { format: 'csv', content },
    })
    assert.equal(unauthenticated.status, 401)

    // 导出只需要 roomType:view，保洁也能读
    // 这是有意的权限差异：导出不改变数据，供一线人员查看房价表
    const exported = await exportRaw(housekeeping)
    assert.ok(exported.text.includes(HEADER))

    // 导出侧的 format 校验：只支持 csv
    const unsupportedFormat = await manager.request<ErrorBody>('GET', '/admin/room-types/export', {
      query: 'format=json',
    })
    assert.equal(unsupportedFormat.status, 400)
    assert.equal(unsupportedFormat.body.code, 'VALIDATION_ERROR')

    // 经理导入成功，且该请求被审计记录为一条成功写操作
    const imported = await importCsv(manager, content)
    assert.equal(imported.created, 1)

    // 查审计日志：能查到 POST /admin/room-types/import 且 statusCode=200 的记录
    // 说明写操作被完整留痕（含方法、路径与结果状态）
    const logs = await manager.request<PageBody<{ path: string; method: string; statusCode: number }>>(
      'GET',
      '/admin/audit-logs',
      { query: 'resourceType=room-types&pageSize=100' },
    )
    assert.equal(logs.status, 200)
    assert.ok(
      logs.body.items.some(
        (item) =>
          item.path === '/admin/room-types/import' &&
          item.method === 'POST' &&
          item.statusCode === 200,
      ),
      '正式导入记一条成功写操作',
    )
  })
})
