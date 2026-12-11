import type { HotelProfile } from './api/types'

/** 门户未配置 VITE_HOTEL_ID 时使用的门店，避免回退到“首家启用门店” */
const DEFAULT_PORTAL_HOTEL_ID = 'hotel-main'

/** 门户绑定的门店 ID：静态资料与公开查询必须指向同一门店 */
export function portalHotelId(): string {
  return import.meta.env.VITE_HOTEL_ID?.trim() || DEFAULT_PORTAL_HOTEL_ID
}

const demoProfile: HotelProfile = {
  id: DEFAULT_PORTAL_HOTEL_ID,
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

export const hotelProfile: HotelProfile =
  import.meta.env.VITE_PORTAL_DATA_SOURCE === 'api'
    ? {
        id: portalHotelId(),
        name: import.meta.env.VITE_HOTEL_NAME || '酒店',
        tagline: import.meta.env.VITE_HOTEL_TAGLINE ?? '',
        introduction: import.meta.env.VITE_HOTEL_INTRODUCTION ?? '',
        contact: {
          phone: import.meta.env.VITE_HOTEL_PHONE ?? '',
          email: import.meta.env.VITE_HOTEL_EMAIL ?? '',
          address: import.meta.env.VITE_HOTEL_ADDRESS ?? '',
          serviceHours: import.meta.env.VITE_HOTEL_SERVICE_HOURS ?? '',
        },
      }
    : demoProfile

export const canContactHotel = Boolean(
  hotelProfile.contact.phone || hotelProfile.contact.email || hotelProfile.contact.address,
)
