/* global window, document */
/* Little Days · hand-pixelled cast. Each pose is made on its own integer grid. */
;(() => {
  'use strict'
  const ink = '#241731',
    lash = '#381731',
    skin = '#ffdfbb',
    skin2 = '#fff1d8',
    tan = '#ed917c',
    blush = '#ff9f91'
  const white = '#fffdf4',
    ice = '#c4d6fc',
    gold = '#ffb633',
    shine = '#fff197',
    bronze = '#9d461f'
  const palette = [
    {
      hair: '4b236f 7930ae ab46dc d872fa f6bcff',
      tips: '262577 3649b8 3882f5 50ccff caeeff',
      iris: '781254 df2592 ff83c4',
      wear: '401e78 7431c4 ad6cff',
      trim: 'ffb222 fff8b4',
      shoe: '#67269f',
    },
    {
      hair: '674587 9569bd bd9ee6 dcc2fa fff3ff',
      tips: '573377 8953ae a97bdc ddbaff fff6ff',
      iris: '4f217b 933bea d4a1ff',
      wear: '482351 9058b7 c89ee9',
      trim: 'dfb4ff fffffb',
      shoe: '#603184',
    },
    {
      hair: '782831 b33c28 f47633 ffab56 ffe6a5',
      tips: '6b1f26 ab332b e65924 ff8e38 ffcd7d',
      iris: '10378a 1b8df5 71f6ff',
      wear: '291933 43214a 80305a',
      trim: 'dd8025 ffe074',
      shoe: '#30172e',
    },
    {
      hair: '75201a b23b15 e86219 ff9235 ffce72',
      tips: '69201d a32c14 df4814 ff7926 ffaf42',
      iris: '72300f d4761f ffe265',
      wear: '823114 d96918 ffa626',
      trim: 'ffb834 fff3b4',
      shoe: '#7b3619',
    },
    {
      hair: '102256 1643a1 2169cc 379eff 9cdeff',
      tips: '0b245e 16439f 2573e3 39beff c3efff',
      iris: '233b92 198aee 6ae6ff',
      wear: '131f50 20459d 679df4',
      trim: 'a4dbff fffefc',
      shoe: '#142b69',
    },
  ].map((p) => {
    for (const key of ['hair', 'tips', 'iris', 'wear', 'trim'])
      p[key] = p[key].split(' ').map((c) => '#' + c)
    return p
  })
  const dims = {
    idle: [56, 72],
    walk: [56, 72],
    happy: [56, 72],
    portrait: [46, 42],
    work: [50, 48],
    sleep: [46, 30],
  }
  const cache = new Map()
  function canvas(w, h) {
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    return c
  }

  function paint(id, pose, step, blink, sway) {
    const [w, h] = dims[pose],
      surface = canvas(w, h),
      ctx = surface.getContext('2d', { alpha: true })
    const p = palette[id],
      [H, D, M, L, F] = p.hair,
      [T, U, V, W, X] = p.tips,
      [B, A, C] = p.wear,
      [G, K] = p.trim
    let ox = Math.floor((w - 1) / 2),
      oy = 0,
      dir = 1
    const rect = (c, x, y, r = 1, t = 1) => {
      ctx.fillStyle = c
      ctx.fillRect(ox + (dir < 0 ? 1 - x - r : x), oy + y, r, t)
    }
    const dot = (c, x, y) => rect(c, x, y)
    function line(c, ...a) {
      let x = a[0],
        y = a[1]
      for (let i = 2; i < a.length; i += 2) {
        const u = a[i],
          v = a[i + 1],
          dx = Math.abs(u - x),
          dy = -Math.abs(v - y),
          sx = x < u ? 1 : -1,
          sy = y < v ? 1 : -1
        let err = dx + dy
        for (;;) {
          dot(c, x, y)
          if (x === u && y === v) break
          const e = err * 2
          if (e >= dy) {
            err += dy
            x += sx
          }
          if (e <= dx) {
            err += dx
            y += sy
          }
        }
      }
    }
    function poly(c, ...a) {
      const n = a.length,
        ys = a.filter((_, i) => i % 2),
        max = Math.max(...ys)
      for (let y = Math.min(...ys); y < max; y++) {
        const edges = []
        for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
          const u = a[i + 1],
            v = a[j + 1]
          if (u > y !== v > y) edges.push(a[i] + ((y - u) * (a[j] - a[i])) / (v - u))
        }
        edges.sort((a, b) => a - b)
        for (let k = 0; k + 1 < edges.length; k += 2) {
          const x = Math.ceil(edges[k])
          rect(c, x, y, Math.floor(edges[k + 1]) - x + 1)
        }
      }
      line(c, ...a, a[0], a[1])
    }
    function oval(c, x, y, rx, ry) {
      for (let j = -ry; j <= ry; j++) {
        const r = Math.round(rx * Math.sqrt(1 - (j * j) / ((ry + 0.13) * (ry + 0.13))))
        rect(c, x - r, y + j, r * 2 + 1)
      }
    }
    function jewel(x, y, c = G, l = K) {
      poly(ink, x, y - 3, x + 3, y, x, y + 3, x - 3, y)
      poly(c, x, y - 2, x + 2, y, x, y + 2, x - 2, y)
      rect(l, x - 1, y - 1, 2, 2)
      dot(white, x - 1, y - 1)
    }
    function star(x, y, r, c = gold, g = shine) {
      for (const [cc, k] of [
        [ink, r + 1],
        [c, r],
        [g, r - 1],
      ]) {
        poly(
          cc,
          x,
          y - k,
          x + 1,
          y - 1,
          x + k,
          y,
          x + 1,
          y + 1,
          x,
          y + k,
          x - 1,
          y + 1,
          x - k,
          y,
          x - 1,
          y - 1,
        )
      }
      dot(white, x, y)
    }
    function both(fn) {
      const was = dir
      dir = 1
      fn(1)
      dir = -1
      fn(-1)
      dir = was
    }
    function at(dx, dy, fn) {
      ox += dx
      oy += dy
      fn()
      ox -= dx
      oy -= dy
    }
    function bow(x, y, c = A, a = C) {
      at(x, y, () => {
        both(() => {
          poly(ink, 0, 0, 4, -2, 5, -2, 5, 3, 3, 3)
          poly(c, 1, 0, 4, -1, 4, 2, 2, 1)
          dot(a, 3, 0)
        })
        rect(ink, -1, -1, 3, 3)
        rect(a, 0, -1, 1, 2)
      })
    }
    function tail() {
      if (id === 0)
        at(0, sway, () => {
          poly(
            ink,
            8,
            52,
            15,
            52,
            20,
            49,
            20,
            45,
            18,
            42,
            18,
            39,
            21,
            36,
            25,
            36,
            27,
            39,
            27,
            42,
            25,
            43,
            23,
            41,
            24,
            46,
            24,
            50,
            21,
            54,
            15,
            57,
            8,
            56,
          )
          poly(
            H,
            9,
            53,
            16,
            53,
            21,
            49,
            21,
            44,
            19,
            41,
            20,
            38,
            24,
            37,
            26,
            39,
            26,
            41,
            23,
            40,
            22,
            41,
            23,
            47,
            22,
            51,
            18,
            54,
            12,
            56,
          )
          line(M, 15, 54, 19, 52, 22, 49, 22, 44, 20, 41, 21, 38, 24, 38, 25, 39)
          rect(L, 21, 38, 3)
          rect(L, 21, 47, 1, 3)
        })
      if (id === 1)
        at(0, sway, () => {
          poly(
            ink,
            6,
            58,
            12,
            57,
            19,
            54,
            21,
            51,
            21,
            49,
            18,
            49,
            18,
            44,
            21,
            42,
            23,
            45,
            26,
            45,
            25,
            49,
            26,
            51,
            25,
            56,
            23,
            60,
            18,
            63,
            11,
            63,
            8,
            61,
          )
          poly(
            T,
            10,
            59,
            17,
            57,
            22,
            53,
            22,
            48,
            19,
            48,
            20,
            45,
            21,
            44,
            23,
            46,
            25,
            46,
            24,
            49,
            25,
            52,
            23,
            58,
            18,
            61,
            12,
            62,
          )
          poly(V, 13, 59, 20, 56, 23, 52, 23, 48, 24, 53, 22, 58, 17, 60, 13, 61)
          line(X, 15, 60, 19, 58, 22, 55, 23, 51)
          line(T, 20, 56, 23, 57)
          line(T, 17, 58, 19, 60)
        })
      if (id === 4)
        at(0, sway, () => {
          poly(
            ink,
            8,
            56,
            14,
            56,
            18,
            52,
            19,
            49,
            17,
            45,
            18,
            40,
            23,
            42,
            24,
            45,
            27,
            42,
            27,
            48,
            24,
            51,
            22,
            52,
            21,
            56,
            18,
            59,
            13,
            61,
            8,
            61,
          )
          poly(
            T,
            10,
            57,
            15,
            57,
            19,
            53,
            20,
            49,
            18,
            45,
            19,
            42,
            22,
            44,
            23,
            47,
            26,
            45,
            26,
            48,
            23,
            50,
            21,
            50,
            20,
            55,
            17,
            58,
            11,
            60,
          )
          poly(
            V,
            14,
            58,
            20,
            53,
            21,
            49,
            19,
            44,
            22,
            46,
            23,
            49,
            26,
            46,
            25,
            48,
            21,
            51,
            19,
            56,
            16,
            58,
          )
          line(W, 20, 44, 22, 47, 22, 48)
          line(ice, 12, 60, 17, 58, 20, 55)
        })
    }
    function wings() {
      if (id === 1)
        both(() =>
          at(0, sway, () => {
            poly(
              ink,
              8,
              44,
              15,
              37,
              21,
              38,
              25,
              42,
              27,
              48,
              27,
              50,
              23,
              47,
              21,
              47,
              18,
              50,
              16,
              47,
              14,
              47,
              10,
              51,
            )
            poly(H, 11, 44, 16, 38, 20, 39, 24, 42, 26, 47, 22, 45, 18, 48, 16, 45, 12, 47)
            poly(M, 13, 43, 16, 39, 20, 40, 24, 44, 20, 43, 18, 46, 16, 43, 13, 46)
            line(F, 14, 41, 16, 39, 20, 40, 23, 42)
            line(H, 16, 40, 18, 47)
          }),
        )
    }
    function curls(back) {
      const offset = id === 3 ? 3 : id === 4 ? 2 : 0
      both((s) =>
        at(0, sway + (s > 0 ? 1 : 0), () => {
          poly(
            ink,
            8,
            18,
            15,
            21,
            17,
            26,
            17,
            31,
            20,
            35,
            20,
            39,
            18,
            42,
            20,
            45,
            20,
            49 + offset,
            17,
            52 + offset,
            12,
            53 + offset,
            10,
            51 + offset,
            4,
            48 + offset,
            5,
            31,
          )
          poly(
            T,
            8,
            22,
            14,
            23,
            16,
            27,
            16,
            32,
            19,
            35,
            19,
            39,
            17,
            42,
            19,
            46,
            19,
            49 + offset,
            15,
            52 + offset,
            11,
            51 + offset,
            6,
            48,
          )
          poly(
            U,
            10,
            23,
            15,
            27,
            15,
            32,
            18,
            36,
            18,
            39,
            15,
            42,
            18,
            46,
            18,
            49 + offset,
            14,
            51 + offset,
            10,
            48,
            8,
            41,
          )
          poly(
            V,
            12,
            25,
            14,
            30,
            14,
            33,
            17,
            36,
            17,
            39,
            14,
            42,
            17,
            46,
            17,
            48 + offset,
            14,
            50 + offset,
            15,
            47 + offset,
            11,
            43,
            11,
            39,
            14,
            37,
            11,
            33,
          )
          line(W, 14, 32, 14, 34, 16, 36, 16, 38, 14, 40)
          rect(X, 16, 36, 1, 2)
          line(W, 14, 43, 17, 46, 17, 48 + offset, 15, 50 + offset)
          dot(X, 17, 47)
          line(T, 13, 33, 13, 35, 15, 37, 13, 39, 12, 41, 12, 44, 15, 47)
          if (id === 3 || id === 0 || id === 4) {
            at(0, offset, () => {
              line(ink, 17, 51, 17, 54, 14, 56, 11, 56, 9, 54)
              line(T, 16, 51, 16, 53, 14, 55, 11, 55, 10, 54)
              line(V, 15, 51, 15, 53, 13, 54, 12, 54)
            })
          }
        }),
      )
      if (back) oval(D, 0, 30, 12, 9)
    }
    function ahoge() {
      if (id === 0 || id === 2 || id === 4) {
        poly(ink, -2, 10, -3, 6, -2, 3, 1, 0, 5, 0, 8, 2, 9, 5, 7, 5, 5, 4, 3, 5, 2, 7, 4, 10)
        poly(H, -1, 9, -2, 6, -1, 3, 2, 1, 5, 1, 7, 3, 4, 3, 2, 4, 1, 7, 2, 9)
        line(L, -1, 6, 0, 3, 2, 2, 5, 2)
        dot(F, 1, 3)
      }
    }
    function ears() {
      if (id === 0)
        both(() => {
          poly(ink, 4, 10, 10, 6, 16, 4, 17, 6, 17, 17, 14, 22, 8, 20)
          poly(H, 6, 11, 11, 7, 15, 5, 16, 7, 16, 16, 14, 20, 9, 18)
          poly(M, 7, 11, 11, 8, 15, 6, 15, 16, 13, 18, 10, 17)
          poly('#ff7fb3', 9, 11, 14, 8, 14, 15, 13, 17)
          line('#ffe4e8', 10, 11, 14, 8, 14, 12)
          dot(white, 13, 10)
        })
      if (id === 1)
        both(() => {
          poly(
            ink,
            6,
            11,
            8,
            7,
            10,
            6,
            11,
            3,
            10,
            1,
            11,
            0,
            15,
            2,
            18,
            6,
            19,
            11,
            18,
            16,
            15,
            19,
            10,
            18,
          )
          poly(H, 7, 11, 11, 6, 12, 3, 11, 1, 14, 3, 17, 6, 18, 11, 17, 15, 15, 17, 11, 16)
          poly(M, 9, 11, 12, 6, 12, 2, 15, 5, 17, 9, 17, 12, 15, 15, 12, 13)
          line(F, 13, 4, 15, 6, 16, 10, 15, 13)
          line(H, 10, 7, 13, 6, 16, 6)
          line(H, 9, 10, 13, 9, 16, 10)
          line(H, 12, 13, 15, 13, 17, 14)
          dot(white, 14, 7)
          dot(white, 14, 10)
        })
      if (id === 2)
        both(() => {
          poly(
            ink,
            7,
            12,
            11,
            8,
            15,
            5,
            14,
            11,
            19,
            10,
            22,
            13,
            25,
            19,
            25,
            22,
            21,
            19,
            18,
            20,
            17,
            23,
            12,
            20,
          )
          poly('#47172d', 11, 13, 14, 7, 13, 13, 18, 11, 21, 13, 24, 20, 20, 17, 17, 20, 15, 17)
          poly('#aa2441', 14, 15, 18, 12, 21, 14, 23, 18, 20, 16, 18, 17, 17, 19)
          line('#fc5446', 16, 14, 18, 12, 21, 14)
          line(ink, 18, 12, 18, 18)
          line(ink, 13, 10, 14, 11, 15, 10)
          poly(ink, 8, 11, 8, 7, 11, 4, 12, 8, 14, 8, 14, 14)
          line('#683451', 9, 10, 9, 7, 11, 6, 11, 10)
          line(gold, 10, 10, 12, 10, 15, 13)
        })
    }
    function cap(back = false) {
      oval(ink, 0, 22, 17, 15)
      oval(H, 0, 22, 16, 14)
      oval(D, 0, 20, 15, 12)
      oval(M, 0, 19, 14, 10)
      oval(L, -2, 16, 10, 6)
      oval(M, 0, 19, 12, 5)
      both(() => {
        poly(D, 9, 12, 13, 15, 15, 19, 16, 25, 13, 30, 12, 26, 13, 20)
        line(M, 11, 13, 14, 18, 14, 22)
        rect(F, 8, 14, 3)
        dot(L, 11, 15)
      })
      if (back) {
        oval(H, 0, 26, 16, 11)
        oval(D, 0, 24, 15, 11)
        oval(M, -1, 22, 14, 10)
        both(() => {
          line(D, 7, 12, 11, 16, 12, 20, 12, 24, 9, 31, 8, 34)
          line(L, 6, 12, 9, 16, 10, 20, 9, 23)
          line(H, 14, 22, 14, 26, 12, 30)
          line(F, 11, 17, 11, 19)
          rect(F, 6, 16, 3)
          rect(L, 3, 17, 2, 2)
        })
        line(L, -5, 11, -7, 13, -8, 17, -7, 21)
        line(D, 0, 10, -2, 15, -2, 20, 0, 27, 0, 31)
        line(F, -5, 15, -3, 15)
        rect(L, 1, 13, 1, 4)
        rect(H, -9, 32, 19, 3)
        bow(0, 32)
        dot(K, 0, 32)
      }
    }
    function eyes(s, expression) {
      const iris = id === 0 && s === 1 ? ['#8a3711', '#f28b18', '#ffea55'] : p.iris
      if (expression === 'happy') {
        line(lash, 3, 29, 5, 27, 7, 27, 9, 29, 10, 29)
        line(lash, 4, 29, 5, 28, 7, 28, 8, 29)
        dot(lash, 9, 28)
        return
      }
      if (expression === 'sleep' || blink) {
        line(lash, 3, 29, 4, 30, 8, 30, 10, 28)
        line(lash, 5, 29, 8, 29, 9, 28)
        dot(lash, 10, 30)
        return
      }
      oval(white, 6, 28, 4, 4)
      rect(lash, 3, 25, 7, 2)
      line(lash, 2, 26, 4, 24, 8, 24, 10, 25, 11, 24)
      rect(lash, 9, 25, 2, 2)
      rect(iris[0], 3, 26, 6, 5)
      rect(iris[0], 4, 31, 4)
      rect(iris[1], 4, 28, 5, 3)
      rect(iris[2], 5, 30, 3, 2)
      rect(lash, 5, 26, 2, 4)
      rect(white, s === 1 ? 4 : 6, 26, 2, 2)
      dot(white, s === 1 ? 8 : 4, 29)
      dot(white, 6, 31)
      dot(iris[0], 9, 30)
    }
    function face(expression) {
      oval(ink, 0, 27, 14, 12)
      oval(tan, 0, 27, 13, 11)
      oval(skin, 0, 28, 12, 10)
      oval(skin2, 0, 29, 11, 9)
      both((s) => {
        rect(blush, 8, 32, 3, 1)
        rect('#ffd4ba', 7, 33, 4, 1)
        line(H, 3, 23, 5, 22, 8, 22)
        eyes(s, expression)
      })
      if (expression === 'happy' || (expression === 'idle' && id === 0)) {
        rect('#ac364b', -2, 33, 5, 2)
        rect('#f97170', -1, 34, 3, 2)
        rect('#ffb8a3', -1, 35, 3)
      } else if (expression === 'sleep') {
        rect('#c96662', -1, 34, 3)
      } else {
        line('#b9504d', -2, 33, -1, 34, 1, 34, 2, 33)
      }
      dot('#ffdfbe', 0, 31)
    }
    function locks() {
      both(() => {
        poly(
          H,
          10,
          14,
          14,
          17,
          16,
          23,
          15,
          31,
          17,
          34,
          16,
          37,
          13,
          40,
          9,
          40,
          12,
          37,
          12,
          32,
          11,
          28,
          11,
          24,
          8,
          20,
        )
        poly(
          D,
          10,
          15,
          14,
          18,
          15,
          23,
          14,
          31,
          16,
          35,
          14,
          38,
          11,
          39,
          13,
          36,
          12,
          30,
          12,
          24,
          10,
          21,
        )
        poly(M, 11, 17, 14, 20, 14, 25, 13, 29, 14, 34, 15, 35, 13, 37, 13, 32, 12, 27, 13, 23)
        line(L, 12, 18, 14, 22, 14, 25)
        rect(F, 13, 21, 2)
        line(L, 13, 30, 14, 34, 15, 35)
        dot(F, 14, 34)
        if (id === 0 || id === 3) {
          poly(ink, 14, 20, 17, 20, 19, 22, 19, 26, 17, 28, 15, 28, 14, 26, 16, 25, 15, 24)
          poly(D, 15, 21, 17, 21, 18, 23, 18, 26, 16, 27, 15, 26, 17, 25, 17, 23, 15, 23)
          line(L, 16, 21, 18, 23, 18, 25)
          dot(F, 17, 22)
        }
      })
    }
    function bangs() {
      poly(
        H,
        -13,
        17,
        -8,
        12,
        0,
        10,
        10,
        13,
        13,
        18,
        12,
        25,
        9,
        22,
        5,
        19,
        6,
        24,
        4,
        23,
        1,
        20,
        1,
        24,
        -1,
        26,
        -4,
        23,
        -5,
        19,
        -8,
        22,
        -13,
        24,
      )
      poly(
        M,
        -13,
        17,
        -7,
        12,
        0,
        10,
        9,
        13,
        12,
        18,
        12,
        23,
        9,
        21,
        5,
        17,
        3,
        17,
        5,
        22,
        1,
        19,
        -1,
        16,
        0,
        22,
        -1,
        24,
        -3,
        22,
        -5,
        17,
        -8,
        21,
        -12,
        22,
      )
      poly(L, -11, 16, -6, 12, -2, 11, -7, 15, -9, 19, -11, 20)
      poly(L, -4, 15, -2, 12, 0, 11, -1, 15, -1, 20, -3, 18)
      poly(L, 1, 11, 5, 12, 9, 15, 11, 19, 8, 17, 6, 15, 3, 15, 4, 18, 1, 15)
      line(D, -7, 14, -8, 17, -10, 20, -12, 21)
      line(D, -4, 15, -4, 18, -3, 20, -2, 22)
      line(D, 1, 15, 2, 18, 4, 20)
      line(D, 6, 14, 7, 16, 9, 19, 11, 20)
      line(H, -1, 22, 0, 23, -1, 25)
      rect(F, -10, 15, 3)
      dot(F, -8, 14)
      rect(F, -5, 14, 3)
      dot(white, -4, 14)
      rect(F, 2, 14, 2)
      rect(F, 6, 15, 3)
      dot(white, 7, 15)
    }
    function flower(x, y) {
      at(x, y, () => {
        for (const [xx, yy] of [
          [-4, 0],
          [4, 0],
          [0, -4],
          [0, 4],
          [3, 3],
          [3, -3],
          [-3, 3],
          [-3, -3],
        ])
          oval(ink, xx, yy, 2, 2)
        for (const [xx, yy] of [
          [-4, 0],
          [4, 0],
          [0, -4],
          [0, 4],
          [3, 3],
          [3, -3],
          [-3, 3],
          [-3, -3],
        ]) {
          oval('#ff9f09', xx, yy, 1, 1)
          line('#ffdb23', xx, yy, Math.round(xx * 0.5), Math.round(yy * 0.5))
          dot(shine, xx, yy - 1)
        }
        oval('#612211', 0, 0, 3, 3)
        oval('#be5711', 0, 0, 2, 2)
        rect('#f68919', -1, -1, 2)
        dot('#65170f', 0, 1)
        dot('#ffcc58', 1, -1)
      })
    }
    function accessories(back) {
      if (id === 0) {
        star(back ? 10 : -10, 15, 5)
        dot(white, back ? 4 : -4, 10)
      }
      if (id === 1) {
        at(back ? -12 : 12, 16, () => {
          oval(ink, 0, 0, 5, 5)
          oval('#5e487f', 0, 0, 4, 4)
          line(white, -3, 1, -3, -1, 0, -3, 2, -3, 3, -1, 3, 1, 1, 3, -1, 3, -3, 1)
          line(ice, -2, 0, 0, -2, 2, 0, 0, 2, -2, 0)
          dot(white, 0, 0)
          line(white, 0, 4, 2, 7, 4, 8)
          line(H, 1, 4, 3, 6, 4, 6)
        })
      }
      if (id === 2) {
        poly(ink, -8, 10, -7, 5, -4, 7, 0, 3, 4, 7, 7, 5, 8, 10, 5, 13, -5, 13)
        line(bronze, -6, 7, -4, 9, 0, 5, 4, 9, 6, 7, 6, 10, -6, 10, -6, 7)
        line(gold, -6, 7, -4, 9, 0, 5, 4, 9, 6, 7)
        rect(gold, -5, 11, 11)
        jewel(0, 8, '#f26921', shine)
        dot(white, 0, 5)
        dot('#e43437', 0, 8)
        both(() => {
          rect(ink, 13, 14, 3, 5)
          rect(gold, 13, 15, 2, 3)
          dot(shine, 13, 15)
          dot('#ef6941', 15, 17)
        })
      }
      if (id === 3) {
        const s = back ? -1 : 1
        dir = s
        poly(ink, 11, 12, 17, 9, 19, 10, 18, 14, 15, 15, 18, 20, 14, 20, 12, 16)
        line('#959625', 14, 13, 17, 11)
        line('#db4714', 14, 15, 16, 18)
        dir = 1
        flower(s * 10, 12)
      }
      if (id === 4) {
        both(() => {
          poly(ink, 0, 7, 4, 6, 9, 8, 13, 11, 16, 15, 16, 21, 14, 22, 11, 17, 6, 14, 0, 13)
          for (const [x, y] of [
            [0, 9],
            [4, 9],
            [8, 11],
            [11, 13],
            [14, 16],
          ]) {
            oval(ink, x, y, 3, 3)
            oval(ice, x, y, 2, 2)
            oval(white, x, y - 1, 2, 1)
          }
          line('#7793ca', 0, 12, 5, 12, 9, 14, 13, 18)
          line(white, 0, 11, 4, 11, 7, 13, 10, 14, 12, 17)
          at(14, 18, () => {
            oval(ink, 0, 0, 4, 3)
            oval(A, 0, 0, 3, 2)
            rect(C, -2, -1, 2)
            dot(white, 0, 0)
          })
        })
      }
    }
    function head(expression, back = false) {
      ahoge()
      ears()
      cap(back)
      if (!back) {
        face(expression)
        locks()
        bangs()
      }
      accessories(back)
    }
    function legs(s) {
      const walk = pose === 'walk',
        mid = step % 2 === 1,
        high = (step === 0 ? 1 : -1) === s && !mid && walk
      const dx = walk && !mid ? (high ? 1 : -1) : 0
      at(dx, high ? -2 : 0, () => {
        rect(ink, 2, 55, 6, 15)
        rect('#e5c6ec', 3, 56, 4, 12)
        rect(white, 3, 57, 3, 9)
        rect(ink, 2, 62, 6, 2)
        rect(A, 3, 62, 4)
        dot(K, 5, 62)
        poly(ink, 2, 65, 7, 65, 8, 67, 9, 68, 9, 70, 8, 71, 2, 71, 1, 70, 1, 67)
        rect(p.shoe, 2, 66, 5, 4)
        rect(p.shoe, 3, 68, 6, 2)
        rect(C, 3, 67, 4, 2)
        rect(A, 3, 69, 5)
        rect(K, 4, 66, 2)
        dot(white, 4, 67)
        dot(G, 7, 68)
      })
    }
    function costume() {
      const light = id === 1 || id === 3,
        apron = id === 4
      poly(
        ink,
        -7,
        36,
        -4,
        35,
        4,
        35,
        7,
        36,
        8,
        43,
        7,
        47,
        11,
        51,
        14,
        55,
        14,
        58,
        10,
        59,
        8,
        61,
        -8,
        61,
        -10,
        59,
        -14,
        58,
        -14,
        55,
        -11,
        51,
        -7,
        47,
        -8,
        43,
      )
      poly(
        B,
        -6,
        36,
        6,
        36,
        7,
        42,
        6,
        47,
        10,
        51,
        13,
        55,
        13,
        57,
        9,
        58,
        7,
        60,
        -7,
        60,
        -9,
        58,
        -13,
        57,
        -13,
        55,
        -10,
        51,
        -6,
        47,
        -7,
        42,
      )
      both(() => {
        poly(light ? ice : A, 0, 47, 6, 48, 12, 55, 10, 57, 7, 56, 6, 59, 1, 59)
        poly(light ? white : C, 1, 49, 4, 49, 8, 55, 6, 58, 4, 56, 3, 57)
        poly(light ? '#cdaed6' : B, 5, 50, 9, 55, 6, 54)
        poly(light ? white : A, 7, 50, 10, 52, 12, 55, 10, 56, 8, 53)
        line(light ? G : K, 0, 58, 3, 59, 6, 58, 8, 57, 11, 56, 12, 55)
        rect(white, 9, 57, 2)
        rect(white, 5, 59, 2)
        dot(K, 3, 55)
        dot(K, 10, 54)
        poly(light ? white : A, 1, 37, 6, 38, 7, 42, 5, 47, 1, 46)
        poly(light ? G : K, 0, 39, 6, 37, 6, 39, 2, 42, 0, 41)
        line(B, 1, 43, 3, 42, 5, 42)
        line(G, 1, 44, 5, 43)
        dot(C, 4, 45)
      })
      rect(B, -6, 46, 13, 3)
      rect(G, -5, 47, 11)
      if (apron) {
        poly(ice, -5, 48, 5, 48, 9, 54, 8, 57, 4, 59, -4, 59, -8, 57, -9, 54)
        oval(white, 0, 53, 7, 5)
        poly(A, -3, 53, 0, 53, 2, 54, 4, 52, 4, 55, 2, 56, -2, 56, -4, 54)
        dot(white, -2, 54)
        dot('#ff91ad', -4, 55)
        rect(W, 0, 51, 1, 2)
        dot(W, -1, 50)
        dot(W, 1, 50)
      }
      if (id === 2) {
        both(() => {
          line('#ce1841', 1, 51, 3, 55, 4, 58, 7, 56, 9, 55)
          line(ink, 2, 52, 3, 55, 6, 56)
          dot(gold, 9, 53)
        })
      }
      if (id === 0) {
        star(-6, 53, 2)
        star(6, 53, 2)
      }
      if (id === 3) {
        both(() => {
          line(B, 5, 48, 3, 51, 3, 56, 5, 58)
          line(G, 6, 48, 4, 51, 4, 55, 6, 57)
          dot(K, 6, 54)
        })
        bow(0, 47, B, A)
      }
      bow(0, 40, id === 3 ? '#632f20' : id === 0 ? '#443299' : A, C)
      jewel(
        0,
        41,
        id === 0
          ? '#2ad8ec'
          : id === 1
            ? '#b065d7'
            : id === 2
              ? '#cb1e31'
              : id === 3
                ? '#ff9021'
                : '#38aaff',
        K,
      )
      if (id !== 3) jewel(0, 47, G, K)
    }
    function arms(s) {
      const high = pose === 'happy',
        off = pose === 'walk' ? (step % 2 === 1 ? 0 : (step === 0 ? -1 : 1) * s) : 0
      const cloth = id === 2 ? '#67324d' : id === 3 ? '#ffecd0' : id === 0 ? '#e1b7ed' : ice
      at(0, off, () => {
        if (!high) {
          poly(ink, 6, 38, 9, 38, 11, 40, 11, 43, 14, 47, 14, 50, 11, 52, 8, 50, 7, 46)
          poly(tan, 10, 46, 13, 47, 13, 50, 11, 51, 9, 49)
          rect(skin2, 11, 47, 2, 3)
          dot(skin, 10, 49)
          poly(cloth, 6, 39, 9, 39, 10, 41, 10, 44, 13, 46, 12, 48, 9, 49, 8, 45)
          poly(id === 2 ? A : white, 6, 39, 9, 39, 9, 43, 12, 46, 10, 47, 8, 44)
          line(B, 8, 46, 11, 44, 12, 45)
          line(G, 9, 47, 12, 45)
          line(B, 7, 43, 10, 42)
          dot(K, 8, 40)
        } else {
          poly(
            ink,
            6,
            39,
            10,
            38,
            12,
            37,
            15,
            33,
            19,
            32,
            21,
            35,
            20,
            38,
            17,
            39,
            14,
            44,
            10,
            45,
            7,
            43,
          )
          oval(tan, 18, 35, 2, 2)
          rect(skin2, 17, 34, 3, 3)
          dot(skin, 16, 35)
          poly(cloth, 7, 40, 12, 38, 15, 35, 17, 38, 13, 43, 10, 44, 8, 42)
          line(white, 10, 40, 13, 39, 15, 37)
          line(G, 14, 36, 16, 38)
          line(B, 13, 38, 15, 40)
        }
      })
    }
    function working() {
      const down = step % 2,
        dip = step === 3 ? 1 : 0
      both((s) => {
        const k = s === 1 ? down : 1 - down
        at(0, k, () => {
          poly(ink, 8, 33, 14, 29, 17, 28, 19, 25, 22, 25, 24, 27, 24, 31, 20, 32, 16, 36, 11, 39)
          rect(tan, 19, 26, 4, 5)
          rect(skin2, 20, 26, 3, 3)
          dot(white, 21, 26)
          poly(id === 2 ? B : ice, 9, 33, 16, 29, 18, 27, 21, 30, 16, 35, 11, 38)
          line(A, 17, 28, 20, 31)
          line(G, 16, 29, 19, 32)
          rect(id === 2 ? A : white, 14, 31, 3, 2)
        })
      })
      poly(ink, -11, 32, -6, 28, 6, 28, 11, 32, 13, 45, 10, 47, -10, 47, -13, 45)
      rect(A, -10, 31, 21, 14)
      at(0, dip, () => {
        both(() => {
          oval(ink, 12, 29, 6, 10)
          oval(T, 12, 29, 5, 9)
          oval(U, 13, 28, 4, 8)
          oval(V, 14, 29, 2, 6)
          line(W, 15, 26, 15, 31, 13, 34)
          rect(X, 14, 29, 2)
        })
        at(0, 0, () => head('idle', true))
      })
      const chair = '#263148'
      poly('#111320', -12, 37, -9, 35, 9, 35, 12, 37, 12, 44, 10, 47, -10, 47, -12, 44)
      poly(chair, -11, 38, -9, 36, 9, 36, 11, 38, 11, 44, 9, 46, -9, 46, -11, 44)
      line('#8a9abc', -10, 40, -10, 38, -8, 37, 8, 37, 10, 38, 10, 40)
      rect('#3f5069', -8, 38, 17, 3)
      rect('#1b253b', -7, 43, 15, 3)
      both(() => {
        line('#72859d', 9, 39, 8, 42, 7, 44)
        rect('#182237', 4, 39, 1, 5)
      })
      rect(B, -3, 39, 7, 3)
      rect(C, -2, 39, 5, 2)
      rect(K, -1, 39, 3)
    }
    function sleep() {
      const d = sway ? 1 : 0
      poly('#704963', -20, 6, -16, 4, 16, 4, 21, 7, 21, 22, 18, 25, -18, 25, -21, 22, -21, 8)
      rect('#ccb7cf', -20, 7, 41, 16)
      rect(white, -19, 6, 39, 15)
      rect(white, -20, 8, 41, 10)
      both(() => {
        rect('#e6d4d1', 18, 12, 2, 2)
        line('#e4ced5', 14, 20, 18, 18, 19, 16)
      })
      const pic = frame(id, 'dream')
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(pic, 4, 0, 37, 27)
      rect(ink, -21, 24 + d, 44, 7)
      rect(B, -20, 25 + d, 42, 5)
      rect(C, -19, 26 + d, 40, 4)
      rect(A, -16, 28 + d, 34, 2)
      rect(white, -20, 24 + d, 42, 2)
      rect(ice, -17, 26 + d, 36, 1)
      both(() => {
        rect(ink, 8, 22 + d, 6, 4)
        rect(tan, 9, 22 + d, 4, 3)
        rect(skin2, 9, 22 + d, 4, 2)
        dot(skin, 10, 24 + d)
        rect(K, 13, 28 + d, 4)
      })
    }
    if (pose === 'sleep') sleep()
    else if (pose === 'work') working()
    else if (pose === 'portrait' || pose === 'dream') {
      oval(T, 0, 32, 15, 9)
      if (pose === 'portrait') {
        rect(A, -7, 37, 15, 5)
        bow(0, 40)
        jewel(0, 40, G, K)
      }
      head(pose === 'dream' ? 'sleep' : 'idle')
    } else {
      const lift = pose === 'happy' ? (step % 2 ? 0 : 2) : pose === 'walk' ? (step % 2 ? 0 : 1) : 0
      tail()
      wings()
      at(0, -lift, () => curls(false))
      at(0, pose === 'happy' ? -lift : 0, () => both(legs))
      at(0, -lift, () => {
        costume()
        both(arms)
        at(0, pose === 'idle' ? -sway : 0, () => head(pose))
      })
    }
    return surface
  }
  dims.dream = dims.portrait
  function frame(index, pose = 'idle', ms = 0) {
    if (!dims[pose]) pose = 'idle'
    const id = Math.max(0, Math.min(4, index | 0))
    const step = ['walk', 'work', 'happy'].includes(pose)
      ? Math.floor(ms / (pose === 'work' ? 152 : 126)) % 4
      : 0
    const blink = ['walk', 'idle'].includes(pose) && (ms + id * 737) % 3541 > 3400
    const sway = ['idle', 'sleep', 'walk'].includes(pose)
      ? Math.floor((ms + id * 407) / (pose === 'sleep' ? 1270 : 820)) % 2
      : 0
    const key = [id, pose, step, +blink, sway].join('.')
    if (!cache.has(key)) cache.set(key, paint(id, pose, step, blink, sway))
    return cache.get(key)
  }
  function draw(ctx, index, pose, x, y, height, ms = 0, facing = 1) {
    const sheet = frame(index, pose, ms),
      width = Math.round((height * sheet.width) / sheet.height)
    ctx.save()
    ctx.imageSmoothingEnabled = false
    ctx.translate(Math.round(x), Math.round(y))
    if (facing < 0) ctx.scale(-1, 1)
    ctx.drawImage(sheet, -Math.round(width / 2), -Math.round(height), width, Math.round(height))
    ctx.restore()
  }
  window.Sprites = Object.freeze({ frame, draw })
})()
