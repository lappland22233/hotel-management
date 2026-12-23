<script setup lang="ts">
// 引入 Vue 的 computed：生成按当前路由判断导航激活态的函数
import { computed } from 'vue'
// 引入路由组件与 useRoute：RouterLink 渲染导航、RouterView 渲染页面、useRoute 读取当前路由名
import { RouterLink, RouterView, useRoute } from 'vue-router'

// 引入拱门图标：作为门户标识里的门牌图形，复用认证页素材保证视觉一致
import archUrl from '@/features/auth/assets/arch.svg'
// 引入酒店资料与配置错误文案：酒店名用于标题/页脚，配置错误时阻止渲染页面并提示
import { hotelProfile, portalConfigError } from '../hotel-profile'

/**
 * 门户公开布局：导航、内容区、页脚。
 * 视觉延续认证页「伊德菲尔特酒店」的复古旅店风格：奶油纸底、深棕文字、黄铜金点缀。
 * 移动端优先，桌面端限宽居中。
 */
// 当前路由：用于判断导航项是否处于激活状态
const route = useRoute()

// 主导航项常量：name 对应路由名（用于激活判断），label 为展示文案，to 为目标路径
const navItems = [
  { name: 'portal-home', label: '首页', to: '/' },
  { name: 'portal-room-list', label: '房型', to: '/rooms' },
] as const

// 页脚版权年份：取当前自然年，避免每年手改
const currentYear = new Date().getFullYear()

// 生成「传入路由名 → 是否与当前路由一致」的判断函数，供导航项逐项调用
const isActive = computed(() => (name: string) => route.name === name)
</script>

<template>
  <div class="portal-layout">
    <!-- 顶部导航栏：吸附在视口顶部，滚动时始终可切换页面 -->
    <header class="portal-header">
      <!-- 头部内容容器：品牌在左、导航在右，两端对齐 -->
      <div class="page-container portal-header__inner">
        <!-- 品牌标识链接：点击回到门户首页，aria-label 提供完整的「某酒店首页」读屏文案 -->
        <RouterLink class="portal-brand" to="/" :aria-label="`${hotelProfile.name} 首页`">
          <!-- 门牌图形容器：纯装饰，aria-hidden 让读屏跳过 -->
          <span class="portal-brand__mark" aria-hidden="true">
            <!-- 拱门图标：作为酒店门牌的视觉符号，alt 置空因为外层已 aria-hidden -->
            <img :src="archUrl" alt="" />
          </span>
          <!-- 酒店名称：门户对外展示的品牌名，来自配置 -->
          <span class="portal-brand__name">{{ hotelProfile.name }}</span>
        </RouterLink>

        <!-- 主导航：aria-label 标明这是页面主导航区域 -->
        <nav class="portal-nav" aria-label="主导航">
          <!-- 逐个渲染导航项：按路由名判激活样式，并给出 aria-current 帮助读屏定位当前页 -->
          <RouterLink
            v-for="item in navItems"
            :key="item.name"
            class="portal-nav__link"
            :class="{ 'is-active': isActive(item.name) }"
            :to="item.to"
            :aria-current="isActive(item.name) ? 'page' : undefined"
          >
            {{ item.label }}
          </RouterLink>
          <!-- 员工登录入口：站内路由跳转，避免整页刷新；视觉上做成胶囊按钮 -->
          <RouterLink class="portal-nav__link portal-nav__login" to="/login">员工登录</RouterLink>
        </nav>
      </div>
    </header>

    <!-- 内容区：占据剩余高度，内部限制最大宽度并左右居中 -->
    <main class="portal-main">
      <!-- 页面内容容器：统一水平留白与最大宽度 -->
      <div class="page-container">
        <!-- 配置错误提示：门户配置缺失/非法时用 role=alert 明确告警，避免页面渲染出半成品 -->
        <p v-if="portalConfigError" class="portal-config-error" role="alert">
          {{ portalConfigError }}
        </p>
        <!-- 子路由出口：配置正常时才渲染首页/房型列表/房型详情 -->
        <RouterView v-else />
      </div>
    </main>

    <!-- 页脚：深棕底 + 金色顶线，承载品牌名、预订说明与版权 -->
    <footer class="portal-footer">
      <!-- 页脚内容容器：移动端纵向堆叠，桌面端左右两端对齐 -->
      <div class="page-container portal-footer__inner">
        <!-- 页脚品牌块：酒店名 + 一句业务说明 -->
        <div class="portal-footer__brand">
          <!-- 页脚酒店名：衬线字体，作为品牌收尾强调 -->
          <p class="portal-footer__name">{{ hotelProfile.name }}</p>
          <!-- 预订说明：明确当前版本只支持电话/线下联系预订，避免用户误以为能在线下单 -->
          <p class="portal-footer__note">首版提供联系酒店预订，预订由前台在后台录入。</p>
        </div>
        <!-- 版权行：年份 + 酒店名，随系统时间自动更新 -->
        <p class="portal-footer__copyright">© {{ currentYear }} {{ hotelProfile.name }}</p>
      </div>
    </footer>
  </div>
