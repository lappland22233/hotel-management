/*
 * 测试文件：apps/api/test/room-type-availability-batch.test.ts
 * 测试目标：验证门户可售批量判定 areRoomTypesAvailable 与逐房型 isRoomTypeAvailable 完全同口径，
 *          并确认多房型列表不再为每个房型重复查询房间 / 预订 / 门店时区。
 *
 * 覆盖场景：
 *   - 可售 / 售罄（多晚中任一晚售罄即不可售）；
 *   - 门店隔离（房型与门店不匹配时两边都判不可售）；
 *   - 边界日期（入住夜占用、离店日不占用、区间为空/倒置不可售）；
 *   - 维修房不计供给、待清洁房按现有口径处理；
 *   - 提前入住与逾期未退按实际占用窗口（checked_in_date / 门店今天）占用；
 *   - 列表响应结构与逐个旧函数结果一致；
 *   - 查询次数：批量判定为固定常数次，明显少于逐个判定的 3×房型数次。
 */
// 严格断言
import assert from 'node:assert/strict'
// 仅导入类型：SQLite 连接与日期工具函数类型
import type { DatabaseSync } from 'node:sqlite'
import { after, before, describe, test } from 'node:test'

// 测试基础设施
import { prepareEnv, removeEnvDir } from './support.ts'

// 固定时间戳：测试数据写入的 created_at / updated_at
const STAMP = '2026-01-01T00:00:00.000Z'

