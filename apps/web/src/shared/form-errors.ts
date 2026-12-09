/**
 * 表单错误处理工具。
 * 提交失败时保留用户输入，并把服务端 `fieldErrors` 回填到对应表单项。
 */
import { ApiError, toApiError } from '@/shared/api-client'

export interface SubmitFailure {
  /** 可展示的整体错误文案 */
  message: string
  /** 字段名 → 错误文案，键名与表单字段一致 */
  fieldErrors: Record<string, string>
  /** 业务错误码，便于页面按码分支处理 */
  code: string
}

/** 把提交异常归一化为表单可消费的结构 */
export function describeSubmitFailure(error: unknown): SubmitFailure {
  const apiError: ApiError = toApiError(error)
  return {
    message: apiError.message,
    fieldErrors: apiError.fieldErrors,
    code: apiError.code,
  }
}
