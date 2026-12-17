/**
 * 模块职责（http/validation.ts）：请求输入校验的统一入口（基于 Zod）。
 *
 * 约定：
 * 1. 所有外部输入（body / query / params）都必须先过 Zod schema 才能进入业务层；
 *    校验层不信任任何字段的类型与取值范围。
 * 2. 校验失败统一抛 400 VALIDATION_ERROR，并携带 fieldErrors（键为字段路径），前端可直接高亮表单。
 * 3. Zod 原始报错偏技术化，本模块把高频问题翻译成用户可读的中文，其余沿用 schema 自定义文案。
 */
// 只引类型：ZodType 是 schema 的通用类型；ZodError 携带 issues 列表（逐条校验问题）。
import type { ZodError, ZodType } from 'zod'

import { errors } from './errors.ts'

/** 把 Zod 校验结果转为契约中的 fieldErrors，键名与输入字段一致。 */
// 参数 error：safeParse 失败时的 ZodError。返回：字段路径 → 中文提示。
// 同一字段有多条 issue 时只保留第一条，避免前端同时提示互相矛盾（通常第一条最贴近根因）。
export function fieldErrorsFromZod(error: ZodError): Record<string, string> {
  // 用普通对象累积结果（不是 Map）：要能直接 JSON 序列化给前端。
  const fieldErrors: Record<string, string> = {}
  // 遍历所有校验问题（issues 可能同时包含多个字段的多个问题）。
  for (const issue of error.issues) {
    // 把 path 数组拼成点号路径（如 ['guests', 0, 'name'] → 'guests.0.name'）；
    // 顶层错误（path 为空，如作用于整个对象的 refine）用 '_' 作为键名。
    const key = issue.path.length > 0 ? issue.path.map(String).join('.') : '_'
    // 只记录该字段的第一条错误（先到先得）。
    if (fieldErrors[key] === undefined) {
      // 把 Zod 的技术性文案翻译成中文可读文案。
      fieldErrors[key] = readableMessage(issue.code, issue.message)
    }
  }
  // 返回字段错误表（可能为空对象，此时调用方给出的整体提示仍然生效）。
  return fieldErrors
}

// 参数 code：Zod issue 的 code；fallback：Zod 自带文案（schema 里定制的中文，通常已经可读）。
// 返回：面向终端用户的提示。只覆盖高频且技术性强的几种 code，其余原样使用。
function readableMessage(code: string, fallback: string): string {
  // 按 issue code 分支。
  switch (code) {
    // 请求里出现了 schema 未声明的字段（客户端多传了东西，可能是旧版前端或攻击试探）。
    case 'unrecognized_keys':
      // 固定文案，不列出具体字段名（避免把 schema 结构回显给调用方）。
      return '请求包含未支持的字段'
    // 字段类型不匹配（如数字传成了字符串）。
    case 'invalid_type':
      // 统一提示「类型不正确」，不暴露期望的具体类型。
      return '字段类型不正确'
    // 枚举 / 字面量取值不在允许范围内。
    case 'invalid_value':
      // 提示取值范围问题；具体的可选值由各 schema 的 message 在别处给出。
      return '取值不在允许范围内'
    // 其它 code（too_small、too_big、custom 等）：使用 schema 里定制的中文 message。
    default:
      // 直接返回 Zod 的原始文案。
      return fallback
  }
}

/** 解析并校验输入，失败时抛出 400 VALIDATION_ERROR。 */
// 参数 schema：要应用的 Zod schema；input：未校验的原始输入；message：整体提示文案（默认「请检查填写内容」）。
// 返回：类型收窄后的校验结果 T。
// 异常：校验失败抛 400 VALIDATION_ERROR，fieldErrors 由 fieldErrorsFromZod 生成。
// 用 safeParse 而不是 parse：不依赖 ZodError 的抛出行为，失败分支更直观。
export function parseWith<T>(schema: ZodType<T>, input: unknown, message = '请检查填写内容'): T {
  // 不抛异常地执行校验：失败时返回 { success: false, error }。
  const result = schema.safeParse(input)
  // 有字段不合法：转成统一的业务错误，交给 errorHandler 输出。
  if (!result.success) {
    // 同时带上整体提示（message）与逐字段提示（fieldErrors）。
    throw errors.validation(message, fieldErrorsFromZod(result.error))
  }
  // 校验通过：result.data 已按 schema 收窄类型。
  return result.data
}
