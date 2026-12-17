/* global window */
/* Little Days — deterministic model. The caller owns the real clock and storage. */
// 上方英文注释意为：本文件只实现“确定性模型”，真实时钟（requestAnimationFrame / Date）与
// 存档（localStorage）由调用方负责，因此这里所有方法都不读系统时间、不直接碰存储。
// 统一依赖注入带来的好处：模型可以在测试里用固定 elapsedMs 精确推进，也便于暂停/后台补偿。
;(() => {
  // 立即执行函数包裹（IIFE）：把内部实现封闭在函数作用域内，只通过末尾挂到 window.LifeGame 暴露一个类。
  // 行首的分号用于防止与上一个文件结尾的表达式发生 ASI（自动分号插入）歧义。
  'use strict'
  // 严格模式：禁止隐式全局变量、禁止静默失败，便于尽早暴露 hand-rolled 状态机的 bug。
  // 五位“打工人”角色的固定名字，数组下标同时充当角色 id（0..4）。
  const NAMES = ['Gemini', 'GPT', 'Grok', 'Claude', 'DeepSeek']
  // 房间风格 id 白名单，与 scene.js 中的 plans 键、document.ts 里的图片键前缀保持一致。
  const STYLES = ['europe', 'japan', 'tech']
  // 一个游戏日从 06:00 开始（以“当天第几分钟”为单位，6 * 60 = 360）。
  const START = 6 * 60
  // 到 24:00 结束（24 * 60 = 1440），即午夜结算并进入下一天。
  const END = 24 * 60
  // 1 个游戏分钟 = 10000 毫秒真实时间，也就是现实 10 秒走完游戏 1 分钟。
  const MINUTE = 10000
  // 一个完整游戏日的真实毫秒数：(1440-360)=1080 游戏分钟 × 10 秒 = 10800 秒 = 3 小时。
  const DAY = (END - START) * MINUTE
  // 角色等级上限，防止 1n << level 的指数无限增长导致收益溢出。
  const MAX_LEVEL = 90
  // 兑换配方表：from 是消耗的资产字段名，to 是产出的资产字段名，cost/gain 用 BigInt 表示数量。
  // 用 BigInt 是因为 token 会膨胀到 1e8 量级、而收益按 2^(level-1) 指数增长，Number 会丢精度。
  const ITEMS = Object.freeze(
    // 六条兑换链：美元→绿宝石→token、美元→钻石→token、美元→源石→token，每条都是“低价材料换更高价 token”。
    [
      // 1 美元换 7 绿宝石。
      { id: 'emerald', from: 'money', to: 'emerald', cost: 1n, gain: 7n },
      // 100 美元换 1 钻石（高价宝石，作为下一级兑换的原料）。
      { id: 'diamond', from: 'money', to: 'diamond', cost: 100n, gain: 1n },
      // 1000000 美元换 1 源石（顶级稀有材料）。
      { id: 'origin', from: 'money', to: 'origin', cost: 1000000n, gain: 1n },
      // 50 绿宝石换 500 token（token 是升级角色等级的唯一货币）。
      { id: 'jar', from: 'emerald', to: 'tokens', cost: 50n, gain: 500n },
      // 70 钻石换 2000 token。
      { id: 'bag', from: 'diamond', to: 'tokens', cost: 70n, gain: 2000n },
      // 1 源石换 1 亿 token（后期主要 token 来源）。
      { id: 'container', from: 'origin', to: 'tokens', cost: 1n, gain: 100000000n },
      // 末尾对每条配方再 Object.freeze 一次，配合外层 freeze 形成深冻结，防止运行期被改写。
    ].map(Object.freeze),
  )

  // 把任意来源（BigInt / Number / 数字字符串 / 脏数据）规范化为“非负 BigInt 数量”。
  // 参数 value：存档或界面传入的原始数值。
  // 返回值：>= 0n 的 BigInt；无法识别时统一返回 0n，保证后续加法不会因类型混杂而抛错。
  function amount(value) {
    // 已经是 BigInt：只做下限裁剪，负数（篡改存档）按 0 处理。
    if (typeof value === 'bigint') return value > 0n ? value : 0n
    // 是有限的普通数字且为正：向下取整后转成 BigInt，避免小数进入货币系统。
    if (typeof value === 'number' && Number.isFinite(value) && value > 0)
      return BigInt(Math.floor(value))
    // 纯数字字符串（正则只允许 0-9）：直接交给 BigInt 解析；其余（负数、小数、'1e5'、'abc'）一律 0n。
    return typeof value === 'string' && /^\d+$/.test(value) ? BigInt(value) : 0n
  }
  // 把值收敛到 [min, max] 的整数区间，非法时回退到 fallback（默认取 min）。
  // 主要用于读取存档里的等级、槽位、毫秒数等，容忍历史版本的脏数据。
  function integer(value, min, max, fallback = min) {
    // 必须是安全整数且落在区间内才采信，否则用 fallback 兜底，防止 NaN/Infinity 污染状态。
    return Number.isSafeInteger(value) && value >= min && value <= max ? value : fallback
  }
  // 判断一个下标是不是合法的角色下标（0..4 的整数），供 rate/cost/assign 等方法做入参校验。
  const validIndex = (i) => Number.isInteger(i) && i >= 0 && i < NAMES.length
  // BigInt 求和辅助函数：reduce 的初值必须是 0n，否则 0 + 1n 会抛 TypeError。
  const sum = (numbers) => numbers.reduce((a, b) => a + b, 0n)

  // 从存档数据（JSON 字符串或已解析对象）恢复出一个可信的完整游戏状态。
  // 参数 raw：localStorage 里的字符串，或调用方直接给的对象；null/undefined/损坏数据都应能安全降级。
  // 返回值：全新 state 对象（不保留对 raw 的引用），所有数值都已校验、裁剪、类型统一。
  // 副作用：无（纯函数），但会调用 settle 生成 lastSummary。
  function restore(raw) {
    // 存档是字符串时先尝试 JSON.parse；解析失败则当作没有存档，而不是抛错中断游戏启动。
    if (typeof raw === 'string') {
      try {
        // 解析成功就把 raw 换成为普通对象。
        raw = JSON.parse(raw)
      } catch {
        // 解析失败（截断、被手改坏）：降级为 null，走下面的全新开局分支。
        raw = null
      }
    }
    // 兜底：null / undefined / 其他假值统一变为空对象，后面用可选链读取就不会崩。
    raw = raw || {}
    // 读取“当天已过的分钟数”：只有在 [START, END) 区间内的有限数才接受。
    const minutes =
      // 校验通过：直接沿用存档里的当前时刻。
      Number.isFinite(raw.minutes) && raw.minutes >= START && raw.minutes < END
        ? raw.minutes
        // 否则退回开局时间 06:00。
        : START
    // 记录已经被占用的工位/床位槽位，防止旧存档里两个角色挤在同一个槽位。
    const occupied = { working: new Set(), sleeping: new Set() }
    // 按固定顺序重建 5 个角色，保证 id 与 NAMES 下标一一对应（存档缺人时用默认值补齐）。
    const chars = NAMES.map((name, i) => {
      // 取第 i 个角色的存档片段；缺失时用空对象，后续每个字段各自校验。
      const saved = raw.chars?.[i] || {}
      // 只接受 'working' / 'sleeping' 两种忙碌状态，其余（含脏值）一律视作 'idle'。
      const mode = ['working', 'sleeping'].includes(saved.mode) ? saved.mode : 'idle'
      // 槽位默认 null，表示“没有占据任何工位/床位”。
      let slot = null
      // 只有忙碌状态才需要占用槽位；idle 角色不占资源。
      if (mode !== 'idle') {
        // 取出该状态对应的已占用集合。
        const taken = occupied[mode]
        // 槽位必须在 0..4 之间，非法时退回角色自己的下标作为初始候选。
        slot = integer(saved.slot, 0, 4, i)
        // 若候选槽位已被前面的人占用，则顺延到第一个空槽（避免两个精灵重叠在同一张椅子上）。
        if (taken.has(slot)) slot = NAMES.findIndex((_, index) => !taken.has(index))
        // 把最终槽位登记为已占用，供后续角色避让。
        taken.add(slot)
      }
      // 返回校验后的角色状态对象。
      return {
        // 名字来自固定表，不接受存档篡改。
        name,
        // 等级 1..MAX_LEVEL，非法值回退到 1 级。
        level: integer(saved.level, 1, MAX_LEVEL),
        // 当前状态：working（打工中）/ sleeping（睡觉中）/ idle（闲逛）。
        mode,
        // 占用的工位或床位下标；idle 时为 null。
        slot,
        // 该角色今天累计赚到的美元（BigInt）。
        earned: amount(saved.earned),
        // 该角色今天累计的工作时长（毫秒），只用于结算面板统计。
        workMs: integer(saved.workMs, 0, DAY),
        // 未满 1 秒的“零头毫秒”，跨 tick 累积，保证收益不因取整而丢失。
        carryMs: integer(saved.carryMs, 0, 999),
      }
    })
    // 组装整体状态对象，字段顺序即存档 JSON 的字段顺序。
    const state = {
      // 存档结构版本号，便于以后做迁移。
      version: 2,
      // 房间风格：必须在白名单里，否则为 null（未选择，此时 tick 不会推进时间）。
      style: STYLES.includes(raw.style) ? raw.style : null,
      // 第几天，从 1 开始；上限是安全整数，防止溢出。
      day: integer(raw.day, 1, Number.MAX_SAFE_INTEGER),
      // 当天已过分钟数，向下取整成整数分钟，小数部分交给 minuteMs 表示。
      minutes: Math.floor(minutes),
      // The previous version saved fractional game minutes.
      // 旧版本把小数分钟直接存进 minutes；这里换算成毫秒偏移，保持时间连续。
      // 取值范围 0..MINUTE-1，默认值由小数部分推算。
      minuteMs: integer(raw.minuteMs, 0, MINUTE - 1, Math.floor((minutes % 1) * MINUTE)),
      // 当前选中的角色下标（界面上被点选的高亮对象）。
      selected: integer(raw.selected, 0, 4),
      // 角色数组（5 个）。
      chars,
      // 四种资产，全部规范成 BigInt：美元、绿宝石、钻石、源石。
      money: amount(raw.money),
      // 绿宝石数量。
      emerald: amount(raw.emerald),
      // 钻石数量。
      diamond: amount(raw.diamond),
      // 源石数量。
      origin: amount(raw.origin),
      // token（升级货币）数量。
      tokens: amount(raw.tokens),
      // 全队今日总收益 = 各角色 earned 之和（不信任存档里的冗余字段，重新计算）。
      earned: sum(chars.map((c) => c.earned)),
      // 昨日结算摘要，先置空，下面若存档里有合法摘要再填回。
      lastSummary: null,
    }
    // 取出存档中的上一次结算摘要，只有当它确实属于“更早的一天”时才恢复。
    const previous = raw.lastSummary
    // 校验：摘要存在、天数合法（必须是 state.day 之前的某天）、且 byChar 是数组。
    if (previous && validDay(previous.day, state.day) && Array.isArray(previous.byChar)) {
      // 把 5 个角色的当日收益逐个规范成 BigInt，缺失/非法按 0 处理。
      const byChar = NAMES.map((_, i) => amount(previous.byChar[i]))
      // 重建摘要对象供“昨日回顾”面板显示。
      state.lastSummary = {
        // 摘要对应的游戏日。
        day: previous.day,
        // 每个角色当天的收益明细。
        byChar,
        // 当日总收益 = 明细求和（同样重算而不信任存档字段）。
        earned: sum(byChar),
        // 当日总工作时长（毫秒），上限为 5 个角色各自一整天之和。
        workMs: integer(previous.workMs, 0, DAY * NAMES.length),
        // 进入新一天的原因：'sleep'（全员睡觉触发）或 'midnight'（熬到 24:00），其余归为 midnight。
        reason: previous.reason === 'sleep' ? 'sleep' : 'midnight',
      }
    }
    // 如果存档里五个人全在睡觉，说明上次是在“全员睡觉 → 立即结算”之间被中断的。
    if (chars.every((c) => c.mode === 'sleeping')) {
      // Recover an interrupted save made just before the last bedtime action settled.
      // 补一次 sleep 结算，把状态推进到新的一天，避免读档后卡在全员沉睡的旧一天里。
      settle(state, 'sleep')
    }
    // 返回完全可信的状态对象。
    return state
  }
  // 校验摘要里的天数是否“属于过去”：必须是安全整数、>=1，且严格小于当前天数。
  function validDay(day, current) {
    // 三个条件同时满足才算合法历史摘要，否则丢弃，避免显示来自未来的脏数据。
    return Number.isSafeInteger(day) && day >= 1 && day < current
  }

  // 日结：把当前一天的成果写成摘要，然后重置到次日 06:00 的全员待机状态。
  // 参数 state：要就地修改的状态对象。
  // 参数 reason：结算原因，'sleep'（全员睡觉）或 'midnight'（时间到 24:00）。
  // 副作用：直接修改 state（day/minutes/minuteMs/earned/chars），并返回 undefined。
  function settle(state, reason) {
    // 先固化摘要，供 UI 在“新的一天”弹窗里展示昨日成绩。
    state.lastSummary = {
      // 被结算的那一天。
      day: state.day,
      // 全队当日总收益。
      earned: state.earned,
      // 逐角色拷贝当日收益（map 生成新数组，避免后续清零影响摘要）。
      byChar: state.chars.map((c) => c.earned),
      // 全队当日总工作时长。
      workMs: state.chars.reduce((a, c) => a + c.workMs, 0),
      // 记录结算原因。
      reason,
    }
    // 天数 +1。
    state.day++
    // 时间回到次日 06:00。
    state.minutes = START
    // 分钟内的毫秒偏移清零。
    state.minuteMs = 0
    // 全队当日收益清零。
    state.earned = 0n
    // 逐角色重置：全部回到 idle，释放槽位，清空当日统计。
    for (const c of state.chars) {
      // 状态改为待机，第二天需要玩家重新安排。
      c.mode = 'idle'
      // 释放工位/床位。
      c.slot = null
      // 角色当日收益清零。
      c.earned = 0n
      // 角色当日工时清零。
      c.workMs = 0
      // Keep any unpaid part of a second for this character's next shift.
      // 注意：carryMs 故意不清零——不足 1 秒的零头留到下一班继续累积，收益不会被日结吞掉。
    }
  }

  // 游戏主类：封装状态与全部玩家操作，外部只需 new LifeGame(saved) 然后周期性调用 tick(elapsedMs)。
  class LifeGame {
    // 静态 getter：把只读的兑换配方表暴露给 UI（UI 用它渲染商店按钮）。
    static get items() {
      // 直接返回已深冻结的常量数组，UI 无法修改它。
      return ITEMS
    }
    // 构造函数：接收存档（字符串或对象，可为空）并初始化模型。
    constructor(saved) {
      // 用 restore 做完整校验后再持有状态，保证 this.state 永远合法。
      this.state = restore(saved)
      // 小数毫秒累加器：把多次 tick 中不足 1ms 的零头攒起来，避免时间/收益漂移。
      this.fraction = 0
    }
    // 序列化当前状态为存档字符串。
    // 返回值：JSON 文本；BigInt 无法被 JSON 直接序列化，所以 replacer 把 BigInt 转成十进制字符串。
    save() {
      // replacer 收到每个键值，遇到 bigint 输出其字符串形式（restore 的 amount 能再解析回来）。
      return JSON.stringify(this.state, (_, v) => (typeof v === 'bigint' ? v.toString() : v))
    }
    // 设置房间风格（欧洲/日式/科技），决定背景图与座位坐标。
    // 参数 id：风格 id；返回值：true 表示设置成功，false 表示 id 非法未改动。
    setStyle(id) {
      // 白名单校验，杜绝把任意字符串写进状态导致 scene.js 找不到背景。
      if (!STYLES.includes(id)) return false
      // 写入风格。
      this.state.style = id
      // 告知调用方已生效。
      return true
    }
    // 根据当前分钟数返回时段名，用于切换背景图与背景音乐编曲。
    // 06:00-11:59 sunrise；12:00-14:59 noon；15:00-18:59 afternoon；19:00 之后 night。
    period() {
      // 取当前游戏分钟。
      const m = this.state.minutes
      // 720=12:00，900=15:00，1140=19:00，逐段判断返回对应时段 id。
      return m < 720 ? 'sunrise' : m < 900 ? 'noon' : m < 1140 ? 'afternoon' : 'night'
    }
    // 把当前游戏分钟格式化成 'HH:MM' 字符串，供界面时钟显示。
    time() {
      // 取当前分钟。
      const m = this.state.minutes
      // 小时=floor(m/60)，分钟=m%60，各自补零到两位后用 ':' 拼接。
      return [Math.floor(m / 60), m % 60].map((n) => String(n).padStart(2, '0')).join(':')
    }
    // 计算第 i 个角色每秒的收益速率（美元/秒）。
    // 公式：2^(level-1)，即 1 级 1 美元/秒，2 级 2，3 级 4……指数增长。
    // 返回 BigInt；下标非法时返回 0n。
    rate(i) {
      // 先用 validIndex 防御非法下标，再用位移实现 2 的幂（BigInt 左移）。
      return validIndex(i) ? 1n << BigInt(this.state.chars[i].level - 1) : 0n
    }
    // 汇总全队当前每秒收益：只统计状态为 'working' 的角色。
    totalRate() {
      // map 出每个工作中的角色的速率（其余为 0n），再整体求和。
      return sum(this.state.chars.map((c, i) => (c.mode === 'working' ? this.rate(i) : 0n)))
    }
    // 计算把第 i 个角色升到下一级所需 token 数。
    // 定价 = 100 × 当前速率，与收益同步指数增长；已满级或下标非法时返回 0n。
    cost(i) {
      // 满级（level === MAX_LEVEL）不再出售升级，返回 0n 让 UI 显示“已满级”。
      return validIndex(i) && this.state.chars[i].level < MAX_LEVEL ? 100n * this.rate(i) : 0n
    }
    // 执行升级：扣除 token 并让等级 +1。
    // 返回值：true 升级成功；false 表示已满级或 token 不足。
    upgrade(i) {
      // 先算价格（同时完成下标与满级校验）。
      const price = this.cost(i)
      // 价格为 0（非法/满级）或余额不足时直接失败，不做任何修改。
      if (!price || this.state.tokens < price) return false
      // 扣除对应 token。
      this.state.tokens -= price
      // 等级 +1，下一次 rate() 立即按新等级计算收益。
      this.state.chars[i].level++
      // 升级成功。
      return true
    }
    // 查询某个兑换配方当前最多能执行多少次（受原料数量限制）。
    // 参数 id：配方 id（emerald/diamond/origin/jar/bag/container）。
    // 返回值：可兑换次数（BigInt），配方不存在时返回 0n。
    max(id) {
      // 在配方表里查找该 id。
      const item = ITEMS.find((it) => it.id === id)
      // 原料余额整除单次成本 = 最大次数；查不到配方则为 0n。
      return item ? this.state[item.from] / item.cost : 0n
    }
    // 执行兑换：按数量消耗原料、增加产物。
    // 参数 id：配方 id；qty：兑换次数（默认 1，允许 BigInt 或数字）。
    // 返回值：true 表示成功；false 表示数量非法或原料不足。
    buy(id, qty = 1) {
      // Never round a requested quantity or trust a displayed/formatted price.
      // 若调用方给的是数字但不安全整数（小数、NaN、Infinity、超 2^53），直接拒绝，不做四舍五入。
      if (typeof qty === 'number' && !Number.isSafeInteger(qty)) return false
      // 用 amount 把 qty 规范化成非负 BigInt。
      const count = amount(qty)
      // 次数为 0 或超过可负担上限时拒绝交易（前置校验，保证下面减法不会变负）。
      if (count === 0n || count > this.max(id)) return false
      // 取出配方（能走到这里说明 id 合法，因为 max() 已经返回非 0）。
      const item = ITEMS.find((it) => it.id === id)
      // 扣除原料：次数 × 单次成本。
      this.state[item.from] -= count * item.cost
      // 增加产物：次数 × 单次产出。
      this.state[item.to] += count * item.gain
      // 交易成功。
      return true
    }
    // 安排第 i 个角色去工作（坐到第 slot 号工位）。
    work(i, slot) {
      // 复用统一的状态迁移逻辑，模式固定为 'working'。
      return this.assign(i, 'working', slot)
    }
    // 安排第 i 个角色去睡觉（躺到第 slot 号床位）。
    sleep(i, slot) {
      // 复用统一的状态迁移逻辑，模式固定为 'sleeping'。
      return this.assign(i, 'sleeping', slot)
    }
    // 状态迁移核心：把角色切换到指定模式并占位，处理槽位冲突与“全员睡觉即日结”。
    // 参数 i：角色下标；mode：'working' 或 'sleeping'；slot：目标槽位（null 表示自动挑选）。
    // 返回值：true 表示状态已生效（或本来就在该状态）；false 表示参数非法、槽位被占或状态不允许。
    assign(i, mode, slot) {
      // 下标必须合法，模式必须是两种忙碌状态之一。
      if (!validIndex(i) || !['sleeping', 'working'].includes(mode)) return false
      // 缓存角色数组，避免多次属性查找。
      const chars = this.state.chars
      // 取出当前角色。
      const c = chars[i]
      // 睡觉中的人不能被直接叫去工作：必须先 wake，避免“睡梦中打工”的非法状态。
      if (c.mode === 'sleeping' && mode === 'working') return false
      // 判定某个槽位是否空闲：没有其他角色处于同一模式并占用该槽位。
      const free = (spot) =>
        // some 遍历所有角色，排除自己后检查是否有人占用 spot。
        !chars.some((other) => c !== other && other.mode === mode && other.slot === spot)
      // slot 为 null 表示自动选位。
      if (slot == null) {
        // 已经在这个模式里，直接视为成功（重复点击不会报错）。
        if (c.mode === mode) return true
        // 优先用与自己下标相同的槽位（视觉上固定座位），被占则找第一个空位。
        slot = free(i) ? i : chars.findIndex((_, spot) => free(spot))
      }
      // 选出的槽位必须合法且仍空闲，否则失败（并发点击时防止两人抢同一张床）。
      if (!validIndex(slot) || !free(slot)) return false
      // 写入新模式。
      c.mode = mode
      // 记录占用槽位。
      c.slot = slot
      // 关键规则：五个人全部进入 sleeping 时立刻触发日结，进入次日 06:00。
      if (chars.every((person) => person.mode === 'sleeping')) this.sleepAll()
      // 迁移成功。
      return true
    }
    // 让角色停止工作（回到 idle）。
    stop(i) {
      // 复用 leave 逻辑，仅当当前状态是 'working' 时才生效。
      return this.leave(i, 'working')
    }
    // 让角色起床（回到 idle）。
    wake(i) {
      // 复用 leave 逻辑，仅当当前状态是 'sleeping' 时才生效。
      return this.leave(i, 'sleeping')
    }
    // 离开某个忙碌模式的通用实现：清空状态与槽位。
    // 返回值：true 表示确实从 mode 退回 idle；false 表示下标非法或本来就不在该模式。
    leave(i, mode) {
      // 下标校验 + 状态必须匹配，否则视为无效操作（不会误把工作中的人“起床”）。
      if (!validIndex(i) || this.state.chars[i].mode !== mode) return false
      // 回到待机，之后由舞台逻辑决定去哪闲逛。
      this.state.chars[i].mode = 'idle'
      // 释放工位/床位。
      this.state.chars[i].slot = null
      // 操作成功。
      return true
    }
    // 全员睡觉：立即日结并重置小数累加器。
    // 返回值：恒为 true（供 assign 里直接调用）。
    sleepAll() {
      // 以 'sleep' 为原因结算当日收益，推进到次日。
      settle(this.state, 'sleep')
      // 清掉残留的亚毫秒累加，避免跨天带来时间跳变。
      this.fraction = 0
      // 告诉调用方日结已完成。
      return true
    }
    // 推进游戏时间与收益。这是整个模型唯一的“时钟入口”。
    // 参数 elapsedMs：距上次调用经过的真实毫秒数（由宿主的 rAF/定时器测量）。
    // 返回值：true 表示本次推进跨过了午夜（发生了日结/换天），调用方可用于播放结算动画。
    // 副作用：修改 minutes/minuteMs、角色 workMs/carryMs/earned、全队 earned/money、可能推进 day。
    tick(elapsedMs) {
      // 简写引用状态对象。
      const s = this.state
      // 前置校验：未选风格（游戏未开始）、非法/非正的经过时间、超大时间（防溢出）时不做推进。
      if (
        // 还没有选房间风格，说明玩家还在开场页。
        !s.style ||
        // NaN / Infinity 等非法值。
        !Number.isFinite(elapsedMs) ||
        // 非正数（时间不能倒流）。
        elapsedMs <= 0 ||
        // 超过安全整数范围，BigInt/Number 混合运算可能失真。
        elapsedMs > Number.MAX_SAFE_INTEGER
      )
        // 校验失败，本次 tick 无任何状态变化。
        return false
      // 把上次残留的小数毫秒与本次 elapsedMs 相加。
      const accumulated = elapsedMs + this.fraction
      // 向下取整得到本次真正推进的整数毫秒（加 1e-7 补偿浮点误差，如 2999.9999996）。
      const elapsed = Math.floor(accumulated + 1e-7)
      // 把新的小数零头留到下次 tick 继续累积，保证长期不漂移。
      this.fraction = accumulated - elapsed
      // 整数部分为 0（例如两次调用间隔不足 1ms）时无需推进。
      if (!elapsed) return false
      // 距离 24:00 还剩多少毫秒：(1440-当前分钟)*每分毫秒 - 当前分钟内偏移。
      const remaining = (END - s.minutes) * MINUTE - s.minuteMs
      // 本次最多只推进到午夜：active 是真正用于结算收益的时长，超出部分留到换天后处理。
      const active = Math.min(remaining, elapsed)
      // 逐个角色累计收益：只有正在工作的角色产出金钱。
      s.chars.forEach((c, i) => {
        // 非工作状态直接跳过（idle/sleeping 不产出）。
        if (c.mode !== 'working') return
        // 累加工作时长，用于结算面板统计。
        c.workMs += active
        // 把角色自己的毫秒零头加上本次有效时长。
        const ms = c.carryMs + active
        // 余数保存为该角色的新零头，不足 1 秒的部分不结算。
        c.carryMs = ms % 1000
        // 满秒数 × 每秒速率 = 本段收益（BigInt 保证大数精确）。
        const income = BigInt(Math.floor(ms / 1000)) * this.rate(i)
        // 记到角色个人当日收益。
        c.earned += income
        // 记到全队当日收益。
        s.earned += income
        // 直接进入可用余额（美元），玩家可以立刻拿去兑换宝石。
        s.money += income
      })
      // 本次推进是否越过了 24:00（需要日结）。
      const changed = elapsed >= remaining
      // 待推进的时长，默认是全部 elapsed；跨天时会在下面扣掉已用于本天的部分。
      let advance = elapsed
      // 跨过午夜：先结算当前这一天。
      if (changed) {
        // 以 'midnight' 为原因日结，时间回到次日 06:00。
        settle(s, 'midnight')
        // After midnight everyone is idle, so a suspended tab can skip empty days.
        // 换天后全员是 idle，没有任何人在工作，因此中间整天空转可以直接快进（标签页后台休眠的补偿）。
        advance -= remaining
        // 计算还能跳过多少个“完整空白天”：每个空白天耗时为 DAY。
        const extraDays = Math.floor(advance / DAY)
        // 只有在至少跨过一个完整空白天时才快进。
        if (extraDays) {
          // day += extraDays - 1：因为上面 settle 已经 +1 天，这里先补齐剩余天数。
          s.day += extraDays - 1
          // 再结算一次，把状态（时间/收益/角色）重置到同样形态，等价于跳过多天。
          settle(s, 'midnight')
          // 剩余不足一天的部分留给下面的分钟推进。
          advance %= DAY
        }
      }
      // 当前分钟内的毫秒偏移加上剩余待推进时长。
      const ms = s.minuteMs + advance
      // 换算成完整分钟累加到当前时刻（可能跨过多个整分钟）。
      s.minutes += Math.floor(ms / MINUTE)
      // 剩余不足 1 分钟的部分保留为新的分钟内偏移。
      s.minuteMs = ms % MINUTE
      // 返回是否发生了换天，供调用方触发“新的一天”演出。
      return changed
    }
  }
  // 把类挂到全局 window 上（Node 环境退化为 globalThis），供 index.html 里的普通脚本直接使用。
  // 用 typeof window === 'undefined' 判断，使同一份代码也能在无 DOM 的单测环境中加载。
  ;(typeof window === 'undefined' ? globalThis : window).LifeGame = LifeGame
  // IIFE 结束：内部常量与辅助函数不污染全局命名空间。
})()
