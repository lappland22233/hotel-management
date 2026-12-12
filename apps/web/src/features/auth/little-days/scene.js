/* global window, document, performance, requestAnimationFrame, cancelAnimationFrame, Image, setTimeout */
/* global ArtPack, Sprites */
/* Stage coordinates use the 16:9 artwork's 1672 x 941 design grid. */
;(() => {
  const W = 1672,
    H = 941
  const plans = {
    japan: {
      seats: [530, 702, 877, 1055, 1236],
      chair: 352,
      beds: [
        [128, 323],
        [110, 497],
        [102, 698],
        [1373, 729],
        [1542, 729],
      ],
    },
    tech: {
      seats: [501, 684, 860, 1039, 1218],
      chair: 355,
      beds: [
        [166, 368],
        [145, 523],
        [130, 714],
        [1360, 708],
        [1561, 708],
      ],
    },
    europe: {
      seats: [539, 692, 843, 996, 1150],
      chair: 348,
      beds: [
        [127, 370, 1],
        [89, 540, 1],
        [72, 744, 1],
        [1362, 745],
        [1565, 745],
      ],
    },
    original: {
      seats: [538, 714, 887, 1058, 1229],
      chair: 313,
      beds: [
        [143, 315],
        [143, 487],
        [143, 663],
        [1258, 669],
        [1448, 669],
      ],
    },
  }
  const spots = [
    [389, 578],
    [515, 807],
    [808, 865],
    [1115, 799],
    [1321, 563],
    [587, 515],
    [812, 485],
    [1037, 509],
    [356, 740],
    [1114, 646],
    [591, 667],
    [981, 849],
    [354, 859],
    [616, 853],
    [1148, 530],
    [1432, 560],
    [380, 484],
  ]
  const length = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1])
  const frame = (t, lo, hi) => Math.max(lo, Math.min(hi, t))
  const hearts = [
    '01100110',
    '12211221',
    '12322221',
    '12222221',
    '01222210',
    '00122100',
    '00011000',
  ]
  const shades = ['', '#9f2445', '#ff476a', '#ffe8f2']
  const Z = ['1111', '0001', '0010', '0100', '1000', '1111']
  function stamp(ctx, rows, cols, x, y, k) {
    rows.forEach((r, j) => {
      for (let i = 0; i < r.length; i++)
        if (r[i] !== '0') {
          ctx.fillStyle = cols[r[i]]
          ctx.fillRect(Math.round(x + i * k), Math.round(y + j * k), k, k)
        }
    })
  }
  const roomURL = (id, period) =>
    ArtPack.get(id + '-' + period)?.src || window.roomImages[id + '-' + period]
  const charArt = (i) =>
    ArtPack.get('character-' + ['gemini', 'gpt', 'grok', 'claude', 'deepseek'][i])
  const source = (i, pose) => charArt(i)?.src || Sprites.frame(i, pose).toDataURL()
  // Only straight segments outside the table are walkable.
  function through(a, b, legacy) {
    for (let s = 0; s <= 24; s++) {
      const x = a[0] + ((b[0] - a[0]) * s) / 24,
        y = a[1] + ((b[1] - a[1]) * s) / 24
      if (
        legacy
          ? x > 555 && x < 1090 && y > 380 && y < 715
          : x > 635 && x < 1010 && y > 510 && y < 753
      )
        return true
    }
    return false
  }
  const startPoints = (old) =>
    old
      ? [
          [389, 523],
          [470, 727],
          [800, 799],
          [1105, 743],
          [1300, 544],
        ]
      : spots.slice(0, 5)
  class Stage {
    constructor(root, action) {
      this.root = root
      this.action = action
      root.innerHTML =
        '<div class="backdrops"></div><canvas width="1672" height="941" aria-hidden="true"></canvas><div class="targets"></div>'
      this.ctx = root.querySelector('canvas').getContext('2d')
      this.ctx.imageSmoothingEnabled = false
      this.layer = root.querySelector('.targets')
      this.buttons = []
      this.mark = -1
      this.age = 0
      this.last = performance.now()
      this.bg = ''
      this.people = spots.slice(0, 5).map((p, i) => ({
        p: [...p],
        wake: 2400 + 1467 * i,
        path: [],
        face: 1,
        mode: 'idle',
        i,
        love: -2000,
      }))
      this.anim = requestAnimationFrame((t) => this.draw(t))
    }
    destroy() {
      cancelAnimationFrame(this.anim)
      this.dead = true
    }
    set(style, period, chars, preview = false) {
      this.preview = preview
      this.period = period
      this.style = style
      const id = roomURL(style, period),
        legacy = !!ArtPack.get(style + '-' + period)
      this.plan = legacy ? plans.original : plans[style]
      this.root.classList.toggle('original', legacy)
      if (this.bg !== id) {
        const img = new Image(),
          box = this.root.querySelector('.backdrops')
        img.alt = ''
        img.decoding = 'async'
        this.bg = id
        img.onload = () => {
          if (this.bg !== id || this.dead) return
          const old = [...box.children]
          box.append(img)
          if (!old.length || !this.active) img.className = 'in'
          else {
            img.getBoundingClientRect()
            img.classList.add('in')
          }
          this.active = true
          setTimeout(() => old.forEach((e) => e.remove()), 1550)
        }
        img.src = id
      }
      if (this.legacy !== legacy) {
        this.legacy = legacy
        this.people.forEach((p, i) => {
          p.p = [...startPoints(legacy)[i]]
          p.path = []
          p.mode = 'idle'
        })
      }
      this.chars = chars
      this.people.forEach((p, i) => {
        const c = chars[i],
          mode = preview ? 'idle' : c.mode
        const slot = preview ? null : c.slot
        if (p.mode === mode && p.slot === slot) return
        const prev = p.mode
        p.mode = mode
        p.slot = slot
        p.love = -2000
        if (mode === 'idle') {
          if (prev !== 'idle') {
            p.p = this.pickFree(p)
            p.wake = this.age + 1500 + i * 650
          }
          p.path = []
          return
        }
        const target =
          mode === 'working' ? [this.plan.seats[slot], this.plan.chair + 85] : this.plan.beds[slot]
        const dest =
          mode === 'sleeping' ? [target[0] + (slot < 3 ? 156 : -106), target[1] + 70] : target
        p.path = []
        if (prev !== 'idle' || !this.started) return
        if (through(p.p, dest, legacy)) {
          const goingUp = dest[1] < p.p[1]
          const edge = p.p[0] < 840 ? (legacy ? 475 : 560) : 1125
          const endEdge = dest[0] < 840 ? (legacy ? 475 : 560) : 1125
          if (legacy) {
            p.path.push([edge, 767], [endEdge, 767])
          } else if (goingUp) p.path.push([edge, 803], [edge, 465], [endEdge, 465])
          else p.path.push([edge, 466], [endEdge, 466], [endEdge, 807])
        }
        p.path.push(dest.slice())
        p.speed = Math.max(
          370,
          p.path.reduce((s, b, k) => s + length(k ? p.path[k - 1] : p.p, b), 0) / 1.7,
        )
      })
      this.started = true
      this.targets()
    }
    pickFree(p) {
      const pts = this.legacy
        ? [
            ...startPoints(true),
            [330, 642],
            [1103, 532],
            [1253, 509],
            [1433, 524],
            [968, 759],
            [655, 759],
          ]
        : spots
      const rest = this.people.filter((q) => q.mode === 'idle' && q !== p)
      const near = (a) =>
        Math.min(...rest.map((q) => Math.min(length(q.p, a), length(q.path.at(-1) || q.p, a))))
      return [...pts].sort((a, b) => near(b) - near(a))[0].slice()
    }
    targets() {
      this.layer.replaceChildren()
      const create = (type, i, name, x, y, w, h) => {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = 'hot ' + type
        b.dataset[type] = i
        b.setAttribute('aria-label', name)
        b.title = name
        b.style.width = (w / W) * 100 + '%'
        b.style.height = (h / H) * 100 + '%'
        b.style.left = (x / W) * 100 + '%'
        b.style.top = (y / H) * 100 + '%'
        b.onclick = () => this.action(type, i)
        this.layer.append(b)
        return b
      }
      if (!this.preview) {
        this.plan.seats.forEach((x, i) =>
          create('desk', i, '电脑 ' + (i + 1) + ' · 安排工作', x, this.plan.chair - 51, 140, 187),
        )
        this.plan.beds.forEach(([x, y, side], i) =>
          create(
            'bed',
            i,
            '床位 ' + (i + 1) + ' · 安排休息',
            x + (side ? 61 : 0),
            y + (side ? 10 : 38),
            side ? 198 : 138,
            side ? 126 : 164,
          ),
        )
      }
      this.buttons = this.people.map((p, i) =>
        create('pet', i, '摸摸 ' + this.chars[i].name, ...p.p, 127, 182),
      )
      this.people.forEach((p) => this.place(p))
    }
    place(p) {
      const b = this.buttons[p.i],
        s = this.position(p),
        [x, y, h, pose] = s
      const w = pose === 'sleep' ? 137 : pose === 'work' ? 117 : 128
      b.style.cssText =
        'left:' +
        (x / W) * 100 +
        '%;top:' +
        ((y - h * 0.5) / H) * 100 +
        '%;width:' +
        (w / W) * 100 +
        '%;height:' +
        (h / H) * 100 +
        '%;z-index:' +
        Math.floor(y)
      b.title = this.chars[p.i].name
    }
    position(p) {
      const { mode, slot } = p
      if (!p.path.length && mode === 'working')
        return [this.plan.seats[slot], this.plan.chair, 114, 'work']
      if (!p.path.length && mode === 'sleeping') {
        const [x, y, side] = this.plan.beds[slot]
        return [x, y + (side ? 39 : 0), side ? 78 : this.legacy ? 71 : 85, 'sleep', side]
      }
      return [
        p.p[0],
        p.p[1],
        this.legacy ? 191 : 196,
        this.age - p.love < 1000 ? 'happy' : p.path.length ? 'walk' : 'idle',
      ]
    }
    pet(i) {
      this.people[i].love = this.age
      this.people[i].wake = this.age + 2200
    }
    roam(p) {
      const pool = this.legacy
        ? startPoints(true).concat([
            [353, 630],
            [1098, 542],
            [1267, 530],
            [1384, 520],
            [965, 752],
            [655, 752],
            [1094, 728],
            [538, 752],
          ])
        : spots
      const reasonable = (q) => {
        const d = length(q, p.p)
        if (d < 127 || d > 480 || through(p.p, q, this.legacy)) return false
        for (const other of this.people)
          if (other !== p && other.mode === 'idle') {
            const end = other.path.at(-1) || other.p
            for (let k = 1; k <= 6; k++) {
              const t = k / 6
              const when = [p.p[0] * (1 - t) + q[0] * t, p.p[1] * (1 - t) + q[1] * t]
              if (length(when, other.p) < 150 || length(when, end) < 170) return false
            }
          }
        return true
      }
      const avail = pool.filter(reasonable)
      if (avail.length) {
        const q = avail[Math.floor(Math.random() * avail.length)]
        p.path.push(q.slice())
        p.speed = 57 + Math.random() * 26
      }
      p.wake = this.age + 2000 + Math.random() * 4600
    }
    update(p, dt) {
      if (p.mode === 'idle' && this.age - p.love < 1100) return
      if (!p.path.length && p.mode === 'idle' && this.age >= p.wake) this.roam(p)
      if (!p.path.length) return
      const q = p.path[0],
        d = length(p.p, q),
        move = (dt * p.speed) / 1000
      if (d <= move) {
        p.p = q
        p.path.shift()
        p.wake = this.age + 2000 + Math.random() * 5100
      } else {
        if (Math.abs(q[0] - p.p[0]) > 5) p.face = q[0] > p.p[0] ? 1 : -1
        p.p[0] += ((q[0] - p.p[0]) * move) / d
        p.p[1] += ((q[1] - p.p[1]) * move) / d
      }
      this.place(p)
    }
    drawPerson(p) {
      const c = this.ctx,
        [x, y, h, pose, side] = this.position(p),
        t = this.age + p.i * 427,
        heart = this.age - p.love
      const foot = pose !== 'work' && pose !== 'sleep'
      if (foot) {
        c.fillStyle = 'rgba(51,13,28,.26)'
        c.beginPath()
        c.ellipse(x, y - 4, 56, 12, 0, 0, Math.PI * 2)
        c.fill()
        if (this.mark === p.i && !this.preview) {
          c.strokeStyle = '#fff2b5'
          c.lineWidth = 4
          c.stroke()
        }
      }
      const alt = foot && charArt(p.i)
      c.save()
      if (this.period === 'night') c.filter = 'brightness(0.9) saturate(0.94)'
      if (alt) {
        const w = Math.min(170, (h * alt.naturalWidth) / alt.naturalHeight)
        c.translate(
          x,
          y - (pose === 'walk' ? Math.abs(Math.sin(t / 110)) * 8 : pose === 'happy' ? 12 : 0),
        )
        c.scale(p.face, 1)
        c.drawImage(alt, -w / 2, -h, w, h)
      } else if (side) {
        c.translate(x, y - h * 0.5)
        c.rotate(-Math.PI / 2)
        Sprites.draw(c, p.i, pose, 0, h * 0.5, h, t)
      } else Sprites.draw(c, p.i, pose, x, y, h, t, foot ? p.face : 1)
      c.restore()
      if (heart < 1350) {
        c.save()
        c.globalAlpha = frame((1350 - heart) / 440, 0, 1)
        const amp = Math.round(Math.sin(Math.min(1, heart / 350) * Math.PI) * 2)
        stamp(c, hearts, shades, x - 24 - amp * 4, y - h - 52 - heart * 0.054, 6 + amp)
        c.restore()
      } else if (pose === 'sleep') {
        for (let k = 0; k < 2; k++) {
          const s = (t / 2100 + 0.5 * k) % 1
          c.save()
          c.globalAlpha = Math.sin(s * Math.PI)
          c.shadowColor = '#462853'
          c.shadowBlur = 4
          stamp(c, Z, ['', '#fffbed'], x + 38 + 20 * s, y - h - 32 * s, 3 + Math.round(s))
          c.restore()
        }
      } else if (pose === 'work') {
        const s = (t % 2700) / 2700
        if (s < 0.59) {
          c.save()
          c.globalAlpha = Math.sin((s / 0.59) * Math.PI)
          c.font = 'bold 25px sans-serif'
          c.textAlign = 'center'
          c.lineWidth = 5
          c.strokeStyle = '#41323d'
          c.fillStyle = '#c1ffbb'
          const txt = this.chars[p.i].level > 14 ? '+ $' : '+ $' + 2 ** (this.chars[p.i].level - 1)
          c.strokeText(txt, x, y - h - 5 - s * 84)
          c.fillText(txt, x, y - h - 5 - s * 84)
          c.restore()
        }
      }
    }
    draw(now) {
      if (this.dead) return
      this.anim = requestAnimationFrame((t) => this.draw(t))
      if (!this.chars || now - this.last < 32) return
      const dt = Math.min(100, now - this.last)
      this.last = now
      this.age += dt
      this.people.forEach((p) => this.update(p, dt))
      const c = this.ctx
      c.clearRect(0, 0, W, H)
      for (let i = 0; i < 19; i++) {
        const dy = (this.age * 0.015 + i * 41) % 321
        c.fillStyle = 'rgba(255,248,197,' + 0.46 * Math.sin((dy / 321) * Math.PI) ** 2 + ')'
        c.fillRect(310 + ((i * 493) % 1035) + Math.sin(i + this.age * 0.0008) * 16, 720 - dy, 4, 4)
      }
      this.people
        .slice()
        .sort((a, b) => this.position(a)[1] - this.position(b)[1])
        .forEach((p) => this.drawPerson(p))
    }
  }
  window.Room = { Stage, roomURL, charArt, source }
})()
