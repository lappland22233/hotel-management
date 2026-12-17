/**
 * 剪贴板写入（邀请码复制等）。
 * 无权限、非安全上下文或浏览器不支持时返回 `false`，由调用方提示「请手动复制」，
 * 不抛异常，避免一次复制失败打断业务操作。
 */

/*
 * 模块补充说明（shared/clipboard.ts）：
 * 该工具把 navigator.clipboard 的可用性差异与异常全部吃掉，只以布尔值表达结果，
 * 让调用方（如邀请码复制按钮）用统一的「成功/失败」分支展示提示，不必关心浏览器实现细节。
 */
// 异步写入剪贴板：入参为待复制文本，返回是否复制成功（true 成功，false 需提示手动复制）
export async function copyToClipboard(text: string): Promise<boolean> {
  // 读取剪贴板 API：部分环境（旧浏览器、非安全上下文）该属性不存在，故用可选类型断言并保留 undefined 可能
  const clipboard = (navigator as Navigator & { clipboard?: Clipboard }).clipboard
  // 能力探测：API 缺失或不支持 writeText 时无法复制，直接返回失败而不抛错
  if (!clipboard?.writeText) {
    // 告知调用方复制不可用，由 UI 提示「请手动复制」
    return false
  }
  // 写入操作可能因权限拒绝、页面非聚焦、非 HTTPS 等原因失败，需要捕获异常
  try {
    // 真正写入剪贴板，等待浏览器完成异步操作
    await clipboard.writeText(text)
    // 写入无异常即视为成功
    return true
  } catch {
    // 任何失败（权限、安全上下文、用户拒绝）都归一化为 false，不向上抛异常打断业务流程
    return false
  }
}
