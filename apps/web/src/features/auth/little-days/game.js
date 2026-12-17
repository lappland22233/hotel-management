/* global window, document, localStorage, performance, Blob, URL, setTimeout, clearTimeout, setInterval */
/* global LifeGame, ArtPack, Items, Room, Sound */
/*
 * Little Days 界面控制器（game.js）。
 *
 * 职责：把 engine.js 的确定性模型接到真实 DOM 上——渲染顶栏/钱包/伙伴列表、处理点击与键盘、
 *       驱动 150ms 一次的时间推进、自动存档/导出导入存档、切换房间与美术素材、播放音效。
 * 状态机：界面只有三个“视图”状态——开场选房（choosing=true，对应 setup()）、
 *         正式游戏（choosing=false，对应 game()）、以及若干模态对话框（this.view 记录当前对话框 id）。
 * 数据流：用户点击 → 事件委托 → 调用 model 的方法 → acted() → updateScene()/roster()/stats()/save()。
 * 副作用：读写 localStorage、创建 Stage 动画循环、操作 <dialog>、触发文件下载。
 */
// IIFE：所有界面状态与辅助函数都封在闭包里，避免污染全局（本文件不导出任何东西）。
;(() => {
  // 严格模式：拼错变量名会立刻抛错，而不是悄悄创建全局。
  'use strict'
  // $ 是 document.querySelector 的简写，用于取单个元素（返回 Element 或 null）。
  const $ = (sel) => document.querySelector(sel)
  // $$ 是 querySelectorAll 的简写，转成真数组以便使用 forEach/map 等数组方法。
  const $$ = (sel) => Array.from(document.querySelectorAll(sel))
  /*
   * 图标库：每个键对应一段 SVG 路径字符串（24×24 视图框，线条风格）。
   * 之所以把路径抽成数据，是为了让 ic() 统一包一层 <svg> 外壳，按钮/装饰共用同一套图标。
   */
  const icons = {
    // 声音开启：喇叭 + 两道声波。
    sound: '<path d="M11 4 5.5 9H2v6h3.5L11 20zM15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
    // 静音：喇叭 + 叉号。
    mute: '<path d="M11 4 5.5 9H2v6h3.5L11 20zM16 9l6 6m0-6-6 6"/>',
    // 设置/偏好：两条带滑块的横线（调节杆造型）。
    settings:
      // 设置图标里的两个圆形滑块。
      '<path d="M3 7h4m4 0h10M3 17h10m4 0h4"/><circle cx="9" cy="7" r="2.5"/><circle cx="15" cy="17" r="2.5"/>',
    // 帮助：圆圈内一个问号。
    help: '<circle cx="12" cy="12" r="9.5"/><path d="M9.25 9a2.85 2.85 0 1 1 4.5 2.3C12.4 12.1 12 12.7 12 14m0 3v.15"/>',
    // 商店：购物袋。
    bag: '<path d="M4 7h16l1 14H3zM8 9V6a4 4 0 1 1 8 0v3"/>',
    // 确认：对勾。
    check: '<path d="m5 12 4.5 4.5L19 7"/>',
    // 前进：向右箭头。
    right: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
    // 太阳：正午时段的图标。
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2"/>',
    // 日出：地平线 + 半轮太阳 + 向上箭头。
    sunrise:
      // 日出图标的地平线与太阳弧线部分。
      '<path d="M2 17h20M5 21h14M6 17a6 6 0 0 1 12 0M12 8V2m-3 3 3-3 3 3M2 9l2 2m18-2-2 2"/>',
    // 下午：与日出同构，但箭头向下，表示太阳开始西沉。
    afternoon:
      // 下午图标的地平线与光线部分。
      '<path d="M2 17h20M5 21h14M6 17a6 6 0 0 1 12 0M12 8V2M9 5l3 3 3-3M2 9l2 2m18-2-2 2"/>',
    // 夜晚：弯月 + 星星。
    moon: '<path d="M20.5 14a9 9 0 0 1-10.6-11A9 9 0 1 0 20.5 14Z"/><path d="M17 2v6m-3-3h6m.5 3v3M19 9.5h3"/>',
    // 关闭：叉号。
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    // 返回：向左箭头。
    back: '<path d="M19 12H5m6-6-6 6 6 6"/>',
    // 电脑：显示器轮廓 + 底座。
    monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8m-4-4v4"/>',
    // 时钟：圆 + 指针。
    clock: '<circle cx="12" cy="12" r="9.5"/><path d="M12 6v6l4 2"/>',
    // 小屋：屋顶 + 门。
    house: '<path d="M2 11 12 3l10 8m-17-2v12h5v-7h4v7h5V9"/>',
    // 升级：向上的双箭头。
    up: '<path d="m5 11 7-7 7 7M5 19l7-7 7 7"/>',
    // 爱心：摸头交互。
    heart: '<path d="M20 5.5a5 5 0 0 0-7 0l-1 1-1-1a5 5 0 0 0-7 7L12 21l8-8.5a5 5 0 0 0 0-7Z"/>',
    // 进入：单个右尖括号。
    step: '<path d="m9 5 7 7-7 7"/>',
    // 放大：四角向外的箭头。
    full: '<path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/>',
    // 缩小：四角向内的箭头。
    small: '<path d="M4 9h5V4m6 0v5h5m0 6h-5v5m-6 0v-5H4"/>',
    // 加号：数量 +1。
    plus: '<path d="M5 12h14M12 5v14"/>',
    // 减号：数量 -1。
    minus: '<path d="M5 12h14"/>',
    // 兑换：左右双箭头。
    arrows: '<path d="M3 8h18l-4-4M21 16H3l4 4"/>',
    // 停止：实心方块。
    stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
    // 定位/备注：地图针。
    pin: '<path d="M20 10c0 5-8 12-8 12s-8-7-8-12a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.6"/>',
  }
  /*
   * 把图标 id 包装成完整的 <svg> 元素字符串。
   * 参数 id：icons 表的键；返回值：可直接塞进 innerHTML 的 SVG 字符串。
   * 统一设置 viewBox / 描边宽度 / 圆角线帽，并加 aria-hidden 让读屏忽略纯装饰图标。
   */
  const ic = (id) =>
    // 用模板字符串拼出 <svg>，中间插入对应路径；aria-hidden 避免图标被重复朗读。
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[id]}</svg>`
  /*
   * 生成一个图标按钮的 HTML。
   * 参数 act：data-act 动作名（由全局点击委托识别）；symbol：图标 id；label：提示文字与无障碍名称。
   * 返回值：<button> 字符串；按钮尺寸与定位样式由 .icon-btn 类统一控制。
   */
  const iconButton = (act, symbol, label) =>
    // data-act 决定点击行为，title 与 aria-label 都设为 label 以便鼠标悬停和读屏一致。
    `<button type="button" class="icon-btn" data-act="${act}" title="${label}" aria-label="${label}">${ic(symbol)}</button>`
  /*
   * 三种可选房间风格：[显示名, 一句氛围描述]。
   * 键必须与 engine.js 的 STYLES、scene.js 的 plans 键保持一致。
   */
  const themes = {
    // 日式现代：樱花清晨。
    japan: ['日式现代', '樱花盛开的清晨'],
    // 欧洲中世纪：远山古堡。
    europe: ['欧洲中世纪', '远山下的古堡'],
    // 美式科技：海湾工作室。
    tech: ['美式科技', '海湾边的工作室'],
  }
  /*
   * 四个时段：[中文名, 图标 id, 开始时刻]。
   * 键与 engine.js 的 period() 返回值一致；第三个值只用于选房页的按钮 tooltip。
   */
  const phases = {
    // 06:00 起为日出（与 engine.js 的 START 对应）。
    sunrise: ['日出', 'sunrise', '06:00'],
    // 12:00 起为中午。
    noon: ['中午', 'sun', '12:00'],
    // 15:00 起为下午。
    afternoon: ['下午', 'afternoon', '15:00'],
    // 19:00 起为夜晚。
    night: ['夜晚', 'moon', '19:00'],
  }
  // 三种角色状态的中文标签，用于伙伴列表与分配对话框里的状态徽标。
  const modes = { idle: '自由活动', working: '工作中', sleeping: '睡觉中' }
  /*
   * 货币的中文名与显示顺序：顺序同时决定钱包里资产的排列顺序。
   * 键必须与 engine.js state 上的字段名一致（money/emerald/diamond/origin/tokens）。
   */
  const currency = {
    // 美元：靠工作产出，是兑换链的起点。
    money: '美元',
    // Token：升级角色等级的唯一货币。
    tokens: 'Token',
    // 绿宝石：可换 token 的低阶宝石。
    emerald: '绿宝石',
    // 钻石：中阶宝石。
    diamond: '钻石',
    // 源石：高阶宝石，可换最多 token。
    origin: '源石',
  }
  /*
   * 商店商品名（按兑换配方 id 索引），用于商品卡片标题与图片 alt。
   * 注意键是配方 id（jar/bag/container/emerald/diamond/origin），与 engine.js 的 ITEMS 对应。
   */
  const products = {
    // 一罐 Token（由绿宝石兑换）。
    jar: '一罐 Token',
    // 一大袋 Token（由钻石兑换）。
    bag: '一大袋 Token',
    // 一集装箱 Token（由源石兑换）。
    container: '一集装箱 Token',
    // 绿宝石：这里作为“兑换目标”出现。
    emerald: '绿宝石',
    // 钻石。
    diamond: '钻石',
    // 源石。
    origin: '源石',
  }
  // 存档在 localStorage 中使用的键名；v2 表示当前存档结构版本（旧版为 little-world-save-v1）。
  const key = 'little-days-v2'
  /*
   * 安全读取 localStorage。
   * 参数 k：键名；返回值：字符串或 null。
   * 用 try/catch 包裹是因为隐私模式下访问 localStorage 可能直接抛 SecurityError。
   */
  const read = (k) => {
    // 开始容错块。
    try {
      // 正常读取。
      return localStorage.getItem(k)
    } catch {
    // 读不到/被禁用（隐私模式可能直接抛 SecurityError）。
      // 降级为“没有存档”，让游戏回到开场选房。
      return null
    }
  }
  /*
   * 创建模型：优先读 v2 存档，没有则读旧版 v1 存档（自动迁移），都没有则全新开局。
   * s 是模型的 state 引用；engine.js 内部会就地修改这个对象，所以界面要一直用它读最新值。
   */
  let model = new LifeGame(read(key) || read('little-world-save-v1')),
    // 缓存 state 引用，避免每次都写 model.state。
    s = model.state
  /*
   * 界面运行时状态（都不入存档）：
   * room：选房页当前预览的风格；period：选房页当前预览的时段；
   * stage：Stage 实例（负责 Canvas 动画与热区）；
   * choosing：是否处于“选房/换房”流程；
   * view：当前打开的对话框 id（'' 表示没有）；
   * saved：最近一次存档是否成功（失败时设置页会警告）；
   * tickTime：上次推进模型的时间戳；syncTime：上次自动存档的时间戳；
   * loading：素材导入进行中（防止重复触发）；started：界面是否已初始化完成。
   */
  let room = s.style || 'japan',
    // 选房页默认预览日式房间。
    period = 'sunrise',
    // 选房页默认预览日出时段。
    stage,
    // Stage 实例，beginScene() 时创建。
    choosing = !s.style,
    // 首次进入且未选过风格 → 处于选房流程。
    view = '',
    // 当前对话框 id，close() 时清空。
    saved = true,
    // 存档是否成功（初值 true，避免一进页面就显示“无法保存”）。
    tickTime = performance.now(),
    // 计时基准点，sync() 用它算 dt。
    syncTime = 0,
    // 上次自动存档时间。
    loading = false,
    // 素材导入中标志。
    started = false
  // 界面是否已初始化。
  const modal = $('#modal'),
    // 两个固定元素：模态对话框与主容器（只查一次，避免反复查询）。
    app = $('#app')
  /*
   * 两个数字格式化函数：
   * fmt：把 BigInt 按千分位格式化成普通字符串（用于精确值与 tooltip）。
   * short：把大数压缩成“万/亿/科学计数”短串（用于钱包等空间有限的位置）。
   * 之所以全部用 BigInt 运算：token 会到 1e8 甚至更大，Number 会丢精度。
   */
  const fmt = (v) => v.toLocaleString('en-US'),
    // 千分位格式化（en-US 用逗号），输入是 BigInt 时 toLocaleString 也能正常输出。
    short = (v) => {
      // 转成字符串，后面全靠字符串长度判断量级（比取对数更直观且不受精度影响）。
      let str = String(v)
      // 少于 8 位（即 < 1000 万）：直接显示千分位原值。
      if (str.length < 8) return fmt(v)
      // 8 位（千万级）：除以 1 万取整，后缀“万”。
      if (str.length <= 8) return fmt(v / 10000n) + '万'
      // 9~12 位（亿级）：进入“亿”显示分支。
      if (str.length <= 12)
        // 开始拼接“亿”显示。
        return (
          // 整数亿部分。
          fmt(v / 100000000n) +
          // 余数达到 1000 万时补一位小数（用整数除法，避免浮点误差），否则不显示小数。
          (v % 100000000n >= 10000000n ? '.' + (v % 100000000n) / 10000000n : '') +
          // “亿”后缀。
          '亿'
        // 结束“亿”拼接。
        )
      // 超过 12 位：用科学计数法形式，取首位 + 小数点后三位 + e + 位数（不引入浮点）。
      return str.slice(0, 1) + '.' + str.slice(1, 4) + 'e' + (str.length - 1)
    }
  /*
   * 生成带 tooltip 的数值片段：显示短格式，悬停显示精确格式（含货币前缀）。
   * 参数 v：BigInt 数值；prefix：前缀（如 '$'）。
   */
  const num = (v, prefix = '') => `<span title="${prefix}${fmt(v)}">${prefix}${short(v)}</span>`
  /*
   * 取某个素材的图片地址：优先用玩家导入的美术包图片，否则用程序绘制的图标。
   * 参数 id：素材键（dollar/token/...）。
   */
  const itemImage = (id) => ArtPack.get(id)?.src || Items.src(id)
  /*
   * 生成货币图标 <img>：把 state 字段名映射成图标名（money→dollar，tokens→token）。
   * 参数 id：currency 表的键。
   */
  const symbol = (id) =>
    // alt 用中文货币名（读屏可读），src 用 itemImage 解析出的地址。
    `<img class="currency" alt="${currency[id]}" src="${itemImage(id === 'money' ? 'dollar' : id === 'tokens' ? 'token' : id)}">`
  /*
   * 生成角色头像 HTML。
   * 参数 i：角色下标；src 取该角色的 portrait 姿势图（有导入立绘则优先用）。
   * class 里额外加 custom 便于 CSS 区分“导入图”与“内置图”的裁切方式。
   */
  const avatar = (i) =>
    // av${i} 让五个角色有不同的底色/位移，custom 标记自定义立绘。
    `<span class="avatar av${i}"><img class="${Room.charArt(i) ? 'custom' : ''}" src="${Room.source(i, 'portrait')}" alt=""></span>`
  /*
   * 存档：把模型序列化后写入 localStorage。
   * 副作用：成功则 saved=true；失败（配额满/隐私模式）时弹一次提示并置 saved=false。
   * 只在 saved 由 true 变 false 时提示，避免每 2.3 秒刷一条 toast。
   */
  function save() {
    // 容错块：localStorage 写入可能抛 QuotaExceededError。
    try {
      // model.save() 已经把所有 BigInt 转成十进制字符串。
      localStorage.setItem(key, model.save())
      // 标记存档成功，设置页会显示“自动保存在当前浏览器”。
      saved = true
    } catch {
    // 写入失败（配额已满或被浏览器禁用）。
      // 仅在状态从“成功”变为“失败”时提示一次，避免打扰。
      if (saved) toast('此浏览器暂时无法自动保存，请在设置中导出存档')
      // 记录失败状态，后续失败不再重复提示。
      saved = false
    }
  }
  // toast 的延时句柄（全局只有一个 toast，所以只需要一个句柄）。
  let timeout
  /*
   * 轻提示（toast）。
   * 参数 text：提示文案；自动显示 2.6 秒后淡出。
   * 细节：如果当前有打开的 <dialog>（顶层元素），必须把 toast 移进 dialog 内，否则会被遮罩挡在后面。
   */
  function toast(text) {
    // 取固定的 toast 元素。
    const b = $('#toast')
    // 设置文案。
    b.textContent = text
    // 添加 active 类触发显示动画。
    b.classList.add('active')
    // 对话框打开时，<dialog> 处于顶层，普通 body 子元素会被盖住 → 移进去。
    if (modal.open) modal.append(b)
    // 否则挂在 body 上。
    else document.body.append(b)
    // 清掉上一次的隐藏定时器（连续提示时重新计时）。
    clearTimeout(timeout)
    // 2.6 秒后移除 active 类，CSS 负责淡出。
    timeout = setTimeout(() => b.classList.remove('active'), 2600)
  }
  /*
   * 关闭当前对话框并清理状态。
   * 副作用：把 toast 移回 body、close() 原生 dialog、清空内容、重置 view。
   */
  function close() {
    // 如果 toast 之前被移进了 dialog，先把它搬回 body，避免随对话框一起被清掉。
    if ($('#toast')?.parentElement === modal) document.body.append($('#toast'))
    // 只在 open 状态下调用 close()，否则浏览器会抛 InvalidStateError。
    if (modal.open) modal.close()
    // 清空对话框内容，释放其内部的 DOM 与事件。
    modal.replaceChildren()
    // 复位“当前视图”标记（stats()/quotes() 依赖它决定是否刷新）。
    view = ''
  }
  /*
   * 打开一个对话框。
   * 参数 id：视图 id（写入 view，供差异刷新判断）；
   *      title：标题；body：内部 HTML；wide：是否使用加宽样式。
   * 副作用：重写 modal 的 class/innerHTML，调用 showModal() 进入顶层。
   */
  function show(id, title, body, wide = false) {
    // 同样先把 toast 搬回 body：下面要整体替换 modal 的 innerHTML，否则 toast 会被一起清掉。
    if ($('#toast')?.parentElement === modal) document.body.append($('#toast'))
    // wide 时加宽（商品网格需要更多横向空间）。
    modal.className = wide ? 'wide' : ''
    // 记录当前视图 id。
    view = id
    // 统一生成“标题 + 关闭按钮 + 内容”结构，标题 id 供 aria-labelledby 引用。
    modal.innerHTML = `<div class="modal-head"><h2 id="dlg-title">${title}</h2>${iconButton('close', 'close', '关闭')}</div><div class="modal-body">${body}</div>`
    // 关联标题，读屏软件打开对话框时会朗读标题。
    modal.setAttribute('aria-labelledby', 'dlg-title')
    // 已经打开就不要再 showModal（重复调用会抛错）。
    if (!modal.open) modal.showModal()
    // 滚动位置归零，保证每次打开都从顶部开始。
    modal.scrollTop = 0
  }
  /*
   * 重绘顶栏：品牌 + 商店按钮 + 声音/帮助/设置三个图标按钮。
   * 选房流程中不显示商店按钮。
   */
  function header() {
    // 顶栏整体替换（顶栏很小，重绘成本可忽略）。
    $('#top').innerHTML =
      // 品牌区图标取自页面 <link rel="icon">，保证与站点图标一致。
      `<div class="bar wrap"><div class="brand"><img src="${document.querySelector('link[rel=icon]').href}" alt="">像素小屋<span>Little Days</span></div><nav>
    ${!choosing ? `<button data-act="shop" class="shop-btn">${ic('bag')}商店</button>` : ''}
    ${iconButton('sound', Sound.enabled ? 'sound' : 'mute', Sound.enabled ? '关闭声音' : '开启声音')}
    ${iconButton('help', 'help', '玩法说明')}${iconButton('prefs', 'settings', '设置')}</nav></div>`
  }
  /*
   * 创建（或重建）舞台。
   * 参数：无；stage 的动作回调由这里注入。
   * 副作用：销毁旧 Stage（取消其 rAF），新建 Stage，并立即 updateScene() 应用当前状态。
   * 回调语义：type='pet' 表示点了角色；'desk'/'bed' 表示点了工位/床位。
   */
  function beginScene() {
    // 先销毁旧实例，避免同一容器上跑两个动画循环。
    stage?.destroy()
    // 新建舞台：容器 #room，回调里按热区类型分流。
    stage = new Room.Stage($('#room'), (type, i) => {
      // 点击角色：播放摸头动画与音效。
      if (type === 'pet') {
        // 让角色冒出爱心。
        stage.pet(i)
        // 播放“摸摸”音效。
        Sound.play('pet')
        // 选房预览阶段点角色只做动画，不改变选中状态。
        if (choosing) return
        // 正式游戏里点角色 = 选中该角色。
        s.selected = i
        // 立即刷新右侧伙伴面板（高亮、按钮、等级信息）。
        roster()
        // 选中状态要立即存档。
        save()
      // 非角色热区（电脑/床位）交给 station() 处理“安排工作/休息”。
      } else station(type, i)
    })
    // 应用一次场景状态（风格、时段、角色、预览标记）。
    updateScene()
  }
  /*
   * 把模型状态同步到舞台与音乐。
   * 选房流程用 room/period 预览值；正式游戏用 model 的真实风格与时段。
   * 同时把选中角色传给舞台（用于脚下高亮圈），并切换编曲。
   */
  function updateScene() {
    // preview=choosing：预览模式下不显示工位热区、角色一律待机。
    stage.set(choosing ? room : s.style, choosing ? period : model.period(), s.chars, choosing)
    // mark=-1 表示预览时不高亮任何角色。
    stage.mark = choosing ? -1 : s.selected
    // 切换背景乐编曲，使其与当前时段一致。
    Sound.period(choosing ? period : model.period())
  }
  /*
   * 进入“选择/更换房间”界面。
   * 副作用：重建顶栏与主容器 DOM、创建舞台、绑定选房交互所需的 data 属性。
   * 若已有存档（s.style 存在），文案会变成“换一间小屋”，并提示数据保留。
   */
  function setup() {
    // 标记进入选房流程（影响 header、updateScene 与点击处理）。
    choosing = true
    // 有存档时以已选风格为默认预览，否则沿用上一次的预览值。
    room = s.style || room
    // 有存档时预览当前时刻的时段，否则从日出开始。
    period = s.style ? model.period() : 'sunrise'
    // 重绘顶栏（此时不显示商店按钮）。
    header()
    // 主容器切换到选房布局。
    app.className = 'wrap choose'
    // 用模板字符串生成简介 + 舞台 + 风格/时段选择区的完整结构（预览舞台稍后由 beginScene 挂载）。
    app.innerHTML = `<section class="intro"><h1>${s.style ? '换一间小屋' : '选择你的小屋'}</h1>
    <p>${s.style ? '搬家时会保留伙伴、等级和所有物品。' : '和五位伙伴一起，从清晨开始新生活。'}</p></section>
    <div class="layout"><section class="left">
    <div id="room" class="stage"></div><div class="preview-foot"><span>${ic('clock')}时段预览</span>
    <div class="periods">${Object.entries(phases)
      // map 开始：解构出键、[中文名, 图标, 时刻]。
      .map(
        // 每个按钮带 data-time，aria-pressed 标记当前预览时段。
        ([k, [title, glyph, hour]]) =>
          // 图标 + 中文名。
          `<button data-time="${k}" aria-pressed="${period === k}" title="${hour}">${ic(glyph)}${title}</button>`,
      // 结束 map。
      )
      // 拼成字符串。
      .join('')}</div></div>
    </section>
    <aside class="choices"><h2>房间风格</h2>
    <div class="choices-list">${Object.entries(themes)
      // map 开始：解构 [风格 id, [名字, 描述]]。
      .map(
        ([
          id,
          [name, detail],
        // 每个风格是一个带缩略图的大按钮，aria-pressed 表示是否选中。
        ]) => `<button class="option" data-theme="${id}" aria-pressed="${id === room}">
    <img src="${Room.roomURL(id, 'sunrise')}" alt=""><span><b>${name}</b><small>${detail}</small></span><i>${ic('check')}</i></button>`,
      // 结束 map。
      )
      // 拼成字符串。
      .join('')}</div>
    <div class="choose-bottom"><button class="primary cta" data-act="start">${s.style ? '确认房间' : '开始生活'}${ic('right')}</button>
    ${s.style ? '<button data-act="cancel-room" class="link">返回原来的小屋</button>' : '<small>随时可以在设置中更换房间</small>'}</div></aside></div>`
    // 创建舞台（必须在 innerHTML 之后，因为需要 #room 已存在）。
    beginScene()
  }
  /*
   * 生成钱包（五种资产）HTML。
   * 每个资产显示图标 + 中文名 + 短格式数值；数值节点带 data-val 属性，
   * 让 stats() 可以只更新文本而不重建整块 DOM。
   */
  const wallet = () =>
    // 外层容器。
    `<div class="wallet">${Object.keys(currency)
      // 遍历 currency 的键（顺序即显示顺序）。
      .map(
        // map 开始：k 是 state 字段名。
        (k) =>
          // 单个资产：title 提供中文名的 tooltip，b[data-val] 供增量刷新。
          `<div class="asset" title="${currency[k]}">${symbol(k)}<div><span>${currency[k]}</span><b data-val="${k}">${short(s[k])}</b></div></div>`,
      // 结束 map。
      )
      // 拼成字符串。
      .join('')}</div>`
  /*
   * 进入正式游戏界面。
   * 副作用：重置计时基准（避免把选房/对话框停留的时间算进游戏）、重建 DOM、创建舞台、渲染伙伴与数值。
   */
  function game() {
    // 退出选房流程。
    choosing = false
    // 重绘顶栏（这次带商店按钮）。
    header()
    // 重置计时基准：进入游戏这一刻之前的真实时间不计入游戏时间。
    tickTime = performance.now()
    // 主容器切换到游戏布局。
    app.className = 'wrap game'
    // 生成“日期卡 + 钱包 + 舞台 + 伙伴面板”的整体结构。
    app.innerHTML = `<section class="dashboard">
      <div class="date"><div class="sky"></div><div><b id="clock"></b><span id="day"></span></div></div>
      ${wallet()}</section>
      <div class="layout"><section class="left"><div id="room" class="stage"></div>
      <div class="room-foot"><div><b class="room-name">${ic('house')}${themes[s.style][0]}</b><span class="rate" id="rate"></span></div><div>
      ${iconButton('full', 'full', '放大房间')}<button data-act="sleepAll" class="dark">${ic('moon')}全员就寝</button></div></div>
      </section><aside class="panel"><div class="panel-top"><h2>小屋伙伴</h2><button class="link" data-act="allwork"></button></div><div id="people"></div><div id="controls"></div></aside></div>`
    // 创建舞台。
    beginScene()
    // 渲染伙伴列表与操作按钮。
    roster()
    // 渲染时钟/天数/收益与所有数值。
    stats()
  }
  /*
   * 渲染右侧“小屋伙伴”列表与选中角色的操作区。
   * 参数：无，读取 s.selected。
   * 关键交互：
   *   - 列表按钮 data-index 用于切换选中角色；
   *   - 顶部“一键工作/全部下班/全部叫醒”按钮文案随当前状态变化；
   *   - 操作区按钮的 data-act 也随状态变化（work/stop、sleep/wake）。
   */
  function roster() {
    // 选房流程中右侧没有伙伴面板，直接返回。
    if (choosing) return
    // 当前选中角色的下标、角色对象，以及“是否在工作/在睡觉”两个布尔量。
    const i = s.selected,
      // 角色数据。
      c = s.chars[i],
      // 是否工作中（决定按钮显示“停止工作”）。
      work = c.mode === 'working',
      // 是否睡觉中（决定按钮显示“叫醒她”）。
      sleep = c.mode === 'sleeping'
    // 同步舞台的高亮圈到当前选中角色。
    stage.mark = i
    // 整块列表重绘（5 个角色，成本可忽略）。
    $('#people').innerHTML = s.chars
      // map 生成每个角色按钮。
      .map(
        // 带 data-index 的按钮，aria-pressed 表示选中状态。
        (ch, n) => `<button class="person" data-index="${n}" aria-pressed="${n === i}">
      ${avatar(n)}<span><b>${ch.name}</b> <small>Lv.${ch.level}</small></span>
      <span class="state ${ch.mode}">${modes[ch.mode]}</span></button>`,
      // 结束 map。
      )
      // 拼成字符串。
      .join('')
    // 顶部批量按钮的文案：只要有人空闲 → “一键工作”；
    $('[data-act="allwork"]').textContent = s.chars.some((x) => x.mode === 'idle')
      // 文案第一分支。
      ? '一键工作'
      // 否则若有人在工作 → “全部下班”；
      : s.chars.some((x) => x.mode === 'working')
        // 文案第二分支。
        ? '全部下班'
        // 否则（全员睡觉）→ “全部叫醒”。
        : '全部叫醒'
    // 操作区：角色名 + 每秒收入（精确值放在 tooltip 里）。
    $('#controls').innerHTML =
      // 详情行：收入用 num() 同时给出短格式与精确 tooltip。
      `<div class="detail"><b>${c.name}</b><span>工作收入 ${num(model.rate(i), '$')} / 秒</span></div>
      <div class="actions"><button data-act="${sleep ? 'wake' : work ? 'stop' : 'work'}" class="primary">${ic(sleep ? 'sun' : work ? 'stop' : 'monitor')}${sleep ? '叫醒她' : work ? '停止工作' : '开始工作'}</button>
      <button data-act="${sleep ? 'pet' : 'sleep'}" class="soft">${ic(sleep ? 'heart' : 'moon')}${sleep ? '摸摸头' : '去睡觉'}</button></div>
      <button class="level" data-act="upgrade" ${c.level >= 90 ? 'disabled' : ''}><span>${ic('up')}${c.level >= 90 ? '最高等级' : '升级'}</span><b>${c.level >= 90 ? 'Lv.90' : symbol('tokens') + ' ' + num(model.cost(i)) + ' Token'}</b></button>`
  }
  /*
   * 刷新所有“会随时间变化”的数值显示（只改文本，不重建 DOM，避免闪烁与丢焦点）。
   * 包括：时钟、天数与时段、时段图标（仅当变化时重绘）、全队收益、钱包/商店里的数值、商店报价、余额面板。
   */
  function stats() {
    // 只有正式游戏界面才有时钟/天数这些元素。
    if (!choosing) {
      // 时刻（HH:MM）。
      $('#clock').textContent = model.time()
      // “第 N 天 · 时段名”。
      $('#day').textContent = '第 ' + s.day + ' 天 · ' + phases[model.period()][0]
      // 时段变化时才重绘天空图标（避免每 150ms 重设 innerHTML）。
      if ($('.sky').dataset.phase !== model.period()) {
        // 记录新的时段，供下次比较。
        $('.sky').dataset.phase = model.period()
        // 换用该时段对应的图标。
        $('.sky').innerHTML = ic(phases[model.period()][1])
      }
      // 全队每秒总收益。
      $('#rate').textContent = '+$' + short(model.totalRate()) + ' / 秒'
    }
    // 所有带 data-val 的数值节点（钱包里与商店钱包里各有一套）。
    $$('[data-val]').forEach((b) => {
      // 取字段名。
      const k = b.dataset.val
      // 更新短格式文本。
      b.textContent = short(s[k])
      // 更新 tooltip 为“精确值 + 货币名”。
      b.title = fmt(s[k]) + ' ' + currency[k]
    })
    // 商店打开时重算报价与按钮可用性。
    if (view === 'shop') quotes()
    // 余额面板打开时刷新精确数值。
    if (view === 'inventory') balances()
  }
  /*
   * 主循环：由 setInterval 每 150ms 调用一次，是“真实时间 → 游戏时间”的唯一驱动。
   * 步骤：算 dt → 若已开始且不在选房 → model.tick(dt) → 处理跨天/时段切换 → 刷新数值 → 定期存档。
   * 参数：无（内部用 performance.now() 取时间）。
   */
  function sync() {
    // 当前时间与距上次调用经过的毫秒数。
    const now = performance.now(),
      // dt 可能为 0（同一毫秒内被调用多次）。
      dt = now - tickTime
    // 重置基准点。
    tickTime = now
    // 界面未初始化或处于选房流程时不推进时间（避免在选房页空转消耗天数）。
    if (!started || choosing) return
    // 记录推进前的时段，用于检测时段切换。
    const was = model.period()
    // 推进模型；返回 true 表示跨过了午夜（发生了日结）。
    const dawn = model.tick(dt)
    // 跨天（引擎内部已做日结）：交给 newDay 收尾，避免重复刷新。
    if (dawn) {
      // 新的一天：关闭对话框、播睡觉音效、重建角色位置、弹出结算对话框。
      newDay()
      // 提前返回，避免重复刷新。
      return
    }
    // 时段变化（例如日出→中午）：需要换背景图与编曲。
    if (was !== model.period()) {
      // 重新应用场景（背景交叉淡入、角色位置、音乐编曲）。
      updateScene()
      // 提示玩家时段已切换。
      toast('现在是' + phases[model.period()][0] + '了')
    }
    // 刷新数值显示。
    stats()
    // 距上次存档超过 2.3 秒：自动存档（间隔足够短以免丢进度，又不至于频繁写盘）。
    if (now - syncTime > 2300) {
      // 立即保存。
      save()
      // 更新存档时间戳。
      syncTime = now
    }
  }
  /*
   * 任何“会改变状态”的操作之后统一调用：同步场景、刷新伙伴面板、刷新数值、存档。
   * 把四件事打包，避免各处漏调。
   */
  function acted() {
    // 场景（角色状态/位置/背景）同步。
    updateScene()
    // 伙伴列表与操作按钮。
    roster()
    // 时钟与数值。
    stats()
    // 立即存档。
    save()
  }
  /*
   * 新的一天开始：关闭对话框、播放睡觉音效、重建行走路径、刷新界面并弹出昨日结算。
   * 细节：把 stage.started 置 false，让 set() 直接把角色“放”到新位置上，而不是从旧位置走过来。
   */
  function newDay() {
    // 关掉可能开着的结算/商店对话框。
    close()
    // 用下行音阶表现“入睡”。
    Sound.play('sleep')
    // 关闭“从当前位置规划路径”的逻辑，换天后角色直接出现在新起点。
    stage.started = false
    // 统一刷新（场景/列表/数值/存档）。
    acted()
    // 弹出昨日结算对话框。
    summary()
  }
  /*
   * 显示昨日结算：总收益 + 每个角色的收益明细 + “回到今天”按钮。
   * 数据来自 model 的 lastSummary（由 engine.js 的 settle() 生成）。
   */
  function summary() {
    // 取结算摘要；理论上跨天后一定存在，但读档异常时可能为 null。
    const r = s.lastSummary
    // 没有摘要就什么都不显示。
    if (!r) return
    // 打开结算对话框。
    show(
      // 视图 id 为 summary，标题带上被结算的天数。
      'summary',
      // 标题文案。
      '第 ' + r.day + ' 天结算',
      // 结算主体：总览 + 逐人明细 + 返回按钮。
      `<div class="daily">
    <div class="overview"><div>当日工作收入</div><strong>${num(r.earned, '$')}</strong></div>
    ${s.chars.map((c, i) => `<div class="row">${avatar(i)}<b>${c.name}</b><span>${num(r.byChar[i], '$')}</span></div>`).join('')}
    <button class="primary cta" data-act="close">回到第 ${s.day} 天 ${ic('right')}</button></div>`,
    // 结束 show 调用。
    )
  }
  /*
   * 点击工位/床位热区时的处理。
   * 参数 type：'desk'（电脑）或 'bed'（床）；k：槽位下标 0..4。
   * 两种情况：
   *   1) 该位置已有人 → 直接弹出“停止工作/叫醒她”的确认；
   *   2) 该位置空着 → 弹出 5 个角色让玩家挑选。
   */
  function station(type, k) {
    // 先推进一次模型，把玩家操作前的这段时间结算掉（保证收益与真实时间一致）。
    sync()
    // 是否床位；对应角色模式 sleeping 或 working。
    const bed = type === 'bed',
      // 对应的状态名。
      mode = bed ? 'sleeping' : 'working'
    // 找出已经占用该槽位的角色下标（-1 表示空位）。
    const n = s.chars.findIndex((p) => p.mode === mode && p.slot === k)
    // 文案前缀（“床位”/“电脑”）。
    const text = bed ? '床位' : '电脑'
    // 已有人占用：直接显示该角色并给出解除操作。
    if (n >= 0) {
      // 选中该角色，顺势高亮。
      s.selected = n
      // 刷新伙伴面板。
      roster()
      // 弹出工位对话框。
      show(
        // 视图 id 为 station（所有“工位”对话框共用）。
        'station',
        // 标题：类型 + 序号。
        text + ' ' + (k + 1),
        // 正文：该角色一行 + 解除按钮（睡觉中是“叫醒她”，工作是“停止工作”）。
        `<div class="row">${avatar(n)}<b>${s.chars[n].name}</b><span>${modes[mode]}</span></div><button data-act="${bed ? 'wake' : 'stop'}" class="cta primary">${bed ? '叫醒她' : '停止工作'}</button>`,
      // 关闭 show 调用。
      )
      // 已有人分支结束。
      return
    // 空位分支：让玩家选择由谁使用。
    }
    // 打开分配对话框。
    show(
      // 视图 id 仍为 station。
      'station',
      // 标题：类型 + 序号 + “让谁休息？/谁来工作？”的提问。
      text + ' ' + (k + 1) + ' · ' + (bed ? '让谁休息？' : '谁来工作？'),
      // 正文：5 个角色作为可点选项。
      `<div class="assign-list">
    ${s.chars.map((p, i) => `<button class="row" data-to="${type}" data-slot="${k}" data-who="${i}" ${!bed && p.mode === 'sleeping' ? 'disabled' : ''}>${avatar(i)}<b>${p.name}</b><span>${!bed && p.mode === 'sleeping' ? '请先叫醒' : modes[p.mode]}</span>${ic('step')}</button>`).join('')}</div>${bed ? `<button data-act="sleepAll" class="dark cta">${ic('moon')}全员就寝</button>` : ''}`,
    // 床位对话框额外提供“全员就寝”快捷按钮。
    )
  }
  /*
   * 打开商店。
   * 参数 tab：'tokens' 显示 Token 商品（原料是宝石/源石），'exchange' 显示货币兑换（原料是美元）。
   * 实现：用 LifeGame.items 过滤出对应方向（o.to === 'tokens'）的配方并渲染成卡片。
   */
  function buyShop(tab = 'tokens') {
    // 是否处于 Token 商品页。
    const tokens = tab === 'tokens'
    // 打开商店（wide=true 以容纳两列商品）。
    show(
      // 视图 id 为 shop。
      'shop',
      // 标题。
      '小屋商店',
      // 正文：商店内钱包 + 两个页签 + 由配方过滤生成的商品网格。
      `<div class="store-wallet">${wallet()}</div><div class="tabs"><button data-tab="tokens" aria-pressed="${tokens}">Token 商品</button><button data-tab="exchange" aria-pressed="${!tokens}">货币兑换</button></div>
    <div class="products">${LifeGame.items
      // 只保留与当前页匹配的方向：to==='tokens' 是买 token，否则是用美元换宝石。
      .filter((o) => (o.to === 'tokens') === tokens)
      // map 开始：o 是配方对象。
      .map((o) => {
        // 配方 id 同时是商品键。
        const id = o.id
        // 商品卡：图片（Token 页用道具大图，兑换页用 exchange-xxx 示意图）。
        return `<article class="product" data-item="${id}"><div class="art"><img src="${itemImage(tokens ? id : 'exchange-' + id)}" alt="${products[id]}"></div>
      <h3>${products[id]}</h3><p>${fmt(o.gain)} ${currency[o.to]}</p>
      <div class="price">${symbol(o.from)} ${fmt(o.cost)} ${currency[o.from]}</div>
      <div class="quantity"><div><button data-change="-1" aria-label="减少${products[id]}">${ic('minus')}</button><input inputmode="numeric" value="1" maxlength="60" aria-label="${products[id]}数量"><button data-change="1" aria-label="增加${products[id]}">${ic('plus')}</button></div><button class="link" data-max>最大</button></div>
      <button data-buy="${id}" class="primary">${tokens ? '购买' : '兑换'}</button>
      <div class="quote"></div></article>`
      // 结束 map。
      })
      // 拼成字符串。
      .join('')}</div>
      <p class="subtle">${tokens ? '升级所需的 Token 只能在这里购买。先到「货币兑换」把美元换成宝石或源石。' : '每工作一整秒结算一次美元。兑换所得可以在「Token 商品」中使用。'}</p>`,
      // 开启 wide 布局。
      true,
    // 结束 show 调用。
    )
    // 渲染完成后立即算一次报价与按钮状态。
    quotes()
  }
  // 把输入框文本解析成 BigInt 数量：只接受 1..60 位纯数字，其余（空、0 开头外的非法字符、负数）按 0 处理。
  const amount = (str) => (/^\d{1,60}$/.test(str) ? BigInt(str) : 0n)
  // 从商品卡元素找到对应的配方对象（data-item 存的是配方 id）。
  const offer = (el) => LifeGame.items.find((o) => o.id === el.dataset.item)
  /*
   * 重算商店里每张商品卡的报价文案与按钮可用性。
   * 对每张卡：读数量 → 算最大可买数 → 更新禁用态 → 生成“合计/还差”文案（仅在变化时写 DOM）。
   */
  function quotes() {
    // 遍历所有商品卡。
    $$('.product').forEach((el) => {
      // 配方、数量、可负担上限、购买按钮。
      const o = offer(el),
        // 读输入框当前值并转成 BigInt。
        n = amount(el.querySelector('input').value),
        // 当前原料能支持的最大次数。
        max = model.max(o.id),
        // 购买按钮元素。
        b = el.querySelector('[data-buy]')
      // 数量为 0 或超出上限时禁用购买。
      b.disabled = n === 0n || n > max
      // 当前原料的货币名，用于文案。
      const price = currency[o.from]
      // 一次都买不起时禁用“最大”按钮。
      el.querySelector('[data-max]').disabled = max === 0n
      // 数量已是 1 时禁用减号，防止减到 0。
      el.querySelector('[data-change="-1"]').disabled = n <= 1n
      // 报价文本节点。
      const quote = el.querySelector('.quote')
      // 根据数量生成三种文案：未输入 / 不够钱（还差多少）/ 正常合计。
      const text = !n
        // 数量为 0：提示输入正整数。
        ? '请输入正整数'
        // 买不起：显示还差多少原料。
        : n > max
          // 差额 = 总价 - 现有原料。
          ? '还差 ' + fmt(o.cost * n - s[o.from]) + ' ' + price
          // 买得起：显示合计消耗与总产出。
          : '合计 ' +
            // 总消耗。
            fmt(o.cost * n) +
            // 货币名。
            ' ' +
            // 分隔符。
            price +
            // 总产出。
            ' · 得到 ' +
            // 产出货币名。
            fmt(o.gain * n) +
            // 结束“买得起”分支。
            ' ' +
            currency[o.to]
      // 只有文案真的变化才写 DOM，避免每帧重排。
      if (quote.textContent !== text) quote.textContent = text
    })
  }
  /*
   * 升级当前选中角色。
   * 成功：播放升级音效 + 摸头动画 + 刷新 + 提示新等级（收入翻倍）。
   * 失败（token 不足）：弹出“还差多少 Token”的引导对话框，可直接去商店。
   */
  function upgrade() {
    // 选中角色下标、角色对象、升级价格。
    const n = s.selected,
      // 角色对象。
      c = s.chars[n],
      // 升级所需 token（满级时为 0n）。
      price = model.cost(n)
    // 满级：直接返回（按钮本应已 disabled）。
    if (!price) return
    // 尝试升级（engine 内部会再次校验余额）。
    if (model.upgrade(n)) {
      // 升级成功音效（五音上行琶音）。
      Sound.play('upgrade')
      // 让角色冒出爱心，作为正反馈。
      stage.pet(n)
      // 统一刷新并保存。
      acted()
      // 提示新等级与“收入翻倍”的因果关系。
      toast(c.name + ' 升到 Lv.' + c.level + '，工作收入翻倍')
      // 成功分支结束。
      return
    }
    // 余额不足：打开引导对话框。
    show(
      // 视图 id。
      'need',
      // 标题带角色名。
      '升级 ' + c.name,
      // 升级前后对比：等级变化 + 升级后的每秒收入。
      `<div class="upgrade-preview">${avatar(n)}<strong>Lv.${c.level} ${ic('right')} Lv.${c.level + 1}</strong><span>每秒收入将达到 $${fmt(model.rate(n) * 2n)}</span></div>
    <p>本次升级需要 ${fmt(price)} Token，还差 ${fmt(price - s.tokens)} Token。</p>
    <button data-act="shop" class="primary cta">去商店看看 ${ic('right')}</button>`,
    )
  }
  /*
   * 设置对话框：换房、余额、上日结算、自定义素材、导出/导入存档、重新开始。
   * 选项是否出现取决于当前是否在游戏中、是否有存档。
   */
  function prefs() {
    // 生成一行“选项按钮”的小工具：左侧文字、右侧当前值、末尾箭头。
    const option = (id, text, value = '') =>
      // data-act 决定点击行为。
      `<button data-act="${id}" class="row"><b>${text}</b><span>${value}</span>${ic('step')}</button>`
    // 打开设置对话框。
    show(
      // 视图 id 为 prefs。
      'prefs',
      // 标题。
      '设置',
      // 正文：设置项容器（具体选项由条件模板拼出）。
      `<div class="settings">
    ${!choosing ? option('change', '更换房间', themes[s.style][0]) + option('inventory', '查看余额') + (s.lastSummary ? option('summary', '上日结算') : '') : ''}
    ${option('assets', '自定义素材', ArtPack.count ? '已导入 ' + ArtPack.count + ' 张' : '内置画面')}
    ${s.style ? option('export', '导出存档') : ''}${option('load', '导入存档')}
    ${s.style ? option('restart', '重新开始') : ''}</div>
    <p class="subtle">${saved ? '进度自动保存在当前浏览器。' : '此浏览器无法自动保存。'}换设备前请先导出存档。</p>`,
    )
  }
  /*
   * 刷新余额面板里的精确数值。
   * 这些节点在 show() 之后才存在，所以要用 data-amount 查询而不是缓存引用。
   */
  function balances() {
    // 遍历五种货币。
    Object.keys(currency).forEach((k) => {
      // 找对应的数值节点。
      const el = $('[data-amount="' + k + '"]')
      // 存在则写入精确的千分位格式。
      if (el) el.innerText = fmt(s[k])
    })
  }
  /*
   * 自定义素材对话框：说明可导入的内容、提供导入按钮，已导入时提供“恢复内置画面”。
   */
  function artPrefs() {
    // 打开对话框。
    show(
      // 视图 id。
      'assets',
      // 标题。
      '自定义素材',
      // 说明文案：支持旧版 ZIP、多选图片、需保留原文件名；并说明立绘只在走动时使用。
      `<div class="settings"><p>可直接导入旧版游戏 ZIP，也可以多选原来的房间、五人合图和商店图片。请保留原文件名。</p><p>走动时显示导入的角色立绘，坐下和就寝时使用内置动画。</p><button class="primary cta" data-act="import">导入图片或 ZIP</button>
    ${ArtPack.count ? `<button class="soft cta" data-act="clear">恢复内置画面</button>` : ''}<p class="subtle">当前已导入 ${ArtPack.count} 张图片。自定义素材单独保存在本机，导出存档时不包含图片。</p></div>`,
    )
  }
  /*
   * 玩法说明对话框：四段式新手引导（第一笔工资、与伙伴相处、一天的时间、成长与存档）。
   * 文案里的数值必须与 engine.js 的常量保持一致（1 级 1 美元/秒、10 秒=1 分钟等）。
   */
  function help() {
    // 打开指南。
    show(
      'help',
      '小屋指南',
      `<div class="guide">
      <h3>从第一笔工资开始</h3>
      <p>点一台电脑，选一位伙伴。1 级时每秒赚 1 美元。攒到 8 美元后，在商店兑换 56 颗绿宝石，花 50 颗买一罐 500 Token，就能为她升级。</p>
      <h3>和伙伴相处</h3><p>轻点她会冒出爱心。点床安排休息，点睡着的伙伴，再选「叫醒她」。选择「全员就寝」或让最后一位伙伴睡下，就会结算当天并跳到次日 06:00。</p>
      <h3>小屋的一天</h3><p>现实 10 秒等于游戏 1 分钟。06:00 日出，12:00 中午，15:00 下午，19:00 入夜。到午夜自动结算，所有伙伴次日醒来并自由活动。关闭游戏期间不计时。</p>
      <h3>成长与存档</h3><p>升到 2 级花费 100 Token。每升一级，收入和下一次升级的花费都翻倍，最高 90 级。在设置中可以更换房间、查看精确余额或导出存档。</p>
      </div>`,
    )
  }
  /*
   * 用一个新模型替换当前游戏（用于“导入存档”和“重新开始”）。
   * 参数 g：LifeGame 实例。
   * 副作用：关闭对话框、重置界面状态、写入存档、按是否有风格进入游戏或选房页。
   */
  function resetgame(g) {
    // 先关闭当前对话框。
    close()
    // 换成新模型。
    model = g
    // 重新指向新的 state。
    s = model.state
    // 预览房间风格：有风格就用它，否则日式。
    room = s.style || 'japan'
    // 预览时段复位到日出。
    period = 'sunrise'
    // 立刻把新模型写进 localStorage（覆盖旧进度）。
    save()
    // 有风格 → 直接进游戏；没有 → 走选房流程。
    if (s.style) game()
    else setup()
  }
  /*
   * 导出存档：把 model.save() 的 JSON 做成 Blob，用临时 <a download> 触发浏览器下载。
   * 文件名带当前天数，便于玩家自己区分多个存档。
   */
  function download() {
    // 生成临时 objectURL（application/json 便于系统识别）。
    const url = URL.createObjectURL(new Blob([model.save()], { type: 'application/json' }))
    // 创建隐藏的下载链接。
    const a = document.createElement('a')
    // 指向临时 URL。
    a.href = url
    // 指定下载文件名。
    a.download = 'Little-Days-Day-' + s.day + '.json'
    // 模拟点击触发下载。
    a.click()
    // 2 秒后回收 objectURL（太早回收会导致下载失败）。
    setTimeout(() => URL.revokeObjectURL(url), 2000)
  }
  /*
   * 通用确认对话框。
   * 参数 title/detail：标题与说明；yes：确认后的回调；label：确认按钮文字。
   * 细节：确认按钮用独立的 onclick（而不是全局委托），并通过 view==='confirm' 判断对话框是否已被换掉。
   */
  function question(title, detail, yes, label) {
    // 打开确认框。
    show(
      // 视图 id 固定为 confirm。
      'confirm',
      // 标题。
      title,
      // 说明 + 取消/确认按钮。
      `<p>${detail}</p><div class="actions"><button class="soft" data-act="close">取消</button><button class="primary" id="yes">${label}</button></div>`,
    )
    // 绑定确认回调。
    $('#yes').onclick = () => {
      // 若期间对话框已被替换（view 变了），则忽略这次点击，避免误操作。
      if (view === 'confirm') yes()
    }
  }
  /*
   * 素材文件选择框的 change 处理：读取用户选中的图片/ZIP 并导入。
   * 副作用：调用 ArtPack.import、重建界面、显示结果提示；loading 期间拒绝重复触发。
   */
  $('#pack').onchange = async (e) => {
    // 取出文件列表（FileList 不是真数组，先展开）。
    const files = [...e.target.files]
    // 立刻清空 input，保证同一个文件下次仍能触发 change。
    e.target.value = ''
    // 没选文件或正在导入中则忽略。
    if (!files.length || loading) return
    // 上锁，防止重复导入。
    loading = true
    // 先给一个“处理中”的反馈（解析 ZIP 可能耗时）。
    toast('正在读取素材…')
    // 容错块。
    try {
      // 等待导入完成，拿到结构化结果。
      const result = await ArtPack.import(files)
      // 关闭素材对话框。
      close()
      // 根据当前是否在选房流程重建对应界面（让新素材立刻生效）。
      if (choosing) setup()
      // 正式游戏界面。
      else game()
      // 重新打开素材对话框，展示新的数量。
      artPrefs()
      // 显示导入结果（包含跳过数与是否持久化）。
      toast(result.message)
    } catch {
    // 导入过程中抛错（ZIP 结构异常等）。
      // 给出通用失败提示。
      toast('没有读到可用图片，请检查文件名和格式。')
    } finally {
    // 无论成败都解锁，允许下次导入。
      // 解锁标志。
      loading = false
    }
  }
  /*
   * 存档文件选择框的 change 处理：读取并校验 JSON 存档，然后询问是否载入。
   * 校验项：风格必须有对应的主题、chars 必须是 5 个元素的数组、day 必须是 >=1 的安全整数。
   * 限制 500KB 是为了防止误选超大文件。
   */
  $('#savein').onchange = async (e) => {
    // 只取第一个文件。
    const file = e.target.files[0]
    // 清空 input，允许重复选择同一文件。
    e.target.value = ''
    // 没选文件就退出。
    if (!file) return
    // 容错块：解析/校验失败都走 catch。
    try {
      // 超过 500KB 视为不是游戏导出的存档。
      if (file.size > 500000) throw Error()
      // 读取文本并解析 JSON。
      const obj = JSON.parse(await file.text())
      // 结构校验开始（条件不满足就抛错）。
      if (
        // style 必须是已知风格（Object.hasOwn 同时排除 null/原型链键）。
        !Object.hasOwn(themes, obj.style) ||
        // chars 必须是数组。
        !Array.isArray(obj.chars) ||
        // 必须正好 5 个角色。
        obj.chars.length !== 5 ||
        // day 必须是安全整数。
        !Number.isSafeInteger(obj.day) ||
        // day 至少为 1。
        obj.day < 1
      // 校验结束。
      )
        // 校验失败：抛出空错误，统一走下面的提示。
        throw Error()
      // 用存档对象构造新模型（restore 会再做一次逐字段净化）。
      const g = new LifeGame(obj)
      // 询问玩家是否确认覆盖当前进度。
      question(
        // 标题带存档中的天数。
        '载入第 ' + g.state.day + ' 天？',
        // 说明会替换当前进度。
        '将用这个存档替换当前进度。房间为' +
          // 房间名与时刻。
          themes[g.state.style][0] +
          '，时间为 ' +
          g.time() +
          '。',
        // 确认后替换模型。
        () => resetgame(g),
        // 确认按钮文字。
        '载入',
      )
    } catch {
    // 解析或校验失败。
      // 提示用户选择正确的 JSON。
      toast('存档无法读取，请选择游戏导出的 JSON 文件。')
    }
  }
  /*
   * 拦截 <dialog> 的 Esc 关闭：改为走自己的 close()，保证 view 与内容都被正确清理。
   */
  modal.addEventListener('cancel', (e) => {
    // 阻止浏览器默认的关闭行为。
    e.preventDefault()
    // 用统一的关闭流程。
    close()
  })
  /*
   * 点击遮罩关闭：<dialog> 的点击事件 target 是 dialog 本身时，判断坐标是否落在内容盒外。
   * 这样点在“对话框外面”的遮罩上会关闭，点在内容里不会误关。
   */
  modal.addEventListener('click', (e) => {
    // 只有点在 dialog 元素本身（而不是内容子元素）时才可能是遮罩。
    if (e.target === modal) {
      // 取对话框内容盒的边界。
      const b = modal.getBoundingClientRect()
      // 点击点落在内容盒之外 → 视为点了遮罩。
      if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom)
        // 执行关闭。
        close()
    }
  })
  /*
   * 全局键盘：Esc 且没有对话框打开时，退出“放大房间”模式。
   */
  document.addEventListener('keydown', (e) => {
    // 只在没有模态框时处理，避免与 dialog 的 Esc 冲突。
    if (e.key === 'Escape' && !modal.open) zoom(false)
  })
  /*
   * 切换“放大房间”模式。
   * 参数 on：true 放大、false 缩小；通过给 body 加 zoom 类由 CSS 改变布局。
   * 副作用：更新按钮图标与无障碍文案。
   */
  function zoom(on) {
    // 取放大按钮（选房页也可能没有这个按钮）。
    const btn = $('[data-act="full"]')
    // 没有按钮就直接返回。
    if (!btn) return
    // 切换 body 上的 zoom 类，CSS 据此把舞台铺满屏幕。
    document.body.classList.toggle('zoom', on)
    // 按钮图标在“放大/缩小”之间切换。
    btn.innerHTML = ic(on ? 'small' : 'full')
    // 提示文字同步更新。
    btn.title = on ? '缩小房间' : '放大房间'
    // aria-label 与 title 保持一致，读屏也能读到当前动作。
    btn.setAttribute('aria-label', btn.title)
  }
  /*
   * 全局 input 事件：在商品卡里改数量时实时重算报价。
   * 用事件委托而不是逐个绑定，避免商品列表重建后丢失监听。
   */
  document.addEventListener('input', (e) => {
    // 只有输入发生在商品卡内部才处理。
    if (e.target.closest('.product')) quotes()
  })
  /*
   * 全局点击委托：整个页面只有一个 click 监听，按 data-* 属性分发所有交互。
   * 处理顺序很重要：先排除特殊按钮 → 推进一次模型（sync）→ 若跨天则中止本次操作 →
   * 再依次处理选房（theme/time）、选人（index）、切页签（tab）、分配（to）、商品卡内部按钮，最后是 switch(act)。
   *
   * 之所以先 sync()：保证点击瞬间的收益/时间已结算，避免用旧状态做判断。
   * 之所以检查 day 变化：如果这次 sync 刚好跨过午夜，界面会重建，旧按钮的点击不应再生效。
   */
  document.addEventListener('click', (e) => {
    // 找到被点击的 button（closest 兼容点在子元素如 <svg>/<span> 上的情况）。
    const b = e.target.closest('button')
    // 忽略：非按钮、禁用按钮、舞台热区（它们有自己的回调）、以及确认框里的 #yes（用独立 onclick）。
    if (!b || b.disabled || b.classList.contains('hot') || b.id === 'yes') return
    // 取 data 集合、动作名、当前选中下标、当前天数。
    const d = b.dataset,
      // 动作名可能为 undefined。
      act = d.act,
      // 当前选中的角色。
      i = s.selected,
      // 记录点击前的天数，用于判断是否跨天。
      day = s.day
    // 先推进模型（把点击之前的真实时间结算掉）。
    sync()
    // 跨天了：界面已由 newDay 重建，放弃处理这次点击。
    if (day !== s.day) return
    // 除少数几个动作外，都播放“选择”音效（避免音效叠加或语义错误）。
    if (!['sound', 'pet', 'sleepAll', 'upgrade'].includes(act) && !d.buy) Sound.play('select')
    // 选房页的风格/时段按钮。
    if (d.theme || d.time) {
      // 点的是风格：更新预览风格。
      if (d.theme) room = d.theme
      // 点的是时段：更新预览时段。
      else period = d.time
      // 同步风格按钮的 aria-pressed（选中态）。
      $$('[data-theme]').forEach((el) => el.setAttribute('aria-pressed', el.dataset.theme === room))
      // 同步时段按钮的 aria-pressed。
      $$('[data-time]').forEach((el) => el.setAttribute('aria-pressed', el.dataset.time === period))
      // 立即把预览应用到舞台（换背景、换编曲）。
      updateScene()
      // 处理完，返回。
      return
    }
    // 伙伴列表里点某个角色：切换选中。
    if (d.index != null) {
      // 更新选中下标（dataset 值是字符串，需转数字）。
      s.selected = Number(d.index)
      // 刷新面板。
      roster()
      // 选中状态要持久化。
      save()
      // 返回。
      return
    }
    // 商店页签切换。
    if (d.tab) {
      // 用新页签重建商店。
      buyShop(d.tab)
      // 返回。
      return
    }
    // 分配对话框里选择“谁去工作/睡觉”（data-to 是 desk/bed）。
    if (d.to) {
      // 目标角色下标。
      const n = Number(d.who)
      // 顺手把该角色设为选中。
      s.selected = n
      // 调用模型：床位 → sleep，否则 work；+d.slot 把字符串转成数字。
      const ok = d.to === 'bed' ? model.sleep(n, +d.slot) : model.work(n, +d.slot)
      // 关闭分配对话框。
      close()
      // 失败（槽位被抢）时提示重选。
      if (!ok) toast('位置已被使用，请重新选择')
      // 如果这次分配触发了全员睡觉 → 跨天，走 newDay。
      if (day !== s.day) newDay()
      // 否则常规刷新。
      else acted()
      // 返回。
      return
    }
    // 商品卡内部的按钮（购买/加减/最大）。
    const product = b.closest('.product')
    // 确认点击来自商品卡。
    if (product) {
      // 取数量输入框、对应配方、当前数量。
      const input = product.querySelector('input'),
        // 输入框。
        o = offer(product),
        // 配方对象。
        n = amount(input.value)
      // 输入的数量（BigInt）。
      if (d.buy) {
        // 点的是“购买/兑换”。
        if (model.buy(d.buy, n)) {
          // 交给模型扣款；成功才给反馈。
          Sound.play('cash')
          // 收钱音效。
          toast('获得 ' + fmt(n * o.gain) + ' ' + currency[o.to])
          // 提示本次获得的产物数量。
          input.value = '1'
          // 数量复位为 1，避免误连点。
          stats()
          // 刷新钱包数值。
          save()
        // 存档。
        }
      // 点的是 +1/-1。
      } else if (d.change) {
        // 计算新数量：加完后若 <=0 则强制为 1（不允许 0 或负数）。
        input.value = String(n + BigInt(d.change) > 0n ? n + BigInt(d.change) : 1n)
      // 点的是“最大”：填入当前可负担的最大次数。
      } else if ('max' in d) input.value = String(model.max(o.id))
      // 数量变化后重算报价。
      quotes()
      // 返回。
      return
    }
    // 其余动作按 data-act 分发。
    switch (act) {
      // 开始生活/确认房间：把预览风格写入模型并进入游戏。
      case 'start':
        // 持久化风格选择（否则下次进来又要重选）。
        model.setStyle(room)
        // 存档。
        save()
        // 进入正式游戏界面。
        game()
        // 返回。
        return
      // 换房时取消：直接回到游戏（不改变已有风格）。
      case 'cancel-room':
        // 直接进游戏。
        game()
        // 返回。
        return
      // 设置里点“更换房间”：进入选房流程。
      case 'change':
        // 先关设置对话框。
        close()
        // 退出放大模式，避免选房页布局异常。
        zoom(false)
        // 进入选房页。
        setup()
        // 返回。
        return
      // 打开商店。
      case 'shop':
        // 默认 Token 商品页。
        buyShop()
        // 返回。
        return
      // 打开设置。
      case 'prefs':
        // 渲染设置项。
        prefs()
        // 返回。
        return
      // 打开玩法说明。
      case 'help':
        // 渲染指南。
        help()
        // 返回。
        return
      // 切换声音开关。
      case 'sound':
        // 取反当前状态（首次开启会懒初始化音频）。
        Sound.on(!Sound.enabled)
        // 刚开启时播一个提示音，确认真的有声。
        if (Sound.enabled) Sound.play('select')
        // 重绘顶栏，让图标与提示文字同步。
        header()
        // 返回。
        return
      // 放大/缩小房间。
      case 'full':
        // 用 body 上的 zoom 类判断当前状态，再取反。
        zoom(!document.body.classList.contains('zoom'))
        // 返回。
        return
      // 关闭对话框。
      case 'close':
        // 统一关闭流程。
        close()
        // 返回。
        return
      // 从设置里重新查看上日结算。
      case 'summary':
        // 重新渲染结算。
        summary()
        // 返回。
        return
      // 操作区里的“摸摸头”。
      case 'pet':
        // 播放爱心动画。
        stage.pet(i)
        // 播放音效。
        Sound.play('pet')
        // 返回。
        return
      // 一键批量操作：根据当前整体状态决定是“全部上班/全部下班/全部叫醒”。
      case 'allwork': {
        // 是否有人空闲（有 → 一键工作）。
        const any = s.chars.some((p) => p.mode === 'idle'),
          // 是否有人在工作（没人空闲时才用它判断下一步）。
          busy = s.chars.some((p) => p.mode === 'working')
        // 逐角色执行。
        s.chars.forEach((p, n) => {
          // 有闲人：只让闲下来的人去工作（不动已在工作/睡觉的人）。
          if (any) {
            // 空闲 → 自动挑空位上班。
            if (p.mode === 'idle') model.work(n)
          // 否则若有人在工作 → 全部停止。
          } else if (busy) model.stop(n)
          // 停止工作。
          else model.wake(n)
        // 都在睡觉 → 全部叫醒。
        })
        // 跳出 switch 后的统一收尾（acted/newDay）。
        break
      // 结束 allwork 分支。
      }
      // 升级。
      case 'upgrade':
        // 走 upgrade()（内部处理成功/不足两种反馈）。
        upgrade()
        // 返回。
        return
      // 让选中角色开始工作（自动选空位）。
      case 'work':
        // 调用模型。
        model.work(i)
        // 落到 switch 后的统一收尾。
        break
      // 让选中角色停止工作。
      case 'stop':
        // 调用模型。
        model.stop(i)
        // 统一收尾。
        break
      // 让选中角色去睡觉。
      case 'sleep':
        // 调用模型。
        model.sleep(i)
        // 统一收尾。
        break
      // 叫醒选中角色。
      case 'wake':
        // 调用模型。
        model.wake(i)
        // 统一收尾。
        break
      // 全员就寝：必定触发日结。
      case 'sleepAll':
        // 调用模型的日结逻辑。
        model.sleepAll()
        // 统一收尾（下面会检测到跨天并走 newDay）。
        break
      // 查看精确余额。
      case 'inventory':
        // 打开余额对话框。
        show(
          // 视图 id。
          'inventory',
          // 标题。
          '我的余额',
          // 逐货币一行，数值节点留空，稍后由 balances() 填充。
          Object.keys(currency)
            // 遍历货币。
            .map(
              // map 开始。
              (k) =>
                // 每行：图标、货币名、精确数值容器。
                `<div class="row">${symbol(k)}<b>${currency[k]}</b><span data-amount="${k}"></span></div>`,
            // 结束 map。
            )
            // 拼成字符串。
            .join(''),
        // 结束 show。
        )
        // 立即填入精确数值。
        balances()
        // 返回。
        return
      // 打开自定义素材。
      case 'assets':
        // 渲染素材对话框。
        artPrefs()
        // 返回。
        return
      // 点击“导入图片或 ZIP”：触发隐藏的 file input。
      case 'import':
        // 程序化点击 input。
        $('#pack').click()
        // 返回。
        return
      // 点击“恢复内置画面”。
      case 'clear':
        // 先确认（这是破坏性操作）。
        question(
          // 标题。
          '恢复内置画面？',
          // 说明只清图片、不动进度。
          '这会清除本机导入的图片。游戏进度将保留。',
          // 确认回调（异步，因为要清理 IndexedDB）。
          async () => {
            // 等待清空完成。
            const result = await ArtPack.clear()
            // 关闭对话框。
            close()
            // 按当前流程重建界面（让内置画面立即生效）。
            if (choosing) setup()
            // 正式游戏。
            else game()
            // 提示结果。
            toast(result.message)
          // 结束回调。
          },
          // 确认按钮文字。
          '恢复',
        // 结束 question。
        )
        // 返回。
        return
      // 导出存档。
      case 'export':
        // 触发下载。
        download()
        // 返回。
        return
      // 导入存档。
      case 'load':
        // 触发隐藏的 file input。
        $('#savein').click()
        // 返回。
        return
      // 重新开始。
      case 'restart':
        // 先确认。
        question(
          // 标题。
          '重新开始？',
          // 说明后果并建议先备份。
          '所有伙伴将回到 1 级，当前余额和天数会清零。建议先导出存档。',
          // 确认后用全新模型替换（无存档参数 = 全新开局）。
          () => resetgame(new LifeGame()),
          // 确认按钮文字。
          '重新开始',
        // 结束 question。
        )
        // 返回。
        return
      // 未知动作：忽略。
      default:
        // 直接返回，不做收尾刷新。
        return
    }
    // 走到这里说明状态被修改了：先关掉还开着的对话框。
    if (modal.open) close()
    // 如果这次操作导致跨天，走新的一天流程。
    if (day !== s.day) newDay()
    // 否则常规刷新（场景/列表/数值/存档）。
    else acted()
  })
  /*
   * 初始化界面（只会执行一次）。
   * 副作用：按是否有风格进入游戏或选房页；启动 150ms 心跳；注册可见性/卸载时的时间与存档同步。
   * 为什么需要 visibilitychange/pagehide：标签页切到后台时 rAF 会停、定时器会被节流，
   *   回到前台时必须重新计算真实经过时间并“补结算”，否则收益会凭空丢失。
   */
  function init() {
    // 已初始化就直接返回（ArtPack.ready 可能被多次触发）。
    if (started) return
    // 上锁，保证只初始化一次。
    started = true
    // 有风格 → 直接进游戏；否则走选房。
    if (s.style) game()
    // 首次进入：选房。
    else setup()
    // 每 150ms 推进一次模型并刷新界面（10 秒 = 1 游戏分钟，150ms 足够平滑）。
    setInterval(sync, 150)
    // 离开/隐藏前的收尾：先结算时间，再存档。
    const stash = () => {
      // 把当前这段时间结算进模型。
      sync()
      // 立即写盘。
      save()
    }
    // 切到后台 → 收尾；回到前台 → 重新 sync 把后台时长补进游戏。
    document.addEventListener('visibilitychange', () => (document.hidden ? stash() : sync()))
    // 页面即将卸载/进入往返缓存时也要收尾，避免丢进度。
    window.addEventListener('pagehide', stash)
    // 从往返缓存恢复时重新同步（时间可能已过去很久）。
    window.addEventListener('pageshow', () => sync())
  }
  // 等美术包数据库就绪后再初始化（成功失败都继续，失败时 ArtPack 内部已降级为内置素材）。
  ArtPack.ready.then(init, init)
})()
