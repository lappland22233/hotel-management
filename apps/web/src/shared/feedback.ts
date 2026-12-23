/**
 * 统一反馈出口：成功/失败/警告/提示与二次确认。
 * 页面直接调用这些函数，不再各自传不同的 ElMessage/ElMessageBox 选项。
 */
import { ElMessage, ElMessageBox } from 'element-plus'

export function notifySuccess(message: string): void {
  ElMessage.success(message)
}

export function notifyError(message: string): void {
  ElMessage.error(message)
}

export function notifyWarning(message: string): void {
  ElMessage.warning(message)
}

export function notifyInfo(message: string): void {
  ElMessage.info(message)
}

export interface ConfirmOptions {
  title?: string
  confirmText?: string
  cancelText?: string
  type?: 'warning' | 'error' | 'info' | 'success'
}

/** 二次确认：确认返回 true，取消/关闭返回 false，不向调用方抛出异常 */
export async function confirmAction(
  message: string,
  options: ConfirmOptions = {},
): Promise<boolean> {
  try {
    await ElMessageBox.confirm(message, options.title ?? '请确认', {
      type: options.type ?? 'warning',
      confirmButtonText: options.confirmText ?? '确认',
      cancelButtonText: options.cancelText ?? '取消',
      distinguishCancelAndClose: true,
    })
    return true
  } catch {
    return false
  }
}
