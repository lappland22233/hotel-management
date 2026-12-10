/**
 * 房型导入弹窗测试。
 * 覆盖：本地文件解析（`FileReader`）、文本粘贴、结构性预检（空内容/行数上限/缺表头）、
 * dryRun 预览渲染、逐行错误表、确认导入的请求体、以及导入失败保留内容。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'

import { ApiError, ErrorCode } from '@/shared/api-client'
import RoomTypeImportDialog from './RoomTypeImportDialog.vue'

const importRoomTypes = vi.fn()

vi.mock('../api/admin-api', () => ({
  importRoomTypes: (...args: unknown[]) => importRoomTypes(...args),
}))

const global = { plugins: [ElementPlus] }

const HEADER = 'id,name,bedType,capacity,currency,nightlyRateCents,enabled,description'
const ROW = ',高级大床房,1 张大床,2,CNY,68000,true,朝南'
const CSV = `${HEADER}\n${ROW}`

/** 表头 + `count` 行数据 */
function csvWithRows(count: number): string {
  const rows = Array.from({ length: count }, (_, index) => `,房型${index},大床,2,CNY,60000,true,`)
  return [HEADER, ...rows].join('\n')
}

/** 让 `<input type="file">` 的 change 事件带上内容；jsdom 允许重写 files */
function setFile(input: HTMLInputElement, name: string, content: string): void {
  Object.defineProperty(input, 'files', {
    value: [{ name, __content: content }],
    configurable: true,
  })
}

/** 同步版 FileReader，避免测试等待真实异步读取 */
class FakeFileReader {
  result: string | null = null
  onload: (() => void) | null = null
  onerror: (() => void) | null = null

  readAsText(file: { __content?: string }): void {
    this.result = file.__content ?? ''
    this.onload?.()
  }
}

/** 挂载并等弹窗内容渲染完成（`ElDialog` 的内容在一次渲染之后才出现） */
async function mountDialog(): Promise<ReturnType<typeof mount>> {
  const wrapper = mount(RoomTypeImportDialog, { props: { visible: true }, global })
  await flushPromises()
  return wrapper
}

function textareaValue(wrapper: ReturnType<typeof mount>): string {
  const element = wrapper.find('textarea').element as HTMLTextAreaElement
  return element.value
}

async function clickButton(wrapper: ReturnType<typeof mount>, label: string): Promise<void> {
  const button = wrapper.findAll('button').find((item) => item.text().includes(label))
  expect(button, `未找到按钮：${label}`).toBeDefined()
  await button!.trigger('click')
  await flushPromises()
}

beforeEach(() => {
  importRoomTypes.mockReset()
  vi.stubGlobal('FileReader', FakeFileReader)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('RoomTypeImportDialog', () => {
  it('空内容时给出行内提示，不调用服务端', async () => {
    const wrapper = await mountDialog()

    const previewButton = wrapper.findAll('button').find((item) => item.text().includes('校验预览'))
    // 内容为空时按钮本身是禁用的，这里直接校验提示文案存在
    expect(previewButton?.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('单次最多 500 行')
    expect(importRoomTypes).not.toHaveBeenCalled()
  })

  it('粘贴内容超过 500 行时提示拆分后再导入', async () => {
    const wrapper = await mountDialog()
    await wrapper.find('textarea').setValue(csvWithRows(501))

    await clickButton(wrapper, '校验预览')

    expect(wrapper.text()).toContain('单次最多导入 500 行，当前 501 行')
    expect(importRoomTypes).not.toHaveBeenCalled()
  })

  it('缺少必需表头列时提示缺列，且不调用服务端', async () => {
    const wrapper = await mountDialog()
    await wrapper.find('textarea').setValue('id,name\n,高级大床房')

    await clickButton(wrapper, '校验预览')

    expect(wrapper.text()).toContain('缺少必需的表头列')
    expect(wrapper.text()).toContain('bedType')
    expect(importRoomTypes).not.toHaveBeenCalled()
  })

  it('选择本地 .csv 文件后按 UTF-8 读入文本', async () => {
    const wrapper = await mountDialog()
    const input = wrapper.find('input[type="file"]')
    setFile(input.element as HTMLInputElement, '房型.csv', CSV)
    await input.trigger('change')
    await flushPromises()

    expect(textareaValue(wrapper)).toContain('高级大床房')
    expect(wrapper.text()).toContain('已选择：房型.csv')
  })

  it('非 .csv 文件被拒绝并给出提示', async () => {
    const wrapper = await mountDialog()
    const input = wrapper.find('input[type="file"]')
    setFile(input.element as HTMLInputElement, '房型.txt', CSV)
    await input.trigger('change')
    await flushPromises()

    expect(wrapper.text()).toContain('请选择扩展名为 .csv 的文件')
    expect(textareaValue(wrapper)).toBe('')
  })

  it('校验预览调用 dryRun 并渲染统计与逐行错误表', async () => {
    importRoomTypes.mockResolvedValueOnce({
      created: 1,
      updated: 2,
      skipped: 1,
      errors: [{ line: 3, message: '容量必须是正整数' }],
    })

    const wrapper = await mountDialog()
    await wrapper.find('textarea').setValue(CSV)
    await clickButton(wrapper, '校验预览')

    expect(importRoomTypes).toHaveBeenCalledWith(CSV, true)
    expect(wrapper.text()).toContain('新建 1')
    expect(wrapper.text()).toContain('更新 2')
    expect(wrapper.text()).toContain('跳过 1')
    expect(wrapper.text()).toContain('行号')
    expect(wrapper.text()).toContain('3')
    expect(wrapper.text()).toContain('容量必须是正整数')
  })

  it('确认导入按 dryRun=false 提交并通知父级刷新', async () => {
    importRoomTypes.mockResolvedValueOnce({
      created: 0,
      updated: 0,
      skipped: 0,
      errors: [],
    })
    importRoomTypes.mockResolvedValueOnce({
      created: 2,
      updated: 0,
      skipped: 0,
      errors: [],
    })

    const wrapper = await mountDialog()
    await wrapper.find('textarea').setValue(CSV)
    await clickButton(wrapper, '校验预览')
    await clickButton(wrapper, '确认导入')

    expect(importRoomTypes).toHaveBeenLastCalledWith(CSV, false)
    expect(wrapper.emitted('imported')).toBeTruthy()
    expect(wrapper.emitted('imported')?.[0]?.[0]).toMatchObject({ created: 2, updated: 0 })
  })

  it('未校验时不能直接确认导入', async () => {
    const wrapper = await mountDialog()
    await wrapper.find('textarea').setValue(CSV)

    const confirm = wrapper.findAll('button').find((item) => item.text().includes('确认导入'))
    expect(confirm?.attributes('disabled')).toBeDefined()
    expect(importRoomTypes).not.toHaveBeenCalled()
  })

  it('导入失败时保留已填内容并提示原因', async () => {
    importRoomTypes.mockResolvedValueOnce({ created: 0, updated: 0, skipped: 0, errors: [] })
    importRoomTypes.mockRejectedValueOnce(
      new ApiError({ code: ErrorCode.VALIDATION_ERROR, message: 'CSV 格式不正确' }),
    )

    const wrapper = await mountDialog()
    await wrapper.find('textarea').setValue(CSV)
    await clickButton(wrapper, '校验预览')
    await clickButton(wrapper, '确认导入')

    expect(wrapper.text()).toContain('CSV 格式不正确')
    expect(textareaValue(wrapper)).toBe(CSV)
    expect(wrapper.emitted('imported')).toBeFalsy()
  })
})
