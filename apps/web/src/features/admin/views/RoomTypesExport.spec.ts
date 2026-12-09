/**
 * 房型导出测试（走真实 `admin-api`，只 stub `fetch` 与浏览器下载 API）。
 * 断言：请求打到 `/admin/room-types/export?format=csv`、以 `Blob` 触发下载、文件名含当天日期。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'

import { hotelToday } from '@/shared/hotel-date'
import { resetSession } from '@/features/auth/session'
import RoomTypesView from './RoomTypesView.vue'

const global = { plugins: [ElementPlus] }

const EXPORT_CSV = 'id,name,bedType\n,高级大床房,1 张大床\n'

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'Content-Type': 'application/json' }),
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

function textResponse(body: string, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'Content-Type': 'text/csv; charset=utf-8' }),
    text: async () => body,
    json: async () => {
      throw new Error('not json')
    },
  } as unknown as Response
}

/** 按 URL 分派的 fetch stub：列表返回空分页，导出返回 CSV 文本 */
function stubFetch(exportResponse: () => Response): ReturnType<typeof vi.fn> {
  const mock = vi.fn(async (input: unknown) => {
    const url = String(input)
    if (url.includes('/admin/room-types/export')) {
      return exportResponse()
    }
    return jsonResponse({ items: [], total: 0, page: 1, pageSize: 20 })
  })
  vi.stubGlobal('fetch', mock)
  return mock
}

interface UrlWithObjectUrl {
  createObjectURL?: (blob: Blob) => string
  revokeObjectURL?: (url: string) => void
}

const urlApi = URL as unknown as UrlWithObjectUrl
const createObjectURL = vi.fn<(blob: Blob) => string>(() => 'blob:hotel-csv')
const revokeObjectURL = vi.fn()

let anchor: HTMLAnchorElement | null = null

beforeEach(() => {
  resetSession()
  anchor = null
  createObjectURL.mockClear()
  revokeObjectURL.mockClear()
  urlApi.createObjectURL = createObjectURL
  urlApi.revokeObjectURL = revokeObjectURL

  const realCreateElement = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation(((
    tagName: string,
    options?: ElementCreationOptions,
  ) => {
    const element = realCreateElement(tagName, options)
    if (tagName === 'a') {
      anchor = element as HTMLAnchorElement
      // jsdom 不实现真实下载，点掉即可
      ;(element as HTMLAnchorElement).click = vi.fn()
    }
    return element
  }) as typeof document.createElement)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  delete urlApi.createObjectURL
  delete urlApi.revokeObjectURL
  resetSession()
})

describe('RoomTypesView 导出 CSV', () => {
  it('请求导出接口并以「房型-日期.csv」触发 Blob 下载', async () => {
    const fetchMock = stubFetch(() => textResponse(EXPORT_CSV))

    const wrapper = mount(RoomTypesView, { global })
    await flushPromises()

    const button = wrapper.findAll('button').find((item) => item.text().includes('导出 CSV'))
    expect(button).toBeDefined()
    await button!.trigger('click')
    await flushPromises()

    const exportCall = fetchMock.mock.calls.find((call) =>
      String(call[0]).includes('/admin/room-types/export'),
    )
    expect(exportCall).toBeDefined()
    expect(String(exportCall?.[0])).toContain('format=csv')

    expect(createObjectURL).toHaveBeenCalledTimes(1)
    const blob = createObjectURL.mock.calls[0]?.[0] as unknown as Blob
    expect(blob.type).toBe('text/csv;charset=utf-8')

    expect(anchor).not.toBeNull()
    expect(anchor?.download).toBe(`房型-${hotelToday()}.csv`)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:hotel-csv')
  })

  it('导出失败时不触发下载', async () => {
    stubFetch(() => jsonResponse({ code: 'INTERNAL_ERROR', message: '导出服务不可用' }, 500))

    const wrapper = mount(RoomTypesView, { global })
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((item) => item.text().includes('导出 CSV'))!
      .trigger('click')
    await flushPromises()

    expect(createObjectURL).not.toHaveBeenCalled()
    expect(anchor).toBeNull()
  })
})
