/**
 * 模块职责（lib/is-main.ts）：ESM 下的「是否作为进程入口被执行」判定。
 *
 * 背景：ESM 没有 CommonJS 的 `require.main === module`。要判断某模块是否为入口，
 * 只能比较 `process.argv[1]`（node 实际执行的脚本路径）与模块自身的 `import.meta.url`。
 * 比较前必须把路径转成 file URL：Windows 的盘符大小写、反斜杠、中文目录与百分号编码
 * 都需要 URL 归一化之后才能对齐（否则在 Windows 下永远判不相等）。
 *
 * 用途：migrate / seed 等脚本既能被 CLI 直接执行，也能被测试 import 复用；
 * 只有作为入口时才执行副作用（建表、灌数据），被 import 时保持纯模块。
 */
// pathToFileURL：把文件系统路径转成 file:// URL，用于与 import.meta.url 做同构比较（跨平台安全）。
import { pathToFileURL } from 'node:url'

/** 是否以该文件作为入口直接运行（migrate / seed 的 CLI 判定）。 */
// 参数 importMetaUrl：调用方模块的 import.meta.url（形如 file:///C:/proj/apps/api/src/db/migrate.ts）。
// 返回：true 表示当前模块就是被 node 直接执行的入口脚本。
// 边界：process.argv[1] 在 `node -e`、REPL 或某些打包运行时可能缺失，此时返回 false（不执行副作用）。
export function isMainModule(importMetaUrl: string): boolean {
  // argv[1] 是 node 启动时执行的主脚本路径（通常是绝对路径）。
  const entry = process.argv[1]
  // 先判 undefined 再比较：转成 href 后必须与 import.meta.url 完全相等才算入口（会归一化编码与盘符大小写）。
  return entry !== undefined && pathToFileURL(entry).href === importMetaUrl
}
