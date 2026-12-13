/* global window, document */
/* Little Days inventory. Each small sprite is drawn on a whole-pixel grid. */
;(() => {
  'use strict'
  const sprites = new Map(),
    urls = new Map()
  function paper(w, h) {
    const el = document.createElement('canvas')
    el.width = w
    el.height = h
    const c = el.getContext('2d')
    c.imageSmoothingEnabled = false
    function r(color, x, y, w = 1, h = 1) {
      c.fillStyle = color
      c.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h))
    }
    function line(color, x, y, u, v, n = 1) {
      const m = Math.max(Math.abs(u - x), Math.abs(v - y), 1)
      for (let i = 0; i <= m; i++) r(color, x + ((u - x) * i) / m, y + ((v - y) * i) / m, n, n)
    }
    function path(color, coords, n = 1) {
      for (let i = 2; i < coords.length; i += 2) line(color, ...coords.slice(i - 2, i + 2), n)
    }
    function p(color, a) {
      let lo = h,
        hi = 0
      for (let i = 1; i < a.length; i += 2) {
        lo = Math.min(lo, a[i])
        hi = Math.max(hi, a[i])
      }
      for (let y = lo; y < hi; y++) {
        const n = []
        for (let i = 0, j = a.length - 2; i < a.length; j = i, i += 2) {
          const ax = a[i],
            ay = a[i + 1],
            bx = a[j],
            by = a[j + 1]
          if ((ay <= y && by > y) || (by <= y && ay > y))
            n.push(Math.round(ax + ((y + 0.5 - ay) * (bx - ax)) / (by - ay)))
        }
        n.sort((a, b) => a - b)
        for (let i = 0; i < n.length; i += 2) r(color, n[i], y, n[i + 1] - n[i])
      }
    }
    function e(color, x, y, rx, ry) {
      for (let j = -ry; j <= ry; j++) {
        let w = Math.round(rx * Math.sqrt(1 - (j / (ry + 0.35)) ** 2))
        r(color, x - w, y + j, 2 * w + 1)
      }
    }
    function star(x, y, t = 3, col = '#ffb836', hot = '#fffbd4') {
      r(col, x - t + 1, y, 2 * t - 1)
      r(col, x, y - t, 1, 2 * t + 1)
      if (t >= 3) r(col, x - 1, y - 1, 3, 3)
      r(hot, x, y - 1, 1, 3)
      r(hot, x - 1, y, 3)
    }
    const blit = (key, x, y, size = 32) => c.drawImage(sprite(key), x, y, size, size)
    return { el, c, r, line, path, p, e, star, blit }
  }
  function cash({ r, p, line, path, e }) {
    p('#153e39', [0, 11, 21, 2, 32, 12, 32, 21, 11, 31, 0, 21])
    p('#33765a', [2, 15, 11, 22, 30, 14, 30, 20, 11, 29, 2, 21])
    p('#60ab66', [2, 14, 11, 22, 11, 29, 2, 21])
    path('#b8f39a', [2, 19, 11, 26, 29, 18])
    path('#86d97b', [2, 17, 11, 24, 29, 16])
    p('#184938', [1, 12, 21, 3, 31, 13, 11, 23])
    p('#78dc75', [2, 12, 21, 4, 30, 13, 11, 22])
    path('#d3ffac', [4, 12, 21, 5, 28, 13, 11, 21, 4, 12])
    p('#18845f', [5, 12, 20, 6, 27, 13, 12, 20])
    p('#63bd64', [8, 12, 19, 7, 24, 13, 13, 18])
    e('#106549', 16, 13, 5, 5)
    e('#c0ff90', 16, 13, 4, 4)
    r('#237344', 15, 9, 1, 8)
    path('#237344', [17, 10, 14, 10, 14, 12, 17, 13, 17, 15, 14, 15])
    r('#ecffb9', 8, 13, 2, 2)
    r('#ecffb9', 22, 11, 2, 2)
    p('#74432a', [4, 10, 9, 8, 19, 18, 19, 26, 14, 28, 14, 20])
    p('#ffa93c', [5, 10, 8, 9, 18, 18, 18, 25, 15, 26, 15, 19])
    line('#fff5a4', 5, 10, 14, 19)
    r('#ffe87a', 15, 20, 1, 5)
  }
  function emerald({ r, p, path, line, star }) {
    p('#0b423a', [1, 12, 9, 3, 23, 1, 31, 8, 31, 20, 22, 29, 9, 31, 1, 24])
    p('#07b379', [3, 13, 10, 5, 22, 3, 29, 9, 29, 19, 21, 27, 10, 29, 3, 23])
    p('#66f8bd', [3, 13, 10, 5, 22, 3, 20, 8, 12, 10])
    p('#ceffd4', [10, 5, 22, 3, 20, 6, 12, 8])
    p('#31ecad', [3, 13, 12, 10, 9, 14, 3, 23])
    p('#078563', [3, 23, 9, 14, 10, 21, 10, 29])
    p('#005942', [10, 29, 10, 21, 15, 24, 21, 27])
    p('#31e8a1', [21, 27, 15, 24, 22, 21, 29, 19])
    p('#119675', [29, 9, 29, 19, 22, 21, 24, 14])
    p('#00cc92', [22, 3, 29, 9, 24, 14, 20, 8])
    p('#0a7454', [8, 14, 12, 9, 20, 7, 25, 12, 23, 21, 18, 24, 10, 24])
    p('#45e69a', [10, 14, 13, 10, 20, 9, 23, 13, 21, 20, 17, 22, 11, 22])
    p('#10c77e', [10, 14, 20, 9, 23, 13, 11, 22])
    p('#07ae79', [11, 22, 23, 13, 21, 20, 17, 22])
    path('#98ffcf', [8, 21, 8, 14, 12, 9, 19, 7])
    line('#5efac3', 22, 22, 27, 20)
    star(9, 8, 4, '#a4ffdb', '#fff')
    r('#fff', 20, 5, 2)
    r('#bfffdf', 22, 23, 2)
  }
  function diamond({ r, p, path, line, star }) {
    p('#1d397b', [0, 12, 7, 3, 25, 3, 32, 12, 17, 30, 15, 30])
    p('#56c9ff', [2, 12, 8, 5, 24, 5, 30, 12, 16, 28])
    p('#abeeff', [2, 12, 8, 5, 11, 12])
    p('#308be2', [8, 5, 16, 5, 11, 12])
    p('#f3ffff', [11, 12, 16, 5, 21, 12])
    p('#75daff', [16, 5, 24, 5, 21, 12])
    p('#379ce8', [21, 12, 24, 5, 30, 12])
    p('#298be6', [2, 12, 11, 12, 16, 28])
    p('#184caf', [2, 12, 7, 14, 16, 28])
    p('#96f1ff', [11, 12, 21, 12, 16, 28])
    p('#55ccff', [11, 12, 21, 12, 13, 18])
    p('#2266c9', [21, 12, 30, 12, 16, 28])
    p('#2ba8f1', [21, 12, 24, 12, 16, 28])
    line('#e9ffff', 3, 12, 28, 12)
    line('#dcffff', 11, 12, 16, 26)
    path('#c5ffff', [4, 10, 8, 5, 23, 5])
    star(9, 7, 4, '#99edff', '#fff')
    r('#fff', 20, 15, 2)
    r('#fff', 19, 16)
  }
  function origin({ r, p, path, star }) {
    p('#261b32', [1, 24, 3, 14, 8, 15, 9, 10, 20, 1, 25, 4, 26, 13, 30, 10, 31, 22, 22, 29, 10, 31])
    p('#75405c', [3, 23, 4, 16, 8, 19, 10, 29])
    p('#4f3043', [23, 16, 29, 13, 29, 21, 19, 28])
    p('#ef692f', [7, 23, 11, 11, 20, 3, 24, 5, 24, 18, 18, 28, 12, 29])
    p('#ffbb3e', [11, 11, 20, 3, 18, 11, 10, 19])
    p('#ff8130', [18, 11, 24, 5, 24, 18])
    p('#ffd561', [18, 11, 20, 3, 24, 5])
    p('#9e2833', [10, 19, 18, 11, 14, 24, 8, 24])
    p('#ffec85', [18, 11, 20, 17, 14, 24])
    p('#be3424', [24, 18, 18, 28, 14, 24, 20, 17])
    p('#391d2e', [8, 24, 14, 24, 18, 28, 10, 29])
    p('#2a202e', [18, 27, 21, 18, 24, 16, 23, 24])
    path('#fff6a4', [10, 16, 12, 11, 19, 5])
    path('#ffb337', [4, 19, 7, 23, 9, 23, 12, 26])
    path('#ff7931', [22, 24, 25, 19, 28, 17])
    star(19, 10, 3, '#ffbc33', '#ffffe4')
    r('#ffce58', 7, 9, 2, 2)
    r('#ff9635', 27, 5, 2, 2)
  }
  function token({ r, e, path, star }) {
    e('#6b341c', 16, 16, 15, 15)
    e('#cb6920', 16, 16, 13, 14)
    e('#ffbf22', 16, 14, 13, 12)
    e('#ffe75c', 15, 13, 12, 11)
    e('#a84817', 16, 15, 10, 10)
    e('#ef8715', 16, 15, 9, 9)
    e('#ffac21', 16, 14, 8, 8)
    for (const x of [12, 16, 20]) {
      r('#9b4818', x, 7, 1, 4)
      r('#9b4818', x, 19, 1, 4)
    }
    for (const y of [11, 15, 19]) r('#a34c15', 8, y, 17, 1)
    r('#874014', 10, 9, 13, 13)
    r('#ffdb36', 11, 10, 11, 10)
    r('#e77c0f', 12, 11, 9, 8)
    r('#fffaa7', 12, 11, 9, 2)
    r('#fffaa7', 15, 13, 3, 6)
    path('#fffab2', [4, 13, 5, 9, 9, 5, 12, 4, 19, 4])
    for (const x of [9, 13, 17, 21]) r('#ffda54', x, 26, 1, 2)
    star(7, 7, 3, '#ffdf51', '#ffffd2')
  }
  function props(g) {
    const { e, r, star } = g
    function coin(x, y, kind = 0) {
      if (kind === 1) {
        e('#7c3717', x, y, 6, 3)
        r('#874014', x - 6, y - 2, 13, 3)
        e('#f8990b', x, y, 5, 2)
        e('#ffe250', x, y - 2, 5, 2)
        e('#ed9815', x, y - 2, 3, 1)
        r('#fff8a4', x - 4, y - 3, 4)
        r('#ffec86', x + 3, y, 1, 2)
      } else {
        e('#7e380f', x, y, 5, 5)
        e('#e7780c', x, y, 4, 4)
        e('#ffcb1e', x, y - 1, 4, 4)
        e('#d4690c', x, y - 1, 3, 3)
        e('#ffac10', x, y - 1, 2, 2)
        r('#fff58f', x - 2, y - 3, 5)
        r('#fff58f', x, y - 2, 1, 4)
        r('#fffdb2', x - 3, y - 4, 2)
        r('#fff06a', x + 2, y + 2, 2)
      }
    }
    function stack(x, y, n) {
      for (let i = 0; i < n; i++) coin(x, y - 3 * i, 1)
    }
    function sparkle(x, y, n) {
      star(x, y, n, '#f5a020', '#fff9bb')
    }
    function marks(x, y) {
      r('#ffb333', x, y, 2, 2)
      r('#ffdc6f', x + 4, y + 4)
      r('#ffdc6f', x - 4, y + 6)
    }
    return { coin, stack, sparkle, marks }
  }
  function jar(g) {
    const { r, p, e, blit } = g,
      { coin, stack, sparkle, marks } = props(g)
    e('#4b426329', 55, 66, 42, 5)
    e('#652f2a33', 54, 66, 29, 3)
    p(
      '#19334d',
      [
        31, 14, 71, 14, 71, 20, 77, 25, 79, 30, 79, 59, 76, 65, 67, 68, 35, 68, 26, 65, 23, 59, 23,
        30, 25, 25, 31, 20,
      ],
    )
    p(
      '#67b5c6',
      [
        33, 16, 69, 16, 69, 21, 75, 26, 77, 30, 77, 59, 74, 63, 66, 66, 36, 66, 28, 63, 25, 59, 25,
        30, 27, 26, 33, 21,
      ],
    )
    p(
      '#c5eeef',
      [
        35, 17, 67, 17, 67, 22, 73, 26, 75, 31, 75, 59, 69, 63, 33, 63, 27, 59, 27, 31, 29, 27, 35,
        22,
      ],
    )
    e('#446f7e', 51, 57, 24, 7)
    r('#a6551f', 28, 33, 46, 25)
    e('#a6551f', 51, 34, 23, 7)
    e('#964317', 51, 56, 23, 6)
    for (let j = 0; j < 4; j++)
      for (let i = 0; i < 5; i++) {
        let x = 33 + i * 9 + (j % 2 ? -1 : 1),
          y = 32 + j * 8 + (i === 0 || i === 4 ? 1 : -1)
        coin(x, y, (i + j * 2) % 3 === 0 ? 1 : 0)
      }
    stack(35, 57, 3)
    stack(68, 58, 4)
    e('#632b13', 51, 44, 15, 15)
    e('#fff5b8', 51, 44, 14, 14)
    blit('token', 38, 31, 26)
    p('#ecffff', [26, 32, 28, 27, 35, 23, 38, 23, 30, 30, 30, 42, 27, 46])
    r('#fff', 27, 49, 2, 7)
    r('#e4ffff', 72, 33, 2, 10)
    r('#fffbea', 72, 45, 1, 6)
    r('#d4ffff', 33, 62, 31, 2)
    r('#f7ffff', 38, 64, 11)
    e('#2b2438', 51, 16, 23, 6)
    r('#2b2438', 28, 8, 47, 9)
    e('#2b2438', 51, 9, 23, 6)
    e('#955027', 51, 15, 21, 5)
    r('#bb652f', 30, 9, 43, 7)
    for (let x = 32; x <= 70; x += 4) {
      r('#743827', x, 11, 1, 6)
      r('#ed9854', x + 1, 11, 1, 5)
    }
    e('#633d2a', 51, 9, 21, 5)
    e('#ffca68', 51, 8, 20, 4)
    e('#df8d3c', 51, 8, 16, 3)
    e('#ecaa51', 51, 9, 14, 2)
    r('#fff6a3', 35, 6, 9)
    r('#ffef86', 31, 8, 3)
    stack(83, 63, 4)
    coin(92, 64, 1)
    coin(79, 64)
    coin(22, 64, 1)
    coin(16, 61)
    sparkle(18, 25, 5)
    sparkle(84, 20, 4)
    sparkle(87, 40, 3)
    marks(21, 16)
    marks(93, 32)
    g.star(34, 29, 4, '#fff3a7', '#fff')
  }
  function bag(g) {
    const { r, path, p, e, line, blit } = g,
      { coin, stack, sparkle, marks } = props(g)
    e('#47395729', 55, 65, 45, 6)
    e('#6a3d223d', 54, 65, 34, 4)
    p(
      '#492432',
      [
        34, 29, 26, 24, 25, 15, 39, 14, 46, 17, 57, 13, 73, 17, 79, 16, 78, 24, 70, 31, 80, 39, 86,
        56, 84, 64, 76, 68, 30, 68, 22, 65, 17, 58, 21, 44,
      ],
    )
    p(
      '#ad612c',
      [
        36, 30, 27, 22, 27, 17, 40, 16, 46, 19, 57, 15, 72, 20, 77, 18, 76, 23, 68, 31, 78, 40, 84,
        56, 82, 62, 75, 66, 29, 66, 22, 62, 19, 57, 23, 45,
      ],
    )
    p(
      '#db9046',
      [
        37, 30, 29, 22, 29, 18, 39, 19, 48, 21, 60, 17, 71, 20, 73, 24, 64, 29, 75, 42, 80, 56, 75,
        62, 61, 65, 33, 65, 24, 61, 22, 53, 26, 44,
      ],
    )
    p('#f6c270', [39, 30, 60, 30, 66, 38, 72, 49, 71, 60, 61, 64, 34, 63, 26, 58, 27, 49, 31, 40])
    p('#ffe096', [43, 31, 51, 32, 47, 39, 36, 49, 36, 58, 30, 55, 31, 48])
    p('#b56a35', [60, 30, 70, 33, 78, 46, 66, 37, 70, 46, 65, 44])
    p('#a66037', [35, 32, 44, 32, 32, 39, 27, 45, 29, 38])
    p('#884a32', [63, 65, 76, 59, 82, 53, 82, 59, 77, 64])
    e('#48232c', 51, 19, 24, 7)
    e('#894529', 51, 19, 22, 5)
    coin(37, 16)
    coin(46, 12)
    coin(52, 9)
    coin(61, 13)
    coin(69, 18)
    coin(48, 18, 1)
    coin(58, 19)
    coin(42, 20)
    p('#6b361e', [26, 20, 36, 22, 51, 24, 69, 22, 78, 19, 76, 24, 66, 29, 36, 29, 29, 25])
    p('#ffd68c', [27, 21, 37, 23, 51, 25, 71, 22, 76, 20, 74, 23, 66, 27, 36, 27, 29, 24])
    e('#753725', 51, 30, 19, 4)
    r('#562f2c', 32, 28, 39, 4)
    e('#ffc245', 51, 29, 18, 2)
    r('#ffe093', 37, 28, 29)
    for (let i = 36; i < 67; i += 4) line('#b25a1e', i, 31, i + 2, 28)
    path('#623625', [63, 30, 70, 35, 74, 43], 3)
    path('#ffbf54', [64, 30, 71, 35, 75, 43])
    path('#623625', [64, 30, 76, 30, 79, 27, 75, 25, 65, 30], 2)
    path('#ffcb5d', [64, 30, 76, 30, 79, 27, 75, 25, 65, 30])
    e('#8c4927', 51, 49, 14, 14)
    blit('token', 37, 34, 29)
    for (let y = 45; y <= 60; y += 4)
      for (let x = 26; x < 79; x += 5) if (x < 36 || x > 68) r('#9955266e', x + (y % 3), y, 2)
    stack(23, 63, 4)
    coin(14, 65, 1)
    coin(30, 64)
    stack(87, 64, 3)
    coin(78, 65, 1)
    coin(91, 64)
    coin(98, 66, 1)
    sparkle(20, 29, 4)
    sparkle(86, 17, 5)
    sparkle(64, 8, 3)
    sparkle(13, 42, 3)
    marks(30, 9)
    marks(93, 29)
  }
  function container(g) {
    const { r, path, p, e, line, blit } = g,
      { coin, stack, sparkle, marks } = props(g)
    e('#41384c29', 56, 66, 52, 5)
    e('#4c2d2f2b', 54, 64, 42, 4)
    p('#20283e', [4, 18, 65, 5, 102, 15, 102, 53, 65, 67, 4, 55])
    p('#7498b0', [7, 19, 65, 7, 100, 16, 63, 26, 7, 22])
    p('#c6e4e2', [9, 19, 65, 8, 94, 16, 63, 24])
    for (let i = 0; i < 7; i++) {
      line('#729db7', 14 + i * 7, 19 + i * 0.7, 65 + i * 4, 9 + i)
      line('#fafff6', 14 + i * 7, 20 + i * 0.7, 65 + i * 4, 10 + i)
    }
    p('#244567', [6, 21, 63, 26, 63, 65, 6, 54])
    p('#397dad', [8, 24, 61, 29, 61, 61, 8, 52])
    for (let i = 0; i < 9; i++) {
      const x = 10 + i * 6,
        y = 25 + Math.floor(i * 0.55),
        h = 26 + Math.floor(i * 0.5)
      r('#214567', x, y, 4, h)
      r('#295880', x + 1, y + 1, 3, h - 2)
      r('#72b2c7', x + 4, y, 1, h)
    }
    path('#091c39', [6, 22, 62, 27, 62, 63, 6, 54, 6, 22], 2)
    path('#bbf7f4', [7, 21, 63, 26, 99, 16])
    path('#75aec6', [7, 23, 7, 53, 62, 62])
    for (const x of [8, 54])
      for (let i = 0; i < 2; i++) {
        const y = 24 + Math.floor(x / 10) + i * (24 + Math.floor(x / 9))
        r('#18314c', x, y, 6, 5)
        r('#79a4bc', x + 1, y + 1, 4, 3)
        r('#204361', x + 2, y + 2, 2)
      }
    blit('token', 22, 30, 25)
    p('#213048', [64, 28, 100, 18, 100, 52, 64, 65])
    p('#442638', [67, 30, 98, 22, 98, 51, 67, 61])
    p('#311f30', [68, 31, 96, 23, 95, 40, 71, 52])
    for (let x = 72; x < 98; x += 6) line('#79472b', x, 32 - (x - 72) / 4, x, 48)
    stack(91, 50, 7)
    stack(82, 54, 6)
    stack(73, 57, 5)
    coin(89, 51)
    coin(76, 48)
    coin(92, 41)
    coin(83, 43)
    coin(83, 55)
    coin(73, 56)
    p('#21304b', [98, 19, 102, 16, 111, 25, 111, 61, 106, 61, 98, 53])
    p('#658ca7', [100, 21, 102, 20, 109, 26, 109, 59, 100, 52])
    p('#32658e', [101, 24, 107, 28, 107, 54, 101, 50])
    line('#9bd3d9', 102, 22, 102, 51)
    line('#192d46', 105, 26, 105, 53)
    path('#dbe3cc', [66, 60, 66, 29, 98, 20])
    r('#fff6bf', 63, 29, 1, 30)
    stack(90, 62, 3)
    coin(72, 64, 1)
    coin(63, 66, 1)
    coin(97, 64)
    coin(85, 67, 1)
    coin(79, 61)
    coin(54, 65)
    stack(37, 62, 2)
    sparkle(92, 32, 4)
    sparkle(74, 38, 3)
    sparkle(45, 21, 3)
    sparkle(23, 10, 4)
    marks(12, 9)
    marks(88, 6)
  }
  function exchange(g, gem) {
    const { blit, r, path, e, p, star } = g
    const t = {
      emerald: ['#038f66', '#72edaa'],
      diamond: ['#3379e0', '#7de1ff'],
      origin: ['#df5120', '#ffc356'],
    }[gem]
    e('#4738591d', 26, 62, 24, 4)
    e('#4738591d', 84, 63, 26, 4)
    blit('dollar', 2, 21, 46)
    blit('dollar', 2, 15, 46)
    p('#6d4e28', [43, 31, 53, 31, 53, 26, 65, 36, 53, 46, 53, 41, 43, 41])
    p('#ffac25', [44, 33, 55, 33, 55, 30, 62, 36, 55, 42, 55, 39, 44, 39])
    path('#fff090', [45, 33, 55, 33, 55, 31, 59, 34])
    r('#ffda41', 45, 34, 13, 2)
    blit(gem, 63, 14, 47)
    star(75, 13, 4, t[1], '#fff')
    star(103, 24, 3, t[1], '#fff')
    star(11, 18, 4, '#ffd968', '#fff')
    r(t[0], 65, 21, 2, 2)
    r(t[1], 101, 51, 2, 2)
    r(t[1], 104, 48)
    r('#ffbf26', 26, 10, 2, 2)
    r('#ffd054', 43, 58, 2, 2)
  }
  const icons = { dollar: cash, emerald, diamond, origin, token }
  const pictures = { jar, bag, container }
  function sprite(name) {
    if (!sprites.has(name)) {
      const small = Object.hasOwn(icons, name),
        g = small ? paper(32, 32) : paper(112, 76)
      if (small) icons[name](g)
      else if (Object.hasOwn(pictures, name)) pictures[name](g)
      else if (/^exchange-(emerald|diamond|origin)$/.test(name)) exchange(g, name.slice(9))
      else throw new Error('Unknown inventory sprite ' + name)
      sprites.set(name, g.el)
    }
    return sprites.get(name)
  }
  window.Items = Object.freeze({
    src(name) {
      if (!urls.has(name)) urls.set(name, sprite(name).toDataURL('image/png'))
      return urls.get(name)
    },
  })
})()