</template>

<style scoped>
/* 门户根容器：定义门户专属设计令牌（配色/字体/圆角/阴影）并覆盖该范围内的 Element Plus 主题变量 */
.portal-layout {
  /* 纵向三段式布局，并保证内容不足时页脚仍贴底 */
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  color: var(--color-text);
  background-color: var(--color-page-bg);
  /* 无衬线中文正文字体栈：保证正文在小屏幕上易读 */
  font-family:
    system-ui,
    -apple-system,
    'PingFang SC',
    'Hiragino Sans GB',
    'Microsoft YaHei',
    'Noto Sans CJK SC',
    sans-serif;
}

/* 顶部导航：吸附视口顶部、半透明白底 + 背景模糊，滚动时内容从毛玻璃下穿过 */
.portal-header {
  position: sticky;
  top: 0;
  z-index: 20;
  background-color: color-mix(in srgb, var(--color-surface) 92%, transparent);
  backdrop-filter: blur(10px);
  border-bottom: 1px solid var(--color-border);
}

/* 头部下沿的金色渐隐细线：用伪元素叠在边框下方，形成一点装饰性反光 */
.portal-header::after {
  position: absolute;
  right: 0;
  bottom: -3px;
  left: 0;
  height: 1px;
  background: linear-gradient(
    90deg,
    transparent,
    var(--color-accent-highlight) 20%,
    var(--color-accent-highlight) 80%,
    transparent
  );
  content: '';
  opacity: 0.55;
}

/* 头部内层：品牌与导航两端对齐，58px 最小高度保证窄屏也有足够点击高度 */
.portal-header__inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: 58px;
}

/* 品牌链接：横向排布门牌与酒店名，min-width:0 让长名称可以省略而不撑破头部 */
.portal-brand {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  color: var(--color-text);
  text-decoration: none;
}

/* 品牌链接悬停：保持主色且无下划线，避免头部出现多余装饰线 */
.portal-brand:hover {
  color: var(--color-text);
  text-decoration: none;
}

/* 门牌方块：深棕底 + 金色描边的小方块，作为品牌徽标容器 */
.portal-brand__mark {
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  width: 30px;
  height: 30px;
  background-color: var(--color-text);
  border: 1px solid var(--color-accent-highlight);
  border-radius: 7px;
}

/* 门牌内图标尺寸：按徽标比例微调，避免图形过大撑满方块 */
.portal-brand__mark img {
  width: 17px;
  height: 19px;
}

/* 酒店名称：衬线字体、单行显示，超出宽度用省略号截断 */
.portal-brand__name {
  overflow: hidden;
  font-family: var(--font-family-display);
  font-size: var(--font-size-body);
  font-weight: 700;
  line-height: 1.2;
  letter-spacing: 0.02em;
  white-space: nowrap;
  text-overflow: ellipsis;
}

/* 导航容器：横向排列，flex:0 0 auto 保证不被品牌名挤压缩小 */
.portal-nav {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  flex: 0 0 auto;
}

/* 导航链接：透明下边框占位，激活时再上色，避免切换时文字跳动 */
.portal-nav__link {
  padding: var(--space-2) 0;
  font-size: var(--font-size-meta);
  color: var(--color-text-secondary);
  text-decoration: none;
  border-bottom: 2px solid transparent;
  white-space: nowrap;
}

/* 导航链接悬停：文字转为墨绿，提示可点击 */
.portal-nav__link:hover {
  color: var(--color-brand);
  text-decoration: none;
}

/* 当前页导航项：加深文字、加粗并显示金色下划线，形成明确的选中态 */
.portal-nav__link.is-active {
  color: var(--color-text);
  font-weight: 600;
  border-bottom-color: var(--color-accent);
}

