/* global window, document, clearInterval, clearTimeout, setInterval, setTimeout */
/* Little Days • Window Seat. Four arrangements of the same quiet eight-bar theme. */
// 上方英文注释意为：模块名 “Window Seat（靠窗座位）”，同一段 8 小节主题有日出/中午/下午/夜晚四种编曲。
// 本文件实现一个完全用 WebAudio 实时合成的背景乐 + 交互音效，不加载任何音频文件。
;(() => {
  // IIFE：私有化所有合成器参数与节点，只通过 window.Sound 暴露 4 个方法。
  'use strict'
  // 严格模式，避免拼错变量时产生隐式全局。
  // Bass and close piano voicings, in MIDI notes.
  // 和弦库：键是根音名，值是从低到高的 MIDI 音高数组（第一个是低音 bass，后面几个是密集排列的钢琴声部）。
  const chords = {
    // C 大调：低音 C2(36) 加 C4/E4/B4 等靠近的音，营造“贴耳”的钢琴质感。
    C: [36, 52, 55, 59, 62],
    // D：低音 D2(38)。注意这里是 53/57/60/64，避开 52（E）以获得更空的听感。
    D: [38, 53, 57, 60, 64],
    // E：低音 E2(40)。
    E: [40, 55, 59, 62, 64],
    // F：低音 F2(41)，上方多一个 67(G4) 增加亮度。
    F: [41, 52, 57, 60, 67],
    // G：低音 G2(43)。
    G: [43, 53, 57, 59, 64],
    // A：低音 A1(33)，整段主题里最低的和弦，用来做“落下去”的色彩。
    A: [33, 52, 55, 59, 60],
  }
  // 四种时段编曲参数。
  // bpm 决定速度；bars 是 8 小节的根音进行（每字符一个和弦）；light 是整体音量/亮度系数；air 是高频泛音比例。
  const parts = {
    // 日出：最慢之一，音量偏轻、空气感中等，对应清晨的安静。
    sunrise: { bpm: 70, bars: 'CAFGEADG', light: 0.78, air: 0.65 },
    // 中午：最快 78bpm、最亮最响（light=1），一天中最“满”的状态。
    noon: { bpm: 78, bars: 'FGEAFCDG', light: 1, air: 0.87 },
    // 下午：稍慢、听感回落，为傍晚做过渡。
    afternoon: { bpm: 68, bars: 'AEFCDEFG', light: 0.83, air: 0.64 },
    // 夜晚：最慢 59bpm、最暗最轻，音符也会被裁掉一部分（见 beat 中的 night 判断）。
    night: { bpm: 59, bars: 'DGCFEADG', light: 0.57, air: 0.48 },
  }
  // First number is the eighth note in the bar. Leave space between phrases.
  // 旋律乐句表：每一项对应一种小节编号（0..7）的旋律节奏。
  // 每个元素是 [八分音符位置, 和弦音下标]：位置 0..7 表示小节内的第几个八分音符，下标指向 chords 数组里的音。
  const phrases = [
    // 乐句 0：第 2 拍后半、5、7 三个落点，明显的“散开”型。
    [
      // 小节内第 2 个八分音符，取和弦第 3 个音。
      [2, 3],
      // 第 5 个八分音符，取第 4 个音。
      [5, 4],
      // 第 7 个八分音符，取第 3 个音。
      [7, 3],
    ],
    // 乐句 1：短促的两音，留出更多空白。
    [
      // 第 1 个八分音符，取第 2 个音。
      [1, 2],
      // 第 4 个八分音符，取第 1 个音（低音，形成下沉感）。
      [4, 1],
    ],
    // 乐句 2：三音上行，是三小节长度的旋律。
    [
      // 第 0 个八分音符，取第 2 个音。
      [0, 2],
      // 第 3 个八分音符。
      [3, 3],
      // 第 6 个八分音符，取第 4 个音。
      [6, 4],
    ],
    // 乐句 3：只有单音，作为整段里最“空”的一小节。
    [[3, 2]],
    // 乐句 4：三个落点，音符跨度较大。
    [
      // 第 1 个八分音符，取第 4 个音（高音）。
      [1, 4],
      // 第 4 个八分音符，取第 3 个音。
      [4, 3],
      // 第 6 个八分音符，取第 2 个音。
      [6, 2],
    ],
    // 乐句 5：两音，节奏靠前。
    [
      // 第 2 个八分音符。
      [2, 1],
      // 第 5 个八分音符。
      [5, 2],
    ],
    // 乐句 6：三音，含第 7 个八分音符的弱拍。
    [
      // 第 0 个八分音符，取第 3 个音。
      [0, 3],
      // 第 4 个八分音符，取第 4 个音。
      [4, 4],
      // 第 7 个八分音符，取第 2 个音。
      [7, 2],
    ],
    // 乐句 7：空数组——该小节只有伴奏没有旋律，用来“呼吸”。
    [],
  ]
  // MIDI 音高转频率（Hz）的标准公式：A4=69 对应 440Hz，每升高一个半音乘 2^(1/12)。
  const hz = (n) => 440 * 2 ** ((n - 69) / 12)
  // 音频节点与调度状态（多条声明合并，减少重复的 let）：
  // ctx=AudioContext；master=总音量；room=混响；piano=钢琴总线；fx=音效总线。
  let ctx,
    // 总输出增益（受暂停/恢复控制，做淡入淡出）。
    master,
    // 卷积混响节点，给短促的钟琴/钢琴音符加上“小房间”的尾巴。
    room,
    // 钢琴（背景乐）总线，独立于音效总线，便于分别调音。
    piano,
    // 交互音效总线。
    fx,
    // 声音是否开启（由 UI 的音效开关控制）。
    enabled = false,
    // 前向调度定时器（每 70ms 触发一次排音）。
    timer,
    // 淡出后延迟挂起 AudioContext 的定时器，避免后台继续耗电。
    sleepTimer,
    // 下一个音符应被调度的 AudioContext 时间（秒）。
    next = 0,
    // 已排到的八分音符序号（全局递增，用于推导小节与和弦）。
    step = 0
  // 当前使用的编曲参数，默认日出；由 Sound.period(name) 切换。
  let part = parts.sunrise
  // 创建一个增益节点并连接到目标节点的小工具。
  // 参数 volume：初始增益（0..1）；destination：下游节点（AudioNode）。
  // 返回值：已连接的 GainNode。
  const gain = (volume, destination) => {
    // 新建增益节点。
    const node = ctx.createGain()
    // 设定基础音量。
    node.gain.value = volume
    // 连接到下游（总线或扬声器）。
    node.connect(destination)
    // 返回给调用方继续接线或做自动化。
    return node
  }

  // 懒初始化音频图：首次开启声音时才创建 AudioContext（浏览器要求用户手势后才能启动音频）。
  // 返回值：true 初始化成功；false 表示浏览器不支持 WebAudio。
  // 副作用：创建并连接所有节点，写入模块级变量 ctx/master/room/piano/fx。
  function init() {
    // 兼容旧版 Safari 的前缀写法。
    const Context = window.AudioContext || window.webkitAudioContext
    // 不支持 WebAudio 就放弃（游戏仍可静音运行）。
    if (!Context) return false
    // 创建音频上下文。
    ctx = new Context()
    // 总输出初始增益为 0（静音起步），真正播放时由 sync 淡入，避免爆音。
    master = gain(0, ctx.destination)
    // 低通滤波器：把整体高频削掉一些，模拟“老房间 + 远处钢琴”的温暖感。
    const warmth = ctx.createBiquadFilter()
    // 低通类型：只让低于截止频率的声音通过。
    warmth.type = 'lowpass'
    // 截止频率 2500Hz——高频泛音被柔化，听感不刺耳。
    warmth.frequency.value = 2500
    // Q 值 0.1：几乎不加共振峰，避免滤波在截止点出现“哨音”。
    warmth.Q.value = 0.1
    // 滤波器串进总输出。
    warmth.connect(master)
    // 钢琴总线音量 0.8，接到温暖滤波器。
    piano = gain(0.8, warmth)
    // 音效总线音量 0.87，直接接总输出（音效要比背景乐清晰）。
    fx = gain(0.87, master)
    // A short, dark room tail softens the edge of the tiny bell notes.
    // 生成一段 1.28 秒的脉冲响应（impulse response），用作卷积混响的“房间尾巴”。
    // 参数：2 声道，长度 = 采样率 × 1.28 秒，采样率取设备默认。
    const impulse = ctx.createBuffer(2, Math.floor(ctx.sampleRate * 1.28), ctx.sampleRate)
    // 左右声道分别填充噪声。
    for (let ch = 0; ch < 2; ch++) {
      // 取得该声道的 Float32 采样数组。
      const samples = impulse.getChannelData(ch)
      // 一阶低通的状态量，让噪声逐样本变得更“暗”（高频衰减）。
      let last = 0
      // 逐样本生成。
      for (let i = 0; i < samples.length; i++) {
        // 一阶 IIR 低通：65% 保留上一样本 + 35% 新白噪声，得到柔和的暗色噪声。
        last = 0.65 * last + 0.35 * (Math.random() * 2 - 1)
        // 乘上三次方衰减包络（越往后越接近 0），形成自然混响尾音。
        samples[i] = last * (1 - i / samples.length) ** 3
      }
    }
    // 创建卷积节点，用上面的脉冲响应做混响。
    room = ctx.createConvolver()
    // 绑定脉冲响应。
    room.buffer = impulse
    // 混响湿声经 0.21 的增益后并入温暖总线（湿声很轻，只做空间感）。
    room.connect(gain(0.21, warmth))
    // 钢琴声也送一份进混响。
    piano.connect(room)
    // 音效也送一份进混响，使点击声融入同一空间。
    fx.connect(room)
    // 初始化成功。
    return true
  }

  // 播放单个正弦音符，并做 ADSR 式的“快起慢落”包络。
  // 参数 bus：目标总线；n：MIDI 音高；time：起始时间（AudioContext 时间轴，秒）；
  //      volume：峰值音量；duration：总时长（秒）；attack：起音时长（秒）；ratio：频率倍数（用于合成泛音）。
  // 副作用：创建振荡器与增益节点，播放结束后自动断开释放资源。
  function tone(bus, n, time, volume, duration, attack = 0.018, ratio = 1) {
    // 振荡器（音源）与它专属的增益包络节点（初始 0，由下面的自动化推上去）。
    const source = ctx.createOscillator(),
      amp = gain(0, bus)
    // 正弦波：最接近钟琴/柔钢琴的纯净音色。
    source.type = 'sine'
    // 设定频率：MIDI 转 Hz 后再乘 ratio（2.004 近似高八度，3.012 近似十二度泛音）。
    source.frequency.value = hz(n) * ratio
    // 振荡器接包络。
    source.connect(amp)
    // 起音前把包络压到 0，确保没有咔哒声。
    amp.gain.setValueAtTime(0, time)
    // 在 attack 时长内线性升到峰值音量。
    amp.gain.linearRampToValueAtTime(volume, time + attack)
    // 之后指数衰减到极小值（0.00001），指数曲线比线性更接近真实乐器的自然衰减。
    amp.gain.exponentialRampToValueAtTime(0.00001, time + duration)
    // 在指定时刻启动振荡器（提前排程，保证节奏精准）。
    source.start(time)
    // 在包络结束后多留 12ms 再停止，避免截断产生爆音。
    source.stop(time + duration + 0.012)
    // 播放结束回调：断开节点，让垃圾回收器回收音频资源。
    source.onended = () => {
      // 断开振荡器。
      source.disconnect()
      // 断开包络增益节点。
      amp.disconnect()
    }
  }
  // 弹一个“钢琴键”：由基音 + 两个高次泛音叠加而成，泛音音量由当前编曲的 air 参数控制。
  // 参数 n：MIDI 音高；time：起始时间；volume：基音音量；length：基音时长。
  function key(n, time, volume, length) {
    // 基音：起音 28ms，稍慢于音效，听感更“软”。
    tone(piano, n, time, volume, length, 0.028)
    // 第一泛音：频率 ×2.004（略微失谐的高八度），音量约为 air×29%，时长减半，制造金属光泽。
    tone(piano, n, time, volume * part.air * 0.29, length * 0.48, 0.016, 2.004)
    // 第二泛音：频率 ×3.012（十二度），更轻更短，只提供“叮”的一点点空气感。
    tone(piano, n, time, volume * part.air * 0.09, length * 0.25, 0.013, 3.012)
  }
  // 排一个小分片（八分音符）的所有声音：伴奏和弦 + 旋律乐句。
  // 参数 s：全局八分音符序号；t：该分片的绝对播放时间（秒）。
  function beat(s, t) {
    // i=小节内第几个八分音符（0..7）；bar=第几小节（0..7）；cycle=第几轮 8 小节循环（0..3）。
    const i = s % 8,
      bar = Math.floor(s / 8) % 8,
      cycle = Math.floor(s / 64) % 4
    // 当前小节的和弦音高数组（由根音字符在 chords 表中查得）。
    const chord = chords[part.bars[bar]],
      // a=整体亮度/音量系数。
      a = part.light,
      // q=一拍的秒数（60 / BPM），用来把“拍”换算成音符时值。
      q = 60 / part.bpm
    // 每小节第一拍：低音 + 两个错开几十毫秒的和弦音，模拟左手伴奏的“扫弦”感。
    if (i === 0) {
      // 低音（和弦第 0 个音），时值约 4.9 拍，作为整小节的地基。
      key(chord[0], t, 0.091 * a, q * 4.9)
      // 第 1 个和弦音延迟 36ms 进入，形成轻微的琶音错位。
      key(chord[1], t + 0.036, 0.057 * a, q * 4.3)
      // 第 3 个和弦音再延迟 83ms，音量更小，只补色彩。
      key(chord[3], t + 0.083, 0.041 * a, q * 4.1)
    }
    // 第 2 个八分音符：单独补一个中声部音，让和声在小节中段保持“活着”。
    if (i === 2) key(chord[2], t, 0.045 * a, q * 3.6)
    // 第 5 个八分音符：夜晚时段只在偶数小节补音（夜晚编曲更稀疏）。
    if (i === 5 && (part !== parts.night || bar % 2 === 0)) {
      // 交替取第 4 或第 3 个和弦音（由轮次奇偶决定），产生 A/B 两小节的和声呼吸。
      key(chord[cycle % 2 === 0 ? 4 : 3], t + 0.018, 0.041 * a, q * 3.1)
    }
    // 第 6 个八分音符：奇数小节加一个高八度根音（+12），夜晚时段整体省略。
    if (i === 6 && bar % 2 === 1 && part !== parts.night) key(chord[0] + 12, t, 0.041 * a, q * 2.2)
    // 选出当前小节对应的旋律乐句：小节序号交替偏移，使 8 小节内旋律不重复得太规律。
    const phrase = phrases[(bar + cycle * 2) % 8]
    // 遍历乐句中的每个落点 [八分位置, 和弦音下标]。
    for (const [offset, index] of phrase) {
      // 只处理与当前分片对齐的落点；夜晚时段还会跳过第 7 个八分音符（进一步留白）。
      if (offset !== i || (part === parts.night && offset === 7)) continue
      // 旋律音高 = 和弦音 + 12（高八度），延迟 53ms 进入，与伴奏稍微错开。
      const note = chord[index] + 12,
        at = t + 0.053
      // 旋律主体音：音量 3.5%，时值 3.4 拍，起音 15ms。
      tone(piano, note, at, 0.035 * a, q * 3.4, 0.015)
      // 旋律的泛音层：极轻（0.6%×air）、很短，只负责“闪”一下。
      tone(piano, note, at, 0.006 * a * part.air, q * 1.4, 0.008, 2.018)
    }
  }
  // 前向调度（look-ahead scheduling）：提前把未来 170ms 内的音符排进音频时间轴。
  // WebAudio 的 start(time) 是精确的，因此用 setInterval 粗粒度驱动 + 时间轴细粒度排程最稳。
  // 副作用：推进 step/next，创建振荡器节点。
  function schedule() {
    // 声音关闭或页面在后台时完全不排程，省电。
    if (!enabled || document.hidden) return
    // Do not replay a backlog of notes after a blocked animation frame.
    // 如果调度落后于当前时间（例如主线程被阻塞），把基准时间重置到现在+40ms，
    // 否则会一次性把积压的音符全部“补播”，形成一串爆音。
    if (next < ctx.currentTime) next = ctx.currentTime + 0.04
    // 只要下一个音符还在“未来 170ms”窗口内，就继续排。
    while (next < ctx.currentTime + 0.17) {
      // 排第 step 个八分音符（step++ 同时自增）。
      beat(step++, next)
      // 推进到下一个八分音符：8 分音符 = 半拍 = 30 / BPM 秒。
      next += 30 / part.bpm
    }
  }
  // 同步播放状态：根据 enabled 与页面可见性淡入/淡出，并管理定时器。
  // 副作用：清除并重建 timer/sleepTimer，调用 ctx.resume()/ctx.suspend()。
  function sync() {
    // 每次同步先清掉旧的调度定时器，避免重复排程。
    clearInterval(timer)
    // 也清掉待执行的“挂起”定时器，防止刚恢复就被挂起。
    clearTimeout(sleepTimer)
    // 音频图还没创建（从未开启过声音）就无事可做。
    if (!ctx) return
    // 关闭状态或页面不可见：淡出并挂起。
    if (!enabled || document.hidden) {
      // 用 setTargetAtTime 做指数趋近的平滑淡出（时间常数 25ms），避免硬切产生“咔”声。
      master.gain.setTargetAtTime(0, ctx.currentTime, 0.025)
      // 125ms 后再真正挂起上下文（留出淡出时间）。
      sleepTimer = setTimeout(() => {
        // 二次确认仍处于静音/后台状态（期间可能已被重新开启）。
        if (!enabled || document.hidden) ctx.suspend().catch(() => {})
        // 125 毫秒延迟。
      }, 125)
      // 静音分支到此结束。
      return
    }
    // 恢复被挂起的上下文（浏览器可能因自动播放策略而 reject，用空 catch 忽略）。
    ctx.resume().catch(() => {})
    // 平滑淡入到 0.85 总音量（时间常数 48ms，比淡出略慢，听感更柔和）。
    master.gain.setTargetAtTime(0.85, ctx.currentTime, 0.048)
    // 立刻补排一次，避免恢复后出现空档。
    schedule()
    // 之后每 70ms 驱动一次前向调度（远小于 170ms 窗口，保证不断音）。
    timer = setInterval(schedule, 70)
  }
  // 交互音效表：每个音效是一串 [相对延迟(秒), MIDI 音高, 音量, 时长(秒)] 的音符序列。
  const sounds = {
    // 选中/悬停：两个极高音的快速“嗒”，轻而短。
    select: [
      // 0ms 立即播放 76(E5)，音量 5.5%，时长 0.21s，作为点击的主音。
      [0, 76, 0.055, 0.21],
      // 30ms 后接 83(B5)，音量更小，形成上行的“滴”声。
      [0.03, 83, 0.023, 0.15],
    ],
    // 摸头：三音上行的小三度琶音，温柔。
    pet: [
      // 0ms：E5。
      [0, 76, 0.068, 0.5],
      // 82ms：A5。
      [0.082, 81, 0.059, 0.54],
      // 170ms：C6，收在高处，像“开心”的反馈。
      [0.17, 84, 0.062, 0.71],
    ],
    // 升级：五音大调琶音（G4→C5→E5→G5→C6），音高逐级上升，营造“成长”的成就感。
    upgrade: [
      // 0ms：G4。
      [0, 67, 0.079, 0.56],
      // 82ms：C5。
      [0.082, 72, 0.075, 0.65],
      // 170ms：E5。
      [0.17, 76, 0.067, 0.66],
      // 260ms：G5。
      [0.26, 79, 0.06, 0.83],
      // 360ms：C6，最长音收尾。
      [0.36, 84, 0.069, 1.22],
    ],
    // 收钱：G5 → D6 的高音跳跃 + 一个极短的装饰音，像硬币碰撞。
    cash: [
      // 0ms：G5。
      [0, 79, 0.066, 0.32],
      // 85ms：D6。
      [0.085, 86, 0.071, 0.54],
      // 92ms：G6 的极短“叮”，只 17ms 音量，模拟金属泛音。
      [0.092, 91, 0.017, 0.3],
    ],
    // 睡觉：下行四音（E5→C5→G4→C4），音高越来越低、时长越来越长，像缓缓沉入睡眠。
    sleep: [
      // 0ms：E5，1.1s。
      [0, 76, 0.048, 1.1],
      // 210ms：C5，1.3s。
      [0.21, 72, 0.06, 1.3],
      // 440ms：G4，1.75s。
      [0.44, 67, 0.061, 1.75],
      // 680ms：C4，2s，最低最长的收尾音。
      [0.68, 60, 0.06, 2],
    ],
  }
  // 对外接口：挂到 window.Sound，并用 freeze 防止外部替换方法。
  window.Sound = Object.freeze({
    // 只读属性：当前是否开启声音。
    get enabled() {
      // 返回内部开关状态。
      return enabled
    },
    // 开启/关闭声音。
    // 参数 value：任意真值表示开启。
    // 返回值：布尔值，实际生效的状态（初始化失败时可能仍为 false）。
    on(value) {
      // 需要开启但音频图还没建：首次开启时懒初始化。
      if (value && !ctx) {
        try {
          // init() 返回 false 表示浏览器不支持，直接失败（保持静音）。
          if (!init()) return false
        } catch {
          // 初始化过程中抛错（如上下文数量超限）：关掉半成品上下文并复位，返回失败。
          ctx?.close().catch(() => {})
          // 清空引用，下次还能重新尝试。
          ctx = null
          // 告知调用方开启失败。
          return false
        }
      }
      // 记录开关状态（强制转成布尔）。
      enabled = Boolean(value)
      // 应用淡入/淡出与调度。
      sync()
      // 返回最终状态。
      return enabled
    },
    // 切换编曲（时段）：由游戏时钟变化时调用。
    // 参数 name：'sunrise' | 'noon' | 'afternoon' | 'night'。
    // 副作用：替换 part，之后排程的音符立刻使用新速度与和弦进行。
    period(name) {
      // hasOwn 检查自有属性，避免传入 'toString' 之类的原型链键造成异常。
      if (Object.hasOwn(parts, name)) part = parts[name]
    },
    // 播放一次性交互音效。
    // 参数 name：sounds 表中的键。
    // 副作用：在 fx 总线上排一串短音；未开启声音或页面在后台时静默忽略。
    play(name) {
      // 三重守卫：声音未开启、页面不可见、音效名不存在，都直接返回。
      if (!enabled || document.hidden || !Object.hasOwn(sounds, name)) return
      // 基准时间取当前时间 + 8ms，给主线程一点调度余量，避免 start 时间已过导致立即播出。
      const base = ctx.currentTime + 0.008
      // 逐音符播放。
      for (const [offset, note, v, length] of sounds[name]) {
        // 主体音：起音 6ms（比背景乐更“硬”，点击反馈更干脆）。
        tone(fx, note, base + offset, v, length, 0.006)
        // 泛音层：音量 15%，时长减半，高频略失谐，增加“电子钟”质感。
        tone(fx, note, base + offset, v * 0.15, length * 0.48, 0.004, 2.008)
      }
    },
  })
  // 监听页面可见性变化：切到后台时淡出并挂起，切回前台自动淡入续播。
  document.addEventListener('visibilitychange', sync)
  // IIFE 结束。
})()
