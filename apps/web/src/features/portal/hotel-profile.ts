import { configuredHotelTimeZone } from '@/shared/hotel-date'

import type { HotelProfile } from './api/types'

const DEMO_HOTEL_ID = 'hotel-main'
const USE_API = import.meta.env.VITE_PORTAL_DATA_SOURCE === 'api'
const configuredHotelId = import.meta.env.VITE_HOTEL_ID?.trim() || ''
const configuredTimeZone = configuredHotelTimeZone() ?? ''

function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: value }).format(new Date())
    return true
  } catch {
    return false
  }
}

/**
 * API 模式下的门户配置错误。
 * 门店决定查询哪家店的库存，时区决定默认入住日；缺一项都会造成跨店或错日，
 * 因此不再回退到 hotel-main / Asia/Shanghai，而是阻止查询并显示明确错误。
 */
export const portalConfigError: string | null = (() => {
  if (!USE_API) {
    return null
  }
  if (!configuredHotelId) {
    return '门户未配置门店 ID（VITE_HOTEL_ID），请联系管理员'
  }
  if (!configuredTimeZone) {
    return '门户未配置门店时区（VITE_HOTEL_TIME_ZONE），请联系管理员'
  }
  if (!isValidTimeZone(configuredTimeZone)) {
    return '门户时区配置无效（VITE_HOTEL_TIME_ZONE），请使用 IANA 时区名称'
  }
  return null
})()

/** 门户绑定的门店 ID；API 模式缺失时由 portalConfigError 拦截 */
export function portalHotelId(): string {
  return configuredHotelId
}

const demoProfile: HotelProfile = {
  id: DEMO_HOTEL_ID,
  name: '伊德菲尔特酒店',
  tagline: '城市中心 · 步行可达地铁与商业区',
  introduction:
    '伊德菲尔特酒店位于城市中心商务区，步行 5 分钟可达地铁站与主要商业街区。酒店提供多种房型，从舒适大床房到行政套房，满足商务出行与家庭度假需求。所有客房配备独立卫浴、免费无线网络与24 小时前台服务。',
  contact: {
    phone: '400-800-1234',
    email: 'reservation@yunqi-hotel.example',
    address: '云栖市中心商务区云栖路 88 号',
    serviceHours: '前台 24 小时服务，预订咨询 08:00–22:00',
  },
}

export const hotelProfile: HotelProfile = USE_API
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