/* 员工登录入口：胶囊按钮样式（描边 + 浅底），与普通导航项区分开 */
.portal-nav__login {
  padding: 4px 10px;
  color: var(--color-text);
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius-pill);
  background-color: color-mix(in srgb, var(--color-surface) 70%, transparent);
  transition:
    background-color 0.15s ease,
    color 0.15s ease,
    border-color 0.15s ease;
}

/* 员工登录入口悬停：反转为深棕底浅字，强化这是一个可点击的操作入口 */
.portal-nav__login:hover {
  color: var(--color-on-inverse);
  background-color: var(--color-text);
  border-color: var(--color-text);
}

/* 内容区：flex:1 占满剩余高度，上下留白区分头尾 */
.portal-main {
  flex: 1;
  padding: var(--space-5) 0 var(--space-8);
}

/* 门户配置错误提示块：左侧酒红粗边条提示这是需要处理的配置问题 */
.portal-config-error {
  padding: var(--space-4);
  font-size: var(--font-size-body);
  color: var(--color-text);
  background-color: var(--color-surface);
  border: 1px solid var(--color-border);
  border-left: 4px solid var(--color-danger);
  border-radius: var(--radius-control);
}

/* 页脚：深棕底浅字 + 顶部金色粗线，与头部遥相呼应 */
.portal-footer {
  color: var(--color-on-inverse);
  background-color: var(--color-text);
  border-top: 3px solid var(--color-accent);
}

/* 页脚内层：移动端纵向堆叠，上下留白由间距令牌统一控制 */
.portal-footer__inner {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding-top: var(--space-6);
  padding-bottom: var(--space-6);
}

/* 页脚品牌块：酒店名与说明纵向排列 */
.portal-footer__brand {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

/* 页脚酒店名：衬线字体 + 字间距，作为品牌收尾的强调文字 */
.portal-footer__name {
  font-family: var(--font-family-display);
  font-size: var(--font-size-title-sm);
  font-weight: 700;
  color: var(--color-on-inverse);
  letter-spacing: 0.04em;
}

/* 页脚说明文字：小字号 + 降低不透明度，弱化但保持可读 */
.portal-footer__note {
  font-size: var(--font-size-meta);
  color: color-mix(in srgb, var(--color-on-inverse) 78%, transparent);
}

/* 版权行：最小字号 + 更低不透明度，属于最低层级的辅助信息 */
.portal-footer__copyright {
  font-size: var(--font-size-caption);
  color: color-mix(in srgb, var(--color-on-inverse) 60%, transparent);
  letter-spacing: 0.04em;
}

/* 桌面端（≥768px）：整体放大尺寸与留白，页脚改为左右两端对齐 */
@media (min-width: 768px) {
  /* 头部高度提高到 68px，给品牌与导航更多呼吸空间 */
  .portal-header__inner {
    min-height: 68px;
  }

  /* 品牌徽标放大，适应更宽的头部 */
  .portal-brand__mark {
    width: 36px;
    height: 36px;
    border-radius: 8px;
  }

  /* 徽标内图标同步放大，保持比例 */
  .portal-brand__mark img {
    width: 20px;
    height: 22px;
  }

  /* 酒店名放大到 19px，桌面端品牌更醒目 */
  .portal-brand__name {
    font-size: var(--font-size-title-sm);
  }

  /* 导航项间距加大，避免桌面端显得拥挤 */
  .portal-nav {
    gap: var(--space-6);
  }

  /* 导航文字放大到 14px，提升桌面可读性 */
  .portal-nav__link {
    font-size: var(--font-size-body-sm);
  }

  /* 员工登录按钮增大内边距，触控与视觉更平衡 */
  .portal-nav__login {
    padding: 6px 16px;
  }

  /* 内容区上下留白加大，形成更从容的版面节奏 */
  .portal-main {
    padding: var(--space-8) 0 var(--space-8);
  }

  /* 页脚改为横向：品牌在左、版权在右，并底部对齐 */
  .portal-footer__inner {
    flex-direction: row;
    align-items: flex-end;
    justify-content: space-between;
    padding-top: var(--space-8);
    padding-bottom: var(--space-8);
  }

  /* 页脚酒店名放大，与页面头部形成一致的品牌尺度 */
  .portal-footer__name {
    font-size: var(--font-size-title-sm);
  }
}
</style>
