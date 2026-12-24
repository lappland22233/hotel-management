/*
 * 模块职责：本地/演示环境的种子数据（两家门店的房型、房间、员工、预订、汇率）。
 *
 * 设计要点：
 * - 全部插入语句都用 `ON CONFLICT DO NOTHING`，脚本可重复执行且不会覆盖已改的数据；
 * - 员工账号密码只从环境变量读取（不把明文密码写进仓库），示例见 .env.example；
 * - 两家门店 `hotel-main`（示例酒店）与 `hotel-riverside`（河畔分店）用于验证
 *   多门店数据隔离与库存互不影响 —— 同一房型 id 在不同门店不得互相占用库存；
 * - 演示预订覆盖「在住 / 待入住 / 已退房 / 已取消」四种状态，
 *   便于前端演示入住、退房与房态清理（needs_cleaning → clean）的完整流程；
 * - `checked_in_date` 按门店时区换算（与迁移 008 的回填同口径），
 *   否则跨午夜入住会在占用窗口上差一天，导致重复售卖与入住 409。
 */

// 仅导入类型：seedInto 需要接收调用方注入的数据库连接（测试用临时库）
import type { DatabaseSync } from 'node:sqlite'

// 事务封装：生产入口把整批种子数据包在一个写事务里，避免半成品演示数据
import { withTransaction } from './index.ts'
// 迁移执行器：命令行入口先确保表结构存在，否则 INSERT 会因缺表失败
import { runMigrations } from './migrate.ts'
// 与迁移回填共用的时区换算函数：保证「新库种出来的值」与「老库修出来的值」一致
import { localDateInTimeZone, resolveHotelTimeZone } from './data-fixes.ts'
// 日期工具：相对今天做加减、取门店时区下的「今天」、生成统一时间戳
import { addDays, nowIso, todayInHotelTimeZone } from '../lib/date.ts'
// 判断本文件是否被直接执行（`node src/db/seed.ts`）
import { isMainModule } from '../lib/is-main.ts'
// 密码哈希：种子里只存 scrypt 哈希，绝不落明文，与登录校验使用同一算法
import { hashPassword } from '../lib/password.ts'

/**
 * 本地演示数据。
 * 不动已有记录（ON CONFLICT DO NOTHING），可重复执行；
 * 账号密码只从环境变量读取，示例值见 .env.example。
 *
 * 两家门店：`hotel-main`（示例酒店，主体演示数据）与 `hotel-riverside`（河畔分店），
 * 用于验证多门店的数据隔离与库存互不影响。
 */

/**
 * 门店种子结构：只包含种子脚本关心的字段。
 * id 使用可读字符串（而非自增数字），便于演示数据之间互相引用与人工排查。
 */
interface HotelSeed {
  // 门店 id（主键，也是所有业务表的 hotel_id 外键目标）
  id: string
  // 门店名称，展示在门户与后台门店切换器中
  name: string
  // 门店地址（演示数据留空，门户可按需展示）
  address: string
  // 门店营业时区：决定「今天」与入住日期的换算口径
  timeZone: string
  // 门店结算币种：房价以该币种计价，公开门户再按汇率换算展示
  currency: string
}

/**
 * 门店种子列表。
 * 两店刻意使用相同的时区与币种（国内门店），
 * 跨时区/跨币种行为由迁移修正与汇率接口单独覆盖。
 */
const hotelSeeds: HotelSeed[] = [
  {
    // 主门店：承载绝大多数演示房型、房间与预订
    id: 'hotel-main',
    // 展示名：示例酒店
    name: '示例酒店',
    // 地址留空，避免仓库中出现真实地址
    address: '',
    // 营业时区：上海，决定「今天」与入住日期的当地口径
    timeZone: 'Asia/Shanghai',
    // 结算币种：人民币
    currency: 'CNY',
  },
  {
    // 第二家门店：用于验证多门店隔离（房态、库存、员工都不互通）
    id: 'hotel-riverside',
    // 展示名：河畔分店
    name: '河畔分店',
    // 同样留空地址
    address: '',
    // 同一时区，便于对比「隔离」而非「时区差异」这一变量
    timeZone: 'Asia/Shanghai',
    // 同一币种，排除汇率因素对库存对比的干扰
    currency: 'CNY',
  },
]

/**
 * 房型种子结构。
 * 房型是「可售单元的定义」（床型、可住人数、挂牌价），
 * 具体房间（rooms）挂在房型下，预订校验以房型 + 日期区间计算可售量。
 */
interface RoomTypeSeed {
  // 房型 id（主键）；与 room_type_id 外键对应
  id: string
  // 所属门店：房型必须归属某门店，跨店不可共用
  hotelId: string
  // 房型名称（前台与门户展示）
  name: string
  // 房型描述（面积、床型、可住人数等卖点文案）
  description: string
  // 床型描述，独立于描述字段，便于列表页单独展示
  bedType: string
  // 最大可住人数：预订时校验 guestCount 是否超限
  capacity: number
  // 设施标签（JSON 数组存库），用于筛选与详情展示
  amenities: string[]
  // 每晚挂牌价，单位为「分」（整数避免浮点误差），展示时再换算成元
  nightlyRateCents: number
}

/**
 * 房型种子列表：主店 4 种（大床/双床/套房/家庭房），分店 2 种（江景大床/双床）。
 * 价格以「分」为单位书写，避免 0.1+0.2 之类的浮点误差影响对账。
 */
