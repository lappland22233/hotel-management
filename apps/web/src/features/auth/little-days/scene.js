/* global window, document, performance, requestAnimationFrame, cancelAnimationFrame, Image, setTimeout */
/* global ArtPack, Sprites */
/* Stage coordinates use the 16:9 artwork's 1672 x 941 design grid. */
// 上方英文注释：舞台坐标全部基于 16:9 原画的 1672×941 设计网格，所有硬编码点都是这个坐标系里的像素。
// 本文件负责“舞台”：房间背景切换、角色的行走路径与碰撞绕行、DOM 热区按钮、Canvas 逐帧绘制与特效。
;(() => {
  // IIFE：内部坐标表、绘制工具都不外泄，只导出 window.Room。
  // 设计分辨率宽（与原画一致的像素宽度）。
  const W = 1672,
    // 设计分辨率高。
    H = 941
  // 每种房间风格的关键坐标表：seats 是 5 台电脑的 x 坐标，chair 是椅面 y 坐标，beds 是 5 张床的坐标。
  // 第三个数 side=1 表示“竖放的床”（欧洲风格左侧三张），会影响绘制旋转与点击热区尺寸。
  const plans = {
    // 日式现代风格（榻榻米房间）。
    japan: {
      // 5 台电脑的横向位置（等距排列在长桌后）。
      seats: [530, 702, 877, 1055, 1236],
      // 椅面 y 坐标：角色坐下时的脚底基准线。
      chair: 352,
      // 5 张床：左侧三张在地铺区，右侧两张靠墙。
      beds: [
        // 第 1 张床。
        [128, 323],
        // 第 2 张床。
        [110, 497],
        // 第 3 张床。
        [102, 698],
        // 第 4 张床（右侧）。
        [1373, 729],
        // 第 5 张床（右侧最靠墙）。
        [1542, 729],
      ],
    },
    // 美式科技风格（深色金属房间）。
    tech: {
      // 5 台电脑的 x 坐标。
      seats: [501, 684, 860, 1039, 1218],
      // 椅面 y 坐标。
      chair: 355,
      // 5 张床的坐标。
      beds: [
        // 第 1 张床。
        [166, 368],
        // 第 2 张床。
        [145, 523],
        // 第 3 张床。
        [130, 714],
        // 第 4 张床。
        [1360, 708],
        // 第 5 张床。
        [1561, 708],
      ],
    },
    // 欧洲中世纪风格（石砌房间）。
    europe: {
      // 5 台电脑的 x 坐标，间距比其它风格更窄。
      seats: [539, 692, 843, 996, 1150],
      // 椅面 y 坐标。
      chair: 348,
      // 前 3 张是竖放的床（第三个元素 1 表示 side），需要旋转绘制。
      beds: [
        // 竖床 1：x, y, side=1。
        [127, 370, 1],
        // 竖床 2。
        [89, 540, 1],
        // 竖床 3。
        [72, 744, 1],
        // 横床 4。
        [1362, 745],
        // 横床 5。
        [1565, 745],
      ],
    },
    // 原版（内置旧素材）布局：玩家没导入美术包时退回这套坐标，比新画更“靠里”。
    original: {
      // 5 台电脑的 x 坐标。
      seats: [538, 714, 887, 1058, 1229],
      // 椅面 y 坐标（比新布局更高，因为旧画桌子位置不同）。
      chair: 313,
      // 5 张床的坐标。
      beds: [
        // 第 1 张床。
        [143, 315],
        // 第 2 张床。
        [143, 487],
        // 第 3 张床。
        [143, 663],
        // 第 4 张床。
        [1258, 669],
        // 第 5 张床。
        [1448, 669],
      ],
    },
  }
  // 角色“闲逛候选点”列表，全部是房间地面上的 x,y 像素坐标（避开桌子与家具）。
  // 待机角色会在这些点之间随机走动，形成房间里有人活动的感觉。
  const spots = [
    // 左侧桌角附近。
    [389, 578],
    // 左侧地面。
    [515, 807],
    // 桌前空地。
    [808, 865],
    // 右侧地面。
    [1115, 799],
    // 右侧桌角附近。
    [1321, 563],
    // 桌子左侧走廊。
    [587, 515],
    // 桌子正前方。
    [812, 485],
    // 桌子右侧走廊。
    [1037, 509],
    // 左下角。
    [356, 740],
    // 右下角。
    [1114, 646],
    // 中部偏左。
    [591, 667],
    // 中部偏右。
    [981, 849],
    // 左边缘。
    [354, 859],
    // 中下。
    [616, 853],
    // 右侧走廊。
    [1148, 530],
    // 右侧远处。
    [1432, 560],
    // 桌子左后方。
    [380, 484],
  ]
  // 两点之间的欧氏距离（像素）。用于路径长度估算、移动步长与“附近有没有人”判断。
  const length = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1])
  // 把数值 t 限制在 [lo, hi] 区间，绘制特效时大量用于夹取 0..1 的进度值。
  const frame = (t, lo, hi) => Math.max(lo, Math.min(hi, t))
  // 爱心像素图案：7 行 × 8 列的字符画。
  // '0' 表示透明，'1'/'2'/'3' 分别对应 shades 里的描边、主色、高光。
  const hearts = [
    // 第 1 行。
    '01100110',
    // 第 2 行。
    '12211221',
    // 第 3 行。
    '12322221',
    // 第 4 行。
    '12222221',
    // 第 5 行。
    '01222210',
    // 第 6 行。
    '00122100',
    // 第 7 行（爱心尖）。
    '00011000',
  ]
  // 爱心调色板：下标 0 是占位（透明，不会被使用），1 深玫红描边，2 亮粉主色，3 近白高光。
  const shades = ['', '#9f2445', '#ff476a', '#ffe8f2']
  // 睡眠 “Z” 字形像素图案：6 行 × 4 列，'1' 处绘制白色像素。
  const Z = ['1111', '0001', '0010', '0100', '1000', '1111']
  // 把字符画“盖章”到 canvas 上。
  // 参数 ctx：2D 上下文；rows：字符画行数组；cols：颜色表；x,y：左上角像素坐标；k：每个字符放大成的方块边长。
  function stamp(ctx, rows, cols, x, y, k) {
    // 逐行扫描。
    rows.forEach((r, j) => {
      // 逐列扫描该行字符。
      for (let i = 0; i < r.length; i++)
        // '0' 是透明，跳过不画。
        if (r[i] !== '0') {
          // 取该字符对应的颜色。
          ctx.fillStyle = cols[r[i]]
          // 画一个 k×k 的方块；round 保证像素对齐，避免半像素模糊。
          ctx.fillRect(Math.round(x + i * k), Math.round(y + j * k), k, k)
        }
    })
  }
  // 查某个“风格-时段”的房间背景图地址：优先用玩家导入的美术包，其次用打包内置的房间图。
  // 返回字符串 URL；两者都没有时返回 undefined（此时保持上一张背景）。
  const roomURL = (id, period) =>
    // ArtPack.get 返回解码后的 Image，取它的 src；没有则回退 window.roomImages（document.ts 注入的映射）。
    ArtPack.get(id + '-' + period)?.src || window.roomImages[id + '-' + period]
  // 查某个角色（0..4）的立绘图片：只有玩家导入美术包后才存在。
  const charArt = (i) =>
    // 按固定英文名拼接美术包键名。
    ArtPack.get('character-' + ['gemini', 'gpt', 'grok', 'claude', 'deepseek'][i])
  // 取角色某个姿势的图片地址：优先用美术包图片，没有则用 Sprites 现场绘制的 canvas 转 dataURL。
  const source = (i, pose) => charArt(i)?.src || Sprites.frame(i, pose).toDataURL()
  // Only straight segments outside the table are walkable.
  // 判断从 a 走到 b 的直线段是否会“穿过桌子”这块不可通行区域。
  // 实现方式：把线段等分 24 段逐点采样，只要有一个采样点落在桌子矩形内就认为被挡住。
  // 参数 legacy：true 表示使用旧版（original）布局的桌子范围，否则用新版范围。
  function through(a, b, legacy) {
    // 从 0 到 24 共 25 个采样点（含两端）。
    for (let s = 0; s <= 24; s++) {
      // 线性插值出采样点 x；末尾除以 24 让 s=24 时正好等于终点 b。
      const x = a[0] + ((b[0] - a[0]) * s) / 24,
        // 同理插值出采样点 y。
        y = a[1] + ((b[1] - a[1]) * s) / 24
      // 命中判定：旧布局的桌子矩形 555..1090 × 380..715，新布局的桌子矩形 635..1010 × 510..753。
      if (
        // 旧素材的桌子更大更靠上。
        legacy
          ? x > 555 && x < 1090 && y > 380 && y < 715
          // 新素材的桌子范围。
          : x > 635 && x < 1010 && y > 510 && y < 753
      )
        // 有任意采样点落在桌面内 → 这条直线不可直接走。
        return true
    }
    // 整条线段都避开桌子，可以直走。
    return false
  }
  // 返回角色初始站位（对应 0..4 号位）。
  // 参数 old：true 用旧布局的 5 个起点，false 直接取 spots 前 5 个。
  const startPoints = (old) =>
    // 旧素材房间的站位比新素材整体偏上偏内。
    old
      ? [
          // 1 号位。
          [389, 523],
          // 2 号位。
          [470, 727],
          // 3 号位。
          [800, 799],
          // 4 号位。
          [1105, 743],
          // 5 号位。
          [1300, 544],
        ]
      // 新布局复用地面前 5 个闲逛点作为初始站位（slice 生成新数组，避免被就地修改）。
      : spots.slice(0, 5)
  // 舞台类：一个 Stage 实例对应一次 Little Days 页面挂载，内部同时驱动 DOM 热区与 Canvas 动画。
  class Stage {
    // 构造函数：建立 DOM 骨架、Canvas 上下文、角色运行时状态，并启动动画循环。
    // 参数 root：舞台容器元素；action：点击热区时的回调 (type, index) => void，由 game.js 传入。
    constructor(root, action) {
      // 保存容器引用，后续切换风格/背景都用它查询子元素。
      this.root = root
      // 保存外部动作回调：点电脑=安排工作，点床=安排睡觉，点人=摸摸。
      this.action = action
      // 一次性写入三层结构：backdrops 放背景图（可多层做交叉淡入）、canvas 画角色与特效、targets 放不可见的点击热区。
      // canvas 的 width/height 直接写成设计分辨率，配合 CSS 拉伸到容器尺寸。
      root.innerHTML =
        '<div class="backdrops"></div><canvas width="1672" height="941" aria-hidden="true"></canvas><div class="targets"></div>'
      // 取得 2D 上下文。
      this.ctx = root.querySelector('canvas').getContext('2d')
      // 关闭图像平滑：像素画放大时必须保持硬边，不能插值糊掉。
      this.ctx.imageSmoothingEnabled = false
      // 缓存热区容器。
      this.layer = root.querySelector('.targets')
      // 每帧重建的按钮数组（下标对应角色下标）。
      this.buttons = []
      // 当前被“高亮圈选”的角色下标，-1 表示没有。
      this.mark = -1
      // 舞台自己的时间轴（毫秒），所有动画相位都基于它而不是绝对时间。
      this.age = 0
      // 上一帧的时间戳，用于计算 dt（帧间隔）。
      this.last = performance.now()
      // 当前背景图 URL，用于判断是否需要换图。
      this.bg = ''
      // 每个角色的运行时状态（与 engine 的持久状态分离，这里只管“怎么走、朝哪看、什么时候发呆”）。
      this.people = spots.slice(0, 5).map((p, i) => ({
        // p：当前脚下坐标（拷贝一份，避免改动 spots 常量）。
        p: [...p],
        // wake：下一次开始闲逛的时间点（毫秒，基于 this.age）。
        wake: 2400 + 1467 * i,
        // path：待走的路径点队列，队首是当前目标。
        path: [],
        // face：朝向，1 向右、-1 向左，绘制时用作水平翻转。
        face: 1,
        // mode：'idle' | 'working' | 'sleeping'，与 engine 的角色状态同步。
        mode: 'idle',
        // i：角色下标（固定不变，便于回查名字/等级）。
        i,
        // love：上次被摸头的时间点，用于播放爱心特效。
        love: -2000,
      }))
      // 启动动画循环：保存 handle 以便 destroy 时取消。
      this.anim = requestAnimationFrame((t) => this.draw(t))
    }
    // 销毁舞台：取消动画循环并打上死亡标记，防止异步回调继续操作已卸载的 DOM。
    destroy() {
      // 取消下一帧的回调，动画循环就此停止。
      cancelAnimationFrame(this.anim)
      // 死亡标记：draw/onload 等异步路径都会先检查它。
      this.dead = true
    }
    // 切换房间：风格、时段、角色状态一起应用。这是整个场景的“状态机入口”。
    // 参数 style：房间风格 id；period：时段 id；chars：engine 的 5 个角色状态；preview：预览模式（只展示不交互）。
    set(style, period, chars, preview = false) {
      // 记录预览模式：预览时不生成电脑/床的热区，角色也一律站着待机。
      this.preview = preview
      // 记录当前时段（决定夜晚滤镜、背景图与 Zzz 特效）。
      this.period = period
      // 记录当前风格。
      this.style = style
      // 计算目标背景 URL。
      const id = roomURL(style, period),
        // 是否使用“旧素材”（存在内置美术包同名键说明玩家没有导入新图，于是退回 original 坐标）。
        legacy = !!ArtPack.get(style + '-' + period)
      // 选择坐标方案：旧素材用 original 布局，否则用对应风格的布局。
      this.plan = legacy ? plans.original : plans[style]
      // 给根节点加/去 'original' 类，CSS 可据此微调尺寸与滤镜。
      this.root.classList.toggle('original', legacy)
      // 背景变化时才重新加载图片，避免每次 set 都重绘整张背景。
      if (this.bg !== id) {
        // 新建 Image 与背景容器引用。
        const img = new Image(),
          box = this.root.querySelector('.backdrops')
        // 背景是装饰性的，alt 置空让屏幕阅读器跳过。
        img.alt = ''
        // 异步解码，避免大图解码阻塞主线程导致掉帧。
        img.decoding = 'async'
        // 先记录目标 URL：onload 时用它判断这次加载是否已被更新的 set 取代（防止旧图后到覆盖新图）。
        this.bg = id
        // 图片加载完成回调。
        img.onload = () => {
          // 如果这期间又切了风格（URL 已变）或舞台已销毁，放弃这次插入。
          if (this.bg !== id || this.dead) return
          // 取当前已存在的背景层（用于交叉淡出后移除）。
          const old = [...box.children]
          // 把新背景追加到最上层。
          box.append(img)
          // 首次加载（没有旧图层）或还没激活过：直接设为可见，不做淡入。
          if (!old.length || !this.active) img.className = 'in'
          // 已有旧图层：走淡入流程。
          else {
            // 强制读取一次布局（getBoundingClientRect），让浏览器先应用当前样式，淡入过渡才会生效。
            img.getBoundingClientRect()
            // 加上 'in' 类触发 CSS 透明度过渡。
            img.classList.add('in')
          }
          // 标记背景已激活，后续切换都会走交叉淡入。
          this.active = true
          // 等淡入完成（1550ms）后移除旧背景层，避免 DOM 不断堆积。
          setTimeout(() => old.forEach((e) => e.remove()), 1550)
        }
        // 触发图片加载。
        img.src = id
      }
      // 布局方案切换时（新素材 ↔ 旧素材），角色坐标全部要重置到对应起点。
      if (this.legacy !== legacy) {
        // 记录当前方案。
        this.legacy = legacy
        // 逐个角色重置站位与状态。
        this.people.forEach((p, i) => {
          // 回到该方案的第 i 个起点。
          p.p = [...startPoints(legacy)[i]]
          // 清空未走完的路径。
          p.path = []
          // 回到待机。
          p.mode = 'idle'
        })
      }
      // 保存最新的角色数据（用于名字、等级与收益文案）。
      this.chars = chars
      // 同步每个角色的目标状态，并按需生成行走路径。
      this.people.forEach((p, i) => {
        // 取 engine 里对应角色；预览模式一律显示为 idle。
        const c = chars[i],
          mode = preview ? 'idle' : c.mode
        // 预览模式不占工位/床位。
        const slot = preview ? null : c.slot
        // 状态与槽位都没变，无需重算路径（避免每次 set 都把走路重置）。
        if (p.mode === mode && p.slot === slot) return
        // 记录旧状态，用于判断是否“从忙碌回到闲逛”。
        const prev = p.mode
        // 应用新状态。
        p.mode = mode
        // 应用新槽位。
        p.slot = slot
        // 重置摸头时间，防止切换状态后还残留爱心。
        p.love = -2000
        // 新状态是 idle：需要回到地面闲逛。
        if (mode === 'idle') {
          // 只有从忙碌状态回来才需要挪位置（本来就在闲逛就别瞬移）。
          if (prev !== 'idle') {
            // 挑一个离其他人最远的空位，避免角色重叠。
            p.p = this.pickFree(p)
            // 稍后再开始走动，形成“刚起身”的停顿。
            p.wake = this.age + 1500 + i * 650
          }
          // 清空路径（待机时不走）。
          p.path = []
          // idle 分支结束。
          return
        }
        // 计算目标点：工作=坐在第 slot 台电脑前（椅子 y+85 是脚底位置）；睡觉=第 slot 张床。
        const target =
          mode === 'working' ? [this.plan.seats[slot], this.plan.chair + 85] : this.plan.beds[slot]
        // 睡觉时还要考虑横床/竖床的偏移：左侧三张（slot<3）向右偏移 156，右侧两张向左偏移 106。
        const dest =
          mode === 'sleeping' ? [target[0] + (slot < 3 ? 156 : -106), target[1] + 70] : target
        // 清空旧路径，下面重新规划。
        p.path = []
        // 只有“从闲逛出发”且舞台已经跑过一轮时才规划走动；否则直接出现在目标点（读档/切风格时的瞬移）。
        if (prev !== 'idle' || !this.started) return
        // 如果直线会穿过桌子，就绕行：先走到桌子一侧的通道，再横向移动，最后进目标点。
        if (through(p.p, dest, legacy)) {
          // 目标是否在当前位置上方（决定绕行时走“上通道”还是“下通道”）。
          const goingUp = dest[1] < p.p[1]
          // 起点在桌子左半边就从左通道（560/475）绕，否则走右侧通道 1125。
          const edge = p.p[0] < 840 ? (legacy ? 475 : 560) : 1125
          // 终点所在的通道 x：根据目标 x 是否小于 840 判断。
          const endEdge = dest[0] < 840 ? (legacy ? 475 : 560) : 1125
          // 旧素材房间的通道在 y=767，只有一条横向走廊。
          if (legacy) {
            // 先退到通道，再横移到对面通道。
            p.path.push([edge, 767], [endEdge, 767])
          // 新素材：向上走时经 y=803 → 465 的“上方通道”。
          } else if (goingUp) p.path.push([edge, 803], [edge, 465], [endEdge, 465])
          // 向下走时经 y=466 → 807 的“下方通道”。
          else p.path.push([edge, 466], [endEdge, 466], [endEdge, 807])
        }
        // 最后一段：走到真正的目标点（slice 拷贝一份，避免后续被就地修改）。
        p.path.push(dest.slice())
        // 计算行走速度：路径总长 / 1.7 秒，但最低 370px/s，保证长路径不会走太久。
        p.speed = Math.max(
          // 速度下限。
          370,
          // 累加每段路径长度（第一段从当前位置 p.p 出发），再除以期望耗时 1.7 秒。
          p.path.reduce((s, b, k) => s + length(k ? p.path[k - 1] : p.p, b), 0) / 1.7,
        )
      })
      // 标记舞台已初始化过一轮，后续 set 才会真正规划行走路径。
      this.started = true
      // 重建 DOM 热区（按钮位置依赖角色当前坐标）。
      this.targets()
    }
    // 为退回闲逛的角色挑一个“离其他人最远”的落点。
    // 参数 p：要移动的角色；返回值：新坐标数组（拷贝）。
    pickFree(p) {
      // 候选点集合：旧素材用“旧起点 + 6 个补位点”，新素材直接用全部 spots。
      const pts = this.legacy
        ? [
            // 展开旧素材的 5 个起点。
            ...startPoints(true),
            // 旧房间额外可站的 6 个点（都是旧画里没家具的空地）。
            [330, 642],
            // 补位点。
            [1103, 532],
            // 补位点。
            [1253, 509],
            // 补位点。
            [1433, 524],
            // 补位点。
            [968, 759],
            // 补位点。
            [655, 759],
          ]
        // 新素材直接用公共闲逛点表。
        : spots
      // 其他所有处于 idle 的角色（用于避让）。
      const rest = this.people.filter((q) => q.mode === 'idle' && q !== p)
      // 计算候选点 a 到“最近的人”的距离：同时考虑对方当前坐标与其路径终点（防止两人抢同一个目的地）。
      const near = (a) =>
        // 取所有 idle 角色中的最小距离；没有其他 idle 角色时 Math.min() 返回 Infinity，等价于“随便挑”。
        Math.min(...rest.map((q) => Math.min(length(q.p, a), length(q.path.at(-1) || q.p, a))))
      // 按“离最近的人越远越靠前”排序，取第一名；slice 拷贝避免返回共享引用。
      return [...pts].sort((a, b) => near(b) - near(a))[0].slice()
    }
    // 重建所有 DOM 点击热区。热区是绝对定位的透明 button，盖在 Canvas 上负责接收点击与无障碍信息。
    targets() {
      // 先清空旧热区（replaceChildren 一次性移除全部子节点）。
      this.layer.replaceChildren()
      // 创建一个热区按钮的内部工厂函数。
      // 参数 type：'desk' | 'bed' | 'pet'；i：槽位/角色下标；name：无障碍名称与 tooltip；
      //      x,y,w,h：设计坐标系里的矩形（会换算成百分比以自适应容器缩放）。
      const create = (type, i, name, x, y, w, h) => {
        // 创建真实的 button 元素，保证键盘 Tab 与回车可操作。
        const b = document.createElement('button')
        // 显式声明为普通按钮，避免在某些容器里被当成 submit。
        b.type = 'button'
        // 加上通用类 'hot' 与类型类（CSS 用于定位与悬停高亮）。
        b.className = 'hot ' + type
        // 用 data-* 记录下标，便于调试与样式选择。
        b.dataset[type] = i
        // 设置无障碍标签（读屏软件朗读）。
        b.setAttribute('aria-label', name)
        // 同样的文案作为鼠标悬停提示。
        b.title = name
        // 宽度按设计宽度换算成容器百分比，这样容器任意缩放下热区都能对齐画面。
        b.style.width = (w / W) * 100 + '%'
        // 高度换算成百分比。
        b.style.height = (h / H) * 100 + '%'
        // 左偏移换算成百分比。
        b.style.left = (x / W) * 100 + '%'
        // 上偏移换算成百分比。
        b.style.top = (y / H) * 100 + '%'
        // 点击时把 (类型, 下标) 抛给外部回调，由 game.js 决定调用 engine 的哪个方法。
        b.onclick = () => this.action(type, i)
        // 挂到热区容器。
        this.layer.append(b)
        // 返回按钮，供调用方后续改样式或位置。
        return b
      }
      // 预览模式不生成可交互的电脑与床，只保留角色。
      if (!this.preview) {
        // 为 5 台电脑各建一个热区：x 用座位 x，y 从椅背往上 51px 开始，宽 140 高 187（覆盖桌面+椅子）。
        this.plan.seats.forEach((x, i) =>
          // 名称带序号，提示玩家这是“安排工作”的入口。
          create('desk', i, '电脑 ' + (i + 1) + ' · 安排工作', x, this.plan.chair - 51, 140, 187),
        )
        // 为 5 张床各建一个热区；竖床（side=1）要横向偏移并换用更大的热区尺寸。
        this.plan.beds.forEach(([x, y, side], i) =>
          // 竖床热区 x 偏移 61、y 偏移 10，尺寸 198×126；横床尺寸 138×164。
          create(
            // 类型是床。
            'bed',
            // 槽位下标。
            i,
            // 名称带序号，提示“安排休息”。
            '床位 ' + (i + 1) + ' · 安排休息',
            // 竖床向右偏移 61，否则不偏移。
            x + (side ? 61 : 0),
            // 竖床向下偏移 10，横床向下 38（覆盖被子区域）。
            y + (side ? 10 : 38),
            // 竖床宽 198。
            side ? 198 : 138,
            // 竖床高 126。
            side ? 126 : 164,
          ),
        )
      }
      // 为每个角色建一个“摸头”热区：位置取角色脚下坐标，热区 127×182，刚好覆盖人物身高。
      this.buttons = this.people.map((p, i) =>
        // 名称用角色真名，加“摸摸”提示交互语义。
        create('pet', i, '摸摸 ' + this.chars[i].name, ...p.p, 127, 182),
      )
      // 建完按钮后立刻按角色当前位置摆一遍，避免第一帧出现在左上角。
      this.people.forEach((p) => this.place(p))
    }
    // 根据角色当前状态计算并应用其热区按钮的位置、尺寸与层级。
    // 参数 p：角色运行时对象。
    place(p) {
      // 取该角色的按钮与绘制参数。
      const b = this.buttons[p.i],
        s = this.position(p),
        // 解构出脚底坐标 x,y、渲染高度 h、姿势 pose。
        [x, y, h, pose] = s
      // 不同姿势的人物宽度不同：睡觉最宽（横躺 137），工作最窄（117），站立/行走 128。
      const w = pose === 'sleep' ? 137 : pose === 'work' ? 117 : 128
      // 一次性设置内联样式（百分比定位 + z-index）。
      b.style.cssText =
        // 左偏移百分比。
        'left:' +
        (x / W) * 100 +
        // 上偏移：脚底 y 减去半个身高，得到头顶位置（按钮按顶部定位）。
        '%;top:' +
        ((y - h * 0.5) / H) * 100 +
        // 宽度百分比。
        '%;width:' +
        (w / W) * 100 +
        // 高度百分比。
        '%;height:' +
        (h / H) * 100 +
        // z-index 用脚底 y 取整：越靠下（y 越大）层级越高，形成前后遮挡关系。
        '%;z-index:' +
        Math.floor(y)
      // 悬停文案显示角色名。
      b.title = this.chars[p.i].name
    }
    // 计算角色的绘制参数。
    // 参数 p：角色运行时对象；返回值：[x, y, 高度h, 姿势, side]（side 仅竖床睡觉时有值）。
    position(p) {
      // 取出状态与槽位。
      const { mode, slot } = p
      // 工作中且已到达（路径为空）：直接坐在第 slot 个座位上，h=114，姿势 'work'。
      if (!p.path.length && mode === 'working')
        return [this.plan.seats[slot], this.plan.chair, 114, 'work']
      // 睡觉中且已到达：躺到床上。
      if (!p.path.length && mode === 'sleeping') {
        // 取床位坐标与是否竖床。
        const [x, y, side] = this.plan.beds[slot]
        // 竖床：向下偏移 39、高度 78，并带上 side 标记让绘制旋转 90°；横床高度按素材新旧取 85 或 71。
        return [x, y + (side ? 39 : 0), side ? 78 : this.legacy ? 71 : 85, 'sleep', side]
      }
      // 其它情况（行走/idle）：用当前坐标，身高按素材新旧取 196 或 191。
      return [
        // 脚下 x。
        p.p[0],
        // 脚下 y。
        p.p[1],
        // 身高：新素材 196，旧素材 191。
        this.legacy ? 191 : 196,
        // 姿势优先级：刚被摸过 1 秒内 = happy；有路径 = walk；否则 idle。
        this.age - p.love < 1000 ? 'happy' : p.path.length ? 'walk' : 'idle',
      ]
    }
    // 摸头（点人物时由 game.js 调用）：记录时间以触发爱心特效，并延后它的下次闲逛。
    pet(i) {
      // 记录“被爱”的时间点，drawPerson 用它计算爱心动画进度。
      this.people[i].love = this.age
      // 被摸后原地高兴 2.2 秒不走动。
      this.people[i].wake = this.age + 2200
    }
    // 待机角色随机走动：从候选点里挑一个“合理”的目标并压入路径。
    // 参数 p：角色运行时对象。
    roam(p) {
      // 候选点：旧素材用旧起点 + 8 个补充点，新素材用 spots。
      const pool = this.legacy
        ? startPoints(true).concat([
            // 旧房间补充点：左中。
            [353, 630],
            // 右中。
            [1098, 542],
            // 右上。
            [1267, 530],
            // 最右。
            [1384, 520],
            // 右前。
            [965, 752],
            // 左前。
            [655, 752],
            // 中下。
            [1094, 728],
            // 左侧。
            [538, 752],
          ])
        // 新素材直接用公共点表。
        : spots
      // 判断某个候选点 q 是否适合作为 p 的目的地。
      const reasonable = (q) => {
        // 与当前位置的距离。
        const d = length(q, p.p)
        // 太近（<127）没意义；太远（>480）会走太久；穿过桌子则不可达——三种都拒绝。
        if (d < 127 || d > 480 || through(p.p, q, this.legacy)) return false
        // 检查是否会与别的待机角色“撞车”。
        for (const other of this.people)
          // 只看其他处于 idle 的角色。
          if (other !== p && other.mode === 'idle') {
            // 对方当前坐标与其路径终点（对方可能正在移动）。
            const end = other.path.at(-1) || other.p
            // 把 p→q 的行走路线等分 6 段采样。
            for (let k = 1; k <= 6; k++) {
              // 采样参数 0..1。
              const t = k / 6
              // 采样点坐标。
              const when = [p.p[0] * (1 - t) + q[0] * t, p.p[1] * (1 - t) + q[1] * t]
              // 路线离对方当前位置太近（<150）或离对方目标太近（<170），都判定为会互相穿插，放弃该点。
              if (length(when, other.p) < 150 || length(when, end) < 170) return false
            }
          }
        // 通过全部检查，可用。
        return true
      }
      // 过滤出所有合理候选点。
      const avail = pool.filter(reasonable)
      // 有可用点才行动。
      if (avail.length) {
        // 随机选一个。
        const q = avail[Math.floor(Math.random() * avail.length)]
        // 压入路径（拷贝一份，防止后续修改污染 spots 常量）。
        p.path.push(q.slice())
        // 闲逛速度慢且随机：57~83 px/s，比上班赶路慢得多。
        p.speed = 57 + Math.random() * 26
      }
      // 无论有没有走动，都在 2~6.6 秒后再次尝试，形成自然的不规则间隔。
      p.wake = this.age + 2000 + Math.random() * 4600
    }
    // 每帧更新一个角色的移动。
    // 参数 p：角色；dt：距上一帧的毫秒数（已夹取上限）。
    update(p, dt) {
      // 刚被摸头的 1.1 秒内保持不动（配合 happy 姿势）。
      if (p.mode === 'idle' && this.age - p.love < 1100) return
      // 待机且到了该动的时间：触发一次随机闲逛规划。
      if (!p.path.length && p.mode === 'idle' && this.age >= p.wake) this.roam(p)
      // 仍然没有路径（工作中/睡觉中已到达，或没有合适目标）就不需要移动。
      if (!p.path.length) return
      // 取当前目标点、与它的距离、以及本帧可移动的距离。
      const q = p.path[0],
        d = length(p.p, q),
        move = (dt * p.speed) / 1000
      // 本帧能走到（或越过）目标点：直接吸附到点上，保证不会在目标附近抖动。
      if (d <= move) {
        // 坐标直接设为目标，消除浮点残差。
        p.p = q
        // 弹出已到达的路径点，继续走向下一个。
        p.path.shift()
        // 到达后重新安排下一次闲逛时间（2~7.1 秒后）。
        p.wake = this.age + 2000 + Math.random() * 5100
      } else {
        // 还没到：横向位移超过 5px 才转向，避免小幅度抖动导致左右频繁翻面。
        if (Math.abs(q[0] - p.p[0]) > 5) p.face = q[0] > p.p[0] ? 1 : -1
        // 按单位向量推进 x（乘 move/d 归一化，保证速度恒定而不是距离越远越快）。
        p.p[0] += ((q[0] - p.p[0]) * move) / d
        // 同理推进 y。
        p.p[1] += ((q[1] - p.p[1]) * move) / d
      }
      // 位置变了，立刻同步对应的热区按钮，保证点击区域跟随人物。
      this.place(p)
    }
    // 绘制单个角色及其头顶特效（爱心 / Zzz / +$）。
    // 参数 p：角色运行时对象。
    drawPerson(p) {
      // 上下文、绘制参数、动画相位（每个角色错开 427ms 以免动作整齐划一）、被摸后经过的时间。
      const c = this.ctx,
        [x, y, h, pose, side] = this.position(p),
        t = this.age + p.i * 427,
        heart = this.age - p.love
      // 站立/行走/开心时才画地面投影（坐着躺着不需要）。
      const foot = pose !== 'work' && pose !== 'sleep'
      // 绘制脚下椭圆投影，让角色“站”在地面上而不是漂浮。
      if (foot) {
        // 半透明深红阴影色，与暖色房间融合。
        c.fillStyle = 'rgba(51,13,28,.26)'
        // 开始新路径，避免与之前的图形连成一团。
        c.beginPath()
        // 以脚下点为心画一个 112×24 的椭圆（rx=56, ry=12）。
        c.ellipse(x, y - 4, 56, 12, 0, 0, Math.PI * 2)
        // 填充阴影。
        c.fill()
        // 被选中（mark）且非预览时，给投影描一圈亮黄色，作为“当前角色”指示器。
        if (this.mark === p.i && !this.preview) {
          // 亮黄描边色。
          c.strokeStyle = '#fff2b5'
          // 描边宽度 4px。
          c.lineWidth = 4
          // 描边（复用上面的椭圆路径）。
          c.stroke()
        }
      }
      // 有导入立绘且角色是站/走/开心时，用真实图片；坐着或躺着仍用程序化精灵。
      const alt = foot && charArt(p.i)
      // 保存当前变换状态，下面的 translate/scale 只影响本角色。
      c.save()
      // 夜晚时段整体压暗、降饱和，模拟室内关灯后的氛围。
      if (this.period === 'night') c.filter = 'brightness(0.9) saturate(0.94)'
      // 分支 A：使用导入的立绘图片。
      if (alt) {
        // 按图片宽高比算出绘制宽度，最大不超过 170px（防止过宽的图撑破人物比例）。
        const w = Math.min(170, (h * alt.naturalWidth) / alt.naturalHeight)
        // 把原点平移到角色脚下；行走时叠加 8px 的上下轻微起伏，开心时整体上浮 12px。
        c.translate(
          // 脚底 x。
          x,
          // 脚底 y 减去随姿势变化的偏移。
          y - (pose === 'walk' ? Math.abs(Math.sin(t / 110)) * 8 : pose === 'happy' ? 12 : 0),
        )
        // 按朝向水平翻转（face=-1 时镜像）。
        c.scale(p.face, 1)
        // 以“脚底中点”为基准绘制：宽度居中、高度向上生长。
        c.drawImage(alt, -w / 2, -h, w, h)
      // 分支 B：竖床睡觉——把角色旋转 90° 躺下。
      } else if (side) {
        // 原点移到人物身体中心（y 向上半个身高）。
        c.translate(x, y - h * 0.5)
        // 逆时针旋转 90°：站立的人变成横躺。
        c.rotate(-Math.PI / 2)
        // 旋转后以 (0, h*0.5) 为脚底绘制，使人物正好落在床面上。
        Sprites.draw(c, p.i, pose, 0, h * 0.5, h, t)
      // 分支 C：普通站立/行走/坐姿，直接用程序化精灵。
      } else Sprites.draw(c, p.i, pose, x, y, h, t, foot ? p.face : 1)
      // 恢复变换与 filter，避免影响后续角色。
      c.restore()
      // 被摸后 1.35 秒内播放爱心上浮动画。
      if (heart < 1350) {
        // 保存状态（下面要改 globalAlpha）。
        c.save()
        // 透明度：前 440ms 内从 1 渐隐到 0，并用 frame 夹取防止越界。
        c.globalAlpha = frame((1350 - heart) / 440, 0, 1)
        // 心跳幅度：用 sin 曲线做 0~1 的“弹一下”，再取整成 0~2，控制爱心大小与横向摆动。
        const amp = Math.round(Math.sin(Math.min(1, heart / 350) * Math.PI) * 2)
        // 盖上爱心字符画：横向随幅度摆动，纵向随时间上浮，像素块大小 6+amp 让爱心“跳动”。
        stamp(c, hearts, shades, x - 24 - amp * 4, y - h - 52 - heart * 0.054, 6 + amp)
        // 恢复透明度。
        c.restore()
      // 睡觉：在两个错开的相位上循环冒 Zzz。
      } else if (pose === 'sleep') {
        // 同时画两个 Z，相位相差 0.5，形成连续上升的错觉。
        for (let k = 0; k < 2; k++) {
          // 单个 Z 的进度 s：0→1 循环，2100ms 一轮。
          const s = (t / 2100 + 0.5 * k) % 1
          // 保存状态。
          c.save()
          // 透明度用 sin 曲线：中间最实、两端淡出。
          c.globalAlpha = Math.sin(s * Math.PI)
          // 紫色阴影让白字在浅色床单上也能看清。
          c.shadowColor = '#462853'
          // 阴影模糊半径 4px。
          c.shadowBlur = 4
          // 盖 Z 字形：向右上方飘，字号 3→4px 逐渐变大。
          stamp(c, Z, ['', '#fffbed'], x + 38 + 20 * s, y - h - 32 * s, 3 + Math.round(s))
          // 恢复状态。
          c.restore()
        }
      // 工作：周期性冒出 "+ $N" 的收益飘字。
      } else if (pose === 'work') {
        // 每 2700ms 一个循环，s 是循环内的进度。
        const s = (t % 2700) / 2700
        // 只在循环前 59% 显示，其余时间留白，避免文字一直挂在头顶。
        if (s < 0.59) {
          // 保存状态（要改 alpha、字体、描边）。
          c.save()
          // 透明度同样用 sin 曲线淡入淡出。
          c.globalAlpha = Math.sin((s / 0.59) * Math.PI)
          // 25px 粗体无衬线字体。
          c.font = 'bold 25px sans-serif'
          // 文字水平居中于角色头顶。
          c.textAlign = 'center'
          // 描边 5px，保证浅色背景上可读。
          c.lineWidth = 5
          // 深色描边。
          c.strokeStyle = '#41323d'
          // 亮绿色填充（“赚钱”的正反馈色）。
          c.fillStyle = '#c1ffbb'
          // 文案：等级 >14 时数字太长（2^13=8192 已很大），直接显示 "+ $"；否则显示当前每秒收益。
          const txt = this.chars[p.i].level > 14 ? '+ $' : '+ $' + 2 ** (this.chars[p.i].level - 1)
          // 先描边（纵向随 s 上浮 84px）。
          c.strokeText(txt, x, y - h - 5 - s * 84)
          // 再填充文字。
          c.fillText(txt, x, y - h - 5 - s * 84)
          // 恢复状态。
          c.restore()
        }
      }
    }
    // 主渲染循环：每帧更新所有角色，清屏后重绘空气中的尘埃与人物。
    // 参数 now：requestAnimationFrame 传入的高精度时间戳（毫秒）。
    draw(now) {
      // 已销毁就不再排下一帧（防止组件卸载后继续跑）。
      if (this.dead) return
      // 立刻预约下一帧，保证即使本帧因限帧提前 return 也不会中断动画。
      this.anim = requestAnimationFrame((t) => this.draw(t))
      // 还没拿到角色数据，或距上一帧不足 32ms（约 30fps 上限）时跳过绘制，节省性能。
      if (!this.chars || now - this.last < 32) return
      // 帧间隔夹取到 100ms 上限：标签页切回时 now 会突跳，避免角色瞬移。
      const dt = Math.min(100, now - this.last)
      // 记录本帧时间，供下一帧计算 dt。
      this.last = now
      // 推进舞台时间轴（所有动画相位都基于它）。
      this.age += dt
      // 逐个更新角色位置（会同步移动热区）。
      this.people.forEach((p) => this.update(p, dt))
      // 取上下文简写。
      const c = this.ctx
      // 清空上一帧的 canvas 内容（背景图是 DOM 层，不在这里画）。
      c.clearRect(0, 0, W, H)
      // 绘制空气中缓缓上升的光尘：19 个粒子循环。
      for (let i = 0; i < 19; i++) {
        // 每个粒子的纵向循环位移：整体随时间上升，再按 321px 周期回绕。
        const dy = (this.age * 0.015 + i * 41) % 321
        // 暖白色，透明度用 sin² 曲线让粒子在首尾淡入淡出，避免“啪”地出现。
        c.fillStyle = 'rgba(255,248,197,' + 0.46 * Math.sin((dy / 321) * Math.PI) ** 2 + ')'
        // 画 4×4 的粒子：横向按固定散列分布并叠加轻微 sin 飘动，纵向从 y=720 向上浮。
        c.fillRect(310 + ((i * 493) % 1035) + Math.sin(i + this.age * 0.0008) * 16, 720 - dy, 4, 4)
      }
      // 按脚底 y 排序后绘制：y 小的先画（在后），y 大的后画（在前），实现正确的前后遮挡。
      this.people
        // 拷贝一份再排序，避免改变 people 原数组顺序（热区下标依赖它）。
        .slice()
        // 用 position()[1]（脚底 y）作为绘画顺序。
        .sort((a, b) => this.position(a)[1] - this.position(b)[1])
        // 逐个绘制。
        .forEach((p) => this.drawPerson(p))
    }
  }
  // 对外导出：Stage 类 + 三个查询工具（背景地址、角色立绘、姿势图地址），供 game.js 使用。
  window.Room = { Stage, roomURL, charArt, source }
  // IIFE 结束。
})()