/** 门户可售批量判定。 */
describe('门户房型可售批量判定', () => {
  // 临时目录
  let dir = ''
  // 日期基准与工具
  let today = ''
  let addDays: (date: string, days: number) => string
  // 被测模块
  let isRoomTypeAvailable: (
    roomTypeId: string,
    hotelId: string,
    checkinDate: string,
    checkoutDate: string,
  ) => boolean
  let areRoomTypesAvailable: (
    roomTypeIds: readonly string[],
    hotelId: string,
    checkinDate: string,
    checkoutDate: string,
  ) => Map<string, boolean>
  let listPublicRoomTypes: (typeof import('../src/modules/public/room-types.service.ts'))['listPublicRoomTypes']
  let getDb: () => DatabaseSync

  before(async () => {
    dir = prepareEnv()
    process.env.NODE_ENV = 'test'
    const [migrate, { seedDemoData }, db, dates, availability, service] = await Promise.all([
      import('../src/db/migrate.ts'),
      import('../src/db/seed.ts'),
      import('../src/db/index.ts'),
      import('../src/lib/date.ts'),
      import('../src/modules/shared/availability.ts'),
      import('../src/modules/public/room-types.service.ts'),
    ])
    getDb = db.getDb
    addDays = dates.addDays
    today = dates.todayInHotelTimeZone()
    isRoomTypeAvailable = availability.isRoomTypeAvailable
    areRoomTypesAvailable = availability.areRoomTypesAvailable
    listPublicRoomTypes = service.listPublicRoomTypes

    // 建表到最新（含 009 限流表，用于验证迁移完整）并种入演示数据
    migrate.runMigrations()
    seedDemoData()

    // 在 hotel-main 下追加可控的测试房型，覆盖各种可售边界
    const dbConn = getDb()
    const insertRoomType = dbConn.prepare(`
      INSERT INTO room_types (
        id, hotel_id, name, description, bed_type, capacity, amenities, image_urls,
        nightly_rate_cents, currency, enabled, created_at, updated_at
      ) VALUES (?, 'hotel-main', ?, '', '1 张大床', 2, '[]', '[]', 50000, 'CNY', 1, ?, ?)
    `)
    const insertRoom = dbConn.prepare(`
      INSERT INTO rooms (
        id, hotel_id, room_number, room_type_id, floor, enabled, maintenance,
        cleaning_status, created_at, updated_at
      ) VALUES (?, 'hotel-main', ?, ?, '8', ?, ?, ?, ?, ?)
    `)
    const insertReservation = dbConn.prepare(`
      INSERT INTO reservations (
        id, hotel_id, room_type_id, room_id, checkin_date, checkout_date, guest_count,
        contact_name, contact_phone, status, checked_in_at, checked_in_by,
        checked_out_at, checked_out_by, created_at, updated_at, checked_in_date
      ) VALUES (?, 'hotel-main', ?, NULL, ?, ?, 1, '批量测试', '13800000009', ?, ?, ?, NULL, NULL, ?, ?, ?)
    `)

    // 可售：2 间启用且未维修的房间
    insertRoomType.run('batch-avail', '批量-可售', STAMP, STAMP)
    insertRoom.run('batch-avail-r1', 'B01', 'batch-avail', 1, 0, 'clean', STAMP, STAMP)
    insertRoom.run('batch-avail-r2', 'B02', 'batch-avail', 1, 0, 'clean', STAMP, STAMP)

    // 售罄：1 间房，day+20 ~ day+22 有 reserved 预订（覆盖 day+20、day+21 两晚）
    insertRoomType.run('batch-soldout', '批量-售罄', STAMP, STAMP)
    insertRoom.run('batch-soldout-r1', 'B03', 'batch-soldout', 1, 0, 'clean', STAMP, STAMP)
    insertReservation.run(
      'batch-res-soldout',
      'batch-soldout',
      addDays(today, 20),
      addDays(today, 22),
      'reserved',
      null,
      null,
      STAMP,
      STAMP,
      null,
    )

    // 维修：2 间房中 1 间维修，有效供给只有 1 间；再加 1 条预订即售罄
    insertRoomType.run('batch-maint', '批量-维修', STAMP, STAMP)
    insertRoom.run('batch-maint-r1', 'B04', 'batch-maint', 1, 1, 'clean', STAMP, STAMP)
    insertRoom.run('batch-maint-r2', 'B05', 'batch-maint', 1, 0, 'clean', STAMP, STAMP)
    insertReservation.run(
      'batch-res-maint',
      'batch-maint',
      addDays(today, 25),
      addDays(today, 26),
      'reserved',
      null,
      null,
      STAMP,
      STAMP,
      null,
    )

    // 待清洁：1 间房为 needs_cleaning；与旧判定同口径比较（旧判定只排除维修房）
    insertRoomType.run('batch-clean', '批量-待清洁', STAMP, STAMP)
    insertRoom.run('batch-clean-r1', 'B06', 'batch-clean', 1, 0, 'needs_cleaning', STAMP, STAMP)

    // 提前入住：计划 day+3 ~ day+5，但 checked_in_date 为今天（今天起即占用）
    insertRoomType.run('batch-early', '批量-提前入住', STAMP, STAMP)
    insertRoom.run('batch-early-r1', 'B07', 'batch-early', 1, 0, 'clean', STAMP, STAMP)
    insertReservation.run(
      'batch-res-early',
      'batch-early',
      addDays(today, 3),
      addDays(today, 5),
      'checked_in',
      `${today}T02:00:00.000Z`,
      'staff-frontdesk-demo',
      STAMP,
      STAMP,
      today,
    )

    // 逾期未退：计划离店日已过但仍 checked_in（至少继续占用今天）
    insertRoomType.run('batch-overdue', '批量-逾期未退', STAMP, STAMP)
    insertRoom.run('batch-overdue-r1', 'B08', 'batch-overdue', 1, 0, 'clean', STAMP, STAMP)
    insertReservation.run(
      'batch-res-overdue',
      'batch-overdue',
      addDays(today, -4),
      addDays(today, -2),
      'checked_in',
      `${addDays(today, -4)}T02:00:00.000Z`,
      'staff-frontdesk-demo',
      STAMP,
      STAMP,
      addDays(today, -4),
    )
  })

  after(async () => {
    const { closeDb } = await import('../src/db/index.ts')
    closeDb()
    removeEnvDir(dir)
  })

  test('批量结果与 isRoomTypeAvailable 逐项一致：可售、售罄、边界日期、维修/清洁', () => {
    const matrix = [
      // 可售：无占用
      ['batch-avail', 'hotel-main', addDays(today, 5), addDays(today, 7), true],
      // 售罄覆盖两晚：第 1 晚、第 2 晚、跨多晚包含售罄晚 → false
      ['batch-soldout', 'hotel-main', addDays(today, 20), addDays(today, 21), false],
      ['batch-soldout', 'hotel-main', addDays(today, 21), addDays(today, 22), false],
      ['batch-soldout', 'hotel-main', addDays(today, 19), addDays(today, 23), false],
      // 边界日期：入住日之前与离店日当天不占用 → true
      ['batch-soldout', 'hotel-main', addDays(today, 18), addDays(today, 20), true],
      ['batch-soldout', 'hotel-main', addDays(today, 22), addDays(today, 23), true],
      // 维修：1 间维修后仅剩 1 间供给，被 1 条预订占满 → false（若把维修房计入供给会误判 true）
      ['batch-maint', 'hotel-main', addDays(today, 25), addDays(today, 26), false],
      ['batch-maint', 'hotel-main', addDays(today, 26), addDays(today, 27), true],
      // 待清洁：现有口径下不影响供给，保持与旧函数一致
      ['batch-clean', 'hotel-main', addDays(today, 30), addDays(today, 31), true],
      // 提前入住：计划入住日还在未来，但 checked_in_date 今天 → 今天已占用
      ['batch-early', 'hotel-main', today, addDays(today, 1), false],
      ['batch-early', 'hotel-main', addDays(today, 5), addDays(today, 6), true],
      // 逾期未退：计划离店日已过，仍 checked_in → 今天仍占用
      ['batch-overdue', 'hotel-main', today, addDays(today, 1), false],
      // 跨门店：房型与门店不匹配时两边都不可售
      ['batch-avail', 'hotel-riverside', addDays(today, 5), addDays(today, 7), false],
      ['riverside-queen', 'hotel-main', addDays(today, 5), addDays(today, 7), false],
    ] as const
    for (const [roomTypeId, hotelId, checkin, checkout, expected] of matrix) {
      // 旧函数逐个判定
      const single = isRoomTypeAvailable(roomTypeId, hotelId, checkin, checkout)
      // 批量判定
      const batch = areRoomTypesAvailable([roomTypeId], hotelId, checkin, checkout).get(roomTypeId)
      assert.equal(single, expected, `${roomTypeId}@${hotelId} ${checkin}~${checkout} 旧函数结果`)
      assert.equal(batch, single, `${roomTypeId}@${hotelId} ${checkin}~${checkout} 批量结果应与旧函数一致`)
    }

    // 区间为空 / 倒置：两边都判不可售
    for (const [checkin, checkout] of [
      [today, today],
      [addDays(today, 5), addDays(today, 4)],
    ] as const) {
      const single = isRoomTypeAvailable('batch-avail', 'hotel-main', checkin, checkout)
      const batch = areRoomTypesAvailable(['batch-avail'], 'hotel-main', checkin, checkout).get(
        'batch-avail',
      )
      assert.equal(single, false)
      assert.equal(batch, false)
    }

    // 整页房型一次性对照：同一区间下所有房型与逐个调用结果一致
    const allHomeTypes = [
      'deluxe-king',
      'deluxe-twin',
      'executive-suite',
      'family-room',
      'batch-avail',
      'batch-soldout',
      'batch-maint',
      'batch-clean',
      'batch-early',
      'batch-overdue',
    ]
    for (const [checkin, checkout] of [
      [today, addDays(today, 1)],
      [addDays(today, 20), addDays(today, 21)],
      [addDays(today, 25), addDays(today, 27)],
      [addDays(today, 40), addDays(today, 42)],
    ] as const) {
      const batch = areRoomTypesAvailable(allHomeTypes, 'hotel-main', checkin, checkout)
      for (const id of allHomeTypes) {
        assert.equal(
          batch.get(id),
          isRoomTypeAvailable(id, 'hotel-main', checkin, checkout),
          `${id} ${checkin}~${checkout}`,
        )
      }
    }

    // 跨店房型：分店两个房型按分店独立判定与旧函数一致
    const riversideTypes = ['riverside-queen', 'riverside-twin']
    const riversideBatch = areRoomTypesAvailable(
      riversideTypes,
      'hotel-riverside',
      today,
      addDays(today, 1),
    )
    for (const id of riversideTypes) {
      assert.equal(
        riversideBatch.get(id),
        isRoomTypeAvailable(id, 'hotel-riverside', today, addDays(today, 1)),
      )
    }
  })

  test('门户列表带日期时逐条 available 与旧函数一致，响应结构不变', () => {
    const allHomeTypes = [
      'deluxe-king',
      'deluxe-twin',
      'executive-suite',
      'family-room',
      'batch-avail',
      'batch-soldout',
      'batch-maint',
      'batch-clean',
      'batch-early',
      'batch-overdue',
    ]
    for (const [checkin, checkout] of [
      [today, addDays(today, 1)],
      [addDays(today, 20), addDays(today, 21)],
      [addDays(today, 30), addDays(today, 31)],
    ] as const) {
      const page = listPublicRoomTypes(
        { checkinDate: checkin, checkoutDate: checkout },
        1,
        100,
        'hotel-main',
      )
      // 当前页包含 seed 4 个房型 + 6 个测试房型
      assert.equal(page.items.length, allHomeTypes.length)
      for (const item of page.items) {
        assert.equal(typeof item.available, 'boolean', `${item.id} 应带布尔 available`)
        assert.equal(
          item.available,
          isRoomTypeAvailable(item.id, 'hotel-main', checkin, checkout),
          `${item.id} ${checkin}~${checkout} 的列表 available 应与逐个判定一致`,
        )
        // 响应字段保持原结构：不新增/泄漏内部字段
        assert.equal('enabled' in item, false)
        assert.equal('hotel_id' in item, false)
        assert.equal('hotelId' in item, false)
      }
      // 至少能覆盖到售罄与可售混合的场景（验证不是全 true 的假阳性）
      if (checkin === addDays(today, 20) || checkin === today) {
        assert.ok(page.items.some((item) => item.available === false))
        assert.ok(page.items.some((item) => item.available === true))
      }
    }

    // 不带日期：不输出 available 字段（结构不变）
    const plain = listPublicRoomTypes({}, 1, 100, 'hotel-main')
    for (const item of plain.items) {
      assert.equal('available' in item, false)
    }
  })

  test('查询次数明显下降：批量判定只查询固定几次，不再按房型数线性增长', () => {
    const db = getDb()
    const ids = [
      'deluxe-king',
      'deluxe-twin',
      'executive-suite',
      'family-room',
      'batch-avail',
      'batch-soldout',
      'batch-maint',
      'batch-clean',
      'batch-early',
      'batch-overdue',
    ]
    const checkin = addDays(today, 20)
    const checkout = addDays(today, 21)

    // 在测试内临时包装 db.prepare 统计查询次数（finally 恢复原方法）
    const originalPrepare = db.prepare.bind(db)
    let prepareCalls = 0
    const countingPrepare: DatabaseSync['prepare'] = (sql, options) => {
      prepareCalls += 1
      return originalPrepare(sql, options)
    }
    db.prepare = countingPrepare

    let batchCalls = 0
    let individualCalls = 0
    let listCalls = 0
    let batchResult = new Map<string, boolean>()
    let individualResult = new Map<string, boolean>()
    try {
      // 1) 批量判定
      prepareCalls = 0
      batchResult = areRoomTypesAvailable(ids, 'hotel-main', checkin, checkout)
      batchCalls = prepareCalls

      // 2) 逐个旧判定（对照基线）
      prepareCalls = 0
      for (const id of ids) {
        individualResult.set(id, isRoomTypeAvailable(id, 'hotel-main', checkin, checkout))
      }
      individualCalls = prepareCalls

      // 3) 门户列表带日期：COUNT + SELECT + 批量判定的固定查询
      prepareCalls = 0
      const page = listPublicRoomTypes({ checkinDate: checkin, checkoutDate: checkout }, 1, 100, 'hotel-main')
      listCalls = prepareCalls
      assert.ok(page.total >= ids.length)
    } finally {
      db.prepare = originalPrepare
    }

    // 结果完全一致
    assert.deepEqual([...batchResult.entries()], [...individualResult.entries()])
    // 批量判定固定为 3 次查询（供给 / 门店时区 / 候选预订），不随房型数量增长
    assert.equal(batchCalls, 3)
    // 逐个判定每个房型 3 次查询：随房型数量线性增长
    assert.equal(individualCalls, ids.length * 3)
    assert.ok(batchCalls < individualCalls, '批量判定查询次数应明显少于逐个判定')
    // 列表本身 2 次查询（COUNT + 分页列表）+ 批量判定 3 次，共 5 次
    assert.equal(listCalls, 5)
    assert.ok(listCalls * 3 < individualCalls, '列表整体查询次数也应显著下降')
  })
})