const roomTypes: RoomTypeSeed[] = [
  {
    // 主店高级大床房
    id: 'deluxe-king',
    // 归属示例酒店
    hotelId: 'hotel-main',
    // 房型名
    name: '高级大床房',
    // 卖点文案：面积 + 床型 + 可住人数
    description: '28 平方米，配备一张 1.8 米大床，可容纳 2 位成人入住。',
    // 床型标签
    bedType: '1 张 1.8 米大床',
    // 最多 2 人，超过则预订校验拒绝
    capacity: 2,
    // 设施标签：网络、卫浴、空调、迷你吧、热水壶、吹风机
    amenities: ['免费无线网络', '独立卫浴', '空调', '迷你吧', '电热水壶', '吹风机'],
    // 680.00 元/晚（分）
    nightlyRateCents: 68_000,
  },
  {
    // 主店豪华双床房
    id: 'deluxe-twin',
    // 归属示例酒店
    hotelId: 'hotel-main',
    // 房型名
    name: '豪华双床房',
    // 卖点文案：适合双人出差/结伴
    description: '32 平方米，配备两张 1.2 米单人床，适合同行出差或结伴出行。',
    // 床型标签
    bedType: '2 张 1.2 米单人床',
    // 最多 2 人
    capacity: 2,
    // 设施标签（比大床房多一张书桌）
    amenities: ['免费无线网络', '独立卫浴', '空调', '迷你吧', '电热水壶', '吹风机', '书桌'],
    // 780.00 元/晚（分）
    nightlyRateCents: 78_000,
  },
  {
    // 主店行政套房
    id: 'executive-suite',
    // 归属示例酒店
    hotelId: 'hotel-main',
    // 房型名
    name: '行政套房',
    // 卖点文案：一室一厅 + 行政酒廊权益
    description: '56 平方米，由卧室与独立客厅组成，可使用行政酒廊。',
    // 床型标签：2.0 米大床
    bedType: '1 张 2.0 米大床',
    // 最多 2 人
    capacity: 2,
    // 设施标签：额外含行政酒廊、免费早餐、浴缸
    amenities: ['免费无线网络', '独立卫浴', '空调', '迷你吧', '行政酒廊', '免费早餐', '浴缸', '书桌'],
    // 1380.00 元/晚（分）
    nightlyRateCents: 138_000,
  },
  {
    // 主店家庭房
    id: 'family-room',
    // 归属示例酒店
    hotelId: 'hotel-main',
    // 房型名
    name: '家庭房',
    // 卖点文案：大床 + 双单人床，适合亲子家庭
    description: '45 平方米，配备一张 1.8 米大床与两张 1.2 米单人床，可容纳 4 位成人入住。',
    // 床型标签：组合床型
    bedType: '1 张 1.8 米大床 + 2 张 1.2 米单人床',
    // 最多 4 人：演示 guestCount=4 的预订
    capacity: 4,
    // 设施标签：含儿童洗漱用品
    amenities: ['免费无线网络', '独立卫浴', '空调', '迷你吧', '儿童洗漱用品', '电热水壶', '吹风机'],
    // 980.00 元/晚（分）
    nightlyRateCents: 98_000,
  },
  {
    // 分店江景大床房
    id: 'riverside-queen',
    // 归属河畔分店
    hotelId: 'hotel-riverside',
    // 房型名
    name: '河畔大床房',
    // 卖点文案：临江一侧
    description: '26 平方米，临江一侧，配备一张 1.8 米大床。',
    // 床型标签
    bedType: '1 张 1.8 米大床',
    // 最多 2 人
    capacity: 2,
    // 设施标签：含江景
    amenities: ['免费无线网络', '独立卫浴', '空调', '电热水壶', '吹风机', '江景'],
    // 580.00 元/晚（分）
    nightlyRateCents: 58_000,
  },
  {
    // 分店江景双床房
    id: 'riverside-twin',
    // 归属河畔分店
    hotelId: 'hotel-riverside',
    // 房型名
    name: '河畔双床房',
    // 卖点文案：临江 + 双单人床
    description: '30 平方米，临江一侧，配备两张 1.2 米单人床。',
    // 床型标签
    bedType: '2 张 1.2 米单人床',
    // 最多 2 人
    capacity: 2,
    // 设施标签：含江景与书桌
    amenities: ['免费无线网络', '独立卫浴', '空调', '电热水壶', '吹风机', '江景', '书桌'],
    // 620.00 元/晚（分）
    nightlyRateCents: 62_000,
  },
]

/**
 * 房间种子结构：房型下的具体物理房间（房号）。
 * 库存与房态都以房间为粒度：维修中、待清洁的房间即使房型可售也不能分配。
 */
interface RoomSeed {
  // 房间 id（主键），预订的 room_id 外键指向它
  id: string
  // 所属门店：房间与房型必须同店，跨店引用会被外键/业务校验挡下
  hotelId: string
  // 房号（门店内唯一，见 rooms 的 UNIQUE (hotel_id, room_number)）
  roomNumber: string
  // 所属房型 id
  roomTypeId: string
  // 楼层（字符串，兼容 "5A" 这类非纯数字楼层）
  floor: string
}

/**
 * 房间种子列表：主店 2/3 层共 12 间，分店 5/6 层共 4 间。
 * 每个房型都留有多间房，才能演示「同房型部分可售」的场景。
 */
