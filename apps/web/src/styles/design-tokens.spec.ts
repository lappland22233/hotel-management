/**
 * 设计基础守卫：
 * 1) token 必需项齐全；
 * 2) 业务样式不写裸色值，不引用未定义的自定义属性；
 * 3) 关键文字/状态前景与背景满足 WCAG 对比度门槛。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC_ROOT = path.resolve(process.cwd(), 'src')
const TOKENS_PATH = path.join(SRC_ROOT, 'styles/tokens.css')
const tokensSource = readFileSync(TOKENS_PATH, 'utf8')

const REQUIRED_TOKENS = [
  '--space-1',
  '--space-2',
  '--space-3',
  '--space-4',
  '--space-5',
  '--space-6',
  '--space-8',
  '--space-10',
  '--space-12',
  '--space-16',
  '--font-size-caption',
  '--font-size-meta',
  '--font-size-body-sm',
  '--font-size-body',
  '--font-size-title-sm',
  '--font-size-title',
  '--font-size-display-sm',
  '--font-size-display',
  '--radius-control',
  '--radius-container',
  '--radius-card-large',
  '--radius-pill',
  '--shadow-sm',
  '--shadow-md',
  '--shadow-lg',
  '--color-page-bg',
  '--color-surface',
  '--color-text',
  '--color-text-secondary',
  '--color-text-muted',
  '--color-border',
  '--color-border-strong',
  '--color-brand',
  '--color-focus',
  '--color-danger',
  '--color-warning',
  '--color-success',
  '--color-info',
  '--tone-positive-fg',
  '--tone-positive-bg',
  '--tone-positive-border',
  '--tone-positive-solid',
  '--tone-info-fg',
  '--tone-info-bg',
  '--tone-info-border',
  '--tone-info-solid',
  '--tone-active-fg',
  '--tone-active-bg',
  '--tone-active-border',
  '--tone-active-solid',
  '--tone-attention-fg',
  '--tone-attention-bg',
  '--tone-attention-border',
  '--tone-attention-solid',
  '--tone-critical-fg',
  '--tone-critical-bg',
  '--tone-critical-border',
  '--tone-critical-solid',
  '--tone-neutral-fg',
  '--tone-neutral-bg',
  '--tone-neutral-border',
  '--tone-neutral-solid',
]

function walk(dir: string, files: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'little-days') continue
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) {
      walk(full, files)
    } else if (
      /\.(vue|css|ts)$/.test(entry) &&
      !entry.endsWith('.spec.ts') &&
      !entry.endsWith('.d.ts')
    ) {
      files.push(full)
    }
  }
  return files
}

function parseTokenBlock(startMarker: string): Record<string, string> {
  const start = tokensSource.indexOf(startMarker)
  if (start === -1) return {}
  const end = tokensSource.indexOf('\n}', start)
  const block = tokensSource.slice(start, end)
  const result: Record<string, string> = {}
  for (const match of block.matchAll(/^\s*(--[\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/gm)) {
    result[match[1]!] = match[2]!.toLowerCase()
  }
  return result
}

function relativeLuminance(hex: string): number {
  const channels = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255)
  const linear = channels.map((value) =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
  )
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!
}

function contrast(foreground: string, background: string): number {
  const [lighter, darker] = [relativeLuminance(foreground), relativeLuminance(background)].sort(
    (a, b) => b - a,
  )
  return (lighter! + 0.05) / (darker! + 0.05)
}

describe('design tokens', () => {
  it('defines the required shared and status tokens', () => {
    for (const token of REQUIRED_TOKENS) {
      expect(tokensSource, `缺少 token ${token}`).toContain(`${token}:`)
    }
  })

  it('does not use raw colors outside tokens.css', () => {
    const offenders: string[] = []
    for (const file of walk(SRC_ROOT)) {
      if (path.resolve(file) === path.resolve(TOKENS_PATH)) continue
      const content = readFileSync(file, 'utf8')
      if (/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/.test(content)) {
        offenders.push(path.relative(SRC_ROOT, file))
      }
    }
    expect(offenders).toEqual([])
  })

  it('defines every non-Element custom property it references', () => {
    const files = walk(SRC_ROOT)
    const defined = new Set<string>()
    const definitionPattern = /(--[\w-]+)\s*:/g
    for (const file of files) {
      const content = readFileSync(file, 'utf8')
      for (const match of content.matchAll(definitionPattern)) defined.add(match[1]!)
    }

    const offenders: string[] = []
    for (const file of files) {
      if (file === TOKENS_PATH) continue
      const content = readFileSync(file, 'utf8')
      for (const match of content.matchAll(/var\((--[\w-]+)/g)) {
        const name = match[1]!
        if (name.startsWith('--el-')) continue
        if (!defined.has(name)) offenders.push(`${path.relative(SRC_ROOT, file)} → ${name}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('meets text and status contrast thresholds in both surface themes', () => {
    const admin = parseTokenBlock(':root:root {')
    const publicTheme = {
      ...admin,
      ...parseTokenBlock(":root:root[data-surface='public'] {"),
    }

    for (const [themeName, theme] of [
      ['admin', admin],
      ['public', publicTheme],
    ] as const) {
      for (const textToken of ['--color-text', '--color-text-secondary', '--color-text-muted']) {
        for (const bgToken of ['--color-surface', '--color-page-bg']) {
          const ratio = contrast(theme[textToken]!, theme[bgToken]!)
          expect(ratio, `${themeName}: ${textToken} on ${bgToken}`).toBeGreaterThanOrEqual(4.5)
        }
      }
      expect(contrast(theme['--color-on-brand']!, theme['--color-brand']!)).toBeGreaterThanOrEqual(
        4.5,
      )
    }

    for (const tone of ['positive', 'info', 'active', 'attention', 'critical', 'neutral']) {
      const ratio = contrast(admin[`--tone-${tone}-fg`]!, admin[`--tone-${tone}-bg`]!)
      expect(ratio, `tone ${tone} 前景/背景`).toBeGreaterThanOrEqual(4.5)
    }
  })
})
