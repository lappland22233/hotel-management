/*
 * Little Days 文档构建模块（Vite 适配层）。
 *
 * 职责：游戏原本是一个 index.html + 一串 <script src> 的静态页面，直接放在 SPA 里加载会
 *       因为相对路径和脚本执行顺序出问题。这里把 index.html 当成字符串引入，
 *       用 Vite 的 import.meta.glob 在构建期收集同目录下的 js/css/svg 与 rooms 房间图，
 *       把 HTML 里的 src/href 替换成打包后的带 hash 资源地址，再注入房间图地址表。
 * 输入：无（全部在模块加载期由打包器静态解析）。
 * 输出：gameDocument() 返回一段可直接写入 iframe srcdoc 的完整 HTML 字符串。
 * 副作用：模块加载时即触发 glob（eager: true），会在构建产物里生成对应的资源 URL。
 */
// 以原始文本（?raw）方式导入同目录的 index.html，得到游戏外壳页面的 HTML 源码字符串。
import page from './index.html?raw'

// 原版使用相对路径及有执行顺序的经典脚本。保留文档结构，交给 Vite 生成资源地址。
// 构建期扫描当前目录下所有 .js/.css/.svg 文件；eager 表示立即解析成静态映射（不再返回异步 import 函数）。
// query '?url&no-inline' 让它返回资源 URL 而不是模块本身，并强制 no-inline，保证 URL 稳定可用于字符串替换。
// import 'default' 指定取默认导出，即 URL 字符串本身。
const files = import.meta.glob<string>('./*.{js,css,svg}', {
  // 立即求值：模块加载完就能拿到 { 相对路径: 资源 URL } 的普通对象，方便同步拼装 HTML。
  eager: true,
  // 只取资源地址，且禁止内联成 base64，避免把体积大的脚本塞进 HTML 字符串。
  query: '?url&no-inline',
  // glob 结果为模块命名空间，这里声明只要 default 导出（即 URL 字符串）。
  import: 'default',
})
// 同样以 URL 方式收集 rooms 子目录下的所有 webp 房间背景图（背景图较多，单独用一个 glob）。
const rooms = import.meta.glob<string>('./rooms/*.webp', {
  // 立即求值，得到静态映射对象。
  eager: true,
  // 只取 URL；房间图允许内联策略交给 Vite 默认行为。
  query: '?url',
  // 只取默认导出（URL 字符串）。
  import: 'default',
})
// 把 glob 结果从 { './rooms/japan-sunrise.webp': url } 转换为 { 'japan-sunrise': url }。
// scene.js 里就是按 '风格-时段' 这种键（例如 japan-night）去 window.roomImages 查背景图的。
const images = Object.fromEntries(
  // 遍历每个房间图条目，把相对路径裁成纯键名：切掉前缀 './rooms/' 与后缀 '.webp'。
  Object.entries(rooms).map(([path, url]) => [path.slice('./rooms/'.length, -'.webp'.length), url]),
)

// 生成最终可用的游戏 HTML 文档。
// 返回值：字符串形式的完整 HTML（已把资源地址替换为打包产物地址，并在 head 末尾注入房间图映射）。
// 副作用：无（纯字符串处理；若资源缺失会抛错）。
export function gameDocument(): string {
  // 用正则匹配 HTML 中所有 src="..." 与 href="..."，回调里逐个替换成 Vite 产出的 URL。
  // 之所以要替换：原始 HTML 写的是 './engine.js' 这类同目录相对路径，打包后文件名会带 hash。
  const html = page.replace(/(src|href)="([^"]+)"/g, (_, attr: string, path: string) => {
    // 按同样的 './' 前缀去 files 映射里查对应资源 URL。
    const url = files['./' + path]
    // 查不到说明 HTML 引用了不存在的文件（或文件类型不在 glob 范围内），立即报错避免白屏难排查。
    if (!url) throw new Error('游戏资源缺失：' + path)
    // 用打包后的真实地址重建该属性，保留原属性名（src 或 href）。
    return `${attr}="${url}"`
  })
  // 在 </head> 之前插入一段内联脚本，把房间图映射挂到 window.roomImages 上供 scene.js 读取。
  // 用函数形式的 replace，避免替换串里的 $ 等字符被当成特殊替换模式。
  return html.replace(
    // 定位 head 结束标签作为注入点。
    '</head>',
    // 注入 <script> 并保留 </head>，其中 roomImages 以 JSON 形式序列化，确保路径里的特殊字符安全。
    () => `<script>window.roomImages=${JSON.stringify(images)}</script></head>`,
  )
}