const roomSeeds: RoomSeed[] = [
  // 2 层：高级大床房 3 间（201/202/203）
  { id: 'room-201', hotelId: 'hotel-main', roomNumber: '201', roomTypeId: 'deluxe-king', floor: '2' },
  // 202：高级大床房
  { id: 'room-202', hotelId: 'hotel-main', roomNumber: '202', roomTypeId: 'deluxe-king', floor: '2' },
  // 203：高级大床房
  { id: 'room-203', hotelId: 'hotel-main', roomNumber: '203', roomTypeId: 'deluxe-king', floor: '2' },
  // 205：豪华双床房（房号跳过 204，模拟真实酒店编号习惯）
  { id: 'room-205', hotelId: 'hotel-main', roomNumber: '205', roomTypeId: 'deluxe-twin', floor: '2' },
  // 206：豪华双床房
  { id: 'room-206', hotelId: 'hotel-main', roomNumber: '206', roomTypeId: 'deluxe-twin', floor: '2' },
  // 207：豪华双床房
  { id: 'room-207', hotelId: 'hotel-main', roomNumber: '207', roomTypeId: 'deluxe-twin', floor: '2' },
  // 3 层：行政套房 301（演示预订占用与退房后待清洁）
  { id: 'room-301', hotelId: 'hotel-main', roomNumber: '301', roomTypeId: 'executive-suite', floor: '3' },
  // 302：行政套房
  { id: 'room-302', hotelId: 'hotel-main', roomNumber: '302', roomTypeId: 'executive-suite', floor: '3' },
  // 303：家庭房
  { id: 'room-303', hotelId: 'hotel-main', roomNumber: '303', roomTypeId: 'family-room', floor: '3' },
  // 305：家庭房
  { id: 'room-305', hotelId: 'hotel-main', roomNumber: '305', roomTypeId: 'family-room', floor: '3' },
  // 306：家庭房
  { id: 'room-306', hotelId: 'hotel-main', roomNumber: '306', roomTypeId: 'family-room', floor: '3' },
  // 307：家庭房
  { id: 'room-307', hotelId: 'hotel-main', roomNumber: '307', roomTypeId: 'family-room', floor: '3' },
  // 分店 5 层：江景大床房 501（演示分店预订占用）
  {
    // 房间 id 带门店前缀，避免两店房号相同时主键冲突
    id: 'room-riverside-501',
    // 归属河畔分店
    hotelId: 'hotel-riverside',
    // 房号：门店内唯一即可，允许与主店重复
    roomNumber: '501',
    // 所属房型：江景大床房
    roomTypeId: 'riverside-queen',
    // 楼层
    floor: '5',
  },
  // 502：江景大床房
  {
    // 房间 id
    id: 'room-riverside-502',
    // 归属河畔分店
    hotelId: 'hotel-riverside',
    // 房号
    roomNumber: '502',
    // 所属房型
    roomTypeId: 'riverside-queen',
    // 楼层
    floor: '5',
  },
  // 分店 6 层：江景双床房 601
  {
    // 房间 id
    id: 'room-riverside-601',
    // 归属河畔分店
    hotelId: 'hotel-riverside',
    // 房号
    roomNumber: '601',
    // 所属房型
    roomTypeId: 'riverside-twin',
    // 楼层
    floor: '6',
  },
  // 602：江景双床房
  {
    // 房间 id
    id: 'room-riverside-602',
    // 归属河畔分店
    hotelId: 'hotel-riverside',
    // 房号
    roomNumber: '602',
    // 所属房型
    roomTypeId: 'riverside-twin',
    // 楼层
    floor: '6',
  },
]

/** 汇率演示数据：1 CNY 兑换的目标币数量（百万分之一精度）。 */
const exchangeRateSeeds: Array<{ currency: string; rateMicro: number }> = [
  // 1 CNY ≈ 0.1392 USD（用百万分之一避免浮点误差）
  { currency: 'USD', rateMicro: 139_200 },
  // 1 CNY ≈ 0.1286 EUR
  { currency: 'EUR', rateMicro: 128_600 },
  // 1 CNY ≈ 21.35 JPY（日元数值大，同样以微单位存储）
  { currency: 'JPY', rateMicro: 21_350_000 },
]

/**
 * `.env.example` 中公开的演示密码（仅用于本地开发/测试，生产环境禁止使用）。
 * 键为环境变量名，值与 `apps/api/.env.example` 保持一致；改名时两处要同步。
 */
const EXAMPLE_SEED_PASSWORDS: ReadonlyArray<{ name: string; value: string }> = [
  { name: 'SEED_MANAGER_PASSWORD', value: 'Manager@2026' },
  { name: 'SEED_FRONT_DESK_PASSWORD', value: 'FrontDesk@2026' },
  { name: 'SEED_HOUSEKEEPING_PASSWORD', value: 'HouseKeeping@2026' },
  { name: 'SEED_ATTENDANT_PASSWORD', value: 'Attendant@2026' },
  { name: 'SEED_OPS_PASSWORD', value: 'OpsAdmin@2026' },
]

