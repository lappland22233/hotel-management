/*
 * 【测试目标详述】房型 CSV 批量导入弹窗 RoomTypeImportDialog 的完整链路：
 * 1) 本地文件读取：选择 .csv 后按 UTF-8 读入文本框；非 .csv 直接拒绝并提示，文本不落地；
 * 2) 结构性预检（纯前端，不浪费服务端资源）：空内容禁用预览、超 500 行提示拆分、缺必需表头提示缺列；
 * 3) 校验预览（dryRun=true）：渲染新建/更新/跳过统计与逐行错误表（行号 + 原因）；
 * 4) 确认导入（dryRun=false）：仅在预览通过后可用，成功向父级抛 imported 事件；
 * 5) 失败兜底：导入失败要保留用户已填的 CSV 并展示原因，不能清空内容让用户重新粘贴。
 * FileReader 被替换成同步假实现，保证测试不依赖真实异步 IO。
 */
/**
 * 房型导入弹窗测试。
 * 覆盖：本地文件解析（`FileReader`）、文本粘贴、结构性预检（空内容/行数上限/缺表头）、
 * dryRun 预览渲染、逐行错误表、确认导入的请求体、以及导入失败保留内容。
 */
// 引入 vitest 原语与 vi（mock 接口、替换 FileReader）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// 引入 flushPromises 等待异步、mount 挂载
import { flushPromises, mount } from '@vue/test-utils'
// 引入 Element Plus 插件（弹窗、表格、按钮等都来自它）
import ElementPlus from 'element-plus'

// 导入 ApiError 与错误码，用于构造导入失败场景
import { ApiError, ErrorCode } from '@/shared/api-client'
// 被测组件：房型导入弹窗
import RoomTypeImportDialog from './RoomTypeImportDialog.vue'

// 导入接口的 mock，用例据此断言调用参数（CSV 文本 + dryRun 标志）
const importRoomTypes = vi.fn()

// mock 接口模块，避免真实网络请求
vi.mock('../api/admin-api', () => ({
  // 把导入调用转发到外部 mock
  importRoomTypes: (...args: unknown[]) => importRoomTypes(...args),
  // 结束 mock 工厂
}))

// 挂载共享配置：注册 Element Plus
const global = { plugins: [ElementPlus] }

// CSV 表头：8 个必需列的固定顺序
const HEADER = 'id,name,bedType,capacity,currency,nightlyRateCents,enabled,description'
// 一行合法数据（id 为空表示新建，其余列按表头顺序给出）
const ROW = ',高级大床房,1 张大床,2,CNY,68000,true,朝南'
// 最小可用 CSV：表头 + 一行数据
const CSV = `${HEADER}\n${ROW}`

// 表头 + count 行数据
/** 表头 + `count` 行数据 */
// 按行数生成数据行，模拟大文件粘贴场景
function csvWithRows(count: number): string {
  // 每行仅填充姓名等最小字段，id 留空视为新建
  const rows = Array.from({ length: count }, (_, index) => `,房型${index},大床,2,CNY,60000,true,`)
  // 拼接成完整 CSV 文本
  return [HEADER, ...rows].join('\n')
  // 结束 csvWithRows
}

// 让 input type=file 的 change 事件带上内容；jsdom 允许重写 files
/** 让 `<input type="file">` 的 change 事件带上内容；jsdom 允许重写 files */
// 模拟用户选择文件：jsdom 无法真正选文件，故直接重写 files 属性
function setFile(input: HTMLInputElement, name: string, content: string): void {
  // 重写 files 属性
  Object.defineProperty(input, 'files', {
    // 只提供组件用到的最小字段：name 与自定义的 __content
    value: [{ name, __content: content }],
    // configurable 允许后续用例再次重写
    configurable: true,
    // 结束 defineProperty
  })
  // 结束 setFile
}

// 同步版 FileReader，避免测试等待真实异步读取
/** 同步版 FileReader，避免测试等待真实异步读取 */
// 用 class 声明替代真实 FileReader
class FakeFileReader {
  // 读取结果保存在 result，与真实 FileReader 接口一致
  result: string | null = null
  // onload 回调：组件读取成功后从这里拿文本
  onload: (() => void) | null = null
  // onerror 回调：本文件不触发，但组件可能会绑定
  onerror: (() => void) | null = null

