import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('门户配置', () => {
  it('api 模式缺少 VITE_HOTEL_ID 时给出配置错误', async () => {
    vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'api')
    vi.stubEnv('VITE_HOTEL_ID', '')
    vi.stubEnv('VITE_HOTEL_TIME_ZONE', 'Asia/Shanghai')
    vi.resetModules()

    const profile = await import('./hotel-profile')

    expect(profile.portalConfigError).toContain('VITE_HOTEL_ID')
    expect(profile.portalHotelId()).toBe('')
  })

  it('api 模式缺少时区时给出配置错误', async () => {
    vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'api')
    vi.stubEnv('VITE_HOTEL_ID', 'hotel-riverside')
    vi.stubEnv('VITE_HOTEL_TIME_ZONE', '')
    vi.resetModules()

    const profile = await import('./hotel-profile')

    expect(profile.portalConfigError).toContain('VITE_HOTEL_TIME_ZONE')
  })

  it('api 模式时区非法时给出配置错误', async () => {
    vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'api')
    vi.stubEnv('VITE_HOTEL_ID', 'hotel-riverside')
    vi.stubEnv('VITE_HOTEL_TIME_ZONE', 'Not/AZone')
    vi.resetModules()

    const profile = await import('./hotel-profile')

    expect(profile.portalConfigError).toContain('时区配置无效')
  })

  it('api 模式配置完整时绑定指定门店', async () => {
    vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'api')
    vi.stubEnv('VITE_HOTEL_ID', 'hotel-riverside')
    vi.stubEnv('VITE_HOTEL_TIME_ZONE', 'America/Los_Angeles')
    vi.resetModules()

    const profile = await import('./hotel-profile')

    expect(profile.portalConfigError).toBeNull()
    expect(profile.portalHotelId()).toBe('hotel-riverside')
    expect(profile.hotelProfile.id).toBe('hotel-riverside')
  })

  it('时区带首尾空格时规范化后通过校验', async () => {
    vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'api')
    vi.stubEnv('VITE_HOTEL_ID', 'hotel-riverside')
    vi.stubEnv('VITE_HOTEL_TIME_ZONE', ' America/Los_Angeles ')
    vi.resetModules()

    const profile = await import('./hotel-profile')

    expect(profile.portalConfigError).toBeNull()
  })

  it('mock 模式不要求门店与时区', async () => {
    vi.stubEnv('VITE_PORTAL_DATA_SOURCE', 'mock')
    vi.stubEnv('VITE_HOTEL_ID', '')
    vi.stubEnv('VITE_HOTEL_TIME_ZONE', '')
    vi.resetModules()

    const profile = await import('./hotel-profile')

    expect(profile.portalConfigError).toBeNull()
    expect(profile.hotelProfile.id).toBe('hotel-main')
  })
})