/**
 * 生产环境种子凭据保护校验（可独立测试）。
 *
 * 为什么需要：`.env.example` 里的演示密码是公开的，若被直接带进生产环境，
 * 任何人都能用示例密码登录经理/运维账号。这里在落库前把关：
 * - `NODE_ENV=production` 时，缺少任一必需密码或仍等于示例密码 → 抛出明确错误；
 * - 非生产环境（本地开发/测试）不改变既有行为，继续允许示例密码与原有的缺失提示。
 *
 * @param env 环境变量快照（默认 process.env，便于测试注入不同组合）
 * @throws 生产环境下密码缺失或使用示例密码时抛错，错误信息列出具体变量名
 */
export function assertSeedPasswordsSafe(env: NodeJS.ProcessEnv = process.env): void {
  // 仅生产环境启用保护：本地开发沿用 .env.example 的演示密码，行为不变
  if (env.NODE_ENV?.trim().toLowerCase() !== 'production') {
    return
  }
  // 缺失的密码变量名
  const missing: string[] = []
  // 仍在使用示例密码的变量名
  const examples: string[] = []
  // 逐个检查五类演示账号的密码
  for (const entry of EXAMPLE_SEED_PASSWORDS) {
    // 去掉首尾空白后判断：空白等同于缺失，且与 requireEnv 的取值口径一致
    const configured = env[entry.name]?.trim()
    if (!configured) {
      missing.push(entry.name)
      continue
    }
    if (configured === entry.value) {
      examples.push(entry.name)
    }
  }
  // 缺密码优先报：生产环境必须先注入全部必需变量
  if (missing.length > 0) {
    throw new Error(
      `生产环境缺少必填的种子账号密码：${missing.join('、')}，请通过环境变量注入真实密码`,
    )
  }
  // 示例密码禁止上线：列出所有仍在用示例值的变量名，便于一次性替换
  if (examples.length > 0) {
    throw new Error(
      `生产环境禁止使用 .env.example 中的示例密码：${examples.join('、')}，请更换为真实密码后再执行种子脚本`,
    )
  }
}

/**
 * 读取必填环境变量（种子脚本专用）。
 *
 * @param name 环境变量名（如 SEED_MANAGER_PASSWORD）
 * @returns 去除首尾空白后的取值
 * @throws 未配置或为空白时抛错，并在提示里说明如何创建 .env
 *
 * 为什么要强制：演示账号密码不允许硬编码进仓库；
 * 缺少变量时宁可让脚本失败，也不能种出一个「空密码」的可登录账号。
 */
function requireEnv(name: string): string {
  // 读取并去掉首尾空白，避免 .env 里的多余空格变成密码的一部分
  const value = process.env[name]?.trim()
  // 未配置或空白：直接失败，提示复制 .env.example
  if (!value) {
    // 错误信息直接给出修复动作，减少本地搭建的沟通成本
    throw new Error(`缺少环境变量 ${name}，请复制 .env.example 为 .env 后再执行种子脚本`)
  }
  // 返回可用的取值
  return value
}

/**
 * 员工种子结构。
 * role 直接列出系统支持的五种角色（联合字面量类型）：
 * housekeeping 保洁、room_attendant 客房服务、front_desk 前台、manager 经理、ops_admin 运维管理员；
 * 权限码由角色映射而来，种子里不直接写权限，避免与权限表脱节。
 */
interface StaffSeed {
  // 员工 id（主键），审计日志的 checked_in_by / checked_out_by 会引用它
  id: string
  // 所属门店：账号在门店内唯一，跨店可同名
  hotelId: string
  // 登录名（从环境变量读取，避免仓库出现真实账号）
  username: string
  // 显示名（默认给中文占位名，可用环境变量覆盖）
  displayName: string
  // 角色：决定可见菜单与可调用的接口权限码
  role: 'housekeeping' | 'room_attendant' | 'front_desk' | 'manager' | 'ops_admin'
  // 明文密码仅用于此处计算哈希，落库的是 hashPassword 结果
  password: string
}

/**
 * 组装演示员工列表（5 个角色各一个账号）。
 *
 * @returns 员工种子数组
 * @throws 任一 SEED_*_USERNAME / SEED_*_PASSWORD 缺失时抛错（见 requireEnv）
 *
 * 注意：每次调用都会重新读取环境变量，因此必须在插入前调用一次并复用结果，
 * 否则同一批数据可能出现不一致。
 */
