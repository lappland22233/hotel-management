/*
 * 【测试目标详述】房型导出 CSV 的真实链路（走真实 admin-api，只 stub fetch 与浏览器下载 API）：
 * 1) 点击「导出 CSV」应请求 `/admin/room-types/export?format=csv`；
 * 2) 响应文本被包成 Blob（type 为 text/csv;charset=utf-8，保证 Excel 打开中文不乱码）；
 * 3) 通过临时 a 元素的 download 属性触发下载，文件名含酒店时区的「当天日期」（房型-YYYY-MM-DD.csv）；
 * 4) 下载后必须 revokeObjectURL 释放内存，避免长会话下内存泄漏；
 * 5) 导出失败（500）时不得触发任何下载。
 */
/**
 * 房型导出测试（走真实 `admin-api`，只 stub `fetch` 与浏览器下载 API）。
 * 断言：请求打到 `/admin/room-types/export?format=csv`、以 `Blob` 触发下载、文件名含当天日期。
 */
// 引入 vitest 原语与 vi（stub fetch、spy document.createElement 与 URL 方法）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// 引入 flushPromises 与 mount
import { flushPromises, mount } from '@vue/test-utils'
// 引入 Element Plus 插件
import ElementPlus from 'element-plus'

// 导入酒店时区「今天」，用于断言文件名里的日期
import { hotelToday } from '@/shared/hotel-date'
// 导入会话重置，保证导出请求带上正确会话状态
import { resetSession } from '@/features/auth/session'
// 被测页面：房型管理页（含导出按钮）
import RoomTypesView from './RoomTypesView.vue'

// 挂载共享配置：注册 Element Plus
const global = { plugins: [ElementPlus] }

// 导出接口返回的 CSV 文本（含中文，验证编码）
const EXPORT_CSV = 'id,name,bedType\n,高级大床房,1 张大床\n'

// 构造 JSON 响应（用于列表与错误场景）
function jsonResponse(body: unknown, status = 200): Response {
  // 对象字面量
  return {
    // ok 由状态码推导
    ok: status >= 200 && status < 300,
    // 保留状态码
    status,
    // 明确 content-type 为 JSON
    headers: new Headers({ 'Content-Type': 'application/json' }),
    // json 返回 body
    json: async () => body,
    // text 返回序列化结果
    text: async () => JSON.stringify(body),
    // 类型断言为 Response
  } as unknown as Response
}

// 构造 text/csv 响应（导出成功场景）
function textResponse(body: string, status = 200): Response {
  // 对象字面量
  return {
    // ok 由状态码推导
    ok: status >= 200 && status < 300,
    // 保留状态码
    status,
    // content-type 为 text/csv 且声明 UTF-8
    headers: new Headers({ 'Content-Type': 'text/csv; charset=utf-8' }),
    // text 返回 CSV 原文
    text: async () => body,
    // json 强制抛错，确保被测代码走 text 分支
    json: async () => {
      // 模拟不是 JSON
      throw new Error('not json')
      // 结束 json 方法
    },
    // 类型断言为 Response
  } as unknown as Response
}

/** 按 URL 分派的 fetch stub：列表返回空分页，导出返回 CSV 文本 */
// exportResponse 由用例提供，便于分别模拟成功与失败
function stubFetch(exportResponse: () => Response): ReturnType<typeof vi.fn> {
  // 桩函数
  const mock = vi.fn(async (input: unknown) => {
    // 请求地址字符串化
    const url = String(input)
    // 命中导出接口
    if (url.includes('/admin/room-types/export')) {
      // 返回用例给的导出响应
      return exportResponse()
      // 结束 if
    }
    // 其他请求（列表）返回空分页
    return jsonResponse({ items: [], total: 0, page: 1, pageSize: 20 })
    // 结束桩函数
  })
  // 替换全局 fetch
  vi.stubGlobal('fetch', mock)
  // 返回桩函数供断言
  return mock
  // 结束 stubFetch
}

// URL 在 jsdom 里可能没有对象 URL 相关方法，这里做类型扩展
interface UrlWithObjectUrl {
  // createObjectURL：把 Blob 变成一个可下载的临时地址
  createObjectURL?: (blob: Blob) => string
  // revokeObjectURL：释放临时地址
  revokeObjectURL?: (url: string) => void
  // 结束类型声明
}

// 把 URL 断言成可扩展类型，便于挂上被 spy 的方法
const urlApi = URL as unknown as UrlWithObjectUrl
// createObjectURL 的 mock，固定返回 blob:hotel-csv
const createObjectURL = vi.fn<(blob: Blob) => string>(() => 'blob:hotel-csv')
// revokeObjectURL 的 mock，用于断言内存被释放
const revokeObjectURL = vi.fn()

// 保存被创建出来的 a 元素，供断言 download 属性
let anchor: HTMLAnchorElement | null = null

