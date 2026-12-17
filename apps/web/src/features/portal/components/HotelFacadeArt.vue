<script setup lang="ts">
/**
 * 门户首页主视觉：暮色中的伊德菲尔特酒店立面。
 * 装饰性内联 SVG，延续认证页「深棕 + 奶油 + 黄铜金 + 墨绿」的复古旅店色调。
 */
</script>

<template>
  <svg
    class="hotel-art"
    viewBox="0 0 520 440"
    fill="none"
    role="img"
    aria-label="暮色中的伊德菲尔特酒店"
    xmlns="http://www.w3.org/2000/svg"
  >
    <defs>
      <linearGradient id="hotel-sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#241f33" />
        <stop offset="0.5" stop-color="#4a3b54" />
        <stop offset="0.82" stop-color="#a86a5c" />
        <stop offset="1" stop-color="#e0a570" />
      </linearGradient>
      <linearGradient id="hotel-wall" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#f4e6cd" />
        <stop offset="1" stop-color="#e3cda8" />
      </linearGradient>
      <linearGradient id="hotel-roof" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#2f4a3c" />
        <stop offset="1" stop-color="#22362b" />
      </linearGradient>
      <linearGradient id="hotel-window" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#ffe4a8" />
        <stop offset="1" stop-color="#eeb767" />
      </linearGradient>
      <linearGradient id="hotel-ground" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#3a3229" />
        <stop offset="1" stop-color="#221d19" />
      </linearGradient>
      <radialGradient id="hotel-lamp" cx="0.5" cy="0.5" r="0.5">
        <stop offset="0" stop-color="#ffe1a3" stop-opacity="0.85" />
        <stop offset="1" stop-color="#ffe1a3" stop-opacity="0" />
      </radialGradient>
      <radialGradient id="hotel-moon-glow" cx="0.5" cy="0.5" r="0.5">
        <stop offset="0" stop-color="#f9e3b4" stop-opacity="0.5" />
        <stop offset="1" stop-color="#f9e3b4" stop-opacity="0" />
      </radialGradient>
    </defs>

    <!-- 夜空与月亮 -->
    <rect width="520" height="440" rx="14" fill="url(#hotel-sky)" />
    <circle cx="412" cy="78" r="72" fill="url(#hotel-moon-glow)" />
    <circle cx="412" cy="78" r="28" fill="#f7e3b5" />
    <circle cx="402" cy="70" r="5" fill="#e9d19f" opacity="0.7" />
    <circle cx="420" cy="88" r="7" fill="#e9d19f" opacity="0.6" />
    <g fill="#f7ead0">
      <circle cx="66" cy="58" r="2.6" />
      <circle cx="120" cy="36" r="1.8" />
      <circle cx="182" cy="64" r="2.2" />
      <circle cx="248" cy="34" r="1.6" />
      <circle cx="312" cy="58" r="2" />
      <circle cx="356" cy="28" r="1.6" />
      <circle cx="466" cy="128" r="2" />
      <circle cx="40" cy="126" r="1.8" />
      <circle cx="148" cy="112" r="1.4" />
    </g>

    <!-- 远景树影与山丘 -->
    <path
      d="M0 330c46-26 86-34 128-30 36 4 62 18 92 22 46 6 84-14 128-20 60-8 112 8 172 26v54H0Z"
      fill="#221f2b"
    />
    <g fill="#1d2420">
      <path d="M28 336c-6-26 2-50 18-64 14 16 20 40 14 64Z" />
      <path d="M70 338c-8-30 2-56 20-72 16 18 24 44 16 72Z" />
      <path d="M446 340c-8-32 2-58 20-74 16 18 24 46 16 74Z" />
      <path d="M486 342c-6-26 2-48 16-62 14 16 20 38 14 62Z" />
    </g>

    <!-- 地面与石板路 -->
    <rect y="346" width="520" height="94" fill="url(#hotel-ground)" />
    <path d="M196 440l40-68h48l44 68Z" fill="#c9b18c" opacity="0.35" />
    <g stroke="#8f7a5c" stroke-width="2" opacity="0.45">
      <path d="M188 420h146M172 398h178M208 440l26-44M260 440v-44M312 440l-26-44" />
    </g>

    <!-- 酒店建筑 -->
    <g>
      <!-- 侧翼 -->
      <rect x="58" y="196" width="86" height="160" fill="#e4d0ad" />
      <path d="M48 196l53-46 53 46Z" fill="#2b4437" />
      <path d="M48 196h106" stroke="#c49a5f" stroke-width="4" />
      <rect x="78" y="222" width="46" height="58" rx="23" fill="url(#hotel-window)" opacity="0.9" />
      <path d="M101 222v58M78 252h46" stroke="#6d4a35" stroke-width="4" />
      <rect x="76" y="286" width="50" height="8" rx="3" fill="#6d4a35" />
      <!-- 主体 -->
      <rect x="132" y="142" width="276" height="214" fill="url(#hotel-wall)" />
      <!-- 都铎木梁 -->
      <g stroke="#5d4030" stroke-width="5" opacity="0.85">
        <path
          d="M132 144h276M132 232h276M132 352h276M196 144v208M270 144v208M344 144v208M410 144v208"
        />
        <path d="M132 184l64-40M408 184l-64-40" />
      </g>
      <!-- 屋顶 -->
      <path d="M112 146L270 44l158 102Z" fill="url(#hotel-roof)" />
      <path d="M112 146h316" stroke="#c49a5f" stroke-width="5" />
      <path d="M270 44v102" stroke="#22362b" stroke-width="4" opacity="0.7" />
      <!-- 老虎窗 -->
      <path d="M240 116V92a30 30 0 0 1 60 0v24Z" fill="#e4d0ad" stroke="#5d4030" stroke-width="4" />
      <path d="M252 114V94a18 18 0 0 1 36 0v20Z" fill="url(#hotel-window)" />
      <path d="M270 76v38" stroke="#6d4a35" stroke-width="3" />
      <!-- 烟囱 -->
      <rect x="356" y="58" width="26" height="54" rx="3" fill="#7a5a45" />
      <rect x="350" y="52" width="38" height="12" rx="3" fill="#5d4030" />

      <!-- 二楼三扇拱窗 -->
      <g>
        <path d="M160 216v-34a22 22 0 0 1 44 0v34Z" fill="#6d4a35" />
        <path d="M168 212v-30a14 14 0 0 1 28 0v30Z" fill="url(#hotel-window)" />
        <path d="M182 170v42" stroke="#6d4a35" stroke-width="3" />
        <path d="M248 216v-34a22 22 0 0 1 44 0v34Z" fill="#6d4a35" />
        <path d="M256 212v-30a14 14 0 0 1 28 0v30Z" fill="url(#hotel-window)" />
        <path d="M270 170v42" stroke="#6d4a35" stroke-width="3" />
        <path d="M336 216v-34a22 22 0 0 1 44 0v34Z" fill="#6d4a35" />
        <path d="M344 212v-30a14 14 0 0 1 28 0v30Z" fill="url(#hotel-window)" />
        <path d="M358 170v42" stroke="#6d4a35" stroke-width="3" />
        <!-- 窗台花箱 -->
        <g fill="#33503f">
          <rect x="154" y="214" width="56" height="10" rx="4" />
          <rect x="242" y="214" width="56" height="10" rx="4" />
          <rect x="330" y="214" width="56" height="10" rx="4" />
        </g>
        <g fill="#b4524a">
          <circle cx="166" cy="212" r="4" />
          <circle cx="184" cy="210" r="4" />
          <circle cx="200" cy="212" r="4" />
          <circle cx="254" cy="212" r="4" />
          <circle cx="272" cy="210" r="4" />
          <circle cx="288" cy="212" r="4" />
          <circle cx="342" cy="212" r="4" />
          <circle cx="360" cy="210" r="4" />
          <circle cx="376" cy="212" r="4" />
        </g>
      </g>

      <!-- 招牌牌匾 -->
      <g>
        <rect
          x="186"
          y="240"
          width="168"
          height="38"
          rx="8"
          fill="#2b1d16"
          stroke="#c49a5f"
          stroke-width="3"
        />
        <rect
          x="192"
          y="246"
          width="156"
          height="26"
          rx="5"
          fill="none"
          stroke="#c49a5f"
          stroke-width="1.5"
          opacity="0.7"
        />
        <text
          x="270"
          y="266"
          text-anchor="middle"
          fill="#f0d7a4"
          font-family="'Noto Serif SC', 'Noto Serif CJK SC', 'Songti SC', SimSun, serif"
          font-size="18"
          font-weight="700"
          letter-spacing="3"
        >
          伊德菲尔特酒店
        </text>
      </g>

      <!-- 一楼橱窗 -->
      <g>
        <rect x="146" y="298" width="56" height="46" rx="6" fill="#6d4a35" />
        <rect x="152" y="304" width="44" height="34" rx="3" fill="url(#hotel-window)" />
        <path d="M174 304v34M152 320h44" stroke="#6d4a35" stroke-width="3" />
        <rect x="338" y="298" width="56" height="46" rx="6" fill="#6d4a35" />
        <rect x="344" y="304" width="44" height="34" rx="3" fill="url(#hotel-window)" />
        <path d="M366 304v34M344 320h44" stroke="#6d4a35" stroke-width="3" />
      </g>

      <!-- 拱形大门 -->
      <g>
        <path d="M228 356v-30a42 42 0 0 1 84 0v30Z" fill="#4a3024" />
        <path d="M238 356v-26a32 32 0 0 1 64 0v26Z" fill="#6d4a35" />
        <path d="M250 356v-24a20 20 0 0 1 40 0v24Z" fill="url(#hotel-window)" />
        <path d="M270 312v44M250 332h40" stroke="#4a3024" stroke-width="4" />
        <circle cx="260" cy="338" r="3" fill="#c49a5f" />
        <circle cx="280" cy="338" r="3" fill="#c49a5f" />
        <rect x="216" y="354" width="108" height="8" rx="3" fill="#c49a5f" />
      </g>

      <!-- 门前灯与光晕 -->
      <circle cx="214" cy="302" r="32" fill="url(#hotel-lamp)" />
      <circle cx="214" cy="302" r="6" fill="#ffe9bd" />
      <circle cx="326" cy="302" r="32" fill="url(#hotel-lamp)" />
      <circle cx="326" cy="302" r="6" fill="#ffe9bd" />
    </g>

    <!-- 街灯 -->
    <g>
      <circle cx="42" cy="232" r="42" fill="url(#hotel-lamp)" />
      <rect x="39" y="246" width="6" height="150" rx="3" fill="#2b2620" />
      <path d="M22 224h40l-10-22H32Z" fill="#ffe4a8" stroke="#2b2620" stroke-width="4" />
      <path d="M30 200h24" stroke="#2b2620" stroke-width="5" stroke-linecap="round" />
      <rect x="28" y="392" width="28" height="8" rx="3" fill="#2b2620" />
    </g>

    <!-- 前景绿植 -->
    <g>
      <path d="M452 356c-10-30 0-56 22-72 16 20 22 48 12 72Z" fill="#2f4a3c" />
      <rect x="452" y="354" width="36" height="10" rx="3" fill="#6d4a35" />
      <rect x="460" y="364" width="20" height="28" rx="4" fill="#8a6242" />
    </g>

    <!-- 轻纱夜色边框 -->
    <rect
      x="6"
      y="6"
      width="508"
      height="428"
      rx="12"
      fill="none"
      stroke="#f7e9d3"
      stroke-width="1.5"
      opacity="0.28"
    />
  </svg>
</template>

<style scoped>
.hotel-art {
  display: block;
  width: 100%;
  height: auto;
}
</style>
