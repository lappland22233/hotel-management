/* global window */
/* Little Days — deterministic model. The caller owns the real clock and storage. */
;(() => {
  'use strict'
  const NAMES = ['Gemini', 'GPT', 'Grok', 'Claude', 'DeepSeek']
  const STYLES = ['europe', 'japan', 'tech']
  const START = 6 * 60
  const END = 24 * 60
  const MINUTE = 10000
  const DAY = (END - START) * MINUTE
  const MAX_LEVEL = 90
  const ITEMS = Object.freeze(
    [
      { id: 'emerald', from: 'money', to: 'emerald', cost: 1n, gain: 7n },
      { id: 'diamond', from: 'money', to: 'diamond', cost: 100n, gain: 1n },
      { id: 'origin', from: 'money', to: 'origin', cost: 1000000n, gain: 1n },
      { id: 'jar', from: 'emerald', to: 'tokens', cost: 50n, gain: 500n },
      { id: 'bag', from: 'diamond', to: 'tokens', cost: 70n, gain: 2000n },
      { id: 'container', from: 'origin', to: 'tokens', cost: 1n, gain: 100000000n },
    ].map(Object.freeze),
  )

  function amount(value) {
    if (typeof value === 'bigint') return value > 0n ? value : 0n
    if (typeof value === 'number' && Number.isFinite(value) && value > 0)
      return BigInt(Math.floor(value))
    return typeof value === 'string' && /^\d+$/.test(value) ? BigInt(value) : 0n
  }
  function integer(value, min, max, fallback = min) {
    return Number.isSafeInteger(value) && value >= min && value <= max ? value : fallback
  }
  const validIndex = (i) => Number.isInteger(i) && i >= 0 && i < NAMES.length
  const sum = (numbers) => numbers.reduce((a, b) => a + b, 0n)

  function restore(raw) {
    if (typeof raw === 'string') {
      try {
        raw = JSON.parse(raw)
      } catch {
        raw = null
      }
    }
    raw = raw || {}
    const minutes =
      Number.isFinite(raw.minutes) && raw.minutes >= START && raw.minutes < END
        ? raw.minutes
        : START
    const occupied = { working: new Set(), sleeping: new Set() }
    const chars = NAMES.map((name, i) => {
      const saved = raw.chars?.[i] || {}
      const mode = ['working', 'sleeping'].includes(saved.mode) ? saved.mode : 'idle'
      let slot = null
      if (mode !== 'idle') {
        const taken = occupied[mode]
        slot = integer(saved.slot, 0, 4, i)
        if (taken.has(slot)) slot = NAMES.findIndex((_, index) => !taken.has(index))
        taken.add(slot)
      }
      return {
        name,
        level: integer(saved.level, 1, MAX_LEVEL),
        mode,
        slot,
        earned: amount(saved.earned),
        workMs: integer(saved.workMs, 0, DAY),
        carryMs: integer(saved.carryMs, 0, 999),
      }
    })
    const state = {
      version: 2,
      style: STYLES.includes(raw.style) ? raw.style : null,
      day: integer(raw.day, 1, Number.MAX_SAFE_INTEGER),
      minutes: Math.floor(minutes),
      // The previous version saved fractional game minutes.
      minuteMs: integer(raw.minuteMs, 0, MINUTE - 1, Math.floor((minutes % 1) * MINUTE)),
      selected: integer(raw.selected, 0, 4),
      chars,
      money: amount(raw.money),
      emerald: amount(raw.emerald),
      diamond: amount(raw.diamond),
      origin: amount(raw.origin),
      tokens: amount(raw.tokens),
      earned: sum(chars.map((c) => c.earned)),
      lastSummary: null,
    }
    const previous = raw.lastSummary
    if (previous && validDay(previous.day, state.day) && Array.isArray(previous.byChar)) {
      const byChar = NAMES.map((_, i) => amount(previous.byChar[i]))
      state.lastSummary = {
        day: previous.day,
        byChar,
        earned: sum(byChar),
        workMs: integer(previous.workMs, 0, DAY * NAMES.length),
        reason: previous.reason === 'sleep' ? 'sleep' : 'midnight',
      }
    }
    if (chars.every((c) => c.mode === 'sleeping')) {
      // Recover an interrupted save made just before the last bedtime action settled.
      settle(state, 'sleep')
    }
    return state
  }
  function validDay(day, current) {
    return Number.isSafeInteger(day) && day >= 1 && day < current
  }

  function settle(state, reason) {
    state.lastSummary = {
      day: state.day,
      earned: state.earned,
      byChar: state.chars.map((c) => c.earned),
      workMs: state.chars.reduce((a, c) => a + c.workMs, 0),
      reason,
    }
    state.day++
    state.minutes = START
    state.minuteMs = 0
    state.earned = 0n
    for (const c of state.chars) {
      c.mode = 'idle'
      c.slot = null
      c.earned = 0n
      c.workMs = 0
      // Keep any unpaid part of a second for this character's next shift.
    }
  }

  class LifeGame {
    static get items() {
      return ITEMS
    }
    constructor(saved) {
      this.state = restore(saved)
      this.fraction = 0
    }
    save() {
      return JSON.stringify(this.state, (_, v) => (typeof v === 'bigint' ? v.toString() : v))
    }
    setStyle(id) {
      if (!STYLES.includes(id)) return false
      this.state.style = id
      return true
    }
    period() {
      const m = this.state.minutes
      return m < 720 ? 'sunrise' : m < 900 ? 'noon' : m < 1140 ? 'afternoon' : 'night'
    }
    time() {
      const m = this.state.minutes
      return [Math.floor(m / 60), m % 60].map((n) => String(n).padStart(2, '0')).join(':')
    }
    rate(i) {
      return validIndex(i) ? 1n << BigInt(this.state.chars[i].level - 1) : 0n
    }
    totalRate() {
      return sum(this.state.chars.map((c, i) => (c.mode === 'working' ? this.rate(i) : 0n)))
    }
    cost(i) {
      return validIndex(i) && this.state.chars[i].level < MAX_LEVEL ? 100n * this.rate(i) : 0n
    }
    upgrade(i) {
      const price = this.cost(i)
      if (!price || this.state.tokens < price) return false
      this.state.tokens -= price
      this.state.chars[i].level++
      return true
    }
    max(id) {
      const item = ITEMS.find((it) => it.id === id)
      return item ? this.state[item.from] / item.cost : 0n
    }
    buy(id, qty = 1) {
      // Never round a requested quantity or trust a displayed/formatted price.
      if (typeof qty === 'number' && !Number.isSafeInteger(qty)) return false
      const count = amount(qty)
      if (count === 0n || count > this.max(id)) return false
      const item = ITEMS.find((it) => it.id === id)
      this.state[item.from] -= count * item.cost
      this.state[item.to] += count * item.gain
      return true
    }
    work(i, slot) {
      return this.assign(i, 'working', slot)
    }
    sleep(i, slot) {
      return this.assign(i, 'sleeping', slot)
    }
    assign(i, mode, slot) {
      if (!validIndex(i) || !['sleeping', 'working'].includes(mode)) return false
      const chars = this.state.chars
      const c = chars[i]
      if (c.mode === 'sleeping' && mode === 'working') return false
      const free = (spot) =>
        !chars.some((other) => c !== other && other.mode === mode && other.slot === spot)
      if (slot == null) {
        if (c.mode === mode) return true
        slot = free(i) ? i : chars.findIndex((_, spot) => free(spot))
      }
      if (!validIndex(slot) || !free(slot)) return false
      c.mode = mode
      c.slot = slot
      if (chars.every((person) => person.mode === 'sleeping')) this.sleepAll()
      return true
    }
    stop(i) {
      return this.leave(i, 'working')
    }
    wake(i) {
      return this.leave(i, 'sleeping')
    }
    leave(i, mode) {
      if (!validIndex(i) || this.state.chars[i].mode !== mode) return false
      this.state.chars[i].mode = 'idle'
      this.state.chars[i].slot = null
      return true
    }
    sleepAll() {
      settle(this.state, 'sleep')
      this.fraction = 0
      return true
    }
    tick(elapsedMs) {
      const s = this.state
      if (
        !s.style ||
        !Number.isFinite(elapsedMs) ||
        elapsedMs <= 0 ||
        elapsedMs > Number.MAX_SAFE_INTEGER
      )
        return false
      const accumulated = elapsedMs + this.fraction
      const elapsed = Math.floor(accumulated + 1e-7)
      this.fraction = accumulated - elapsed
      if (!elapsed) return false
      const remaining = (END - s.minutes) * MINUTE - s.minuteMs
      const active = Math.min(remaining, elapsed)
      s.chars.forEach((c, i) => {
        if (c.mode !== 'working') return
        c.workMs += active
        const ms = c.carryMs + active
        c.carryMs = ms % 1000
        const income = BigInt(Math.floor(ms / 1000)) * this.rate(i)
        c.earned += income
        s.earned += income
        s.money += income
      })
      const changed = elapsed >= remaining
      let advance = elapsed
      if (changed) {
        settle(s, 'midnight')
        // After midnight everyone is idle, so a suspended tab can skip empty days.
        advance -= remaining
        const extraDays = Math.floor(advance / DAY)
        if (extraDays) {
          s.day += extraDays - 1
          settle(s, 'midnight')
          advance %= DAY
        }
      }
      const ms = s.minuteMs + advance
      s.minutes += Math.floor(ms / MINUTE)
      s.minuteMs = ms % MINUTE
      return changed
    }
  }
  ;(typeof window === 'undefined' ? globalThis : window).LifeGame = LifeGame
})()
