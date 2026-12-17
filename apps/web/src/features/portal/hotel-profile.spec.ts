/*
 * 【测试目标详述】门户门店配置（portal/hotel-profile.ts）的校验与环境驱动行为：
 * 在 api 模式下 VITE_HOTEL_ID 与合法的 VITE_HOTEL_TIME_ZONE 都是必填，
 * 缺失或时区非法都要给出可读的配置错误（文案里带上变量名，方便运维自查）；
 * 配置完整时绑定到指定门店；时区带首尾空格经规范化后应通过校验；
 * mock 模式（本地演示）不要求门店与时区，直接绑定内置门店 hotel-main。
 * 由于配置在模块加载期求值，每个用例都先改环境变量再 vi.resetModules() 并动态 import。
 */
// 引入 vitest 原语与 vi（stubEnv / resetModules）
import { afterEach, describe, expect, it, vi } from 'vitest'

// 每个用例后还原环境变量并清空模块缓存，保证下个用例重新按新配置求值
afterEach(() => {
  // 还原所有 vi.stubEnv
  vi.unstubAllEnvs()
  // 清空 require 缓存，使下一次 import 重新执行模块顶层逻辑
  vi.resetModules()
})

// 分组：门户配置校验
describe('门户配置', () => {
  // 用例：api 模式缺少 VITE_HOTEL_ID 时给出配置错误
  it('api 模式缺少 VITE_HOTEL_ID 时给出配置错误', async () => {
    // 数据源切到 api
    vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'api')
    // 门店 ID 置空
    vi.stubEnv('VITE_HOTEL_ID', '')
    // 时区合法，确保错误只源于门店 ID
    vi.stubEnv('VITE_HOTEL_TIME_ZONE', 'Asia/Shanghai')
    // 清空模块缓存，强制重新求值配置
    vi.resetModules()

    // 动态导入被测模块（此时才执行配置校验）
    const profile = await import('./hotel-profile')

    // 断言：错误文案包含变量名 VITE_HOTEL_ID，运维可直接定位
    expect(profile.portalConfigError).toContain('VITE_HOTEL_ID')
    // 断言：门店 ID 为空字符串，说明没有伪造默认值
    expect(profile.portalHotelId()).toBe('')
  })

  // 用例：api 模式缺少时区时给出配置错误
  it('api 模式缺少时区时给出配置错误', async () => {
    // 数据源切到 api
    vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'api')
    // 门店 ID 合法
    vi.stubEnv('VITE_HOTEL_ID', 'hotel-riverside')
    // 时区置空
    vi.stubEnv('VITE_HOTEL_TIME_ZONE', '')
    // 清空模块缓存
    vi.resetModules()

    // 重新导入模块
    const profile = await import('./hotel-profile')

    // 断言：错误文案包含 VITE_HOTEL_TIME_ZONE
    expect(profile.portalConfigError).toContain('VITE_HOTEL_TIME_ZONE')
  })

  // 用例：api 模式时区非法时给出配置错误（避免 Intl 运行时抛错）
  it('api 模式时区非法时给出配置错误', async () => {
    // 数据源切到 api
    vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'api')
    // 门店 ID 合法
    vi.stubEnv('VITE_HOTEL_ID', 'hotel-riverside')
    // 时区填一个不存在的时区名
    vi.stubEnv('VITE_HOTEL_TIME_ZONE', 'Not/AZone')
    // 清空模块缓存
    vi.resetModules()

    // 重新导入模块
    const profile = await import('./hotel-profile')

    // 断言：错误文案为「时区配置无效」，与「未配置」区分
    expect(profile.portalConfigError).toContain('时区配置无效')
  })

  // 用例：api 模式配置完整时绑定指定门店
  it('api 模式配置完整时绑定指定门店', async () => {
    // 数据源切到 api
    vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'api')
    // 门店 ID 合法
    vi.stubEnv('VITE_HOTEL_ID', 'hotel-riverside')
    // 时区合法（美国西岸）
    vi.stubEnv('VITE_HOTEL_TIME_ZONE', 'America/Los_Angeles')
    // 清空模块缓存
    vi.resetModules()

    // 重新导入模块
    const profile = await import('./hotel-profile')

    // 断言：没有配置错误
    expect(profile.portalConfigError).toBeNull()
    // 断言：门店 ID 取自环境变量
    expect(profile.portalHotelId()).toBe('hotel-riverside')
    // 断言：门店档案对象的 id 与配置一致，说明 profile 按配置构建
    expect(profile.hotelProfile.id).toBe('hotel-riverside')
  })

  // 用例：时区带首尾空格时规范化后通过校验
  it('时区带首尾空格时规范化后通过校验', async () => {
    // 数据源切到 api
    vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'api')
    // 门店 ID 合法
    vi.stubEnv('VITE_HOTEL_ID', 'hotel-riverside')
    // 时区两侧带空格，模拟 .env 书写不规范
    vi.stubEnv('VITE_HOTEL_TIME_ZONE', ' America/Los_Angeles ')
    // 清空模块缓存
    vi.resetModules()

    // 重新导入模块
    const profile = await import('./hotel-profile')

    // 断言：没有配置错误，说明读取时做了 trim
    expect(profile.portalConfigError).toBeNull()
  })

  // 用例：mock 模式不要求门店与时区（本地演示零配置可用）
  it('mock 模式不要求门店与时区', async () => {
    // 数据源切到 mock
    vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'mock')
    // 门店 ID 留空
    vi.stubEnv('VITE_HOTEL_ID', '')
    // 时区留空
    vi.stubEnv('VITE_HOTEL_TIME_ZONE', '')
    // 清空模块缓存
    vi.resetModules()

    // 重新导入模块
    const profile = await import('./hotel-profile')

    // 断言：没有配置错误，mock 模式不强制环境变量
    expect(profile.portalConfigError).toBeNull()
    // 断言：绑定内置演示门店 hotel-main
    expect(profile.hotelProfile.id).toBe('hotel-main')
  })
})