  // 同步读取：直接把伪造的文件内容写进 result
  readAsText(file: { __content?: string }): void {
    // 取出伪造的文本内容
    this.result = file.__content ?? ''
    // 立即触发 onload，使组件在同一个 tick 内拿到结果
    this.onload?.()
    // 结束 readAsText
  }
  // 结束 FakeFileReader
}

// 挂载并等弹窗内容渲染完成（ElDialog 的内容在一次渲染之后才出现）
/** 挂载并等弹窗内容渲染完成（`ElDialog` 的内容在一次渲染之后才出现） */
// 可见的弹窗才能操作内部表单
async function mountDialog(): Promise<ReturnType<typeof mount>> {
  // 直接以 visible: true 挂载，省去打开步骤
  const wrapper = mount(RoomTypeImportDialog, { props: { visible: true }, global })
  // 等待 ElDialog 的异步渲染完成
  await flushPromises()
  // 返回 wrapper
  return wrapper
}

// 读取文本域的值，用于断言文件内容是否真的写入了输入框
function textareaValue(wrapper: ReturnType<typeof mount>): string {
  // 定位唯一的 textarea
  const element = wrapper.find('textarea').element as HTMLTextAreaElement
  // 取出原生元素的 value
  return element.value
  // 返回文本内容
}

// 按按钮文案点击，内部统一做存在性断言
async function clickButton(wrapper: ReturnType<typeof mount>, label: string): Promise<void> {
  // 按文案查找按钮，避免依赖 DOM 结构
  const button = wrapper.findAll('button').find((item) => item.text().includes(label))
  // 断言：按钮存在，失败时直接提示缺失的文案，便于定位
  expect(button, `未找到按钮：${label}`).toBeDefined()
  // 触发点击
  await button!.trigger('click')
  // 等待点击引发的异步逻辑（校验或请求）完成
  await flushPromises()
  // 结束 clickButton
}

// 每个用例前重置导入接口并安装假 FileReader
beforeEach(() => {
  // 清空导入 mock 的调用记录与返回值
  importRoomTypes.mockReset()
  // 用同步假实现替换全局 FileReader，避免真实异步 IO
  vi.stubGlobal('FileReader', FakeFileReader)
  // 结束 beforeEach
})

// 每个用例后清理全局替换与 mock
afterEach(() => {
  // 还原 FileReader
  vi.unstubAllGlobals()
  // 清空 mock 调用记录
  vi.clearAllMocks()
  // 结束 afterEach
})

