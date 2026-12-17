/*
 * portal/hotel-profile.ts —— 门户酒店画像与配置校验
 *
 * 模块职责：
 * 1. 根据数据源模式（mock / api）构造门户展示所需的酒店画像（名称、宣传语、简介、联系方式）；
 * 2. api 模式下强校验门店 ID 与时区：缺失或非法时给出明确错误，阻止用「错误门店/错误时区」发起查询；
 * 3. mock 模式提供一套演示用画像，保证接口未就绪时门户仍可完整演示；
 * 4. 导出 canContactHotel，供门户决定是否渲染「联系我们」区块。
 */
// 引入时区读取工具：优先使用 VITE_HOTEL_TIME_ZONE，未配置返回 undefined
import { configuredHotelTimeZone } from '@/shared/hotel-date'

// 引入酒店画像类型，保证构造出的对象字段与门户展示所需一致
import type { HotelProfile } from './api/types'

// 演示用门店 ID：mock 模式下与本地模拟数据配套，不代表真实门店
const DEMO_HOTEL_ID = 'hotel-main'
// 数据源开关：只有显式配置 'api' 才走真实后端（与 portal-api 中的判断保持一致）
const USE_API = import.meta.env.VITE_PORTAL_DATA_SOURCE === 'api'
// 门户绑定的门店 ID：去空白后使用，未配置时为空串（由 portalConfigError 拦截）
const configuredHotelId = import.meta.env.VITE_HOTEL_ID?.trim() || ''
// 门店时区：来自共享时区工具，未配置时为空串，便于统一判空
const configuredTimeZone = configuredHotelTimeZone() ?? ''

// 校验 IANA 时区是否被运行环境识别：非法名称会让 Intl 抛 RangeError
function isValidTimeZone(value: string): boolean {
  // 用一次格式化尝试触发校验（en-CA 只影响输出格式，不影响合法性判断）
  try {
    // 若能成功格式化，说明该时区被当前环境支持
    new Intl.DateTimeFormat('en-CA', { timeZone: value }).format(new Date())
    // 时区有效
    return true
  } catch {
    // 抛异常说明时区名非法或不被支持
    return false
  }
}

/**
 * API 模式下的门户配置错误。
 * 门店决定查询哪家店的库存，时区决定默认入住日；缺一项都会造成跨店或错日，
 * 因此不再回退到 hotel-main / Asia/Shanghai，而是阻止查询并显示明确错误。
 */
// 立即执行的函数：启动时一次性算出配置错误，页面只需判空即可决定是否渲染错误页
export const portalConfigError: string | null = (() => {
  // mock 模式不依赖真实配置，直接视为无错误
  if (!USE_API) {
    // 无配置错误
    return null
  }
  // api 模式缺少门店 ID：无法确定查询哪家门店，必须报错
  if (!configuredHotelId) {
    // 提示具体的环境变量名，便于运维定位
    return '门户未配置门店 ID（VITE_HOTEL_ID），请联系管理员'
  }
  // api 模式缺少时区：默认入住日会按错误时区计算，必须报错
  if (!configuredTimeZone) {
    // 提示缺失的变量名
    return '门户未配置门店时区（VITE_HOTEL_TIME_ZONE），请联系管理员'
  }
  // 时区格式/取值非法：同样会导致日期口径错误
  if (!isValidTimeZone(configuredTimeZone)) {
    // 提示使用 IANA 名称（如 Asia/Shanghai）
    return '门户时区配置无效（VITE_HOTEL_TIME_ZONE），请使用 IANA 时区名称'
  }
  // 三项配置齐备且合法
  return null
})()

/** 门户绑定的门店 ID；API 模式缺失时由 portalConfigError 拦截 */
// 返回门店 ID（可能为空串，仅 mock 模式或已通过校验时使用）
export function portalHotelId(): string {
  // 直接返回已去空白的配置值
  return configuredHotelId
}

// 演示用酒店画像：mock 模式下门户展示的完整信息，与实际业务无关
const demoProfile: HotelProfile = {
  // 演示门店 ID，与 mock 数据配套
  id: DEMO_HOTEL_ID,
  // 酒店名称（演示品牌）
  name: '伊德菲尔特酒店',
  // 宣传语：突出地理位置优势
  tagline: '城市中心 · 步行可达地铁与商业区',
  // 酒店简介：说明区位、房型与配套服务
  introduction:
    '伊德菲尔特酒店位于城市中心商务区，步行 5 分钟可达地铁站与主要商业街区。酒店提供多种房型，从舒适大床房到行政套房，满足商务出行与家庭度假需求。所有客房配备独立卫浴、免费无线网络与24 小时前台服务。',
  // 联系方式：演示用的占位信息
  contact: {
    // 预订电话
    phone: '400-800-1234',
    // 预订邮箱（使用 example 域名，避免误发真实邮件）
    email: 'reservation@yunqi-hotel.example',
    // 门店地址
    address: '云栖市中心商务区云栖路 88 号',
    // 服务时段说明
    serviceHours: '前台 24 小时服务，预订咨询 08:00–22:00',
  },
}

// 门户最终使用的酒店画像：api 模式取环境变量配置，mock 模式用演示画像
export const hotelProfile: HotelProfile = USE_API
  ? {
      // 门店 ID：必须是配置的门店，否则会查到别家库存
      id: portalHotelId(),
      // 酒店名称：未配置时用「酒店」兜底，保证页头不出现空白
      name: import.meta.env.VITE_HOTEL_NAME || '酒店',
      // 宣传语：未配置时为空串（页面可自行决定是否渲染）
      tagline: import.meta.env.VITE_HOTEL_TAGLINE ?? '',
      // 简介：未配置时为空串
      introduction: import.meta.env.VITE_HOTEL_INTRODUCTION ?? '',
      // 联系方式：逐项从环境变量读取，缺失项为空串
      contact: {
        // 联系电话
        phone: import.meta.env.VITE_HOTEL_PHONE ?? '',
        // 联系邮箱
        email: import.meta.env.VITE_HOTEL_EMAIL ?? '',
        // 门店地址
        address: import.meta.env.VITE_HOTEL_ADDRESS ?? '',
        // 服务时段
        serviceHours: import.meta.env.VITE_HOTEL_SERVICE_HOURS ?? '',
      },
    }
  : demoProfile

// 是否存在任一可展示的联系方式：为 false 时门户应隐藏「联系我们」区块，避免展示空信息
export const canContactHotel = Boolean(
  // 电话、邮箱、地址任一有值即认为可联系
  hotelProfile.contact.phone || hotelProfile.contact.email || hotelProfile.contact.address,
)
