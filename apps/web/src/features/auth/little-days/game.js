/* global window, document, localStorage, performance, Blob, URL, setTimeout, clearTimeout, setInterval */
/* global LifeGame, ArtPack, Items, Room, Sound */
;(() => {
  'use strict'
  const $ = (sel) => document.querySelector(sel)
  const $$ = (sel) => Array.from(document.querySelectorAll(sel))
  const icons = {
    sound: '<path d="M11 4 5.5 9H2v6h3.5L11 20zM15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
    mute: '<path d="M11 4 5.5 9H2v6h3.5L11 20zM16 9l6 6m0-6-6 6"/>',
    settings:
      '<path d="M3 7h4m4 0h10M3 17h10m4 0h4"/><circle cx="9" cy="7" r="2.5"/><circle cx="15" cy="17" r="2.5"/>',
    help: '<circle cx="12" cy="12" r="9.5"/><path d="M9.25 9a2.85 2.85 0 1 1 4.5 2.3C12.4 12.1 12 12.7 12 14m0 3v.15"/>',
    bag: '<path d="M4 7h16l1 14H3zM8 9V6a4 4 0 1 1 8 0v3"/>',
    check: '<path d="m5 12 4.5 4.5L19 7"/>',
    right: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2"/>',
    sunrise:
      '<path d="M2 17h20M5 21h14M6 17a6 6 0 0 1 12 0M12 8V2m-3 3 3-3 3 3M2 9l2 2m18-2-2 2"/>',
    afternoon:
      '<path d="M2 17h20M5 21h14M6 17a6 6 0 0 1 12 0M12 8V2M9 5l3 3 3-3M2 9l2 2m18-2-2 2"/>',
    moon: '<path d="M20.5 14a9 9 0 0 1-10.6-11A9 9 0 1 0 20.5 14Z"/><path d="M17 2v6m-3-3h6m.5 3v3M19 9.5h3"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    back: '<path d="M19 12H5m6-6-6 6 6 6"/>',
    monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8m-4-4v4"/>',
    clock: '<circle cx="12" cy="12" r="9.5"/><path d="M12 6v6l4 2"/>',
    house: '<path d="M2 11 12 3l10 8m-17-2v12h5v-7h4v7h5V9"/>',
    up: '<path d="m5 11 7-7 7 7M5 19l7-7 7 7"/>',
    heart: '<path d="M20 5.5a5 5 0 0 0-7 0l-1 1-1-1a5 5 0 0 0-7 7L12 21l8-8.5a5 5 0 0 0 0-7Z"/>',
    step: '<path d="m9 5 7 7-7 7"/>',
    full: '<path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/>',
    small: '<path d="M4 9h5V4m6 0v5h5m0 6h-5v5m-6 0v-5H4"/>',
    plus: '<path d="M5 12h14M12 5v14"/>',
    minus: '<path d="M5 12h14"/>',
    arrows: '<path d="M3 8h18l-4-4M21 16H3l4 4"/>',
    stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
    pin: '<path d="M20 10c0 5-8 12-8 12s-8-7-8-12a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.6"/>',
  }
  const ic = (id) =>
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[id]}</svg>`
  const iconButton = (act, symbol, label) =>
    `<button type="button" class="icon-btn" data-act="${act}" title="${label}" aria-label="${label}">${ic(symbol)}</button>`
  const themes = {
    japan: ['日式现代', '樱花盛开的清晨'],
    europe: ['欧洲中世纪', '远山下的古堡'],
    tech: ['美式科技', '海湾边的工作室'],
  }
  const phases = {
    sunrise: ['日出', 'sunrise', '06:00'],
    noon: ['中午', 'sun', '12:00'],
    afternoon: ['下午', 'afternoon', '15:00'],
    night: ['夜晚', 'moon', '19:00'],
  }
  const modes = { idle: '自由活动', working: '工作中', sleeping: '睡觉中' }
  const currency = {
    money: '美元',
    tokens: 'Token',
    emerald: '绿宝石',
    diamond: '钻石',
    origin: '源石',
  }
  const products = {
    jar: '一罐 Token',
    bag: '一大袋 Token',
    container: '一集装箱 Token',
    emerald: '绿宝石',
    diamond: '钻石',
    origin: '源石',
  }
  const key = 'little-days-v2'
  const read = (k) => {
    try {
      return localStorage.getItem(k)
    } catch {
      return null
    }
  }
  let model = new LifeGame(read(key) || read('little-world-save-v1')),
    s = model.state
  let room = s.style || 'japan',
    period = 'sunrise',
    stage,
    choosing = !s.style,
    view = '',
    saved = true,
    tickTime = performance.now(),
    syncTime = 0,
    loading = false,
    started = false
  const modal = $('#modal'),
    app = $('#app')
  const fmt = (v) => v.toLocaleString('en-US'),
    short = (v) => {
      let str = String(v)
      if (str.length < 8) return fmt(v)
      if (str.length <= 8) return fmt(v / 10000n) + '万'
      if (str.length <= 12)
        return (
          fmt(v / 100000000n) +
          (v % 100000000n >= 10000000n ? '.' + (v % 100000000n) / 10000000n : '') +
          '亿'
        )
      return str.slice(0, 1) + '.' + str.slice(1, 4) + 'e' + (str.length - 1)
    }
  const num = (v, prefix = '') => `<span title="${prefix}${fmt(v)}">${prefix}${short(v)}</span>`
  const itemImage = (id) => ArtPack.get(id)?.src || Items.src(id)
  const symbol = (id) =>
    `<img class="currency" alt="${currency[id]}" src="${itemImage(id === 'money' ? 'dollar' : id === 'tokens' ? 'token' : id)}">`
  const avatar = (i) =>
    `<span class="avatar av${i}"><img class="${Room.charArt(i) ? 'custom' : ''}" src="${Room.source(i, 'portrait')}" alt=""></span>`
  function save() {
    try {
      localStorage.setItem(key, model.save())
      saved = true
    } catch {
      if (saved) toast('此浏览器暂时无法自动保存，请在设置中导出存档')
      saved = false
    }
  }
  let timeout
  function toast(text) {
    const b = $('#toast')
    b.textContent = text
    b.classList.add('active')
    if (modal.open) modal.append(b)
    else document.body.append(b)
    clearTimeout(timeout)
    timeout = setTimeout(() => b.classList.remove('active'), 2600)
  }
  function close() {
    if ($('#toast')?.parentElement === modal) document.body.append($('#toast'))
    if (modal.open) modal.close()
    modal.replaceChildren()
    view = ''
  }
  function show(id, title, body, wide = false) {
    if ($('#toast')?.parentElement === modal) document.body.append($('#toast'))
    modal.className = wide ? 'wide' : ''
    view = id
    modal.innerHTML = `<div class="modal-head"><h2 id="dlg-title">${title}</h2>${iconButton('close', 'close', '关闭')}</div><div class="modal-body">${body}</div>`
    modal.setAttribute('aria-labelledby', 'dlg-title')
    if (!modal.open) modal.showModal()
    modal.scrollTop = 0
  }
  function header() {
    $('#top').innerHTML =
      `<div class="bar wrap"><div class="brand"><img src="${document.querySelector('link[rel=icon]').href}" alt="">像素小屋<span>Little Days</span></div><nav>
    ${!choosing ? `<button data-act="shop" class="shop-btn">${ic('bag')}商店</button>` : ''}
    ${iconButton('sound', Sound.enabled ? 'sound' : 'mute', Sound.enabled ? '关闭声音' : '开启声音')}
    ${iconButton('help', 'help', '玩法说明')}${iconButton('prefs', 'settings', '设置')}</nav></div>`
  }
  function beginScene() {
    stage?.destroy()
    stage = new Room.Stage($('#room'), (type, i) => {
      if (type === 'pet') {
        stage.pet(i)
        Sound.play('pet')
        if (choosing) return
        s.selected = i
        roster()
        save()
      } else station(type, i)
    })
    updateScene()
  }
  function updateScene() {
    stage.set(choosing ? room : s.style, choosing ? period : model.period(), s.chars, choosing)
    stage.mark = choosing ? -1 : s.selected
    Sound.period(choosing ? period : model.period())
  }
  function setup() {
    choosing = true
    room = s.style || room
    period = s.style ? model.period() : 'sunrise'
    header()
    app.className = 'wrap choose'
    app.innerHTML = `<section class="intro"><h1>${s.style ? '换一间小屋' : '选择你的小屋'}</h1>
    <p>${s.style ? '搬家时会保留伙伴、等级和所有物品。' : '和五位伙伴一起，从清晨开始新生活。'}</p></section>
    <div class="layout"><section class="left">
    <div id="room" class="stage"></div><div class="preview-foot"><span>${ic('clock')}时段预览</span>
    <div class="periods">${Object.entries(phases)
      .map(
        ([k, [title, glyph, hour]]) =>
          `<button data-time="${k}" aria-pressed="${period === k}" title="${hour}">${ic(glyph)}${title}</button>`,
      )
      .join('')}</div></div>
    </section>
    <aside class="choices"><h2>房间风格</h2>
    <div class="choices-list">${Object.entries(themes)
      .map(
        ([
          id,
          [name, detail],
        ]) => `<button class="option" data-theme="${id}" aria-pressed="${id === room}">
    <img src="${Room.roomURL(id, 'sunrise')}" alt=""><span><b>${name}</b><small>${detail}</small></span><i>${ic('check')}</i></button>`,
      )
      .join('')}</div>
    <div class="choose-bottom"><button class="primary cta" data-act="start">${s.style ? '确认房间' : '开始生活'}${ic('right')}</button>
    ${s.style ? '<button data-act="cancel-room" class="link">返回原来的小屋</button>' : '<small>随时可以在设置中更换房间</small>'}</div></aside></div>`
    beginScene()
  }
  const wallet = () =>
    `<div class="wallet">${Object.keys(currency)
      .map(
        (k) =>
          `<div class="asset" title="${currency[k]}">${symbol(k)}<div><span>${currency[k]}</span><b data-val="${k}">${short(s[k])}</b></div></div>`,
      )
      .join('')}</div>`
  function game() {
    choosing = false
    header()
    tickTime = performance.now()
    app.className = 'wrap game'
    app.innerHTML = `<section class="dashboard">
      <div class="date"><div class="sky"></div><div><b id="clock"></b><span id="day"></span></div></div>
      ${wallet()}</section>
      <div class="layout"><section class="left"><div id="room" class="stage"></div>
      <div class="room-foot"><div><b class="room-name">${ic('house')}${themes[s.style][0]}</b><span class="rate" id="rate"></span></div><div>
      ${iconButton('full', 'full', '放大房间')}<button data-act="sleepAll" class="dark">${ic('moon')}全员就寝</button></div></div>
      </section><aside class="panel"><div class="panel-top"><h2>小屋伙伴</h2><button class="link" data-act="allwork"></button></div><div id="people"></div><div id="controls"></div></aside></div>`
    beginScene()
    roster()
    stats()
  }
  function roster() {
    if (choosing) return
    const i = s.selected,
      c = s.chars[i],
      work = c.mode === 'working',
      sleep = c.mode === 'sleeping'
    stage.mark = i
    $('#people').innerHTML = s.chars
      .map(
        (ch, n) => `<button class="person" data-index="${n}" aria-pressed="${n === i}">
      ${avatar(n)}<span><b>${ch.name}</b> <small>Lv.${ch.level}</small></span>
      <span class="state ${ch.mode}">${modes[ch.mode]}</span></button>`,
      )
      .join('')
    $('[data-act="allwork"]').textContent = s.chars.some((x) => x.mode === 'idle')
      ? '一键工作'
      : s.chars.some((x) => x.mode === 'working')
        ? '全部下班'
        : '全部叫醒'
    $('#controls').innerHTML =
      `<div class="detail"><b>${c.name}</b><span>工作收入 ${num(model.rate(i), '$')} / 秒</span></div>
      <div class="actions"><button data-act="${sleep ? 'wake' : work ? 'stop' : 'work'}" class="primary">${ic(sleep ? 'sun' : work ? 'stop' : 'monitor')}${sleep ? '叫醒她' : work ? '停止工作' : '开始工作'}</button>
      <button data-act="${sleep ? 'pet' : 'sleep'}" class="soft">${ic(sleep ? 'heart' : 'moon')}${sleep ? '摸摸头' : '去睡觉'}</button></div>
      <button class="level" data-act="upgrade" ${c.level >= 90 ? 'disabled' : ''}><span>${ic('up')}${c.level >= 90 ? '最高等级' : '升级'}</span><b>${c.level >= 90 ? 'Lv.90' : symbol('tokens') + ' ' + num(model.cost(i)) + ' Token'}</b></button>`
  }
  function stats() {
    if (!choosing) {
      $('#clock').textContent = model.time()
      $('#day').textContent = '第 ' + s.day + ' 天 · ' + phases[model.period()][0]
      if ($('.sky').dataset.phase !== model.period()) {
        $('.sky').dataset.phase = model.period()
        $('.sky').innerHTML = ic(phases[model.period()][1])
      }
      $('#rate').textContent = '+$' + short(model.totalRate()) + ' / 秒'
    }
    $$('[data-val]').forEach((b) => {
      const k = b.dataset.val
      b.textContent = short(s[k])
      b.title = fmt(s[k]) + ' ' + currency[k]
    })
    if (view === 'shop') quotes()
    if (view === 'inventory') balances()
  }
  function sync() {
    const now = performance.now(),
      dt = now - tickTime
    tickTime = now
    if (!started || choosing) return
    const was = model.period()
    const dawn = model.tick(dt)
    if (dawn) {
      newDay()
      return
    }
    if (was !== model.period()) {
      updateScene()
      toast('现在是' + phases[model.period()][0] + '了')
    }
    stats()
    if (now - syncTime > 2300) {
      save()
      syncTime = now
    }
  }
  function acted() {
    updateScene()
    roster()
    stats()
    save()
  }
  function newDay() {
    close()
    Sound.play('sleep')
    stage.started = false
    acted()
    summary()
  }
  function summary() {
    const r = s.lastSummary
    if (!r) return
    show(
      'summary',
      '第 ' + r.day + ' 天结算',
      `<div class="daily">
    <div class="overview"><div>当日工作收入</div><strong>${num(r.earned, '$')}</strong></div>
    ${s.chars.map((c, i) => `<div class="row">${avatar(i)}<b>${c.name}</b><span>${num(r.byChar[i], '$')}</span></div>`).join('')}
    <button class="primary cta" data-act="close">回到第 ${s.day} 天 ${ic('right')}</button></div>`,
    )
  }
  function station(type, k) {
    sync()
    const bed = type === 'bed',
      mode = bed ? 'sleeping' : 'working'
    const n = s.chars.findIndex((p) => p.mode === mode && p.slot === k)
    const text = bed ? '床位' : '电脑'
    if (n >= 0) {
      s.selected = n
      roster()
      show(
        'station',
        text + ' ' + (k + 1),
        `<div class="row">${avatar(n)}<b>${s.chars[n].name}</b><span>${modes[mode]}</span></div><button data-act="${bed ? 'wake' : 'stop'}" class="cta primary">${bed ? '叫醒她' : '停止工作'}</button>`,
      )
      return
    }
    show(
      'station',
      text + ' ' + (k + 1) + ' · ' + (bed ? '让谁休息？' : '谁来工作？'),
      `<div class="assign-list">
    ${s.chars.map((p, i) => `<button class="row" data-to="${type}" data-slot="${k}" data-who="${i}" ${!bed && p.mode === 'sleeping' ? 'disabled' : ''}>${avatar(i)}<b>${p.name}</b><span>${!bed && p.mode === 'sleeping' ? '请先叫醒' : modes[p.mode]}</span>${ic('step')}</button>`).join('')}</div>${bed ? `<button data-act="sleepAll" class="dark cta">${ic('moon')}全员就寝</button>` : ''}`,
    )
  }
  function buyShop(tab = 'tokens') {
    const tokens = tab === 'tokens'
    show(
      'shop',
      '小屋商店',
      `<div class="store-wallet">${wallet()}</div><div class="tabs"><button data-tab="tokens" aria-pressed="${tokens}">Token 商品</button><button data-tab="exchange" aria-pressed="${!tokens}">货币兑换</button></div>
    <div class="products">${LifeGame.items
      .filter((o) => (o.to === 'tokens') === tokens)
      .map((o) => {
        const id = o.id
        return `<article class="product" data-item="${id}"><div class="art"><img src="${itemImage(tokens ? id : 'exchange-' + id)}" alt="${products[id]}"></div>
      <h3>${products[id]}</h3><p>${fmt(o.gain)} ${currency[o.to]}</p>
      <div class="price">${symbol(o.from)} ${fmt(o.cost)} ${currency[o.from]}</div>
      <div class="quantity"><div><button data-change="-1" aria-label="减少${products[id]}">${ic('minus')}</button><input inputmode="numeric" value="1" maxlength="60" aria-label="${products[id]}数量"><button data-change="1" aria-label="增加${products[id]}">${ic('plus')}</button></div><button class="link" data-max>最大</button></div>
      <button data-buy="${id}" class="primary">${tokens ? '购买' : '兑换'}</button>
      <div class="quote"></div></article>`
      })
      .join('')}</div>
      <p class="subtle">${tokens ? '升级所需的 Token 只能在这里购买。先到「货币兑换」把美元换成宝石或源石。' : '每工作一整秒结算一次美元。兑换所得可以在「Token 商品」中使用。'}</p>`,
      true,
    )
    quotes()
  }
  const amount = (str) => (/^\d{1,60}$/.test(str) ? BigInt(str) : 0n)
  const offer = (el) => LifeGame.items.find((o) => o.id === el.dataset.item)
  function quotes() {
    $$('.product').forEach((el) => {
      const o = offer(el),
        n = amount(el.querySelector('input').value),
        max = model.max(o.id),
        b = el.querySelector('[data-buy]')
      b.disabled = n === 0n || n > max
      const price = currency[o.from]
      el.querySelector('[data-max]').disabled = max === 0n
      el.querySelector('[data-change="-1"]').disabled = n <= 1n
      const quote = el.querySelector('.quote')
      const text = !n
        ? '请输入正整数'
        : n > max
          ? '还差 ' + fmt(o.cost * n - s[o.from]) + ' ' + price
          : '合计 ' +
            fmt(o.cost * n) +
            ' ' +
            price +
            ' · 得到 ' +
            fmt(o.gain * n) +
            ' ' +
            currency[o.to]
      if (quote.textContent !== text) quote.textContent = text
    })
  }
  function upgrade() {
    const n = s.selected,
      c = s.chars[n],
      price = model.cost(n)
    if (!price) return
    if (model.upgrade(n)) {
      Sound.play('upgrade')
      stage.pet(n)
      acted()
      toast(c.name + ' 升到 Lv.' + c.level + '，工作收入翻倍')
      return
    }
    show(
      'need',
      '升级 ' + c.name,
      `<div class="upgrade-preview">${avatar(n)}<strong>Lv.${c.level} ${ic('right')} Lv.${c.level + 1}</strong><span>每秒收入将达到 $${fmt(model.rate(n) * 2n)}</span></div>
    <p>本次升级需要 ${fmt(price)} Token，还差 ${fmt(price - s.tokens)} Token。</p>
    <button data-act="shop" class="primary cta">去商店看看 ${ic('right')}</button>`,
    )
  }
  function prefs() {
    const option = (id, text, value = '') =>
      `<button data-act="${id}" class="row"><b>${text}</b><span>${value}</span>${ic('step')}</button>`
    show(
      'prefs',
      '设置',
      `<div class="settings">
    ${!choosing ? option('change', '更换房间', themes[s.style][0]) + option('inventory', '查看余额') + (s.lastSummary ? option('summary', '上日结算') : '') : ''}
    ${option('assets', '自定义素材', ArtPack.count ? '已导入 ' + ArtPack.count + ' 张' : '内置画面')}
    ${s.style ? option('export', '导出存档') : ''}${option('load', '导入存档')}
    ${s.style ? option('restart', '重新开始') : ''}</div>
    <p class="subtle">${saved ? '进度自动保存在当前浏览器。' : '此浏览器无法自动保存。'}换设备前请先导出存档。</p>`,
    )
  }
  function balances() {
    Object.keys(currency).forEach((k) => {
      const el = $('[data-amount="' + k + '"]')
      if (el) el.innerText = fmt(s[k])
    })
  }
  function artPrefs() {
    show(
      'assets',
      '自定义素材',
      `<div class="settings"><p>可直接导入旧版游戏 ZIP，也可以多选原来的房间、五人合图和商店图片。请保留原文件名。</p><p>走动时显示导入的角色立绘，坐下和就寝时使用内置动画。</p><button class="primary cta" data-act="import">导入图片或 ZIP</button>
    ${ArtPack.count ? `<button class="soft cta" data-act="clear">恢复内置画面</button>` : ''}<p class="subtle">当前已导入 ${ArtPack.count} 张图片。自定义素材单独保存在本机，导出存档时不包含图片。</p></div>`,
    )
  }
  function help() {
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
  function resetgame(g) {
    close()
    model = g
    s = model.state
    room = s.style || 'japan'
    period = 'sunrise'
    save()
    if (s.style) game()
    else setup()
  }
  function download() {
    const url = URL.createObjectURL(new Blob([model.save()], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'Little-Days-Day-' + s.day + '.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
  }
  function question(title, detail, yes, label) {
    show(
      'confirm',
      title,
      `<p>${detail}</p><div class="actions"><button class="soft" data-act="close">取消</button><button class="primary" id="yes">${label}</button></div>`,
    )
    $('#yes').onclick = () => {
      if (view === 'confirm') yes()
    }
  }
  $('#pack').onchange = async (e) => {
    const files = [...e.target.files]
    e.target.value = ''
    if (!files.length || loading) return
    loading = true
    toast('正在读取素材…')
    try {
      const result = await ArtPack.import(files)
      close()
      if (choosing) setup()
      else game()
      artPrefs()
      toast(result.message)
    } catch {
      toast('没有读到可用图片，请检查文件名和格式。')
    } finally {
      loading = false
    }
  }
  $('#savein').onchange = async (e) => {
    const file = e.target.files[0]
    e.target.value = ''
    if (!file) return
    try {
      if (file.size > 500000) throw Error()
      const obj = JSON.parse(await file.text())
      if (
        !Object.hasOwn(themes, obj.style) ||
        !Array.isArray(obj.chars) ||
        obj.chars.length !== 5 ||
        !Number.isSafeInteger(obj.day) ||
        obj.day < 1
      )
        throw Error()
      const g = new LifeGame(obj)
      question(
        '载入第 ' + g.state.day + ' 天？',
        '将用这个存档替换当前进度。房间为' +
          themes[g.state.style][0] +
          '，时间为 ' +
          g.time() +
          '。',
        () => resetgame(g),
        '载入',
      )
    } catch {
      toast('存档无法读取，请选择游戏导出的 JSON 文件。')
    }
  }
  modal.addEventListener('cancel', (e) => {
    e.preventDefault()
    close()
  })
  modal.addEventListener('click', (e) => {
    if (e.target === modal) {
      const b = modal.getBoundingClientRect()
      if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom)
        close()
    }
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.open) zoom(false)
  })
  function zoom(on) {
    const btn = $('[data-act="full"]')
    if (!btn) return
    document.body.classList.toggle('zoom', on)
    btn.innerHTML = ic(on ? 'small' : 'full')
    btn.title = on ? '缩小房间' : '放大房间'
    btn.setAttribute('aria-label', btn.title)
  }
  document.addEventListener('input', (e) => {
    if (e.target.closest('.product')) quotes()
  })
  document.addEventListener('click', (e) => {
    const b = e.target.closest('button')
    if (!b || b.disabled || b.classList.contains('hot') || b.id === 'yes') return
    const d = b.dataset,
      act = d.act,
      i = s.selected,
      day = s.day
    sync()
    if (day !== s.day) return
    if (!['sound', 'pet', 'sleepAll', 'upgrade'].includes(act) && !d.buy) Sound.play('select')
    if (d.theme || d.time) {
      if (d.theme) room = d.theme
      else period = d.time
      $$('[data-theme]').forEach((el) => el.setAttribute('aria-pressed', el.dataset.theme === room))
      $$('[data-time]').forEach((el) => el.setAttribute('aria-pressed', el.dataset.time === period))
      updateScene()
      return
    }
    if (d.index != null) {
      s.selected = Number(d.index)
      roster()
      save()
      return
    }
    if (d.tab) {
      buyShop(d.tab)
      return
    }
    if (d.to) {
      const n = Number(d.who)
      s.selected = n
      const ok = d.to === 'bed' ? model.sleep(n, +d.slot) : model.work(n, +d.slot)
      close()
      if (!ok) toast('位置已被使用，请重新选择')
      if (day !== s.day) newDay()
      else acted()
      return
    }
    const product = b.closest('.product')
    if (product) {
      const input = product.querySelector('input'),
        o = offer(product),
        n = amount(input.value)
      if (d.buy) {
        if (model.buy(d.buy, n)) {
          Sound.play('cash')
          toast('获得 ' + fmt(n * o.gain) + ' ' + currency[o.to])
          input.value = '1'
          stats()
          save()
        }
      } else if (d.change) {
        input.value = String(n + BigInt(d.change) > 0n ? n + BigInt(d.change) : 1n)
      } else if ('max' in d) input.value = String(model.max(o.id))
      quotes()
      return
    }
    switch (act) {
      case 'start':
        model.setStyle(room)
        save()
        game()
        return
      case 'cancel-room':
        game()
        return
      case 'change':
        close()
        zoom(false)
        setup()
        return
      case 'shop':
        buyShop()
        return
      case 'prefs':
        prefs()
        return
      case 'help':
        help()
        return
      case 'sound':
        Sound.on(!Sound.enabled)
        if (Sound.enabled) Sound.play('select')
        header()
        return
      case 'full':
        zoom(!document.body.classList.contains('zoom'))
        return
      case 'close':
        close()
        return
      case 'summary':
        summary()
        return
      case 'pet':
        stage.pet(i)
        Sound.play('pet')
        return
      case 'allwork': {
        const any = s.chars.some((p) => p.mode === 'idle'),
          busy = s.chars.some((p) => p.mode === 'working')
        s.chars.forEach((p, n) => {
          if (any) {
            if (p.mode === 'idle') model.work(n)
          } else if (busy) model.stop(n)
          else model.wake(n)
        })
        break
      }
      case 'upgrade':
        upgrade()
        return
      case 'work':
        model.work(i)
        break
      case 'stop':
        model.stop(i)
        break
      case 'sleep':
        model.sleep(i)
        break
      case 'wake':
        model.wake(i)
        break
      case 'sleepAll':
        model.sleepAll()
        break
      case 'inventory':
        show(
          'inventory',
          '我的余额',
          Object.keys(currency)
            .map(
              (k) =>
                `<div class="row">${symbol(k)}<b>${currency[k]}</b><span data-amount="${k}"></span></div>`,
            )
            .join(''),
        )
        balances()
        return
      case 'assets':
        artPrefs()
        return
      case 'import':
        $('#pack').click()
        return
      case 'clear':
        question(
          '恢复内置画面？',
          '这会清除本机导入的图片。游戏进度将保留。',
          async () => {
            const result = await ArtPack.clear()
            close()
            if (choosing) setup()
            else game()
            toast(result.message)
          },
          '恢复',
        )
        return
      case 'export':
        download()
        return
      case 'load':
        $('#savein').click()
        return
      case 'restart':
        question(
          '重新开始？',
          '所有伙伴将回到 1 级，当前余额和天数会清零。建议先导出存档。',
          () => resetgame(new LifeGame()),
          '重新开始',
        )
        return
      default:
        return
    }
    if (modal.open) close()
    if (day !== s.day) newDay()
    else acted()
  })
  function init() {
    if (started) return
    started = true
    if (s.style) game()
    else setup()
    setInterval(sync, 150)
    const stash = () => {
      sync()
      save()
    }
    document.addEventListener('visibilitychange', () => (document.hidden ? stash() : sync()))
    window.addEventListener('pagehide', stash)
    window.addEventListener('pageshow', () => sync())
  }
  ArtPack.ready.then(init, init)
})()
