/**
 * 表单错误处理工具。
 * 提交失败时保留用户输入，并把服务端 `fieldErrors` 回填到对应表单项。
 */

/*
 * 模块补充说明（shared/form-errors.ts）：
 * 表单提交的失败形态很多（网络异常、校验失败、权限不足、限流），此模块把它们归一化为
 * 前端表单可直接消费的结构（整体文案 + 字段错误 + 错误码），从而：
 * 1. 页面无论何种失败都能显示一条可读的整体提示；
 * 2. 服务端返回的字段级错误能逐项回填到对应输入框下方；
 * 3. 页面可依据 code 做差异化处理（如 UNAUTHENTICATED 跳登录、RATE_LIMITED 显示倒计时）。
 */
// 引入统一错误类与归一化函数：所有请求异常都已被 api-client 统一成 ApiError
import { ApiError, toApiError } from '@/shared/api-client'

// 表单提交失败的可消费结构：页面只需读取这三个字段即可完成提示与回填
export interface SubmitFailure {
  /** 可展示的整体错误文案 */
  // 用于表单顶部的提示条（ElMessage 或内联 alert），保证用户总能看到失败原因
  message: string
  /** 字段名 → 错误文案，键名与表单字段一致 */
  // 页面遍历该映射，把提示回填到对应 prop 的表单项，实现「哪个字段错就标哪个」
  fieldErrors: Record<string, string>
  /** 业务错误码，便于页面按码分支处理 */
  // 例如 VALIDATION_ERROR 保持表单可编辑、UNAUTHENTICATED 触发重新登录
  code: string
}

/** 把提交异常归一化为表单可消费的结构 */
// 入参：catch 到的任意异常（unknown，因为 TS 的 catch 变量是 unknown）
export function describeSubmitFailure(error: unknown): SubmitFailure {
  // 归一化：ApiError 原样返回，其他异常（网络层、AbortError）被包装成对应的 ApiError
  const apiError: ApiError = toApiError(error)
  // 只挑表单需要的三个字段，避免页面耦合 ApiError 的其余实现细节
  return {
    // 整体提示文案（后端 message 或兜底文案）
    message: apiError.message,
    // 字段级错误映射，未返回时为 {}，页面可直接展开使用
    fieldErrors: apiError.fieldErrors,
    // 业务错误码，供页面按码分支
    code: apiError.code,
  }
}