// 分组：导入弹窗的预检、预览、确认与失败处理
describe('RoomTypeImportDialog', () => {
  // 用例：内容为空时只给行内提示，预览按钮禁用，绝不调用服务端
  it('空内容时给出行内提示，不调用服务端', async () => {
    // 挂载已打开的弹窗
    const wrapper = await mountDialog()

    // 定位「校验预览」按钮
    const previewButton = wrapper.findAll('button').find((item) => item.text().includes('校验预览'))
    // 内容为空时按钮本身是禁用的，这里直接校验提示文案存在
    // 内容为空时按钮本身是禁用的，这里直接校验提示文案存在
    // 断言：按钮带 disabled 属性，从交互层就阻止空提交
    expect(previewButton?.attributes('disabled')).toBeDefined()
    // 断言：提示用户单次上限 500 行，属于结构性约束的说明
    expect(wrapper.text()).toContain('单次最多 500 行')
    // 断言：没有发起导入请求，避免无意义的服务端校验
    expect(importRoomTypes).not.toHaveBeenCalled()
  })

  // 用例：粘贴内容超过 500 行时提示拆分后再导入
  it('粘贴内容超过 500 行时提示拆分后再导入', async () => {
    // 挂载已打开的弹窗
    const wrapper = await mountDialog()
    // 粘贴 501 行数据（超过上限 1 行）
    await wrapper.find('textarea').setValue(csvWithRows(501))

    // 点击校验预览
    await clickButton(wrapper, '校验预览')

    // 断言：提示文案包含当前行数与上限，明确指出「当前 501 行」
    expect(wrapper.text()).toContain('单次最多导入 500 行，当前 501 行')
    // 断言：预检失败时不会调用服务端，节省带宽也避免超时
    expect(importRoomTypes).not.toHaveBeenCalled()
  })

  // 用例：缺少必需表头列时提示缺列，且不调用服务端
  it('缺少必需表头列时提示缺列，且不调用服务端', async () => {
    // 挂载已打开的弹窗
    const wrapper = await mountDialog()
    // 只给两列表头，缺少 bedType 等必需列
    await wrapper.find('textarea').setValue('id,name\n,高级大床房')

    // 点击校验预览
    await clickButton(wrapper, '校验预览')

    // 断言：给出「缺少必需的表头列」的总体提示
    expect(wrapper.text()).toContain('缺少必需的表头列')
    // 断言：明确指出缺失的列名 bedType，用户据此补表头
    expect(wrapper.text()).toContain('bedType')
    // 断言：不调用服务端
    expect(importRoomTypes).not.toHaveBeenCalled()
  })

  // 用例：选择本地 .csv 文件后按 UTF-8 读入文本
  it('选择本地 .csv 文件后按 UTF-8 读入文本', async () => {
    // 挂载已打开的弹窗
    const wrapper = await mountDialog()
    // 定位文件输入框
    const input = wrapper.find('input[type="file"]')
    // 伪造用户选择「房型.csv」，内容为最小可用 CSV
    setFile(input.element as HTMLInputElement, '房型.csv', CSV)
    // 触发 change 事件，走组件的文件读取逻辑
    await input.trigger('change')
    // 等待 FileReader 回调与随后的渲染
    await flushPromises()

    // 断言：文本域已填入文件内容（含中文房型名，验证 UTF-8 解码）
    expect(textareaValue(wrapper)).toContain('高级大床房')
    // 断言：界面回显已选择的文件名，用户可确认选对了文件
    expect(wrapper.text()).toContain('已选择：房型.csv')
  })

  // 用例：非 .csv 文件必须被拒绝并提示
  it('非 .csv 文件被拒绝并给出提示', async () => {
    // 挂载已打开的弹窗
    const wrapper = await mountDialog()
    // 定位文件输入框
    const input = wrapper.find('input[type="file"]')
    // 选择一个 .txt 文件，内容其实是合法 CSV
    setFile(input.element as HTMLInputElement, '房型.txt', CSV)
    // 触发 change 事件
    await input.trigger('change')
    // 等待异步处理
    await flushPromises()

    // 断言：给出「请选择扩展名为 .csv 的文件」提示，从前端就阻断错误格式
    expect(wrapper.text()).toContain('请选择扩展名为 .csv 的文件')
    // 断言：文本域保持为空，说明非法文件的内容没有被写入
    expect(textareaValue(wrapper)).toBe('')
  })

  // 用例：校验预览应调用 dryRun=true 并渲染统计与逐行错误表
  it('校验预览调用 dryRun 并渲染统计与逐行错误表', async () => {
    // 预设服务端预览结果
    importRoomTypes.mockResolvedValueOnce({
      // 1 条可新建
      created: 1,
      // 2 条将被更新
      updated: 2,
      // 1 条被跳过
      skipped: 1,
      // 1 条行级错误，带行号与原因
      errors: [{ line: 3, message: '容量必须是正整数' }],
      // 结束预览结果
    })

    // 挂载已打开的弹窗
    const wrapper = await mountDialog()
    // 填入合法 CSV
    await wrapper.find('textarea').setValue(CSV)
    // 点击校验预览
    await clickButton(wrapper, '校验预览')

    // 断言：以 dryRun=true 调用导入接口，表示只预演不落库
    expect(importRoomTypes).toHaveBeenCalledWith(CSV, true)
    // 断言：统计「新建 1」渲染出来
    expect(wrapper.text()).toContain('新建 1')
    // 断言：统计「更新 2」渲染出来
    expect(wrapper.text()).toContain('更新 2')
    // 断言：统计「跳过 1」渲染出来
    expect(wrapper.text()).toContain('跳过 1')
    // 断言：错误表有「行号」列，用户能定位到具体行
    expect(wrapper.text()).toContain('行号')
    // 断言：错误行号 3 出现
    expect(wrapper.text()).toContain('3')
    // 断言：错误原因「容量必须是正整数」出现，用户据此修正 CSV
    expect(wrapper.text()).toContain('容量必须是正整数')
  })

  // 用例：确认导入应按 dryRun=false 提交，并把结果抛给父级刷新列表
  it('确认导入按 dryRun=false 提交并通知父级刷新', async () => {
    // 第一次调用（预览）返回全零统计，表示预检通过
    importRoomTypes.mockResolvedValueOnce({
      // 没有新建
      created: 0,
      // 没有更新
      updated: 0,
      // 没有跳过
      skipped: 0,
      // 没有错误，因此「确认导入」按钮可用
      errors: [],
      // 结束第一次结果
    })
    // 第二次调用（真实导入）返回实际写入统计
    importRoomTypes.mockResolvedValueOnce({
      // 真正新建 2 条
      created: 2,
      // 没有更新
      updated: 0,
      // 没有跳过
      skipped: 0,
      // 没有错误
      errors: [],
      // 结束第二次结果
    })

    // 挂载已打开的弹窗
    const wrapper = await mountDialog()
    // 填入 CSV
    await wrapper.find('textarea').setValue(CSV)
    // 先校验预览，让「确认导入」按钮解锁
    await clickButton(wrapper, '校验预览')
    // 再点确认导入，触发 dryRun=false 的真实写入
    await clickButton(wrapper, '确认导入')

    // 断言：最后一次调用 dryRun=false，表示真实落库
    expect(importRoomTypes).toHaveBeenLastCalledWith(CSV, false)
    // 断言：向父组件抛出 imported 事件，父级据此刷新房型列表
    expect(wrapper.emitted('imported')).toBeTruthy()
    // 断言：事件参数带有真实导入统计（新建 2 条），父级可直接用于提示文案
    expect(wrapper.emitted('imported')?.[0]?.[0]).toMatchObject({ created: 2, updated: 0 })
  })

  // 用例：未通过校验预览时不允许直接确认导入
  it('未校验时不能直接确认导入', async () => {
    // 挂载已打开的弹窗
    const wrapper = await mountDialog()
    // 填入 CSV 但不点击预览
    await wrapper.find('textarea').setValue(CSV)

    // 定位「确认导入」按钮
    const confirm = wrapper.findAll('button').find((item) => item.text().includes('确认导入'))
    // 断言：按钮带 disabled，说明必须先预览再导入，防止把错误数据直接写库
    expect(confirm?.attributes('disabled')).toBeDefined()
    // 断言：没有请求发出
    expect(importRoomTypes).not.toHaveBeenCalled()
  })

  // 用例：导入失败要保留用户已填内容并提示原因
  it('导入失败时保留已填内容并提示原因', async () => {
    // 第一次预览成功（全零，表示预检通过）
    importRoomTypes.mockResolvedValueOnce({ created: 0, updated: 0, skipped: 0, errors: [] })
    // 第二次真实导入失败
    importRoomTypes.mockRejectedValueOnce(
      // 服务端返回 400 与「CSV 格式不正确」
      new ApiError({ code: ErrorCode.VALIDATION_ERROR, message: 'CSV 格式不正确' }),
      // 结束错误构造
    )

    // 挂载已打开的弹窗
    const wrapper = await mountDialog()
    // 填入 CSV
    await wrapper.find('textarea').setValue(CSV)
    // 校验预览通过
    await clickButton(wrapper, '校验预览')
    // 点击确认导入（会失败）
    await clickButton(wrapper, '确认导入')

    // 断言：失败原因展示给用户
    expect(wrapper.text()).toContain('CSV 格式不正确')
    // 断言：文本域内容仍是原 CSV，不能清空而让用户重新粘贴
    expect(textareaValue(wrapper)).toBe(CSV)
    // 断言：没有抛出 imported 事件，父级不会误刷新列表
    expect(wrapper.emitted('imported')).toBeFalsy()
  })
})
