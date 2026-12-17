/* global window, document, Blob, DecompressionStream, Image, URL, TextDecoder, indexedDB */
/* Optional artwork packs. File contents never leave the browser. */
// 上方英文注释：可选的美术包导入功能，文件内容永远不会离开浏览器（全部在本地解析，不上传）。
// 本模块负责：识别用户拖入的图片/旧版 ZIP、必要时拆分五人合图、解码成 Image 并存入 IndexedDB，
// 供 scene.js 通过 window.ArtPack.get(key) 取用（有自定义图就替换内置像素画）。
;(() => {
  // IIFE：解析器、缓存都私有，只导出 window.ArtPack。
  'use strict'
  // 严格模式，避免解析过程中出现隐式全局变量。
  // 五个角色在文件名/键名里使用的英文 id，顺序必须与 engine.js 的 NAMES 一致。
  const characters = ['gemini', 'gpt', 'grok', 'claude', 'deepseek']
  // 中文风格名 → 内部风格 id，用于识别文件名里出现“日式现代”这类中文描述。
  const styles = { 欧洲中世纪: 'europe', 日式现代: 'japan', 美式科技: 'tech' }
  // 中文时段名 → 内部时段 id，用于识别文件名里的“日出/中午/下午/夜晚”。
  const periods = { 日出: 'sunrise', 中午: 'noon', 下午: 'afternoon', 夜晚: 'night' }
  // 中文道具名 → 内部 sprite 名；这些是商店/库存里可被替换的图片素材。
  const products = {
    // 美元钞票图标。
    美元: 'dollar',
    // 一罐 token。
    一罐token: 'token-jar',
    // 一大袋 token。
    一大袋token: 'token-bag',
    // 一集装箱 token。
    一集装箱token: 'token-container',
    // 绿宝石兑换示意图。
    绿宝石交易: 'exchange-emerald',
    // 钻石兑换示意图。
    钻石交易: 'exchange-diamond',
    // 源石兑换示意图。
    源石交易: 'exchange-origin',
  }
  // 所有“合法素材键”的集合：导入时用它判断文件名是否可识别（避免把无关图片塞进库）。
  const keys = new Set([
    // 先放入全部道具键。
    ...Object.values(products),
    // 再放入五个角色键（带 character- 前缀，与 scene.js 的 charArt 保持一致）。
    ...characters.map((name) => 'character-' + name),
  ])
  // 再把 3 种风格 × 4 个时段 = 12 个房间背景键加进来。
  for (const theme of Object.values(styles)) {
    // 内层遍历时段，拼出 'japan-sunrise' 这类键。
    for (const time of Object.values(periods)) keys.add(theme + '-' + time)
  }
  // 已解码的图片缓存：键 → HTMLImageElement。
  const images = new Map()
  // 旧命名兼容表：scene.js 里可能用 'jar'/'bag'/'container' 这种短名去查。
  const aliases = { jar: 'token-jar', bag: 'token-bag', container: 'token-container' }
  // 1MB 的字节数，下面的体积上限都以它为基准。
  const MB = 1024 * 1024

  // 根据文件名推断它属于哪个素材键。
  // 参数 path：文件名或 ZIP 内路径；返回值：素材键字符串，或 null 表示无法识别/应忽略。
  function identify(path) {
    // 取路径最后一段（同时兼容 / 和 \ 两种分隔符）。
    const basename = path.split(/[\\/]/).pop()
    // 以点开头的隐藏文件、没有扩展名、或不是图片扩展名的，一律忽略。
    if (!basename || basename.startsWith('.') || !/\.(png|jpe?g|webp)$/i.test(basename)) return null
    // 把文件名规范成“可匹配的名字”。
    const name = basename
      // 转小写，忽略大小写差异。
      .toLowerCase()
      // 去掉扩展名。
      .replace(/\.[^.]+$/, '')
      // 去掉所有空白字符。
      .replace(/\s+/g, '')
      // 去掉开头的序号前缀，例如 "01-"、"12_"、"3."、"4、"。
      .replace(/^\d+[-_.、]+/, '')
      // 去掉结尾的括号序号，例如 "(1)" 或 "（2）"（重复下载产生的副本）。
      .replace(/[(（]\d+[)）]$/, '')
    // 规范后的名字正好是合法键（例如 japan-sunrise）：直接采用。
    if (keys.has(name)) return name
    // 只是角色英文名（gemini 等）：补上 character- 前缀。
    if (characters.includes(name)) return 'character-' + name
    // 文件名带“示例”的是说明用图，不当素材。
    if (name.includes('示例')) return null
    // 名字含“5位角色”或同时含五个角色名的，视为“五人合图”，交给 splitSheet 拆分。
    if (name.includes('5位角色') || characters.every((n) => name.includes(n))) return 'sheet'
    // 中文道具名直接映射（hasOwn 防止命中 Object.prototype 上的键）。
    if (Object.hasOwn(products, name)) return products[name]
    // 在名字里找中文风格关键词（例如 "日式现代-夜晚"）。
    const theme = Object.keys(styles).find((k) => name.includes(k))
    // 在名字里找中文时段关键词。
    const time = Object.keys(periods).find((k) => name.includes(k))
    // 风格与时段都识别到才生成背景键，否则放弃。
    return theme && time ? styles[theme] + '-' + periods[time] : null
  }

  // Only extract recognized images. Ignore application code and directory paths.
  // 异步生成器：从 ZIP 压缩包里逐个提取“可识别的图片”并以 [键, Blob] 产出；其余文件直接跳过。
  // 参数 file：用户选择的 .zip 文件（Browser File 对象）。
  async function* zipImages(file) {
    // 整个包超过 256MB 就拒绝（解压后可能撑爆内存）。
    if (file.size > 256 * MB) throw Error('压缩包太大，请先解压后选择图片。')
    // 一次性读进内存，用 DataView 做二进制解析（ZIP 是 little-endian 格式）。
    const data = new DataView(await file.arrayBuffer())
    // 读 16 位无符号小端整数的辅助函数（偏移量）。
    const u16 = (offset) => data.getUint16(offset, true)
    // 读 32 位无符号小端整数的辅助函数。
    const u32 = (offset) => data.getUint32(offset, true)
    // 从文件末尾附近开始向前找 ZIP 的 “End Of Central Directory” 记录（可能带注释，所以长度不固定）。
    let end = data.byteLength - 22
    // 最多往前找 65535 字节（ZIP 注释的最大长度）。
    const min = Math.max(0, end - 65535)
    // 逐字节回退，直到同时满足：签名 0x06054b50（EOCD）且“记录长度 + 注释长度”正好等于文件大小。
    while (end >= min && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== data.byteLength))
      // 回退一个字节继续找。
      end--
    // 找到起点之外说明这不是合法 ZIP（或已损坏）。
    if (end < min) throw Error('未能打开 ZIP，请先解压后选择图片。')
    // ptr = 中央目录起始偏移（EOCD +16 处）；total 累计解压后总字节数，用于限制总量。
    let ptr = u32(end + 16),
      total = 0
    // 中央目录里记录的条目数量（EOCD +10 处）。
    const count = u16(end + 10)
    // 逐条目解析中央目录（中央目录包含所有文件的名字、压缩方式、偏移等元信息）。
    for (let i = 0; i < count; i++) {
      // 每条记录必须以 0x02014b50（中央目录文件头）开头，否则说明结构异常。
      if (u32(ptr) !== 0x02014b50) throw Error('请先解压 ZIP 再选择图片。')
      // 通用标志位（含“是否加密”“UTF-8 文件名”等）与压缩方法（0=存储，8=deflate）。
      const flags = u16(ptr + 8),
        method = u16(ptr + 10)
      // 压缩后大小与解压后大小。
      const packed = u32(ptr + 20),
        size = u32(ptr + 24)
      // 文件名字节长度，以及该文件本地头在包内的偏移。
      const nameLength = u16(ptr + 28),
        local = u32(ptr + 42)
      // 取出文件名的原始字节（从记录头 46 字节之后开始）。
      const bytes = new Uint8Array(data.buffer, ptr + 46, nameLength)
      // 跳过本条目：46 字节固定头 + 文件名 + 扩展字段 + 注释字段。
      ptr += 46 + nameLength + u16(ptr + 30) + u16(ptr + 32)
      // 先按 UTF-8 解码文件名。
      let name = new TextDecoder().decode(bytes)
      // 若标志位没声明 UTF-8（2048）却出现替换字符，说明是 GBK 文件名，改用 gbk 重新解码。
      if (!(flags & 2048) && name.includes('\ufffd')) name = new TextDecoder('gbk').decode(bytes)
      // 识别该文件是否是我们需要的素材。
      const key = identify(name)
      // 无法识别，或来自 macOS 打包产生的 __MACOSX 目录，直接跳过。
      if (!key || name.includes('__MACOSX/')) continue
      // 加密文件（flags&1）、非常规压缩方法、或本地头签名不是 0x04034b50 时，拒绝继续。
      if (flags & 1 || ![0, 8].includes(method) || u32(local) !== 0x04034b50)
        throw Error('请先解压 ZIP 再选择图片。')
      // 累计解压后总大小。
      total += size
      // 单张超过 32MB 或总量超过 256MB 都拒绝，防止内存被打爆。
      if (size > 32 * MB || total > 256 * MB) throw Error('图片太大，请分批导入。')
      // 计算真正的数据起始位置：本地头 30 字节 + 文件名长度 + 扩展字段长度。
      const pos = local + 30 + u16(local + 26) + u16(local + 28)
      // 用 Blob 包住这段压缩数据（不复制，零拷贝切片）。
      const source = new Blob([new Uint8Array(data.buffer, pos, packed)])
      // method=0（直接存储，未压缩）：直接产出。
      if (!method) {
        // 产出 [素材键, 图片 Blob]。
        yield [key, source]
        // 继续处理下一个条目。
        continue
      }
      // 声明解压流（deflate-raw 对应 ZIP 的 method=8）。
      let stream
      try {
        // 某些浏览器不支持 DecompressionStream 会在此抛错。
        stream = new DecompressionStream('deflate-raw')
      } catch {
        // 给出可操作的提示：先解压再用图片。
        throw Error('当前浏览器不支持直接解压，请先解压后选择图片。')
      }
      // 把 Blob 的字节流接进解压流，并拿到 reader 逐块读取。
      const reader = source.stream().pipeThrough(stream).getReader()
      // 存放解压后的各块数据。
      const chunks = []
      // 实际解压出的总字节数（用于校验）。
      let actual = 0
      // 循环读取直到流结束。
      for (;;) {
        // 读一块。
        const { value, done } = await reader.read()
        // 读完就退出。
        if (done) break
        // 累计实际字节数。
        actual += value.byteLength
        // 解压结果超过声明的原始大小：可能是 zip 炸弹，立刻中止。
        if (actual > size) {
          // 取消流，释放资源。
          await reader.cancel()
          // 报错提示。
          throw Error('图片解压失败。')
        }
        // 收集这一块。
        chunks.push(value)
      }
      // 最终长度必须与中央目录声明的一致，否则数据被截断/损坏。
      if (actual !== size) throw Error('图片解压失败。')
      // 把解压后的块拼成一个 Blob 产出。
      yield [key, new Blob(chunks)]
    }
  }

  // 把一个图片 Blob 解码成可绘制的 HTMLImageElement。
  // 参数 blob：图片数据；返回值：已解码的 Image。
  // 副作用：创建并（成功时）保留一个 objectURL，失败时立即回收。
  async function decode(blob) {
    // 创建图片对象。
    const image = new Image()
    // 用临时 objectURL 指向 Blob（浏览器只能通过 URL 加载 Blob 图片）。
    image.src = URL.createObjectURL(blob)
    try {
      // 等待解码完成（比 onload 更彻底，能确保像素可用）。
      await image.decode()
      // 分辨率超过 3200 万像素（例如 8000×4000）则拒绝，避免占用过多显存。
      if (image.naturalWidth * image.naturalHeight > 32e6) throw Error('图片分辨率过高。')
      // 解码成功，返回图片（其 src 是 objectURL，由调用方负责最终回收）。
      return image
    } catch (err) {
      // 解码失败：回收刚创建的 objectURL，防止内存泄漏。
      URL.revokeObjectURL(image.src)
      // 把原始错误继续抛给上层处理。
      throw err
    }
  }

  // A sheet has five portraits from left to right. Snap approximate fifths to
  // gaps in the alpha channel, so unevenly spaced portraits are kept intact.
  // 把一张“五人横向合图”拆成 5 张单独立绘。
  // 参数 sheet：已解码的合图 Image；返回值：[[ 'character-xxx', Blob ], ...] 共 5 项。
  // 算法：按列统计不透明像素数量，在理论 1/5 分界附近找“最空”的一列作为切分线，再按内容包围盒裁剪。
  async function splitSheet(sheet) {
    // 创建离屏 canvas 承载合图像素。
    const canvas = document.createElement('canvas')
    // 缩放比例：限制长边 4096、高 2048，避免超大图占用过多内存（只缩不放）。
    const scale = Math.min(1, 4096 / sheet.width, 2048 / sheet.height)
    // 缩放后的宽（四舍五入到整数像素）。
    const w = (canvas.width = Math.round(sheet.width * scale))
    // 缩放后的高。
    const h = (canvas.height = Math.round(sheet.height * scale))
    // 合法性校验：太窄/太扁/不是横向（宽必须大于高）都判定为不是五人合图。
    if (w < 50 || h < 10 || w <= h) throw Error('需要横向排列的五人合图。')
    // 取上下文，并声明会频繁读取像素（让浏览器选择更合适的后端）。
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    // 把原图按缩放尺寸画上去。
    ctx.drawImage(sheet, 0, 0, w, h)
    // 一次性读出全部像素；data 是 RGBA 连续字节数组。
    const frame = ctx.getImageData(0, 0, w, h),
      rgba = frame.data
    // Some copies have a flat matte. Only remove pixels connected to an edge
    // with a matching color, preserving white or black costume details.
    // 取四个角的颜色（常用于检测纯色底板/背景垫色）。
    const corners = [0, w - 1, w * (h - 1), w * h - 1].map((i) => rgba.slice(i * 4, i * 4 + 4))
    // 判断颜色 (r,g,b) 是否接近角点色 c（曼哈顿距离 < 60，容忍压缩噪点）。
    const near = (r, g, b, c) => Math.abs(r - c[0]) + Math.abs(g - c[1]) + Math.abs(b - c[2]) < 60
    // 找一个“底板色”：必须不透明（alpha>240），且四个角里至少 3 个与它相近（说明是整片背景）。
    const matte = corners.find(
      (c) =>
        c[3] > 240 && corners.filter((p) => p[3] > 240 && near(p[0], p[1], p[2], c)).length >= 3,
    )
    // 找到底板色才需要抠背景。
    if (matte) {
      // 用一维数组当队列，存放待扩散的像素下标（BFS 洪水填充）。
      const queue = new Uint32Array(w * h)
      // 队列长度（也是已入队数量）。
      let n = 0
      // 尝试把一个像素标记为背景：与底板色接近且当前不透明，就置为全透明并入队。
      const visit = (i) => {
        // 该像素 alpha 的字节下标。
        const k = 4 * i
        // 条件：原本不透明 + 颜色接近底板色。
        if (rgba[k + 3] && near(rgba[k], rgba[k + 1], rgba[k + 2], matte)) {
          // 把 alpha 置 0（挖空）。
          rgba[k + 3] = 0
          // 入队，稍后从它继续向四周扩散。
          queue[n++] = i
        }
      }
      // 从上下两条边开始（只处理与边缘连通的背景，避免抠掉角色身上的白色/黑色细节）。
      for (let x = 0; x < w; x++) {
        // 顶边第 x 个像素。
        visit(x)
        // 底边第 x 个像素。
        visit(x + (h - 1) * w)
      }
      // 再从左右两条边开始。
      for (let y = 0; y < h; y++) {
        // 左边第 y 行。
        visit(y * w)
        // 右边第 y 行。
        visit(y * w + w - 1)
      }
      // BFS 扩散：n 会随着 visit 不断增长，所以边界用动态的 n。
      for (let j = 0; j < n; j++) {
        // 取当前像素下标。
        const i = queue[j]
        // 向左扩散（i % w 非 0 才不会跨行）。
        if (i % w) visit(i - 1)
        // 向右扩散（(i+1) % w 非 0 才不会跨行）。
        if ((i + 1) % w) visit(i + 1)
        // 向上扩散（i >= w 才不在第一行）。
        if (i >= w) visit(i - w)
        // 向下扩散（i < w*(h-1) 才不在最后一行）。
        if (i < w * (h - 1)) visit(i + w)
      }
      // 把处理后的像素写回 canvas。
      ctx.putImageData(frame, 0, 0)
    }
    // 统计每一列的不透明像素数量，作为“这一列有多少内容”的权重。
    const weights = new Uint32Array(w)
    // 遍历所有像素，累加到对应列。
    for (let i = 0; i < w * h; i++) if (rgba[i * 4 + 3] > 100) weights[i % w]++
    // 切分线数组，第一段从 0 开始。
    const edges = [0]
    // 计算 4 条内部切分线（第 5 段自动以 w 结尾）。
    for (let i = 1; i <= 4; i++) {
      // 理论切分位置：把宽度五等分。
      const center = Math.round((i * w) / 5),
        // 允许在 ±6.5% 宽度内寻找最空的一列。
        limit = Math.round(w * 0.065)
      // 记录当前最优（最小）分数。
      let best = Infinity,
        // 当前最优切分 x（默认就是理论位置）。
        edge = center
      // 在容许范围内扫描候选列。
      for (let x = center - limit; x <= center + limit; x++) {
        // 分数 = 该列及左右邻列的内容量 + 偏离理论位置的惩罚（距离越远惩罚越大）。
        // 惩罚项 (|center-x| * h)/w 把距离折算成“等效内容像素”，防止切得过偏。
        const score = weights[x - 1] + weights[x] + weights[x + 1] + (Math.abs(center - x) * h) / w
        // 找到更小的分数就更新。
        if (score < best) {
          // 记录新的切分位置。
          edge = x
          // 记录新的最优分数。
          best = score
        }
      }
      // 把这一条切分线加入数组。
      edges.push(edge)
    }
    // 最后一条边界就是图片右边缘。
    edges.push(w)
    // 存放 5 张裁好的立绘。
    const parts = []
    // 逐段裁剪。
    for (let i = 0; i < 5; i++) {
      // 内容包围盒：left/right 是 x 范围，top/bottom 是 y 范围（初始为反向极值）。
      let left = w,
        // 右边界初始化为 -1 表示还没找到内容。
        right = -1,
        // 上边界。
        top = h,
        // 下边界。
        bottom = -1
      // 在这一段的列范围内扫描。
      for (let x = edges[i]; x < edges[i + 1]; x++) {
        // 内容太少的列（<2 个不透明像素）直接跳过，加速。
        if (weights[x] < 2) continue
        // 逐行扫描该列。
        for (let y = 0; y < h; y++) {
          // 透明像素不参与包围盒计算。
          if (rgba[(y * w + x) * 4 + 3] < 100) continue
          // 更新左边界。
          left = Math.min(left, x)
          // 更新右边界。
          right = Math.max(right, x)
          // 更新上边界。
          top = Math.min(top, y)
          // 更新下边界。
          bottom = Math.max(bottom, y)
        }
      }
      // 包围盒太小说明这一段是空的（没识别到人），整张图判定为不合格。
      if (right - left < 3 || bottom - top < 4) throw Error('合图中未识别到五位角色。')
      // 创建单张立绘的 canvas。
      const crop = document.createElement('canvas')
      // 宽度 = 包围盒宽 + 1（包含两端）。
      crop.width = right - left + 1
      // 高度同理。
      crop.height = bottom - top + 1
      // 把原图按负偏移画进来，相当于裁出包围盒区域。
      crop.getContext('2d').drawImage(canvas, -left, -top)
      // 编码成 PNG Blob 并配对角色键，加入结果（toBlob 是异步回调，用 Promise 包一层）。
      parts.push([
        // 角色键名。
        'character-' + characters[i],
        // 等待编码完成。
        await new Promise((resolve) => crop.toBlob(resolve)),
      ])
    }
    // 返回 5 段结果。
    return parts
  }

  // IndexedDB 连接句柄，null 表示不可用（隐私模式/被禁用）。
  let db = null
  // 一个“就绪”Promise：模块加载时就开始打开数据库并预读已保存的图片，导入/清除前都要 await 它。
  const ready = (async () => {
    try {
      // 打开（或创建）版本 1 的数据库。
      db = await new Promise((resolve, reject) => {
        // 打开名为 little-days-artpack 的库。
        const request = indexedDB.open('little-days-artpack', 1)
        // 首次创建或版本升级时，建一个名为 art 的对象仓库。
        request.onupgradeneeded = () => request.result.createObjectStore('art')
        // 打开失败或被其它标签页阻塞时，以同一个错误 reject。
        request.onerror = request.onblocked = () => reject(request.error)
        // 成功时把 IDBDatabase 交出去。
        request.onsuccess = () => resolve(request.result)
      })
      // 开一个只读事务并取 art 仓库。
      const store = db.transaction('art').objectStore('art')
      // 并发读取所有已知素材键对应的已保存图片。
      await Promise.all(
        // 遍历全部合法键。
        [...keys].map(
          // 每个键包一个 Promise（单个键失败不影响其它键）。
          (key) =>
            new Promise((resolve) => {
              // 发起读取请求。
              const req = store.get(key)
              // 读取失败也当作“没有这张图”，继续用内置素材。
              req.onerror = () => resolve()
              // 读取成功：把 Blob 解码成 Image 存入缓存。
              req.onsuccess = async () => {
                try {
                  // 有记录才解码（记录内容是 Blob）。
                  if (req.result) images.set(key, await decode(req.result))
                } catch {
                  /* keep built-in artwork for an unreadable record */
                  // 上面这行英文注释意为：记录损坏时保留内置美术，不做任何处理。
                }
                // 无论成功失败都结束这个键的等待。
                resolve()
              }
            }),
        ),
      )
    } catch {
      // 整个 IndexedDB 不可用（隐私模式常见）：降级为“本次打开期间有效”，db 置空。
      db = null
    }
  })()
  // 把变更持久化到 IndexedDB。
  // 参数 changes：要写入的 [键, Blob] 集合；传 null 表示清空整个仓库。
  // 返回值：true 表示事务提交成功，false 表示不可用或失败。
  async function persist(changes) {
    // 数据库不可用就没法持久化。
    if (!db) return false
    try {
      // 用一个 Promise 把 IDB 事务的回调风格包起来。
      return await new Promise((resolve) => {
        // 开读写事务并取仓库。
        const tx = db.transaction('art', 'readwrite'),
          store = tx.objectStore('art')
        // 事务提交成功 → 返回 true。
        tx.oncomplete = () => resolve(true)
        // 事务中止/失败 → 返回 false。
        tx.onabort = () => resolve(false)
        // 有变更就逐条 put（键值对写入/覆盖）。
        if (changes) {
          // 遍历 [key, blob] 并写入。
          for (const [key, blob] of changes) store.put(blob, key)
        // 没有变更表示“清空”：调用 clear 删除全部记录。
        } else store.clear()
      })
    } catch {
      // 事务创建失败等异常也视为未持久化。
      return false
    }
  }
  // 导入一批文件（图片或 ZIP）。
  // 参数 files：用户选择的 File 列表。
  // 返回值：{ count, total, persisted, skipped, message }，用于界面提示。
  // 副作用：解码图片、更新 images 缓存、写 IndexedDB。
  async function install(files) {
    // 先等数据库就绪（这样才知道哪些已有图片需要回收）。
    await ready
    // incoming：本次待安装的素材（键 → Blob）；valid：最终成功解码并可持久化的素材。
    const incoming = new Map(),
      // 成功处理的素材（会被写库）。
      valid = new Map()
    // 被跳过的文件数。
    let skipped = 0,
      // 最近一次错误信息（用于给用户看具体原因）。
      issue = ''
    // 逐个处理用户选中的文件。
    for (const file of files) {
      try {
        // ZIP 包：用生成器逐个提取内部图片。
        if (/\.zip$/i.test(file.name)) {
          // 遍历包内每个可识别条目并存入 incoming。
          for await (const [key, blob] of zipImages(file)) incoming.set(key, blob)
        // 普通图片文件。
        } else {
          // 识别文件名。
          const key = identify(file.name)
          // 能识别且不超过 32MB：接受。
          if (key && file.size <= 32 * MB) incoming.set(key, file)
          // 其它情况计入跳过数。
          else skipped++
        }
      } catch (error) {
        // 单个文件解析失败：计入跳过并记录原因，不影响其它文件。
        skipped++
        // 记录错误信息（最后一次为准）。
        issue = error.message
      }
    }
    // 收到了五人合图：先拆成 5 张单独立绘。
    if (incoming.has('sheet')) {
      // 声明合图 Image（用于 finally 里回收 objectURL）。
      let sheet
      try {
        // 解码合图。
        sheet = await decode(incoming.get('sheet'))
        // 拆分后逐张加入 incoming，但不要覆盖用户单独提供的立绘。
        for (const [key, blob] of await splitSheet(sheet))
          // 只有 incoming 里还没有该角色时才用拆分结果。
          if (!incoming.has(key)) incoming.set(key, blob)
      } catch (error) {
        // 拆分失败：计入跳过并记录原因。
        skipped++
        // 记录原因。
        issue = error.message
      } finally {
        // 成功解码过才需要回收 objectURL。
        if (sheet) URL.revokeObjectURL(sheet.src)
        // 合图本身不作为素材保留，从待安装列表移除。
        incoming.delete('sheet')
      }
    }
    // 逐张解码并安装。
    for (const [key, blob] of incoming) {
      try {
        // 解码为可绘制的 Image。
        const image = await decode(blob)
        // 若该键已有旧图（可能来自 IndexedDB），先回收它的 objectURL 防止泄漏。
        if (images.has(key)) URL.revokeObjectURL(images.get(key).src)
        // 更新缓存：scene.js 下次查询就会用新图。
        images.set(key, image)
        // 记录到 valid，稍后统一写库。
        valid.set(key, blob)
      } catch {
        // 解码失败的图片不计入成功数。
        skipped++
      }
    }
    // 本次成功安装的数量。
    const count = valid.size,
      // 当前素材总量（用于界面显示“共 N 张”）。
      total = images.size
    // 有成功项才写库；没有则不触碰数据库。
    const persisted = count ? await persist(valid) : false
    // 拼装给用户看的提示文案。
    const message = count
      // 成功分支：报告导入数量，并附上跳过数与持久化结果。
      ? '已导入 ' +
        count +
        ' 张图片' +
        (skipped ? '，跳过 ' + skipped + ' 个文件' : '') +
        (persisted ? '。' : '。浏览器无法保存图片，本次打开期间可用。')
      // 全失败：优先显示具体错误，否则给出通用提示（说明命名要求）。
      : issue || '未找到可用素材。请保留原文件名，选择图片或旧版游戏 ZIP。'
    // 返回结构化结果供界面使用。
    return { count, total, persisted, skipped, message }
  }
  // 清除所有自定义素材，恢复内置画面。
  // 返回值：{ persisted, message } 供界面提示。
  async function clear() {
    // 等数据库就绪，确保能真正删掉持久化记录。
    await ready
    // 回收所有已解码图片的 objectURL。
    for (const image of images.values()) URL.revokeObjectURL(image.src)
    // 清空内存缓存，scene.js 将回退到内置像素画。
    images.clear()
    // 清空 IndexedDB 中的记录（参数 null 表示 clear）。
    const persisted = await persist(null)
    // 返回提示信息（区分是否成功持久化）。
    return {
      // 是否写库成功。
      persisted,
      // 不同结果给不同文案。
      message: persisted ? '已恢复内置画面。' : '本次已恢复内置画面，浏览器未能保存此设置。',
    }
  }
  // 对外接口：暴露就绪 Promise、导入、清除与查询能力。
  window.ArtPack = {
    // 就绪 Promise：外部可以 await 它再查询，避免读到还没加载完的库。
    ready,
    // 导入入口（对外叫 import，内部实现是 install）。
    import: install,
    // 清除自定义素材。
    clear,
    // 按素材键取图片；支持 jar/bag/container 这类旧短名。
    get(key) {
      // 先用 aliases 归一化键名，取不到则返回 null（调用方据此回退内置素材）。
      return images.get(aliases[key] || key) || null
    },
    // 只读属性：当前已安装的自定义图片数量。
    get count() {
      // 返回缓存大小。
      return images.size
    },
  }
  // IIFE 结束。
})()
