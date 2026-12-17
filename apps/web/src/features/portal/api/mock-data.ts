/*
 * portal/api/mock-data.ts —— 门户模拟数据
 *
 * 模块职责：
 * 1. 在公开接口未就绪时，为门户（首页、房型列表、房型详情）提供符合契约的假数据；
 * 2. 数据结构与 `/api/v1/public/room-types` 契约保持一致，切换真实 API 时页面代码无需改动；
 * 3. 只包含公开信息：房型、价格、可售结果；不含房号、住客资料或员工数据。
 *
 * 使用方式：通过 VITE_PORTAL_DATA_SOURCE=mock 启用（默认），改为 api 即走真实后端。
 */
// 引入本地房型配图（构建时由 Vite 处理为可用 URL），避免依赖外部图床
import roomFamilyUrl from '@/assets/room-family.svg'
// 大床房配图
import roomKingUrl from '@/assets/room-king.svg'
// 套房配图
import roomSuiteUrl from '@/assets/room-suite.svg'
// 双床房配图
import roomTwinUrl from '@/assets/room-twin.svg'

// 引入房型类型，保证模拟数据字段与真实契约完全一致（缺字段会编译报错）
import type { RoomType } from './types'

/**
 * 门户模拟数据，字段与 `/api/v1/public` 契约一致。
 * 接口未就绪时使用，联调时通过 VITE_PORTAL_DATA_SOURCE=api 切换为真实 API。
 * 只包含公开房型、价格和可售结果，不含房号、住客资料或员工数据。
 */

// 四个房型的模拟列表：覆盖大床/双床/套房/家庭房，便于验证列表、筛选与详情页
export const mockRoomTypes: RoomType[] = [
  // 房型一：高级大床房（最低价位，适合单人或情侣）
  {
    // 稳定 ID：切换真实 API 时也能与后端的房型标识对照
    id: 'deluxe-king',
    // 房型名称
    name: '高级大床房',
    // 房型描述：面积、床型、楼层与设施概述，详情页正文展示
    description:
      '高级大床房面积为 28 平方米，配备一张 1.8 米大床，可容纳 2 位成人入住。房间位于 3 至 8 层，视野开阔，配备独立卫浴、免费无线网络、空调与迷你吧。',
    // 床型文案
    bedType: '1 张 1.8 米大床',
    // 可住人数上限
    capacity: 2,
    // 设施清单
    amenities: ['免费无线网络', '独立卫浴', '空调', '迷你吧', '电热水壶', '吹风机'],
    // 图片列表：多图用于门户轮播
    imageUrls: [roomKingUrl, roomSuiteUrl],
    // 每晚价格，整数分（650 元）
    nightlyRateCents: 68000,
    // 价格币种
    currency: 'CNY',
  },
  // 房型二：豪华双床房（适合同行出差或朋友结伴）
  {
    // 稳定 ID
    id: 'deluxe-twin',
    // 房型名称
    name: '豪华双床房',
    // 房型描述
    description:
      '豪华双床房面积为 32 平方米，配备两张 1.2 米单人床，可容纳 2 位成人入住。房间布局宽敞，适合同行出差或朋友结伴出行。',
    // 床型文案
    bedType: '2 张 1.2 米单人床',
    // 可住人数上限
    capacity: 2,
    // 设施清单：比大床房多一张书桌
    amenities: ['免费无线网络', '独立卫浴', '空调', '迷你吧', '电热水壶', '吹风机', '书桌'],
    // 图片列表
    imageUrls: [roomTwinUrl, roomKingUrl],
    // 每晚价格，整数分（780 元）
    nightlyRateCents: 78000,
    // 价格币种
    currency: 'CNY',
  },
  // 房型三：行政套房（高价房型，含行政酒廊权益）
  {
    // 稳定 ID
    id: 'executive-suite',
    // 房型名称
    name: '行政套房',
    // 房型描述
    description:
      '行政套房面积为 56 平方米，由卧室与独立客厅组成，配备一张 2.0 米大床，可容纳 2 位成人入住。住客可使用行政酒廊，提供免费早餐与下午茶。',
    // 床型文案
    bedType: '1 张 2.0 米大床',
    // 可住人数上限
    capacity: 2,
    // 设施清单：包含行政酒廊、早餐、浴缸等增值权益
    amenities: [
      // 基础设施
      '免费无线网络',
      // 独立卫浴
      '独立卫浴',
      // 空调
      '空调',
      // 迷你吧
      '迷你吧',
      // 行政酒廊权益
      '行政酒廊',
      // 含早餐
      '免费早餐',
      // 浴缸
      '浴缸',
      // 书桌
      '书桌',
    ],
    // 图片列表：套房图在前，突出房型特点
    imageUrls: [roomSuiteUrl, roomKingUrl],
    // 每晚价格，整数分（1380 元）
    nightlyRateCents: 138000,
    // 价格币种
    currency: 'CNY',
  },
  // 房型四：家庭房（唯一可住 4 人的房型，用于验证人数筛选）
  {
    // 稳定 ID
    id: 'family-room',
    // 房型名称
    name: '家庭房',
    // 房型描述
    description:
      '家庭房面积为 45 平方米，配备一张 1.8 米大床与两张 1.2 米单人床，可容纳 4 位成人入住。房间提供儿童洗漱用品与加床服务，适合家庭度假。',
    // 床型文案
    bedType: '1 张 1.8 米大床 + 2 张 1.2 米单人床',
    // 可住人数上限：4 人
    capacity: 4,
    // 设施清单：含儿童洗漱用品
    amenities: ['免费无线网络', '独立卫浴', '空调', '迷你吧', '儿童洗漱用品', '电热水壶', '吹风机'],
    // 图片列表
    imageUrls: [roomFamilyUrl, roomTwinUrl],
    // 每晚价格，整数分（980 元）
    nightlyRateCents: 98000,
    // 价格币种
    currency: 'CNY',
  },
]
