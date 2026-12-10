/**
 * 剪贴板写入（邀请码复制等）。
 * 无权限、非安全上下文或浏览器不支持时返回 `false`，由调用方提示「请手动复制」，
 * 不抛异常，避免一次复制失败打断业务操作。
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  const clipboard = (navigator as Navigator & { clipboard?: Clipboard }).clipboard
  if (!clipboard?.writeText) {
    return false
  }
  try {
    await clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}
