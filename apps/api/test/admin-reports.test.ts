import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import {
  createClient,
  login,
  nextIdempotencyKey,
  prepareEnv,
  removeEnvDir,
  startServer,
} from './support.ts'
import type { Client } from './support.ts'

interface PageBody<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

interface ErrorBody {
  code: string
  message: string
}

interface RevenueByDate {
  date: string
  nights: number
  amountCents: number
}

interface RevenueByRoomType {
  roomTypeId: string
  roomTypeName: string
  nights: number
  amountCents: number
}

interface RevenueReport {
  hotelId: string
  currency: string
  from: string
  to: string
  nights: number
  reservations: number
  totalCents: number
  byDate: RevenueByDate[]
  byRoomType: RevenueByRoomType[]
  converted?: { currency: string; ratePerCny: number; totalCents: number }
}

interface AuditLogItem {
  id: string
  createdAt: string
}

interface ReservationBody {
  id: string
  status: string
}

const MAIN = 'hotel-main'
const RIVERSIDE = 'hotel-riverside'

/**
 * 营收报表与 CSV 导出。
 *
 * 演示数据里有相对「今天」的预订，所以各用例把自己的房晚放在远期窗口（+200 天以后），
 * 互不干扰地断言「按日 / 按房型 / 合计」三个口径。
 */
