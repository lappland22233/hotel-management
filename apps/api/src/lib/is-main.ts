import { pathToFileURL } from 'node:url'

/** 是否以该文件作为入口直接运行（migrate / seed 的 CLI 判定）。 */
export function isMainModule(importMetaUrl: string): boolean {
  const entry = process.argv[1]
  return entry !== undefined && pathToFileURL(entry).href === importMetaUrl
}