function readStaffSeeds(): StaffSeed[] {
  // 生产环境保护：示例密码或缺失密码在这里直接失败，避免把公开演示账号带上线
  assertSeedPasswordsSafe()
  // 返回固定顺序的五个账号：经理、前台、保洁、客房服务、运维管理员
  return [
    {
      // 经理账号 id
      id: 'staff-manager-demo',
      // 归属主店
      hotelId: 'hotel-main',
      // 登录名必须由部署者提供
      username: requireEnv('SEED_MANAGER_USERNAME'),
      // 显示名可覆盖，缺省为「李经理」
      displayName: process.env.SEED_MANAGER_NAME?.trim() || '李经理',
      // 经理：可管理房型、房间、员工与查看审计
      role: 'manager',
      // 密码必须由部署者提供，落库前哈希
      password: requireEnv('SEED_MANAGER_PASSWORD'),
    },
    {
      // 前台账号 id（演示预订的经办人就是它）
      id: 'staff-frontdesk-demo',
      // 归属主店
      hotelId: 'hotel-main',
      // 前台登录名
      username: requireEnv('SEED_FRONT_DESK_USERNAME'),
      // 显示名缺省「王前台」
      displayName: process.env.SEED_FRONT_DESK_NAME?.trim() || '王前台',
      // 前台：办理入住/退房、创建预订
      role: 'front_desk',
      // 前台密码
      password: requireEnv('SEED_FRONT_DESK_PASSWORD'),
    },
    {
      // 保洁账号 id
      id: 'staff-housekeeping-demo',
      // 归属主店
      hotelId: 'hotel-main',
      // 保洁登录名
      username: requireEnv('SEED_HOUSEKEEPING_USERNAME'),
      // 显示名缺省「张保洁」
      displayName: process.env.SEED_HOUSEKEEPING_NAME?.trim() || '张保洁',
      // 保洁：确认清洁、切换房态
      role: 'housekeeping',
      // 保洁密码
      password: requireEnv('SEED_HOUSEKEEPING_PASSWORD'),
    },
    {
      // 客房服务员账号 id
      id: 'staff-attendant-demo',
      // 归属主店
      hotelId: 'hotel-main',
      // 客房服务登录名
      username: requireEnv('SEED_ATTENDANT_USERNAME'),
      // 显示名缺省「刘楼层」
      displayName: process.env.SEED_ATTENDANT_NAME?.trim() || '刘楼层',
      // 客房服务：楼层巡查与房态上报
      role: 'room_attendant',
      // 客房服务密码
      password: requireEnv('SEED_ATTENDANT_PASSWORD'),
    },
    {
      // 运维管理员账号 id
      id: 'staff-ops-demo',
      // 归属主店（运维通常跨店，但账号仍绑定一个门店作用域）
      hotelId: 'hotel-main',
      // 运维账号登录名
      username: requireEnv('SEED_OPS_USERNAME'),
      // 显示名缺省「运维值班」
      displayName: process.env.SEED_OPS_NAME?.trim() || '运维值班',
      // 运维管理员：可查审计、维护门店与汇率等运营配置
      role: 'ops_admin',
      // 运维密码
      password: requireEnv('SEED_OPS_PASSWORD'),
    },
  ]
}

/** 待回填实际入住日的预订行（含所属门店时区）。 */
interface PendingCheckedInRow {
  // 预订 id，作为 UPDATE 的定位条件
  id: string
  // 实际办理入住的时间戳（UTC ISO）
  checked_in_at: string
  // 门店时区（LEFT JOIN 未命中时为 null，交给回退逻辑处理）
  hotel_time_zone: string | null
}

/**
 * 给已办理入住的演示预订补上 `checked_in_date`（实际入住日期）。
 *
 * 取值必须按**该预订所属门店的 `time_zone`** 把 `checked_in_at` 换算成当地日历日：
 * `substr(checked_in_at, 1, 10)` 切出来的是 **UTC** 日期，跨时区门店会差一天
 * （当地傍晚办入住，UTC 已是次日），占用窗口的起点随之偏移 ——
 * 那晚被放回可售、重新卖出去，客人到店办理入住才 409。
 *
 * 换算与迁移 008 的回填共用 `data-fixes.ts` 的 `localDateInTimeZone`，
 * 不另写一份时区逻辑：新库种出来的值与老库修出来的值必须同口径。
 * 只补空值，已有值不动（配合插入语句的 ON CONFLICT DO NOTHING 保持幂等）。
 *
 * @param db 调用方已开启事务的连接（本函数不再自开事务）
 * @returns 无返回值；写入行数不统计（种子脚本按预订条数统计）
 */
function fillCheckedInDates(db: DatabaseSync): void {
  // 只查 checked_in_date 仍为空的在住/已退房预订，已有值不动以保证幂等
  const rows = db
    .prepare(
      // LEFT JOIN 门店取时区：门店缺失时仍要处理，避免这些预订永远缺日期
      `SELECT r.id, r.checked_in_at, h.time_zone AS hotel_time_zone
         FROM reservations r
         LEFT JOIN hotels h ON h.id = r.hotel_id
        WHERE r.checked_in_at IS NOT NULL
          AND r.checked_in_date IS NULL`,
    )
    // 按行结构断言，避免 any 向下扩散
    .all() as unknown as PendingCheckedInRow[]

  // 预编译更新语句，循环内复用
  const update = db.prepare('UPDATE reservations SET checked_in_date = ? WHERE id = ?')
  // 逐条按门店时区换算并写回
  for (const row of rows) {
    // 换算当地日历日；脏时区自动回退部署时区
    const localDate = localDateInTimeZone(
      // 入住时间戳
      row.checked_in_at,
      // 门店时区
      resolveHotelTimeZone(row.hotel_time_zone),
    )
    // 无法解析的时间戳：保持 NULL，不写坏数据
    if (localDate === null) {
      // 时间戳无法解析：跳过，保持 NULL，不写坏数据
      continue
    }
    // 写入按门店时区得到的当天日期
    update.run(localDate, row.id)
  }
}

/**
 * 种子结果：各类数据本次实际插入的条数。
 * 已存在的记录因 ON CONFLICT DO NOTHING 不计入，因此重复执行会得到 0，
 * 便于脚本输出「这次到底新增了什么」。
 */
export interface SeedResult {
  // 新增门店数
  hotels: number
  // 新增房型数
  roomTypes: number
  // 新增房间数
  rooms: number
  // 新增员工账号数
  staff: number
  // 新增预订数
  reservations: number
  // 新增汇率记录数
  exchangeRates: number
}