describe('营收报表与导出', () => {
  let dir = ''
  let close: () => Promise<void>
  let baseUrl = ''
  let addDays: (date: string, days: number) => string
  let today = ''
  let manager: Client
  let frontDesk: Client
  let ops: Client
  let anonymous: Client

  // W1：3 天窗口，两种房型，另有一条已取消的预订
  const W1_START = 200
  const W1_END = 203
  // W2：用来验证跨边界裁剪
  const W2_START = 210
  const W2_END = 213
  // W3：单日区间（from === to）的用例
  const W3_START = 600
  // 跨月边界用例的起点（取其所在月份的月末日作为 to）
  const W_MONTH = 620

  const KING_RATE = 68_000
  const TWIN_RATE = 78_000
  const FAMILY_RATE = 98_000

  function day(offset: number): string {
    return addDays(today, offset)
  }

  /** `offset` 之后（含当天）第一个「月末日」，用来构造跨月边界的用例。 */
  function firstMonthEndAfter(offset: number): string {
    let date = day(offset)
    while (addDays(date, 1).slice(8, 10) !== '01') {
      date = addDays(date, 1)
    }
    return date
  }

  async function signIn(username: string, password: string): Promise<Client> {
    const client = createClient(baseUrl)
    const response = await login(client, username, password)
    assert.equal(response.status, 200, `${username} 登录失败`)
    return client
  }

  async function createReservation(
    client: Client,
    roomTypeId: string,
    checkinDate: string,
    checkoutDate: string,
    hotelId?: string,
  ): Promise<ReservationBody> {
    const response = await client.request<ReservationBody>('POST', '/admin/reservations', {
      body: {
        roomTypeId,
        checkinDate,
        checkoutDate,
        guestCount: 1,
        contactName: '报表测试',
        contactPhone: '13800000088',
        ...(hotelId === undefined ? {} : { hotelId }),
      },
      idempotencyKey: nextIdempotencyKey('report'),
    })
    assert.equal(response.status, 201, `创建预订失败：${JSON.stringify(response.body)}`)
    return response.body
  }

  async function revenue(query: string): Promise<RevenueReport> {
    const response = await manager.request<RevenueReport>('GET', '/admin/reports/revenue', { query })
    assert.equal(response.status, 200, `报表查询失败：${JSON.stringify(response.body)}`)
    return response.body
  }

  before(async () => {
    dir = prepareEnv()
    const [{ createApp }, { runMigrations }, { seedDemoData }, dates] = await Promise.all([
      import('../src/app.ts'),
      import('../src/db/migrate.ts'),
      import('../src/db/seed.ts'),
      import('../src/lib/date.ts'),
    ])
    runMigrations()
    seedDemoData()
    const server = await startServer(createApp())
    close = server.close
    baseUrl = server.baseUrl
    addDays = dates.addDays
    today = dates.todayInHotelTimeZone()

    manager = await signIn('manager', 'Manager@2026')
    frontDesk = await signIn('frontdesk', 'FrontDesk@2026')
    ops = await signIn('ops', 'OpsAdmin@2026')
    anonymous = createClient(baseUrl)

    // W1：高级大床房 2 晚、豪华双床房 2 晚、一条已取消（3 晚但不计入）
    await createReservation(manager, 'deluxe-king', day(W1_START), day(W1_START + 2))
    await createReservation(manager, 'deluxe-twin', day(W1_START + 1), day(W1_START + 3))
    const cancelled = await createReservation(
      manager,
      'deluxe-twin',
      day(W1_START),
      day(W1_START + 3),
    )
    const cancel = await manager.request<ReservationBody>(
      'POST',
      `/admin/reservations/${cancelled.id}/cancel`,
      { idempotencyKey: nextIdempotencyKey('report-cancel') },
    )
    assert.equal(cancel.status, 200)
    assert.equal(cancel.body.status, 'cancelled')

    // W2：两条都跨出了窗口左/右边界
    await createReservation(manager, 'deluxe-king', day(W2_START - 2), day(W2_START + 1))
    await createReservation(manager, 'family-room', day(W2_START + 2), day(W2_START + 6))

    // W3：单日区间用例，2 晚（占用 W3_START 与 W3_START + 1）
    await createReservation(manager, 'deluxe-king', day(W3_START), day(W3_START + 2))
  })

  after(async () => {
    await close()
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('按日、按房型与合计三个口径互相一致，已取消的预订不计入', async () => {
    const report = await revenue(`from=${day(W1_START)}&to=${day(W1_END)}`)

    assert.equal(report.hotelId, MAIN)
    assert.equal(report.currency, 'CNY')
    assert.equal(report.from, day(W1_START))
    assert.equal(report.to, day(W1_END))
    assert.equal(report.nights, 4, '2 晚大床房 + 2 晚双床房')
    assert.equal(report.reservations, 2, '已取消的预订不计入条数')
    assert.equal(report.totalCents, 292_000)

    // 按日：含尾区间 [from, to] 的每一天都要出现，无房晚的日期为 0
    assert.deepEqual(
      report.byDate.map((entry) => entry.date),
      [day(W1_START), day(W1_START + 1), day(W1_START + 2), day(W1_END)],
      'byDate 覆盖 from 到 to 的每一天（含 to）',
    )
    const byDate = new Map(report.byDate.map((entry) => [entry.date, entry]))
    assert.equal(byDate.get(day(W1_START))?.nights, 1)
    assert.equal(byDate.get(day(W1_START))?.amountCents, KING_RATE)
    assert.equal(byDate.get(day(W1_START + 1))?.nights, 2)
    assert.equal(byDate.get(day(W1_START + 1))?.amountCents, KING_RATE + TWIN_RATE)
    assert.equal(byDate.get(day(W1_START + 2))?.nights, 1)
    assert.equal(byDate.get(day(W1_START + 2))?.amountCents, TWIN_RATE)
    assert.equal(byDate.get(day(W1_END))?.nights, 0, 'to 当天已无人续住，但仍出现在 byDate 里')
    assert.equal(byDate.get(day(W1_END))?.amountCents, 0)

    // 按房型：只统计落在窗口内的房晚
    const byType = new Map(report.byRoomType.map((entry) => [entry.roomTypeId, entry]))
    assert.equal(byType.get('deluxe-king')?.roomTypeName, '高级大床房')
    assert.equal(byType.get('deluxe-king')?.nights, 2)
    assert.equal(byType.get('deluxe-king')?.amountCents, KING_RATE * 2)
    assert.equal(byType.get('deluxe-twin')?.nights, 2)
    assert.equal(byType.get('deluxe-twin')?.amountCents, TWIN_RATE * 2)
    assert.equal(report.byRoomType.length, 2, '已取消的房型不出现')

    // 三方恒等
    const dateSum = report.byDate.reduce((sum, entry) => sum + entry.amountCents, 0)
    const typeSum = report.byRoomType.reduce((sum, entry) => sum + entry.amountCents, 0)
    const dateNights = report.byDate.reduce((sum, entry) => sum + entry.nights, 0)
    const typeNights = report.byRoomType.reduce((sum, entry) => sum + entry.nights, 0)
    assert.equal(dateSum, report.totalCents)
    assert.equal(typeSum, report.totalCents)
    assert.equal(dateNights, report.nights)
    assert.equal(typeNights, report.nights)
  })

  test('跨出 to 的预订按含尾区间 [from, to] 裁剪房晚，只计到 to 当天', async () => {
    const report = await revenue(`from=${day(W2_START)}&to=${day(W2_END)}`)

    // 大床房 208→211 只计 210 一晚；家庭房 212→216 计 212、213 两晚（213 即 to 当天）
    assert.equal(report.nights, 3, '两条预订共有 3 个房晚落在含尾区间内')
    assert.equal(report.reservations, 2)
    assert.equal(report.totalCents, KING_RATE + FAMILY_RATE * 2)

    assert.equal(report.byDate.length, W2_END - W2_START + 1, 'byDate 含 from 到 to 的每一天')
    const byDate = new Map(report.byDate.map((entry) => [entry.date, entry]))
    assert.equal(byDate.get(day(W2_START))?.amountCents, KING_RATE, '入住日早于 from 的只算区间内那晚')
    assert.equal(byDate.get(day(W2_START + 1))?.amountCents, 0, '无房晚的日期为 0')
    assert.equal(
      byDate.get(day(W2_START + 2))?.amountCents,
      FAMILY_RATE,
      '离店日晚于 to 的只算区间内那晚',
    )
    assert.equal(byDate.get(day(W2_END))?.amountCents, FAMILY_RATE, 'to 当天计入：右边界含尾')
    assert.equal(byDate.get(addDays(day(W2_END), 1)), undefined, 'to 之后不再出现')

    const typeSum = report.byRoomType.reduce((sum, entry) => sum + entry.amountCents, 0)
    assert.equal(typeSum, report.totalCents)
  })

  test('单日区间 from === to 计入当天房晚：nights=1、byDate 只有 1 天', async () => {
    const report = await revenue(`from=${day(W3_START)}&to=${day(W3_START)}`)

    assert.equal(report.from, day(W3_START))
    assert.equal(report.to, day(W3_START))
    assert.equal(report.reservations, 1)
    assert.equal(report.nights, 1, '2 晚的预订在单日区间里只算入住当天这一晚')
    assert.equal(report.totalCents, KING_RATE)
    assert.equal(report.byDate.length, 1, 'byDate 只含 from 当天')
    assert.deepEqual(report.byDate[0], {
      date: day(W3_START),
      nights: 1,
      amountCents: KING_RATE,
    })
    assert.equal(report.byRoomType.length, 1)
    assert.equal(report.byRoomType[0]?.nights, 1)
    assert.equal(report.byRoomType[0]?.amountCents, KING_RATE)
  })

  test('单日区间的 CSV 导出：日期列到 to 当天，合计与报表一致', async () => {
    const raw = await manager.requestRaw('GET', '/admin/reports/revenue/export', {
      query: `from=${day(W3_START)}&to=${day(W3_START)}&format=csv`,
    })
    assert.equal(raw.status, 200)
    const lines = raw.text.replace(/^\uFEFF/, '').split('\r\n')
    lines.pop()
    assert.deepEqual(lines, [
      '日期,房晚数,金额（本币元）',
      `${day(W3_START)},1,680.00`,
      '',
      '房型,房晚数,金额（本币元）',
      '高级大床房,1,680.00',
      '',
      '合计,1,680.00',
    ])
  })

  test('跨月边界：预订跨出 to 时只计到 to 当天，CSV 合计与报表一致', async () => {
    const monthEnd = firstMonthEndAfter(W_MONTH)
    // 月末前一天入住，住到月末之后：区间 [月末 - 2, 月末] 只应计入 2 晚
    await createReservation(
      manager,
      'deluxe-twin',
      addDays(monthEnd, -1),
      addDays(monthEnd, 3),
    )

    const from = addDays(monthEnd, -2)
    const report = await revenue(`from=${from}&to=${monthEnd}`)

    assert.equal(report.to, monthEnd)
    assert.equal(report.nights, 2, '月末前一天与月末当天各 1 晚，跨到下月的房晚不计')
    assert.equal(report.totalCents, TWIN_RATE * 2)
    assert.equal(report.byDate.length, 3)
    assert.equal(report.byDate.at(-1)?.date, monthEnd, '日期列到 to 当天（月末）')
    const byDate = new Map(report.byDate.map((entry) => [entry.date, entry]))
    assert.equal(byDate.get(monthEnd)?.nights, 1)
    assert.equal(byDate.get(monthEnd)?.amountCents, TWIN_RATE)
    assert.equal(byDate.get(addDays(monthEnd, 1)), undefined, '下月首日不在区间内')

    const raw = await manager.requestRaw('GET', '/admin/reports/revenue/export', {
      query: `from=${from}&to=${monthEnd}&format=csv`,
    })
    assert.equal(raw.status, 200)
    const csvTotal = raw.text
      .replace(/^\uFEFF/, '')
      .split('\r\n')
      .find((line) => line.startsWith('合计,'))
    assert.equal(csvTotal, '合计,2,1560.00', 'CSV 合计与报表 totalCents 一致')
  })

  test('含尾区间：当天入住（checkin === to）的房晚计入 to 当天，byDate 逐日补零', async () => {
    const from = day(700)
    const to = day(704)
    await createReservation(manager, 'deluxe-king', to, addDays(to, 1))

    const report = await revenue(`from=${from}&to=${to}`)

    assert.equal(report.byDate.length, 5, 'byDate 覆盖 from 到 to 的每一天（含 to）')
    assert.deepEqual(
      report.byDate.map((entry) => entry.date),
      [day(700), day(701), day(702), day(703), day(704)],
    )
    assert.equal(report.nights, 1, '只有 to 当天这一晚')
    assert.equal(report.totalCents, KING_RATE)
    assert.deepEqual(report.byDate.at(-1), { date: to, nights: 1, amountCents: KING_RATE })
    assert.equal(
      report.byDate.slice(0, 4).every((entry) => entry.nights === 0 && entry.amountCents === 0),
      true,
      '无房晚的日期补 0',
    )
  })

  test('from 晚于 to、缺少必填参数、未声明的参数都返回 400', async () => {
    const reversed = await manager.request<ErrorBody>('GET', '/admin/reports/revenue', {
      query: `from=${day(220)}&to=${day(219)}`,
    })
    assert.equal(reversed.status, 400)
    assert.equal(reversed.body.code, 'VALIDATION_ERROR')

    const missingTo = await manager.request<ErrorBody>('GET', '/admin/reports/revenue', {
      query: `from=${day(220)}`,
    })
    assert.equal(missingTo.status, 400)
    assert.equal(missingTo.body.code, 'VALIDATION_ERROR')

    const missingAll = await manager.request<ErrorBody>('GET', '/admin/reports/revenue')
    assert.equal(missingAll.status, 400)

    const unknownParam = await manager.request<ErrorBody>('GET', '/admin/reports/revenue', {
      query: `from=${day(220)}&to=${day(221)}&unknown=1`,
    })
    assert.equal(unknownParam.status, 400)
    assert.equal(unknownParam.body.code, 'VALIDATION_ERROR')

    const badDate = await manager.request<ErrorBody>('GET', '/admin/reports/revenue', {
      query: 'from=2026-02-30&to=2026-03-01',
    })
    assert.equal(badDate.status, 400)
  })

  test('区间跨度上限：含首尾 366 天通过、367 天返回 400', async () => {
    const start = day(220)
    const allowed = await revenue(`from=${start}&to=${addDays(start, 365)}`)
    assert.equal(allowed.byDate.length, 366, '含首尾共 366 天')
    assert.equal(allowed.nights, 0)
    assert.equal(allowed.totalCents, 0)

    const tooLong = await manager.request<ErrorBody>('GET', '/admin/reports/revenue', {
      query: `from=${start}&to=${addDays(start, 366)}`,
    })
    assert.equal(tooLong.status, 400, '含首尾 367 天超出上限')
    assert.equal(tooLong.body.code, 'VALIDATION_ERROR')
  })

  test('displayCurrency=USD 返回按汇率折算的 converted', async () => {
    const report = await revenue(`from=${day(W1_START)}&to=${day(W1_END)}&displayCurrency=USD`)

    assert.ok(report.converted, '配置了美元汇率时应返回 converted')
    assert.equal(report.converted?.currency, 'USD')
    assert.equal(report.converted?.ratePerCny, 0.1392, '汇率取 6 位小数截断后的数值')
    assert.ok(
      Math.abs((report.converted?.totalCents ?? 0) - report.totalCents * 0.1392) <= 1,
      '折算金额允许 1 分以内的取整误差',
    )
    // 本币金额不受折算影响
    assert.equal(report.totalCents, 292_000)
  })

  test('displayCurrency 缺汇率时整单 400，不再静默省略 converted', async () => {
    // 新口径：目标币种缺汇率与房型币种/门店本币缺汇率同等对待，一律 400，
    // 避免返回一个「币种与金额对不上」的报表。
    const response = await manager.request<ErrorBody>('GET', '/admin/reports/revenue', {
      query: `from=${day(W1_START)}&to=${day(W1_END)}&displayCurrency=GBP`,
    })
    assert.equal(response.status, 400)
    assert.equal(response.body.code, 'VALIDATION_ERROR')
    assert.match(response.body.message, /GBP/, 'message 要指出缺失的币种')

    // 不带 displayCurrency 时本币口径完全不受影响
    const report = await revenue(`from=${day(W1_START)}&to=${day(W1_END)}`)
    assert.equal(report.totalCents, 292_000)
    assert.equal('converted' in report, false)
  })

  test('报表按门店隔离，且需要 report:view 权限', async () => {
    const forbidden = await frontDesk.request<ErrorBody>('GET', '/admin/reports/revenue', {
      query: `from=${day(W1_START)}&to=${day(W1_END)}`,
    })
    assert.equal(forbidden.status, 403)
    assert.equal(forbidden.body.code, 'FORBIDDEN')

    const unauthenticated = await anonymous.request<ErrorBody>('GET', '/admin/reports/revenue', {
      query: `from=${day(W1_START)}&to=${day(W1_END)}`,
    })
    assert.equal(unauthenticated.status, 401)

    // 同一时间窗口在别家门店没有预订
    const riverside = await ops.request<RevenueReport>('GET', '/admin/reports/revenue', {
      query: `hotelId=${RIVERSIDE}&from=${day(W1_START)}&to=${day(W1_END)}`,
    })
    assert.equal(riverside.status, 200)
    assert.equal(riverside.body.hotelId, RIVERSIDE)
    assert.equal(riverside.body.totalCents, 0)

    // 经理传入 hotelId 会被忽略，仍返回本店数据
    const ignored = await manager.request<RevenueReport>('GET', '/admin/reports/revenue', {
      query: `hotelId=${RIVERSIDE}&from=${day(W1_START)}&to=${day(W1_END)}`,
    })
    assert.equal(ignored.status, 200)
    assert.equal(ignored.body.hotelId, MAIN)
    assert.equal(ignored.body.totalCents, 292_000)
  })

  test('报表 CSV：BOM、表头、按日 → 按房型 → 汇总的段落结构', async () => {
    const raw = await manager.requestRaw(
      'GET',
      '/admin/reports/revenue/export',
      { query: `from=${day(W1_START)}&to=${day(W1_END)}&format=csv` },
    )
    assert.equal(raw.status, 200)
    assert.match(raw.headers.get('content-type') ?? '', /text\/csv/)
    assert.match(raw.headers.get('content-type') ?? '', /charset=utf-8/i)
    assert.deepEqual([...raw.bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], 'CSV 应带 UTF-8 BOM')
    assert.ok(raw.text.startsWith('\uFEFF'))

    const lines = raw.text.replace(/^\uFEFF/, '').split('\r\n')
    lines.pop() // 结尾换行产生的空串

    assert.equal(lines[0], '日期,房晚数,金额（本币元）')
    assert.equal(lines[1], `${day(W1_START)},1,680.00`)
    assert.equal(lines[2], `${day(W1_START + 1)},2,1460.00`)
    assert.equal(lines[3], `${day(W1_START + 2)},1,780.00`)
    assert.equal(lines[4], `${day(W1_END)},0,0.00`, '日期列到 to 当天（含尾）')
    assert.equal(lines[5], '', '按日明细与按房型明细之间是空行')
    assert.equal(lines[6], '房型,房晚数,金额（本币元）')
    assert.equal(lines[7], '豪华双床房,2,1560.00')
    assert.equal(lines[8], '高级大床房,2,1360.00')
    assert.equal(lines[9], '')
    assert.equal(lines[10], '合计,4,2920.00')
    assert.equal(lines.length, 11, '没有多余的段落')
  })

  test('单日区间（from === to）无房晚时返回当天零金额，CSV 仍保留该日行与合计行', async () => {
    const empty = await revenue(`from=${day(240)}&to=${day(240)}`)
    assert.equal(empty.nights, 0)
    assert.equal(empty.reservations, 0)
    assert.equal(empty.totalCents, 0)
    assert.deepEqual(
      empty.byDate,
      [{ date: day(240), nights: 0, amountCents: 0 }],
      '含尾区间至少含 from 当天',
    )
    assert.deepEqual(empty.byRoomType, [])

    const raw = await manager.requestRaw('GET', '/admin/reports/revenue/export', {
      query: `from=${day(240)}&to=${day(240)}&format=csv`,
    })
    assert.equal(raw.status, 200)
    const lines = raw.text.replace(/^\uFEFF/, '').split('\r\n')
    lines.pop()
    assert.deepEqual(lines, [
      '日期,房晚数,金额（本币元）',
      `${day(240)},0,0.00`,
      '',
      '房型,房晚数,金额（本币元）',
      '',
      '合计,0,0.00',
    ])
  })

  test('审计日志 CSV：按门店导出，含 BOM 与中文表头且不含密码', async () => {
    // 造一条带密码的写操作，确认导出内容已脱敏
    const username = `audit-csv-${Date.now()}`
    const created = await manager.request<{ id: string }>('POST', '/admin/staff', {
      body: {
        username,
        displayName: '审计导出',
        role: 'front_desk',
        enabled: true,
        password: 'Secret@2026',
      },
    })
    assert.equal(created.status, 201)

    const list = await manager.request<PageBody<AuditLogItem>>('GET', '/admin/audit-logs', {
      query: 'pageSize=100',
    })
    assert.equal(list.status, 200)
    assert.ok(list.body.total >= 5)

    const raw = await manager.requestRaw('GET', '/admin/audit-logs/export', {
      query: 'format=csv',
    })
    assert.equal(raw.status, 200)
    assert.match(raw.headers.get('content-type') ?? '', /text\/csv/)
    assert.match(raw.headers.get('content-type') ?? '', /charset=utf-8/i)
    assert.deepEqual([...raw.bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], 'CSV 应带 UTF-8 BOM')

    const lines = raw.text.replace(/^\uFEFF/, '').split('\r\n')
    lines.pop()
    assert.equal(
      lines[0],
      '时间,操作人,角色,动作,资源类型,资源ID,状态码,详情',
      '审计 CSV 表头为中文',
    )
    assert.equal(lines.length - 1, list.body.total, '导出行数与列表 total 一致')

    assert.equal(raw.text.includes('password'), false, 'CSV 不应出现 password 字段')
    assert.equal(raw.text.includes('Secret@2026'), false, 'CSV 不应出现明文密码')

    // 详情压成单行 JSON：没有被换行撑破的数据行
    for (const line of lines.slice(1)) {
      assert.equal(line.includes('\n'), false)
    }

    // 排序与列表一致：created_at DESC
    const createdAts = lines.slice(1).map((line) => line.split(',')[0] ?? '')
    const sorted = [...createdAts].sort((left, right) => (left < right ? 1 : left > right ? -1 : 0))
    assert.deepEqual(createdAts, sorted)

    // 分页参数不参与导出
    const paged = await manager.requestRaw('GET', '/admin/audit-logs/export', {
      query: 'format=csv&page=2&pageSize=1',
    })
    assert.equal(paged.status, 200)
    assert.equal(paged.text, raw.text, 'page / pageSize 不应影响导出结果')
  })

  test('审计导出的权限与参数校验', async () => {
    const forbidden = await frontDesk.request<ErrorBody>('GET', '/admin/audit-logs/export', {
      query: 'format=csv',
    })
    assert.equal(forbidden.status, 403)
    assert.equal(forbidden.body.code, 'FORBIDDEN')

    const unauthenticated = await anonymous.request<ErrorBody>(
      'GET',
      '/admin/audit-logs/export',
      { query: 'format=csv' },
    )
    assert.equal(unauthenticated.status, 401)

    const unsupportedFormat = await manager.request<ErrorBody>('GET', '/admin/audit-logs/export', {
      query: 'format=json',
    })
    assert.equal(unsupportedFormat.status, 400)
    assert.equal(unsupportedFormat.body.code, 'VALIDATION_ERROR')

    const reversed = await manager.request<ErrorBody>('GET', '/admin/audit-logs/export', {
      query: 'format=csv&dateFrom=2026-03-02&dateTo=2026-03-01',
    })
    assert.equal(reversed.status, 400)

    // 报表导出同样要求 report:view
    const reportForbidden = await frontDesk.request<ErrorBody>(
      'GET',
      '/admin/reports/revenue/export',
      { query: `from=${day(W1_START)}&to=${day(W1_END)}&format=csv` },
    )
    assert.equal(reportForbidden.status, 403)
  })
})
