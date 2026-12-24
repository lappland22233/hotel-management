<script setup lang="ts">
/**
 * 门户首页主视觉：暮色中的伊德菲尔特酒店立面。
 * 装饰性内联 SVG，延续认证页「深棕 + 奶油 + 黄铜金 + 墨绿」的复古旅店色调。
 */
// 本组件是纯展示型内联 SVG：无 props、无状态、无事件，因此 script 段只保留职责说明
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
    <!-- 渐变定义区：集中声明天空、墙面、屋顶、窗光、地面、灯光与月晕的配色 -->
    <defs>
      <!-- 夜空渐变：自上而下由深紫过渡到暖橙，营造黄昏到入夜的层次 -->
      <linearGradient id="hotel-sky" x1="0" y1="0" x2="0" y2="1">
        <!-- 天顶：最深的紫夜蓝 -->
        <stop offset="0" stop-color="var(--art-facade-05)" />
        <!-- 中段：带紫的暮色，作为天地过渡 -->
        <stop offset="0.5" stop-color="var(--art-facade-13)" />
        <!-- 接近地平线：暖红余晖 -->
        <stop offset="0.82" stop-color="var(--art-facade-19)" />
        <!-- 地平线：最亮的暖橙色，形成晚霞收边 -->
        <stop offset="1" stop-color="var(--art-facade-23)" />
      </linearGradient>
      <!-- 墙面渐变：奶油色到浅驼色，模拟暖光照射下的石灰墙 -->
      <linearGradient id="hotel-wall" x1="0" y1="0" x2="0" y2="1">
        <!-- 墙体上沿：受光最强的奶油白 -->
        <stop offset="0" stop-color="var(--art-facade-29)" />
        <!-- 墙体下沿：略微加深，暗示地面反光更弱 -->
        <stop offset="1" stop-color="var(--art-facade-24)" />
      </linearGradient>
      <!-- 屋顶渐变：墨绿双色，呼应门户主题色并压住画面重心 -->
      <linearGradient id="hotel-roof" x1="0" y1="0" x2="0" y2="1">
        <!-- 屋脊：偏亮的墨绿 -->
        <stop offset="0" stop-color="var(--art-facade-09)" />
        <!-- 檐口：更深的墨绿，形成坡度阴影 -->
        <stop offset="1" stop-color="var(--art-facade-04)" />
      </linearGradient>
      <!-- 窗光渐变：暖黄双色，表现室内灯光透出 -->
      <linearGradient id="hotel-window" x1="0" y1="0" x2="0" y2="1">
        <!-- 窗顶：明亮的暖白黄 -->
        <stop offset="0" stop-color="var(--art-facade-35)" />
        <!-- 窗底：稍暗的琥珀黄 -->
        <stop offset="1" stop-color="var(--art-facade-27)" />
      </linearGradient>
      <!-- 地面渐变：暗棕到近黑，让深色前景稳住整幅构图 -->
      <linearGradient id="hotel-ground" x1="0" y1="0" x2="0" y2="1">
        <!-- 地面近处：暗棕土色 -->
        <stop offset="0" stop-color="var(--art-facade-11)" />
        <!-- 画面最底部：更深的暗色，增强纵深 -->
        <stop offset="1" stop-color="var(--art-facade-02)" />
      </linearGradient>
      <!-- 灯晕径向渐变：中心亮、边缘透明的暖黄，用来做灯泡与街灯的光晕 -->
      <radialGradient id="hotel-lamp" cx="0.5" cy="0.5" r="0.5">
        <!-- 中心：85% 不透明的暖黄光 -->
        <stop offset="0" stop-color="var(--art-facade-34)" stop-opacity="0.85" />
        <!-- 边缘：完全透明，实现自然消散 -->
        <stop offset="1" stop-color="var(--art-facade-34)" stop-opacity="0" />
      </radialGradient>
      <!-- 月晕径向渐变：柔和的月色光斑，衬在月亮背后 -->
      <radialGradient id="hotel-moon-glow" cx="0.5" cy="0.5" r="0.5">
        <!-- 中心：半透明米黄月色 -->
        <stop offset="0" stop-color="var(--art-facade-33)" stop-opacity="0.5" />
        <!-- 边缘：透明，与夜空自然融合 -->
        <stop offset="1" stop-color="var(--art-facade-33)" stop-opacity="0" />
      </radialGradient>
    </defs>

    <!-- 夜空与月亮 -->
    <!-- 整幅背景底板：圆角矩形铺满画布，填充夜空渐变 -->
    <rect width="520" height="440" rx="14" fill="url(#hotel-sky)" />
    <!-- 月亮外圈光晕：大半径径向渐变，制造柔和月光 -->
    <circle cx="412" cy="78" r="72" fill="url(#hotel-moon-glow)" />
    <!-- 月亮本体：明亮的米黄圆盘 -->
    <circle cx="412" cy="78" r="28" fill="var(--art-facade-30)" />
    <!-- 月面细节一：左侧小暗斑，让月亮不像纯色贴片 -->
    <circle cx="402" cy="70" r="5" fill="var(--art-facade-26)" opacity="0.7" />
    <!-- 月面细节二：右下较大暗斑，进一步表现环形山质感 -->
    <circle cx="420" cy="88" r="7" fill="var(--art-facade-26)" opacity="0.6" />
    <!-- 星点组：统一用暖白填充，避免逐颗设置颜色 -->
    <g fill="var(--art-facade-32)">
      <!-- 左侧零星小星 -->
      <circle cx="66" cy="58" r="2.6" />
      <!-- 左上偏内的小星 -->
      <circle cx="120" cy="36" r="1.8" />
      <!-- 左上部中尺寸星点 -->
      <circle cx="182" cy="64" r="2.2" />
      <!-- 画面正中偏上的最小星点 -->
      <circle cx="248" cy="34" r="1.6" />
      <!-- 中部偏右的星点 -->
      <circle cx="312" cy="58" r="2" />
      <!-- 右上方贴顶的小星 -->
      <circle cx="356" cy="28" r="1.6" />
      <!-- 月亮右下的星点，平衡右上角重量 -->
      <circle cx="466" cy="128" r="2" />
      <!-- 左边缘中部的星点 -->
      <circle cx="40" cy="126" r="1.8" />
      <!-- 左中部的细小星点 -->
      <circle cx="148" cy="112" r="1.4" />
    </g>

    <!-- 远景树影与山丘 -->
    <!-- 远山轮廓：一条起伏的暗色带，压在地平线处形成景深 -->
    <path
      d="M0 330c46-26 86-34 128-30 36 4 62 18 92 22 46 6 84-14 128-20 60-8 112 8 172 26v54H0Z"
      fill="var(--art-facade-03)"
    />
    <!-- 夜景树丛组：用更深的墨绿剪影表现远近层次 -->
    <g fill="var(--art-facade-01)">
      <!-- 最左侧针叶树剪影 -->
      <path d="M28 336c-6-26 2-50 18-64 14 16 20 40 14 64Z" />
      <!-- 左侧第二棵、更高的树 -->
      <path d="M70 338c-8-30 2-56 20-72 16 18 24 44 16 72Z" />
      <!-- 右侧偏外的高树，与左侧形成对称呼应 -->
      <path d="M446 340c-8-32 2-58 20-74 16 18 24 46 16 74Z" />
      <!-- 最右侧较矮的树，收住画面右下角 -->
      <path d="M486 342c-6-26 2-48 16-62 14 16 20 38 14 62Z" />
    </g>

    <!-- 地面与石板路 -->
    <!-- 地面底板：从地平线铺到画布底部，填充地面渐变 -->
    <rect y="346" width="520" height="94" fill="url(#hotel-ground)" />
    <!-- 门前石路：浅色梯形作为通向大门的视觉引导线 -->
    <path d="M196 440l40-68h48l44 68Z" fill="var(--art-facade-22)" opacity="0.35" />
    <!-- 石板纹理组：几条石缝线与横向路沿，表现铺装质感 -->
    <g stroke="var(--art-facade-18)" stroke-width="2" opacity="0.45">
      <!-- 石路的分缝与透视引导线 -->
      <path d="M188 420h146M172 398h178M208 440l26-44M260 440v-44M312 440l-26-44" />
    </g>

    <!-- 酒店建筑 -->
    <!-- 整栋建筑分组：便于统一管理与后续整体位移 -->
    <g>
      <!-- 侧翼 -->
      <!-- 侧翼墙体：浅驼色矩形，构成主楼左侧的低矮部分 -->
      <rect x="58" y="196" width="86" height="160" fill="var(--art-facade-25)" />
      <!-- 侧翼屋顶：三角形山墙，用墨绿色与主屋顶统一 -->
      <path d="M48 196l53-46 53 46Z" fill="var(--art-facade-08)" />
      <!-- 侧翼檐口线：金色描边强调结构转折 -->
      <path d="M48 196h106" stroke="var(--art-facade-21)" stroke-width="4" />
      <!-- 侧翼拱窗：圆角矩形 + 暖窗光填充，表现室内灯光 -->
      <rect x="78" y="222" width="46" height="58" rx="23" fill="url(#hotel-window)" opacity="0.9" />
      <!-- 窗棂十字线：把拱窗分成四格，增强写实度 -->
      <path d="M101 222v58M78 252h46" stroke="var(--art-facade-15)" stroke-width="4" />
      <!-- 窗下小窗台：深棕横条，补齐窗框底部结构 -->
      <rect x="76" y="286" width="50" height="8" rx="3" fill="var(--art-facade-15)" />
      <!-- 主体 -->
      <!-- 主楼墙体：大幅奶油渐变矩形，是整幅插画的视觉主体 -->
      <rect x="132" y="142" width="276" height="214" fill="url(#hotel-wall)" />
      <!-- 都铎木梁 -->
      <!-- 半木结构梁架：横向楼层线 + 纵向立柱 + 斜撑，构成都铎风格特征 -->
      <g stroke="var(--art-facade-14)" stroke-width="5" opacity="0.85">
        <!-- 横梁与立柱：三条水平楼板线加五根竖向木柱 -->
        <path
          d="M132 144h276M132 232h276M132 352h276M196 144v208M270 144v208M344 144v208M410 144v208"
        />
        <!-- 山墙上的两根斜撑：连接檐口与立柱，强化木构逻辑 -->
        <path d="M132 184l64-40M408 184l-64-40" />
      </g>
      <!-- 屋顶 -->
      <!-- 主屋顶：大三角屋面，填充屋顶墨绿渐变 -->
      <path d="M112 146L270 44l158 102Z" fill="url(#hotel-roof)" />
      <!-- 主檐口线：金色横线把屋顶与墙体分开 -->
      <path d="M112 146h316" stroke="var(--art-facade-21)" stroke-width="5" />
      <!-- 屋脊分割线：从屋脊顶点向下，暗示屋面折面 -->
      <path d="M270 44v102" stroke="var(--art-facade-04)" stroke-width="4" opacity="0.7" />
      <!-- 老虎窗 -->
      <!-- 老虎窗外框：拱顶造型，突出屋面上凸起的小窗 -->
      <path
        d="M240 116V92a30 30 0 0 1 60 0v24Z"
        fill="var(--art-facade-25)"
        stroke="var(--art-facade-14)"
        stroke-width="4"
      />
      <!-- 老虎窗玻璃：内缩一层并填暖窗光，形成窗洞进深 -->
      <path d="M252 114V94a18 18 0 0 1 36 0v20Z" fill="url(#hotel-window)" />
      <!-- 老虎窗中梃：竖向木条把窗分成左右两扇 -->
      <path d="M270 76v38" stroke="var(--art-facade-15)" stroke-width="3" />
      <!-- 烟囱 -->
      <!-- 烟囱主体：棕褐色竖矩形，位于屋面右侧 -->
      <rect x="356" y="58" width="26" height="54" rx="3" fill="var(--art-facade-16)" />
      <!-- 烟囱顶帽：略宽的深棕横板，表现防雨压顶 -->
      <rect x="350" y="52" width="38" height="12" rx="3" fill="var(--art-facade-14)" />

      <!-- 二楼三扇拱窗 -->
      <!-- 三扇窗的整体分组：三组结构相同，只是横向错开 -->
      <g>
        <!-- 第一扇窗（左）：深棕窗框 -->
        <path d="M160 216v-34a22 22 0 0 1 44 0v34Z" fill="var(--art-facade-15)" />
        <!-- 第一扇窗（左）：内层暖光玻璃 -->
        <path d="M168 212v-30a14 14 0 0 1 28 0v30Z" fill="url(#hotel-window)" />
        <!-- 第一扇窗（左）：竖向中梃 -->
        <path d="M182 170v42" stroke="var(--art-facade-15)" stroke-width="3" />
        <!-- 第二扇窗（中）：深棕窗框 -->
        <path d="M248 216v-34a22 22 0 0 1 44 0v34Z" fill="var(--art-facade-15)" />
        <!-- 第二扇窗（中）：内层暖光玻璃 -->
        <path d="M256 212v-30a14 14 0 0 1 28 0v30Z" fill="url(#hotel-window)" />
        <!-- 第二扇窗（中）：竖向中梃 -->
        <path d="M270 170v42" stroke="var(--art-facade-15)" stroke-width="3" />
        <!-- 第三扇窗（右）：深棕窗框 -->
        <path d="M336 216v-34a22 22 0 0 1 44 0v34Z" fill="var(--art-facade-15)" />
        <!-- 第三扇窗（右）：内层暖光玻璃 -->
        <path d="M344 212v-30a14 14 0 0 1 28 0v30Z" fill="url(#hotel-window)" />
        <!-- 第三扇窗（右）：竖向中梃 -->
        <path d="M358 170v42" stroke="var(--art-facade-15)" stroke-width="3" />
        <!-- 窗台花箱 -->
        <!-- 花箱木槽组：三扇窗下各一只墨绿长条木箱 -->
        <g fill="var(--art-facade-10)">
          <!-- 左窗下的花箱 -->
          <rect x="154" y="214" width="56" height="10" rx="4" />
          <!-- 中窗下的花箱 -->
          <rect x="242" y="214" width="56" height="10" rx="4" />
          <!-- 右窗下的花箱 -->
          <rect x="330" y="214" width="56" height="10" rx="4" />
        </g>
        <!-- 花箱里的红色小花：用圆点暗示花朵，增加暖色点缀 -->
        <g fill="var(--art-facade-20)">
          <!-- 左窗花箱的花朵一 -->
          <circle cx="166" cy="212" r="4" />
          <!-- 左窗花箱的花朵二 -->
          <circle cx="184" cy="210" r="4" />
          <!-- 左窗花箱的花朵三 -->
          <circle cx="200" cy="212" r="4" />
          <!-- 中窗花箱的花朵一 -->
          <circle cx="254" cy="212" r="4" />
          <!-- 中窗花箱的花朵二 -->
          <circle cx="272" cy="210" r="4" />
          <!-- 中窗花箱的花朵三 -->
          <circle cx="288" cy="212" r="4" />
          <!-- 右窗花箱的花朵一 -->
          <circle cx="342" cy="212" r="4" />
          <!-- 右窗花箱的花朵二 -->
          <circle cx="360" cy="210" r="4" />
          <!-- 右窗花箱的花朵三 -->
          <circle cx="376" cy="212" r="4" />
        </g>
      </g>

      <!-- 招牌牌匾 -->
      <!-- 牌匾整体分组：外框 + 内描边 + 店名文字 -->
      <g>
        <!-- 牌匾外框：深棕底 + 金色描边，形成铜牌效果 -->
        <rect
          x="186"
          y="240"
          width="168"
          height="38"
          rx="8"
          fill="var(--art-facade-06)"
          stroke="var(--art-facade-21)"
          stroke-width="3"
        />
        <!-- 牌匾内描边：细金线内嵌一圈，增加层次与工艺感 -->
        <rect
          x="192"
          y="246"
          width="156"
          height="26"
          rx="5"
          fill="none"
          stroke="var(--art-facade-21)"
          stroke-width="1.5"
          opacity="0.7"
        />
        <!-- 店名文字：居中排布、衬线字体 + 字间距，模拟手工刻字 -->
        <text
          x="270"
          y="266"
          text-anchor="middle"
          fill="var(--art-facade-28)"
          font-family="'Noto Serif SC', 'Noto Serif CJK SC', 'Songti SC', SimSun, serif"
          font-size="18"
          font-weight="700"
          letter-spacing="3"
        >
          伊德菲尔特酒店
        </text>
      </g>

      <!-- 一楼橱窗 -->
      <!-- 左右橱窗分组：结构与二楼窗一致，但更宽更矮 -->
      <g>
        <!-- 左橱窗窗框：深棕外框 -->
        <rect x="146" y="298" width="56" height="46" rx="6" fill="var(--art-facade-15)" />
        <!-- 左橱窗玻璃：暖光填充的内层 -->
        <rect x="152" y="304" width="44" height="34" rx="3" fill="url(#hotel-window)" />
        <!-- 左橱窗窗棂：十字分格 -->
        <path d="M174 304v34M152 320h44" stroke="var(--art-facade-15)" stroke-width="3" />
        <!-- 右橱窗窗框：深棕外框 -->
        <rect x="338" y="298" width="56" height="46" rx="6" fill="var(--art-facade-15)" />
        <!-- 右橱窗玻璃：暖光填充的内层 -->
        <rect x="344" y="304" width="44" height="34" rx="3" fill="url(#hotel-window)" />
        <!-- 右橱窗窗棂：十字分格 -->
        <path d="M366 304v34M344 320h44" stroke="var(--art-facade-15)" stroke-width="3" />
      </g>

      <!-- 拱形大门 -->
      <!-- 大门分组：三层由外到内的拱形（门洞框 → 门框 → 门扇） -->
      <g>
        <!-- 最外层门洞：深褐色拱形，作为门的阴影与包边 -->
        <path d="M228 356v-30a42 42 0 0 1 84 0v30Z" fill="var(--art-facade-12)" />
        <!-- 中层门框：稍亮的棕色拱形，形成门的进深刻度 -->
        <path d="M238 356v-26a32 32 0 0 1 64 0v26Z" fill="var(--art-facade-15)" />
        <!-- 内层门玻璃：暖光拱形，表现大堂灯光透出 -->
        <path d="M250 356v-24a20 20 0 0 1 40 0v24Z" fill="url(#hotel-window)" />
        <!-- 门扇分格线：竖向门缝 + 横向中梃，暗示双开门 -->
        <path d="M270 312v44M250 332h40" stroke="var(--art-facade-12)" stroke-width="4" />
        <!-- 左门把手：金色圆点 -->
        <circle cx="260" cy="338" r="3" fill="var(--art-facade-21)" />
        <!-- 右门把手：金色圆点，与左侧对称 -->
        <circle cx="280" cy="338" r="3" fill="var(--art-facade-21)" />
        <!-- 门前台阶：金色横条，表示石材踏步 -->
        <rect x="216" y="354" width="108" height="8" rx="3" fill="var(--art-facade-21)" />
      </g>

      <!-- 门前灯与光晕 -->
      <!-- 左门前灯光晕：大半径暖黄径向渐变 -->
      <circle cx="214" cy="302" r="32" fill="url(#hotel-lamp)" />
      <!-- 左门前灯灯泡：小亮黄圆点 -->
      <circle cx="214" cy="302" r="6" fill="var(--art-facade-36)" />
      <!-- 右门前灯光晕：与左侧对称 -->
      <circle cx="326" cy="302" r="32" fill="url(#hotel-lamp)" />
      <!-- 右门前灯灯泡：与左侧对称 -->
      <circle cx="326" cy="302" r="6" fill="var(--art-facade-36)" />
    </g>

    <!-- 街灯 -->
    <!-- 左侧街灯分组：光晕 + 灯杆 + 灯罩 + 顶帽 + 底座 -->
    <g>
      <!-- 街灯光晕：大范围暖光，照亮左侧前景 -->
      <circle cx="42" cy="232" r="42" fill="url(#hotel-lamp)" />
      <!-- 灯杆：细长深色竖条 + 圆角，从灯罩连到地面 -->
      <rect x="39" y="246" width="6" height="150" rx="3" fill="var(--art-facade-07)" />
      <!-- 灯罩：梯形灯箱，填充暖黄模拟点亮的灯片 -->
      <path
        d="M22 224h40l-10-22H32Z"
        fill="var(--art-facade-35)"
        stroke="var(--art-facade-07)"
        stroke-width="4"
      />
      <!-- 灯罩顶帽：顶部短横线，作为防雨盖 -->
      <path d="M30 200h24" stroke="var(--art-facade-07)" stroke-width="5" stroke-linecap="round" />
      <!-- 灯座：地面处的深色底座，稳住灯杆视觉 -->
      <rect x="28" y="392" width="28" height="8" rx="3" fill="var(--art-facade-07)" />
    </g>

    <!-- 前景绿植 -->
    <!-- 右下角盆栽分组：树冠 + 盆沿 + 花盆 -->
    <g>
      <!-- 盆栽树冠：墨绿弧线轮廓，与屋顶颜色呼应 -->
      <path d="M452 356c-10-30 0-56 22-72 16 20 22 48 12 72Z" fill="var(--art-facade-09)" />
      <!-- 盆沿：棕色横条，表示花盆口部 -->
      <rect x="452" y="354" width="36" height="10" rx="3" fill="var(--art-facade-15)" />
      <!-- 花盆主体：略窄的棕色梯形底盆 -->
      <rect x="460" y="364" width="20" height="28" rx="4" fill="var(--art-facade-17)" />
    </g>

    <!-- 轻纱夜色边框 -->
    <!-- 画面内描边：细米色圆角描边，像相框一样收住整幅插画并弱化边缘生硬感 -->
    <rect
      x="6"
      y="6"
      width="508"
      height="428"
      rx="12"
      fill="none"
      stroke="var(--art-facade-31)"
      stroke-width="1.5"
      opacity="0.28"
    />
  </svg>
</template>

<style scoped>
/* 插画容器：块级 + 宽度自适应，高度按 viewBox 比例自动计算，避免变形 */
.hotel-art {
  display: block;
  width: 100%;
  height: auto;
}
</style>
