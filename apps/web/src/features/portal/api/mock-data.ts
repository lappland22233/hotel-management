import roomFamilyUrl from '@/assets/room-family.svg'
import roomKingUrl from '@/assets/room-king.svg'
import roomSuiteUrl from '@/assets/room-suite.svg'
import roomTwinUrl from '@/assets/room-twin.svg'

import type { HotelProfile, RoomTypeDetail, RoomTypePrice } from './types'

/**
 * 门户模拟数据，字段与 `/api/v1/public` 契约一致。
 * 接口未就绪时使用，联调时通过 VITE_PORTAL_DATA_SOURCE=api 切换为真实 API。
 * 只包含公开房型、价格和可售结果，不含房号、住客资料或员工数据。
 */

const PRICE_VALID_FROM = '2026-01-01'
const PRICE_VALID_TO = '2026-12-31'

function price(amountCents: number): RoomTypePrice {
  return {
    amountCents,
    currency: 'CNY',
    unit: 'night',
    validFrom: PRICE_VALID_FROM,
    validTo: PRICE_VALID_TO,
  }
}

export const mockHotelProfile: HotelProfile = {
  name: '云栖酒店',
  tagline: '城市中心 · 步行可达地铁与商业区',
  introduction:
    '云栖酒店位于城市中心商务区，步行 5 分钟可达地铁站与主要商业街区。酒店提供多种房型，从舒适大床房到行政套房，满足商务出行与家庭度假需求。所有客房配备独立卫浴、免费无线网络与24 小时前台服务。',
  contact: {
    phone: '400-800-1234',
    email: 'reservation@yunqi-hotel.example',
    address: '云栖市中心商务区云栖路 88 号',
    serviceHours: '前台 24 小时服务，预订咨询 08:00–22:00',
  },
}

export const mockRoomTypes: RoomTypeDetail[] = [
  {
    id: 'deluxe-king',
    name: '高级大床房',
    summary: '28 平方米 · 一张大床 · 适合单人及双人出行',
    description:
      '高级大床房面积为 28 平方米，配备一张 1.8 米大床，可容纳 2 位成人入住。房间位于 3 至 8 层，视野开阔，配备独立卫浴、免费无线网络、空调与迷你吧。',
    bedType: '1 张 1.8 米大床',
    maxGuests: 2,
    areaSqm: 28,
    amenities: ['免费无线网络', '独立卫浴', '空调', '迷你吧', '电热水壶', '吹风机'],
    coverImage: { url: roomKingUrl, alt: '高级大床房室内示意' },
    images: [
      { url: roomKingUrl, alt: '高级大床房室内示意' },
      { url: roomSuiteUrl, alt: '高级大床房卫浴示意' },
    ],
    price: price(68000),
    availability: 'available',
    availableCount: 6,
  },
  {
    id: 'deluxe-twin',
    name: '豪华双床房',
    summary: '32 平方米 · 两张单人床 · 适合同行或家庭',
    description:
      '豪华双床房面积为 32 平方米，配备两张 1.2 米单人床，可容纳 2 位成人入住。房间布局宽敞，适合同行出差或朋友结伴出行。',
    bedType: '2 张 1.2 米单人床',
    maxGuests: 2,
    areaSqm: 32,
    amenities: ['免费无线网络', '独立卫浴', '空调', '迷你吧', '电热水壶', '吹风机', '书桌'],
    coverImage: { url: roomTwinUrl, alt: '豪华双床房室内示意' },
    images: [
      { url: roomTwinUrl, alt: '豪华双床房室内示意' },
      { url: roomKingUrl, alt: '豪华双床房卫浴示意' },
    ],
    price: price(78000),
    availability: 'available',
    availableCount: 4,
  },
  {
    id: 'executive-suite',
    name: '行政套房',
    summary: '56 平方米 · 一张大床加客厅 · 适合商务与长住',
    description:
      '行政套房面积为 56 平方米，由卧室与独立客厅组成，配备一张 2.0 米大床，可容纳 2 位成人入住。住客可使用行政酒廊，提供免费早餐与下午茶。',
    bedType: '1 张 2.0 米大床',
    maxGuests: 2,
    areaSqm: 56,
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
    coverImage: { url: roomSuiteUrl, alt: '行政套房室内示意' },
    images: [
      { url: roomSuiteUrl, alt: '行政套房客厅示意' },
      { url: roomKingUrl, alt: '行政套房卧室示意' },
    ],
    price: price(138000),
    availability: 'available',
    availableCount: 2,
  },
  {
    id: 'family-room',
    name: '家庭房',
    summary: '45 平方米 · 一张大床加两张单人床 · 适合家庭',
    description:
      '家庭房面积为 45 平方米，配备一张 1.8 米大床与两张 1.2 米单人床，可容纳 4 位成人入住。房间提供儿童洗漱用品与加床服务，适合家庭度假。',
    bedType: '1 张 1.8 米大床 + 2 张 1.2 米单人床',
    maxGuests: 4,
    areaSqm: 45,
    amenities: ['免费无线网络', '独立卫浴', '空调', '迷你吧', '儿童洗漱用品', '电热水壶', '吹风机'],
    coverImage: { url: roomFamilyUrl, alt: '家庭房室内示意' },
    images: [
      { url: roomFamilyUrl, alt: '家庭房室内示意' },
      { url: roomTwinUrl, alt: '家庭房床位示意' },
    ],
    price: price(98000),
    availability: 'available',
    availableCount: 3,
  },
]
