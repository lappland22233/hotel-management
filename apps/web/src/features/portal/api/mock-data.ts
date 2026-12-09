import roomFamilyUrl from '@/assets/room-family.svg'
import roomKingUrl from '@/assets/room-king.svg'
import roomSuiteUrl from '@/assets/room-suite.svg'
import roomTwinUrl from '@/assets/room-twin.svg'

import type { RoomType } from './types'

/**
 * 门户模拟数据，字段与 `/api/v1/public` 契约一致。
 * 接口未就绪时使用，联调时通过 VITE_PORTAL_DATA_SOURCE=api 切换为真实 API。
 * 只包含公开房型、价格和可售结果，不含房号、住客资料或员工数据。
 */

export const mockRoomTypes: RoomType[] = [
  {
    id: 'deluxe-king',
    name: '高级大床房',
    description:
      '高级大床房面积为 28 平方米，配备一张 1.8 米大床，可容纳 2 位成人入住。房间位于 3 至 8 层，视野开阔，配备独立卫浴、免费无线网络、空调与迷你吧。',
    bedType: '1 张 1.8 米大床',
    capacity: 2,
    amenities: ['免费无线网络', '独立卫浴', '空调', '迷你吧', '电热水壶', '吹风机'],
    imageUrls: [roomKingUrl, roomSuiteUrl],
    nightlyRateCents: 68000,
    currency: 'CNY',
  },
  {
    id: 'deluxe-twin',
    name: '豪华双床房',
    description:
      '豪华双床房面积为 32 平方米，配备两张 1.2 米单人床，可容纳 2 位成人入住。房间布局宽敞，适合同行出差或朋友结伴出行。',
    bedType: '2 张 1.2 米单人床',
    capacity: 2,
    amenities: ['免费无线网络', '独立卫浴', '空调', '迷你吧', '电热水壶', '吹风机', '书桌'],
    imageUrls: [roomTwinUrl, roomKingUrl],
    nightlyRateCents: 78000,
    currency: 'CNY',
  },
  {
    id: 'executive-suite',
    name: '行政套房',
    description:
      '行政套房面积为 56 平方米，由卧室与独立客厅组成，配备一张 2.0 米大床，可容纳 2 位成人入住。住客可使用行政酒廊，提供免费早餐与下午茶。',
    bedType: '1 张 2.0 米大床',
    capacity: 2,
    amenities: [
      '免费无线网络',
      '独立卫浴',
      '空调',
      '迷你吧',
      '行政酒廊',
      '免费早餐',
      '浴缸',
      '书桌',
    ],
    imageUrls: [roomSuiteUrl, roomKingUrl],
    nightlyRateCents: 138000,
    currency: 'CNY',
  },
  {
    id: 'family-room',
    name: '家庭房',
    description:
      '家庭房面积为 45 平方米，配备一张 1.8 米大床与两张 1.2 米单人床，可容纳 4 位成人入住。房间提供儿童洗漱用品与加床服务，适合家庭度假。',
    bedType: '1 张 1.8 米大床 + 2 张 1.2 米单人床',
    capacity: 4,
    amenities: ['免费无线网络', '独立卫浴', '空调', '迷你吧', '儿童洗漱用品', '电热水壶', '吹风机'],
    imageUrls: [roomFamilyUrl, roomTwinUrl],
    nightlyRateCents: 98000,
    currency: 'CNY',
  },
]
