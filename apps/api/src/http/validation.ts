import type { ZodError, ZodType } from 'zod'

import { errors } from './errors.ts'

/** 把 Zod 校验结果转为契约中的 fieldErrors，键名与输入字段一致。 */
export function fieldErrorsFromZod(error: ZodError): Record<string, string> {
  const fieldErrors: Record<string, string> = {}
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? issue.path.map(String).join('.') : '_'
    if (fieldErrors[key] === undefined) {
      fieldErrors[key] = readableMessage(issue.code, issue.message)
    }
  }
  return fieldErrors
}

function readableMessage(code: string, fallback: string): string {
  switch (code) {
    case 'unrecognized_keys':
      return '请求包含未支持的字段'
    case 'invalid_type':
      return '字段类型不正确'
    case 'invalid_value':
      return '取值不在允许范围内'
    default:
      return fallback
  }
}

/** 解析并校验输入，失败时抛出 400 VALIDATION_ERROR。 */
export function parseWith<T>(schema: ZodType<T>, input: unknown, message = '请检查填写内容'): T {
  const result = schema.safeParse(input)
  if (!result.success) {
    throw errors.validation(message, fieldErrorsFromZod(result.error))
  }
  return result.data
}