// 每个用例前准备下载环境
beforeEach(() => {
  // 重置会话，保证请求携带有效会话
  resetSession()
  // 清空上次捕获的锚点
  anchor = null
  // 清空 createObjectURL 调用记录
  createObjectURL.mockClear()
  // 清空 revokeObjectURL 调用记录
  revokeObjectURL.mockClear()
  // 把 mock 挂到 URL 全局对象上（jsdom 默认无实现）
  urlApi.createObjectURL = createObjectURL
  // 同上，挂 revoke
  urlApi.revokeObjectURL = revokeObjectURL

  // 保留原生 createElement 实现
  const realCreateElement = document.createElement.bind(document)
  // spy 并替换 document.createElement
  vi.spyOn(document, 'createElement').mockImplementation(((
    // 参数：标签名
    tagName: string,
    // 参数：创建选项
    options?: ElementCreationOptions,
    // 结束参数
  ) => {
    // 先创建真实元素
    const element = realCreateElement(tagName, options)
    // 只拦截 a 标签
    if (tagName === 'a') {
      // 捕获锚点，供断言 download 文件名
      anchor = element as HTMLAnchorElement
      // jsdom 不实现真实下载，点掉即可
      // 把 click 替换成 mock，避免导航到 blob 地址
      ;(element as HTMLAnchorElement).click = vi.fn()
      // 结束 if
    }
    // 返回元素给调用方
    return element
    // 类型断言回原生签名
  }) as typeof document.createElement)
  // 结束 beforeEach
})

// 每个用例后还原环境
afterEach(() => {
  // 还原 fetch 等全局替换
  vi.unstubAllGlobals()
  // 还原 createElement 等 spy
  vi.restoreAllMocks()
  // 删除挂上去的 createObjectURL，避免污染其他测试文件
  delete urlApi.createObjectURL
  // 删除挂上去的 revokeObjectURL
  delete urlApi.revokeObjectURL
  // 重置会话
  resetSession()
  // 结束 afterEach
})

// 分组：房型导出 CSV
describe('RoomTypesView 导出 CSV', () => {
  // 用例：请求导出接口并以「房型-日期.csv」触发 Blob 下载
  it('请求导出接口并以「房型-日期.csv」触发 Blob 下载', async () => {
    // 导出接口返回 CSV 文本
    const fetchMock = stubFetch(() => textResponse(EXPORT_CSV))

    // 挂载房型页
    const wrapper = mount(RoomTypesView, { global })
    // 等待列表请求完成
    await flushPromises()

    // 按文案定位导出按钮
    const button = wrapper.findAll('button').find((item) => item.text().includes('导出 CSV'))
    // 断言：按钮存在（经理有导出权限）
    expect(button).toBeDefined()
    // 点击导出
    await button!.trigger('click')
    // 等待导出请求与下载逻辑完成
    await flushPromises()

    // 在请求记录里找导出请求
    const exportCall = fetchMock.mock.calls.find(
      (call) =>
        // 按路径匹配导出接口
        String(call[0]).includes('/admin/room-types/export'),
      // 结束查找
    )
    // 断言：确实请求了导出接口
    expect(exportCall).toBeDefined()
    // 断言：查询串带 format=csv，明确导出格式
    expect(String(exportCall?.[0])).toContain('format=csv')

    // 断言：只创建了一个对象 URL（一次下载一个 blob）
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    // 取出传给 createObjectURL 的 Blob
    const blob = createObjectURL.mock.calls[0]?.[0] as unknown as Blob
    // 断言：MIME 类型为 text/csv;charset=utf-8（保证中文不乱码）
    expect(blob.type).toBe('text/csv;charset=utf-8')

    // 断言：确实创建过 a 元素（下载载体）
    expect(anchor).not.toBeNull()
    // 断言：download 文件名含酒店时区当天日期，便于归档
    expect(anchor?.download).toBe(`房型-${hotelToday()}.csv`)
    // 断言：下载后释放了对象 URL，避免内存泄漏
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:hotel-csv')
    // 结束用例
  })

  // 用例：导出失败时不触发下载
  it('导出失败时不触发下载', async () => {
    // 导出接口返回 500 错误体
    stubFetch(() => jsonResponse({ code: 'INTERNAL_ERROR', message: '导出服务不可用' }, 500))

    // 挂载房型页
    const wrapper = mount(RoomTypesView, { global })
    // 等待列表请求完成
    await flushPromises()

    // 找到导出按钮并点击
    await wrapper
      // 按文案定位按钮
      .findAll('button')
      // 取到按钮
      .find((item) => item.text().includes('导出 CSV'))!
      // 触发点击
      .trigger('click')
    // 等待失败处理完成
    await flushPromises()

    // 断言：没有创建对象 URL，说明没有生成任何下载
    expect(createObjectURL).not.toHaveBeenCalled()
    // 断言：也没有创建 a 元素，页面上不应出现幽灵下载
    expect(anchor).toBeNull()
    // 结束用例
  })
  // 结束分组
})