/**
 * 生产入口：在全局连接的一个写事务里种入演示数据。
 *
 * @returns 各类数据的插入条数
 * @throws 缺少 SEED_* 环境变量、或任一插入违反约束时抛错（整批回滚，不留半套演示数据）
 */
export function seedDemoData(): SeedResult {
  // 整批种子数据共用一个写事务：避免「有房型没房间」这类半成品状态
  return withTransaction(seedInto)
}

/**
 * 在指定连接上种入同一套演示数据（不自己开事务，交给调用方）。
 *
 * 抽出来的原因：`config` 在模块加载时固化库路径，测试无法在进程内换库，
 * 注入连接能让测试在隔离的临时库上跑**真实的**种子逻辑，不必开子进程。
 *
 * @param db 调用方注入的连接（通常已完成迁移并处于事务中）
 * @returns 各类数据的插入条数（已存在的记录不计入）
 * @throws 缺少种子环境变量、或 SQL 约束冲突时抛错
 */
export function seedInto(db: DatabaseSync): SeedResult {
  // 先一次性读齐员工种子：环境变量缺失要尽早失败，避免插了一半才报错
  const staffSeeds = readStaffSeeds()

  // 统一时间戳：同批数据用同一 created_at/updated_at，便于识别「同一次种子」
  const timestamp = nowIso()
  // 各表插入计数（初值 0，后续按 result.changes 累加）
  let insertedHotels = 0
  // 房型插入计数
  let insertedRoomTypes = 0
  // 房间插入计数
  let insertedRooms = 0
  // 员工插入计数
  let insertedStaff = 0
  // 预订插入计数
  let insertedReservations = 0
  // 汇率插入计数
  let insertedExchangeRates = 0

  // 门店插入：enabled 固定为 1（演示门店默认启用），created_at 参与「首家门店」排序
  const insertHotel = db.prepare(`
    INSERT INTO hotels (id, name, address, time_zone, currency, enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 1, ?, ?)
    ON CONFLICT (id) DO NOTHING
  `)
  // 逐店插入：已存在则跳过，不覆盖运营后来改过的名称/时区
  for (const hotel of hotelSeeds) {
    // 执行插入并拿到影响行数（0 表示已存在被跳过）
    const result = insertHotel.run(
      // 门店 id
      hotel.id,
      // 门店名称
      hotel.name,
      // 门店地址
      hotel.address,
      // 门店时区（决定该店「今天」的口径）
      hotel.timeZone,
      // 结算币种
      hotel.currency,
      // 创建时间
      timestamp,
      // 更新时间
      timestamp,
    )
    // Number() 转换驱动返回的 bigint 计数；新增成功计 1，跳过计 0
    insertedHotels += Number(result.changes)
  }

  // 房型插入：image_urls 默认空数组（门户无图时不渲染），币种固定 CNY 与门店一致
  const insertRoomType = db.prepare(`
    INSERT INTO room_types (
      id, hotel_id, name, description, bed_type, capacity, amenities, image_urls,
      nightly_rate_cents, currency, enabled, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, 'CNY', 1, ?, ?)
    ON CONFLICT (id) DO NOTHING
  `)
  // 逐房型插入：amenities 以 JSON 字符串存库，读取时再解析
  for (const roomType of roomTypes) {
    // 执行插入并取影响行数
    const result = insertRoomType.run(
      // 房型 id
      roomType.id,
      // 所属门店（多门店隔离的关键列）
      roomType.hotelId,
      // 房型名称
      roomType.name,
      // 房型描述
      roomType.description,
      // 床型
      roomType.bedType,
      // 最大可住人数
      roomType.capacity,
      // 设施标签序列化为 JSON 数组字符串
      JSON.stringify(roomType.amenities),
      // 每晚挂牌价（分）
      roomType.nightlyRateCents,
      // 创建时间
      timestamp,
      // 更新时间
      timestamp,
    )
    // 累计新增房型数
    insertedRoomTypes += Number(result.changes)
  }

  // 房间插入：默认启用、非维修、清洁状态为 clean（可直接售卖）
  const insertRoom = db.prepare(`
    INSERT INTO rooms (
      id, hotel_id, room_number, room_type_id, floor, enabled, maintenance,
      cleaning_status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 1, 0, 'clean', ?, ?)
    ON CONFLICT (hotel_id, room_number) DO NOTHING
  `)
  // 逐房间插入：冲突键是 (hotel_id, room_number)，同店房号唯一
  for (const room of roomSeeds) {
    // 执行插入并取影响行数
    const result = insertRoom.run(
      // 房间 id
      room.id,
      // 所属门店
      room.hotelId,
      // 房号（门店内唯一）
      room.roomNumber,
      // 所属房型
      room.roomTypeId,
      // 楼层
      room.floor,
      // 创建时间
      timestamp,
      // 更新时间
      timestamp,
    )
    // 累计新增房间数
    insertedRooms += Number(result.changes)
  }

  // 员工插入：enabled=1 表示账号可用；password_hash 存 scrypt 哈希而非明文
  const insertStaff = db.prepare(`
    INSERT INTO staff (
      id, hotel_id, username, display_name, role, password_hash, enabled, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
    ON CONFLICT (hotel_id, username) DO NOTHING
  `)
  // 逐账号插入：冲突键 (hotel_id, username)，同店用户名唯一、跨店可重复
  for (const staff of staffSeeds) {
    // 执行插入并取影响行数
    const result = insertStaff.run(
      // 员工 id
      staff.id,
      // 所属门店（登录时用于确定作用域）
      staff.hotelId,
      // 登录名
      staff.username,
      // 显示名
      staff.displayName,
      // 角色（决定权限码与可见菜单）
      staff.role,
      // 密码哈希：绝不存明文，且与登录校验同一算法
      hashPassword(staff.password),
      // 创建时间
      timestamp,
      // 更新时间
      timestamp,
    )
    // 累计新增员工数
    insertedStaff += Number(result.changes)
  }

  // 统计现有预订条数：仅在空库时种入演示预订，避免污染真实业务数据
  const reservationCount = db.prepare('SELECT COUNT(*) AS count FROM reservations').get() as {
    // COUNT(*) 结果
    count: number
  }
  // 门店时区下的「今天」：演示预订的日期都相对它推算，保证打开页面就有在住/待入住数据
  const today = todayInHotelTimeZone()
  // 仅当库里没有任何预订时才创建演示预订（有数据说明已被使用，不再插入）
  if (reservationCount.count === 0) {
    // 预订插入语句：一次性写入 16 列，包含经办人字段便于演示审计展示
    const insertReservation = db.prepare(`
      INSERT INTO reservations (
        id, hotel_id, room_type_id, room_id, checkin_date, checkout_date, guest_count,
        contact_name, contact_phone, status, checked_in_at, checked_in_by,
        checked_out_at, checked_out_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)

    // 四条演示预订：覆盖在住、待入住、已退房、已取消四种状态
    const demoReservations = [
      {
        // 在住预订：用于演示「退房」操作
        id: 'reservation-checked-in',
        // 归属主店
        hotelId: 'hotel-main',
        // 房型：高级大床房
        roomTypeId: 'deluxe-king',
        // 已分配房间 201（在住必须有具体房间）
        roomId: 'room-201',
        // 昨天入住
        checkinDate: addDays(today, -1),
        // 后天退房（跨 3 个房晚，占用 201 房）
        checkoutDate: addDays(today, 2),
        // 2 位客人，符合该房型 capacity=2
        guestCount: 2,
        // 联系人
        contactName: '陈晓',
        // 联系电话（演示号码，非真实用户）
        contactPhone: '13800000001',
        // 状态：已入住
        status: 'checked_in',
        // 实际入住时间戳（UTC）：当地 14:30 左右办入住，供 checked_in_date 换算
        checkedInAt: `${addDays(today, -1)}T06:30:00.000Z`,
        // 尚未退房
        checkedOutAt: null,
      },
      {
        // 待入住预订：用于演示「办理入住」需要分配房间
        id: 'reservation-arriving',
        // 归属主店
        hotelId: 'hotel-main',
        // 房型：豪华双床房
        roomTypeId: 'deluxe-twin',
        // 尚未分配房间（入住时才选房）
        roomId: null,
        // 今天到店
        checkinDate: today,
        // 明天离店（1 个房晚）
        checkoutDate: addDays(today, 1),
        // 2 位客人
        guestCount: 2,
        // 联系人
        contactName: '林静',
        // 联系电话
        contactPhone: '13800000002',
        // 状态：已预订未入住
        status: 'reserved',
        // 还没有实际入住时间
        checkedInAt: null,
        // 还没有退房时间
        checkedOutAt: null,
      },
      {
        // 已退房预订：其房间会被标记为 needs_cleaning，用于演示清洁流程
        id: 'reservation-checked-out',
        // 归属主店
        hotelId: 'hotel-main',
        // 房型：行政套房
        roomTypeId: 'executive-suite',
        // 房间 301
        roomId: 'room-301',
        // 3 天前入住
        checkinDate: addDays(today, -3),
        // 昨天退房
        checkoutDate: addDays(today, -1),
        // 2 位客人
        guestCount: 2,
        // 联系人
        contactName: '周航',
        // 联系电话
        contactPhone: '13800000003',
        // 状态：已退房（历史记录，计入历史对账）
        status: 'checked_out',
        // 历史入住时间戳
        checkedInAt: `${addDays(today, -3)}T08:00:00.000Z`,
        // 历史退房时间戳
        checkedOutAt: `${addDays(today, -1)}T04:00:00.000Z`,
      },
      {
        // 已取消预订：用于演示取消后库存被释放
        id: 'reservation-cancelled',
        // 归属主店
        hotelId: 'hotel-main',
        // 房型：家庭房（capacity=4）
        roomTypeId: 'family-room',
        // 未分配房间
        roomId: null,
        // 3 天后入住
        checkinDate: addDays(today, 3),
        // 5 天后离店（2 个房晚）
        checkoutDate: addDays(today, 5),
        // 4 位客人，正好等于 family-room 的上限
        guestCount: 4,
        // 联系人
        contactName: '赵敏',
        // 联系电话
        contactPhone: '13800000004',
        // 状态：已取消（不占用库存）
        status: 'cancelled',
        // 取消的预订没有实际入住
        checkedInAt: null,
        // 也没有退房
        checkedOutAt: null,
      },
      // as const：让各字段保持字面量类型，便于循环内直接传入绑定参数
    ] as const

    // 逐条插入演示预订
    for (const reservation of demoReservations) {
      // 绑定 16 个参数，顺序与 INSERT 的列一致
      insertReservation.run(
        // 预订 id
        reservation.id,
        // 所属门店
        reservation.hotelId,
        // 房型
        reservation.roomTypeId,
        // 房间（可为 null：未分配）
        reservation.roomId,
        // 入住日期（当地日历日）
        reservation.checkinDate,
        // 离店日期
        reservation.checkoutDate,
        // 入住人数
        reservation.guestCount,
        // 联系人
        reservation.contactName,
        // 联系电话
        reservation.contactPhone,
        // 状态
        reservation.status,
        // 实际入住时间（可为 null）
        reservation.checkedInAt,
        // 经办人：只有真正办理了入住才有值
        reservation.checkedInAt ? 'staff-frontdesk-demo' : null,
        // 实际退房时间（可为 null）
        reservation.checkedOutAt,
        // 退房经办人：只有退过房才有值，保证审计可追溯
        reservation.checkedOutAt ? 'staff-frontdesk-demo' : null,
        // 创建时间
        timestamp,
        // 更新时间
        timestamp,
      )
      // 计数 +1（此分支没有 ON CONFLICT，插入必定成功）
      insertedReservations += 1
    }

    // 演示数据里已办理入住的记录补上实际入住日期（与迁移 008 的回填口径一致）：
    // 按门店时区换算，不切 UTC 字符串；占用窗口的起点以 `checked_in_date` 为准，
    // 缺列值会让提前入住「跨午夜回退」的历史问题重现。
    fillCheckedInDates(db)

    // 已退房的房间需要清洁，便于演示「确认清洁」恢复可用
    db.prepare(
      // 301 房的客人刚退房：置为待清洁，前台无法直接再次售卖
      `UPDATE rooms SET cleaning_status = 'needs_cleaning', updated_at = ? WHERE id = 'room-301'`,
    ).run(timestamp)
  }

  // 河畔分店的一条待入住预订：用于验证跨店隔离与库存互不影响。
  const insertRiversideReservation = db.prepare(`
    INSERT INTO reservations (
      id, hotel_id, room_type_id, room_id, checkin_date, checkout_date, guest_count,
      contact_name, contact_phone, status, checked_in_at, checked_in_by,
      checked_out_at, checked_out_by, created_at, updated_at
    ) VALUES (?, 'hotel-riverside', 'riverside-queen', NULL, ?, ?, 2, '何雨', '13800000005',
              'reserved', NULL, NULL, NULL, NULL, ?, ?)
    ON CONFLICT (id) DO NOTHING
  `)
  // 执行插入并取影响行数（重复执行时为 0）
  const riversideReservation = insertRiversideReservation.run(
    // 预订 id（带门店前缀，避免与主店预订混淆）
    'reservation-riverside-reserved',
    // 明天入住
    addDays(today, 1),
    // 后天离店（1 个房晚）
    addDays(today, 2),
    // 创建时间
    timestamp,
    // 更新时间
    timestamp,
  )
  // 累计预订数（已存在则 changes=0）
  insertedReservations += Number(riversideReservation.changes)

  // 汇率插入：门户展示外币价格时使用，币种唯一
  const insertExchangeRate = db.prepare(`
    INSERT INTO exchange_rates (currency, rate_micro, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT (currency) DO NOTHING
  `)
  // 逐币种插入：已存在不覆盖，避免把运营更新过的汇率改回演示值
  for (const rate of exchangeRateSeeds) {
    // 执行插入并取影响行数
    const result = insertExchangeRate.run(rate.currency, rate.rateMicro, timestamp)
    // 累计新增汇率条数
    insertedExchangeRates += Number(result.changes)
  }

  // 返回各类新增条数，供命令行入口打印「本次新增了什么」
  return {
    // 新增门店数
    hotels: insertedHotels,
    // 新增房型数
    roomTypes: insertedRoomTypes,
    // 新增房间数
    rooms: insertedRooms,
    // 新增员工数
    staff: insertedStaff,
    // 新增预订数
    reservations: insertedReservations,
    // 新增汇率数
    exchangeRates: insertedExchangeRates,
  }
}


// 直接执行本文件时（`node src/db/seed.ts`）：先迁移再种数据，便于一条命令初始化环境
if (isMainModule(import.meta.url)) {
  // 确保表结构存在：种子脚本依赖最新结构（如 checked_in_date、exchange_rates）
  runMigrations()
  // 在写事务中种入演示数据
  const result = seedDemoData()
  // 打印各类新增条数，便于确认本次实际写入了什么
  console.log('演示数据已写入：', result)
  // 提示经理账号名（密码只在 .env 里，不在日志中输出）
  console.log(`经理账号：${process.env.SEED_MANAGER_USERNAME}（密码见 .env）`)
  // 提示前台账号名
  console.log(`前台账号：${process.env.SEED_FRONT_DESK_USERNAME}（密码见 .env）`)
  // 提示保洁账号名
  console.log(`保洁账号：${process.env.SEED_HOUSEKEEPING_USERNAME}（密码见 .env）`)
  // 提示客房服务员账号名
  console.log(`客房服务员账号：${process.env.SEED_ATTENDANT_USERNAME}（密码见 .env）`)
  // 提示运维管理员账号名
  console.log(`运维管理员账号：${process.env.SEED_OPS_USERNAME}（密码见 .env）`)
  // 安全提醒：演示密码只用于本地验证，上线前必须更换
  console.log('若为真实环境，请立即修改演示账号密码。')
}
