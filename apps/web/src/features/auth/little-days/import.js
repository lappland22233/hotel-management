/* global window, document, Blob, DecompressionStream, Image, URL, TextDecoder, indexedDB */
/* Optional artwork packs. File contents never leave the browser. */
;(() => {
  'use strict'
  const characters = ['gemini', 'gpt', 'grok', 'claude', 'deepseek']
  const styles = { 欧洲中世纪: 'europe', 日式现代: 'japan', 美式科技: 'tech' }
  const periods = { 日出: 'sunrise', 中午: 'noon', 下午: 'afternoon', 夜晚: 'night' }
  const products = {
    美元: 'dollar',
    一罐token: 'token-jar',
    一大袋token: 'token-bag',
    一集装箱token: 'token-container',
    绿宝石交易: 'exchange-emerald',
    钻石交易: 'exchange-diamond',
    源石交易: 'exchange-origin',
  }
  const keys = new Set([
    ...Object.values(products),
    ...characters.map((name) => 'character-' + name),
  ])
  for (const theme of Object.values(styles)) {
    for (const time of Object.values(periods)) keys.add(theme + '-' + time)
  }
  const images = new Map()
  const aliases = { jar: 'token-jar', bag: 'token-bag', container: 'token-container' }
  const MB = 1024 * 1024

  function identify(path) {
    const basename = path.split(/[\\/]/).pop()
    if (!basename || basename.startsWith('.') || !/\.(png|jpe?g|webp)$/i.test(basename)) return null
    const name = basename
      .toLowerCase()
      .replace(/\.[^.]+$/, '')
      .replace(/\s+/g, '')
      .replace(/^\d+[-_.、]+/, '')
      .replace(/[(（]\d+[)）]$/, '')
    if (keys.has(name)) return name
    if (characters.includes(name)) return 'character-' + name
    if (name.includes('示例')) return null
    if (name.includes('5位角色') || characters.every((n) => name.includes(n))) return 'sheet'
    if (Object.hasOwn(products, name)) return products[name]
    const theme = Object.keys(styles).find((k) => name.includes(k))
    const time = Object.keys(periods).find((k) => name.includes(k))
    return theme && time ? styles[theme] + '-' + periods[time] : null
  }

  // Only extract recognized images. Ignore application code and directory paths.
  async function* zipImages(file) {
    if (file.size > 256 * MB) throw Error('压缩包太大，请先解压后选择图片。')
    const data = new DataView(await file.arrayBuffer())
    const u16 = (offset) => data.getUint16(offset, true)
    const u32 = (offset) => data.getUint32(offset, true)
    let end = data.byteLength - 22
    const min = Math.max(0, end - 65535)
    while (end >= min && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== data.byteLength))
      end--
    if (end < min) throw Error('未能打开 ZIP，请先解压后选择图片。')
    let ptr = u32(end + 16),
      total = 0
    const count = u16(end + 10)
    for (let i = 0; i < count; i++) {
      if (u32(ptr) !== 0x02014b50) throw Error('请先解压 ZIP 再选择图片。')
      const flags = u16(ptr + 8),
        method = u16(ptr + 10)
      const packed = u32(ptr + 20),
        size = u32(ptr + 24)
      const nameLength = u16(ptr + 28),
        local = u32(ptr + 42)
      const bytes = new Uint8Array(data.buffer, ptr + 46, nameLength)
      ptr += 46 + nameLength + u16(ptr + 30) + u16(ptr + 32)
      let name = new TextDecoder().decode(bytes)
      if (!(flags & 2048) && name.includes('\ufffd')) name = new TextDecoder('gbk').decode(bytes)
      const key = identify(name)
      if (!key || name.includes('__MACOSX/')) continue
      if (flags & 1 || ![0, 8].includes(method) || u32(local) !== 0x04034b50)
        throw Error('请先解压 ZIP 再选择图片。')
      total += size
      if (size > 32 * MB || total > 256 * MB) throw Error('图片太大，请分批导入。')
      const pos = local + 30 + u16(local + 26) + u16(local + 28)
      const source = new Blob([new Uint8Array(data.buffer, pos, packed)])
      if (!method) {
        yield [key, source]
        continue
      }
      let stream
      try {
        stream = new DecompressionStream('deflate-raw')
      } catch {
        throw Error('当前浏览器不支持直接解压，请先解压后选择图片。')
      }
      const reader = source.stream().pipeThrough(stream).getReader()
      const chunks = []
      let actual = 0
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        actual += value.byteLength
        if (actual > size) {
          await reader.cancel()
          throw Error('图片解压失败。')
        }
        chunks.push(value)
      }
      if (actual !== size) throw Error('图片解压失败。')
      yield [key, new Blob(chunks)]
    }
  }

  async function decode(blob) {
    const image = new Image()
    image.src = URL.createObjectURL(blob)
    try {
      await image.decode()
      if (image.naturalWidth * image.naturalHeight > 32e6) throw Error('图片分辨率过高。')
      return image
    } catch (err) {
      URL.revokeObjectURL(image.src)
      throw err
    }
  }

  // A sheet has five portraits from left to right. Snap approximate fifths to
  // gaps in the alpha channel, so unevenly spaced portraits are kept intact.
  async function splitSheet(sheet) {
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 4096 / sheet.width, 2048 / sheet.height)
    const w = (canvas.width = Math.round(sheet.width * scale))
    const h = (canvas.height = Math.round(sheet.height * scale))
    if (w < 50 || h < 10 || w <= h) throw Error('需要横向排列的五人合图。')
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    ctx.drawImage(sheet, 0, 0, w, h)
    const frame = ctx.getImageData(0, 0, w, h),
      rgba = frame.data
    // Some copies have a flat matte. Only remove pixels connected to an edge
    // with a matching color, preserving white or black costume details.
    const corners = [0, w - 1, w * (h - 1), w * h - 1].map((i) => rgba.slice(i * 4, i * 4 + 4))
    const near = (r, g, b, c) => Math.abs(r - c[0]) + Math.abs(g - c[1]) + Math.abs(b - c[2]) < 60
    const matte = corners.find(
      (c) =>
        c[3] > 240 && corners.filter((p) => p[3] > 240 && near(p[0], p[1], p[2], c)).length >= 3,
    )
    if (matte) {
      const queue = new Uint32Array(w * h)
      let n = 0
      const visit = (i) => {
        const k = 4 * i
        if (rgba[k + 3] && near(rgba[k], rgba[k + 1], rgba[k + 2], matte)) {
          rgba[k + 3] = 0
          queue[n++] = i
        }
      }
      for (let x = 0; x < w; x++) {
        visit(x)
        visit(x + (h - 1) * w)
      }
      for (let y = 0; y < h; y++) {
        visit(y * w)
        visit(y * w + w - 1)
      }
      for (let j = 0; j < n; j++) {
        const i = queue[j]
        if (i % w) visit(i - 1)
        if ((i + 1) % w) visit(i + 1)
        if (i >= w) visit(i - w)
        if (i < w * (h - 1)) visit(i + w)
      }
      ctx.putImageData(frame, 0, 0)
    }
    const weights = new Uint32Array(w)
    for (let i = 0; i < w * h; i++) if (rgba[i * 4 + 3] > 100) weights[i % w]++
    const edges = [0]
    for (let i = 1; i <= 4; i++) {
      const center = Math.round((i * w) / 5),
        limit = Math.round(w * 0.065)
      let best = Infinity,
        edge = center
      for (let x = center - limit; x <= center + limit; x++) {
        const score = weights[x - 1] + weights[x] + weights[x + 1] + (Math.abs(center - x) * h) / w
        if (score < best) {
          edge = x
          best = score
        }
      }
      edges.push(edge)
    }
    edges.push(w)
    const parts = []
    for (let i = 0; i < 5; i++) {
      let left = w,
        right = -1,
        top = h,
        bottom = -1
      for (let x = edges[i]; x < edges[i + 1]; x++) {
        if (weights[x] < 2) continue
        for (let y = 0; y < h; y++) {
          if (rgba[(y * w + x) * 4 + 3] < 100) continue
          left = Math.min(left, x)
          right = Math.max(right, x)
          top = Math.min(top, y)
          bottom = Math.max(bottom, y)
        }
      }
      if (right - left < 3 || bottom - top < 4) throw Error('合图中未识别到五位角色。')
      const crop = document.createElement('canvas')
      crop.width = right - left + 1
      crop.height = bottom - top + 1
      crop.getContext('2d').drawImage(canvas, -left, -top)
      parts.push([
        'character-' + characters[i],
        await new Promise((resolve) => crop.toBlob(resolve)),
      ])
    }
    return parts
  }

  let db = null
  const ready = (async () => {
    try {
      db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('little-days-artpack', 1)
        request.onupgradeneeded = () => request.result.createObjectStore('art')
        request.onerror = request.onblocked = () => reject(request.error)
        request.onsuccess = () => resolve(request.result)
      })
      const store = db.transaction('art').objectStore('art')
      await Promise.all(
        [...keys].map(
          (key) =>
            new Promise((resolve) => {
              const req = store.get(key)
              req.onerror = () => resolve()
              req.onsuccess = async () => {
                try {
                  if (req.result) images.set(key, await decode(req.result))
                } catch {
                  /* keep built-in artwork for an unreadable record */
                }
                resolve()
              }
            }),
        ),
      )
    } catch {
      db = null
    }
  })()
  async function persist(changes) {
    if (!db) return false
    try {
      return await new Promise((resolve) => {
        const tx = db.transaction('art', 'readwrite'),
          store = tx.objectStore('art')
        tx.oncomplete = () => resolve(true)
        tx.onabort = () => resolve(false)
        if (changes) {
          for (const [key, blob] of changes) store.put(blob, key)
        } else store.clear()
      })
    } catch {
      return false
    }
  }
  async function install(files) {
    await ready
    const incoming = new Map(),
      valid = new Map()
    let skipped = 0,
      issue = ''
    for (const file of files) {
      try {
        if (/\.zip$/i.test(file.name)) {
          for await (const [key, blob] of zipImages(file)) incoming.set(key, blob)
        } else {
          const key = identify(file.name)
          if (key && file.size <= 32 * MB) incoming.set(key, file)
          else skipped++
        }
      } catch (error) {
        skipped++
        issue = error.message
      }
    }
    if (incoming.has('sheet')) {
      let sheet
      try {
        sheet = await decode(incoming.get('sheet'))
        for (const [key, blob] of await splitSheet(sheet))
          if (!incoming.has(key)) incoming.set(key, blob)
      } catch (error) {
        skipped++
        issue = error.message
      } finally {
        if (sheet) URL.revokeObjectURL(sheet.src)
        incoming.delete('sheet')
      }
    }
    for (const [key, blob] of incoming) {
      try {
        const image = await decode(blob)
        if (images.has(key)) URL.revokeObjectURL(images.get(key).src)
        images.set(key, image)
        valid.set(key, blob)
      } catch {
        skipped++
      }
    }
    const count = valid.size,
      total = images.size
    const persisted = count ? await persist(valid) : false
    const message = count
      ? '已导入 ' +
        count +
        ' 张图片' +
        (skipped ? '，跳过 ' + skipped + ' 个文件' : '') +
        (persisted ? '。' : '。浏览器无法保存图片，本次打开期间可用。')
      : issue || '未找到可用素材。请保留原文件名，选择图片或旧版游戏 ZIP。'
    return { count, total, persisted, skipped, message }
  }
  async function clear() {
    await ready
    for (const image of images.values()) URL.revokeObjectURL(image.src)
    images.clear()
    const persisted = await persist(null)
    return {
      persisted,
      message: persisted ? '已恢复内置画面。' : '本次已恢复内置画面，浏览器未能保存此设置。',
    }
  }
  window.ArtPack = {
    ready,
    import: install,
    clear,
    get(key) {
      return images.get(aliases[key] || key) || null
    },
    get count() {
      return images.size
    },
  }
})()
