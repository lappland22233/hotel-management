import page from './index.html?raw'

// 原版使用相对路径及有执行顺序的经典脚本。保留文档结构，交给 Vite 生成资源地址。
const files = import.meta.glob<string>('./*.{js,css,svg}', {
  eager: true,
  query: '?url&no-inline',
  import: 'default',
})
const rooms = import.meta.glob<string>('./rooms/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
})
const images = Object.fromEntries(
  Object.entries(rooms).map(([path, url]) => [path.slice('./rooms/'.length, -'.webp'.length), url]),
)

export function gameDocument(): string {
  const html = page.replace(/(src|href)="([^"]+)"/g, (_, attr: string, path: string) => {
    const url = files['./' + path]
    if (!url) throw new Error('游戏资源缺失：' + path)
    return `${attr}="${url}"`
  })
  return html.replace(
    '</head>',
    () => `<script>window.roomImages=${JSON.stringify(images)}</script></head>`,
  )
}
