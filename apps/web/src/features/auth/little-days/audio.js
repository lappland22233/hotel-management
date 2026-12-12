/* global window, document, clearInterval, clearTimeout, setInterval, setTimeout */
/* Little Days • Window Seat. Four arrangements of the same quiet eight-bar theme. */
;(() => {
  'use strict'
  // Bass and close piano voicings, in MIDI notes.
  const chords = {
    C: [36, 52, 55, 59, 62],
    D: [38, 53, 57, 60, 64],
    E: [40, 55, 59, 62, 64],
    F: [41, 52, 57, 60, 67],
    G: [43, 53, 57, 59, 64],
    A: [33, 52, 55, 59, 60],
  }
  const parts = {
    sunrise: { bpm: 70, bars: 'CAFGEADG', light: 0.78, air: 0.65 },
    noon: { bpm: 78, bars: 'FGEAFCDG', light: 1, air: 0.87 },
    afternoon: { bpm: 68, bars: 'AEFCDEFG', light: 0.83, air: 0.64 },
    night: { bpm: 59, bars: 'DGCFEADG', light: 0.57, air: 0.48 },
  }
  // First number is the eighth note in the bar. Leave space between phrases.
  const phrases = [
    [
      [2, 3],
      [5, 4],
      [7, 3],
    ],
    [
      [1, 2],
      [4, 1],
    ],
    [
      [0, 2],
      [3, 3],
      [6, 4],
    ],
    [[3, 2]],
    [
      [1, 4],
      [4, 3],
      [6, 2],
    ],
    [
      [2, 1],
      [5, 2],
    ],
    [
      [0, 3],
      [4, 4],
      [7, 2],
    ],
    [],
  ]
  const hz = (n) => 440 * 2 ** ((n - 69) / 12)
  let ctx,
    master,
    room,
    piano,
    fx,
    enabled = false,
    timer,
    sleepTimer,
    next = 0,
    step = 0
  let part = parts.sunrise
  const gain = (volume, destination) => {
    const node = ctx.createGain()
    node.gain.value = volume
    node.connect(destination)
    return node
  }

  function init() {
    const Context = window.AudioContext || window.webkitAudioContext
    if (!Context) return false
    ctx = new Context()
    master = gain(0, ctx.destination)
    const warmth = ctx.createBiquadFilter()
    warmth.type = 'lowpass'
    warmth.frequency.value = 2500
    warmth.Q.value = 0.1
    warmth.connect(master)
    piano = gain(0.8, warmth)
    fx = gain(0.87, master)
    // A short, dark room tail softens the edge of the tiny bell notes.
    const impulse = ctx.createBuffer(2, Math.floor(ctx.sampleRate * 1.28), ctx.sampleRate)
    for (let ch = 0; ch < 2; ch++) {
      const samples = impulse.getChannelData(ch)
      let last = 0
      for (let i = 0; i < samples.length; i++) {
        last = 0.65 * last + 0.35 * (Math.random() * 2 - 1)
        samples[i] = last * (1 - i / samples.length) ** 3
      }
    }
    room = ctx.createConvolver()
    room.buffer = impulse
    room.connect(gain(0.21, warmth))
    piano.connect(room)
    fx.connect(room)
    return true
  }

  function tone(bus, n, time, volume, duration, attack = 0.018, ratio = 1) {
    const source = ctx.createOscillator(),
      amp = gain(0, bus)
    source.type = 'sine'
    source.frequency.value = hz(n) * ratio
    source.connect(amp)
    amp.gain.setValueAtTime(0, time)
    amp.gain.linearRampToValueAtTime(volume, time + attack)
    amp.gain.exponentialRampToValueAtTime(0.00001, time + duration)
    source.start(time)
    source.stop(time + duration + 0.012)
    source.onended = () => {
      source.disconnect()
      amp.disconnect()
    }
  }
  function key(n, time, volume, length) {
    tone(piano, n, time, volume, length, 0.028)
    tone(piano, n, time, volume * part.air * 0.29, length * 0.48, 0.016, 2.004)
    tone(piano, n, time, volume * part.air * 0.09, length * 0.25, 0.013, 3.012)
  }
  function beat(s, t) {
    const i = s % 8,
      bar = Math.floor(s / 8) % 8,
      cycle = Math.floor(s / 64) % 4
    const chord = chords[part.bars[bar]],
      a = part.light,
      q = 60 / part.bpm
    if (i === 0) {
      key(chord[0], t, 0.091 * a, q * 4.9)
      key(chord[1], t + 0.036, 0.057 * a, q * 4.3)
      key(chord[3], t + 0.083, 0.041 * a, q * 4.1)
    }
    if (i === 2) key(chord[2], t, 0.045 * a, q * 3.6)
    if (i === 5 && (part !== parts.night || bar % 2 === 0)) {
      key(chord[cycle % 2 === 0 ? 4 : 3], t + 0.018, 0.041 * a, q * 3.1)
    }
    if (i === 6 && bar % 2 === 1 && part !== parts.night) key(chord[0] + 12, t, 0.041 * a, q * 2.2)
    const phrase = phrases[(bar + cycle * 2) % 8]
    for (const [offset, index] of phrase) {
      if (offset !== i || (part === parts.night && offset === 7)) continue
      const note = chord[index] + 12,
        at = t + 0.053
      tone(piano, note, at, 0.035 * a, q * 3.4, 0.015)
      tone(piano, note, at, 0.006 * a * part.air, q * 1.4, 0.008, 2.018)
    }
  }
  function schedule() {
    if (!enabled || document.hidden) return
    // Do not replay a backlog of notes after a blocked animation frame.
    if (next < ctx.currentTime) next = ctx.currentTime + 0.04
    while (next < ctx.currentTime + 0.17) {
      beat(step++, next)
      next += 30 / part.bpm
    }
  }
  function sync() {
    clearInterval(timer)
    clearTimeout(sleepTimer)
    if (!ctx) return
    if (!enabled || document.hidden) {
      master.gain.setTargetAtTime(0, ctx.currentTime, 0.025)
      sleepTimer = setTimeout(() => {
        if (!enabled || document.hidden) ctx.suspend().catch(() => {})
      }, 125)
      return
    }
    ctx.resume().catch(() => {})
    master.gain.setTargetAtTime(0.85, ctx.currentTime, 0.048)
    schedule()
    timer = setInterval(schedule, 70)
  }
  const sounds = {
    select: [
      [0, 76, 0.055, 0.21],
      [0.03, 83, 0.023, 0.15],
    ],
    pet: [
      [0, 76, 0.068, 0.5],
      [0.082, 81, 0.059, 0.54],
      [0.17, 84, 0.062, 0.71],
    ],
    upgrade: [
      [0, 67, 0.079, 0.56],
      [0.082, 72, 0.075, 0.65],
      [0.17, 76, 0.067, 0.66],
      [0.26, 79, 0.06, 0.83],
      [0.36, 84, 0.069, 1.22],
    ],
    cash: [
      [0, 79, 0.066, 0.32],
      [0.085, 86, 0.071, 0.54],
      [0.092, 91, 0.017, 0.3],
    ],
    sleep: [
      [0, 76, 0.048, 1.1],
      [0.21, 72, 0.06, 1.3],
      [0.44, 67, 0.061, 1.75],
      [0.68, 60, 0.06, 2],
    ],
  }
  window.Sound = Object.freeze({
    get enabled() {
      return enabled
    },
    on(value) {
      if (value && !ctx) {
        try {
          if (!init()) return false
        } catch {
          ctx?.close().catch(() => {})
          ctx = null
          return false
        }
      }
      enabled = Boolean(value)
      sync()
      return enabled
    },
    period(name) {
      if (Object.hasOwn(parts, name)) part = parts[name]
    },
    play(name) {
      if (!enabled || document.hidden || !Object.hasOwn(sounds, name)) return
      const base = ctx.currentTime + 0.008
      for (const [offset, note, v, length] of sounds[name]) {
        tone(fx, note, base + offset, v, length, 0.006)
        tone(fx, note, base + offset, v * 0.15, length * 0.48, 0.004, 2.008)
      }
    },
  })
  document.addEventListener('visibilitychange', sync)
})()
