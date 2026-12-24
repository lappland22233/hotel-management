<script setup lang="ts">
// 引入路由：RouterLink 渲染站内链接，useRouter 在查询表单提交后跳转到房型列表
import { RouterLink, useRouter } from 'vue-router'

// 引入大床房插画：作为「挑选房型」区块的配图，吸引用户进入房型列表
import roomKingUrl from '@/assets/room-king.svg'
// 引入酒店立面插画组件：首页主视觉
import HotelFacadeArt from '@/features/portal/components/HotelFacadeArt.vue'
// 引入房型查询表单组件：首页直接复用列表页的搜索能力
import RoomSearchForm from '@/features/portal/components/RoomSearchForm.vue'
// 引入查询结果类型：表单通过事件抛出的筛选条件结构
import type { RoomSearchValues } from '@/features/portal/components/RoomSearchForm.vue'
// 引入日期顺延工具：用于生成默认的明天离店日
import { addDays } from '@/features/portal/date'
// 引入酒店资料与联系方式可用性判断：tagline/简介/电话/邮箱等由配置提供
import { canContactHotel, hotelProfile as profile } from '@/features/portal/hotel-profile'
// 引入酒店当地「今天」：作为默认入住日，避免跨时区选到过去的日期
import { hotelToday } from '@/shared/hotel-date'

/**
 * 门户首页：品牌主视觉、房型查询入口、预订流程与联系方式。
 * 查询直接复用房型列表的搜索表单，提交后携带条件进入 /rooms。
 */
// 路由实例：查询表单提交后把条件同步到房型列表页的地址栏
const router = useRouter()

// 默认入住日：酒店当地今天
const today = hotelToday()
// 表单初始查询值：今天入住、明天离店、2 人，符合大多数顾客的默认预期
const initialSearch: RoomSearchValues = {
  checkinDate: today,
  checkoutDate: addDays(today, 1),
  guestCount: 2,
}

// 处理首页查询：把筛选条件转成房型列表页的查询串并跳转（不阻塞渲染，故用 void）
function handleSearch(values: RoomSearchValues): void {
  void router.push({
    name: 'portal-room-list',
    query: {
      checkinDate: values.checkinDate,
      checkoutDate: values.checkoutDate,
      guestCount: String(values.guestCount),
    },
  })
}

// 预订流程说明文案：三步依次是查询、看详情、联系酒店，明确本版不支持在线下单
const bookingSteps = [
  {
    title: '查询可售房型',
    desc: '选择入住日、离店日和人数，查看对应日期的可售情况与参考价格。',
  },
  {
    title: '查看房型详情',
    desc: '了解床型、入住人数上限、客房设施与更多图片。',
  },
  {
    title: '联系酒店预订',
    desc: '通过电话或邮箱与酒店确认房型、报价和入住安排。',
  },
] as const
</script>

<template>
  <div class="home-view">
    <!-- 品牌主视觉区：左侧文案与行动按钮，右侧酒店立面插画 -->
    <section class="home-hero">
      <!-- 主视觉文案容器：纵向堆叠标语、标题、简介与按钮 -->
      <div class="home-hero__body">
        <!-- 顶部标语：配置为空时不渲染，避免出现空行 -->
        <p v-if="profile.tagline" class="home-hero__eyebrow">{{ profile.tagline }}</p>
        <!-- 页面主标题：直接展示酒店名称，作为首页唯一的 h1 -->
        <h1 class="home-hero__title">{{ profile.name }}</h1>
        <!-- 酒店简介：介绍定位与氛围，配置为空时不渲染 -->
        <p v-if="profile.introduction" class="home-hero__intro">{{ profile.introduction }}</p>
        <!-- 行动按钮区：主按钮进入房型列表，次按钮直接拨号预订 -->
        <div class="home-hero__actions">
          <!-- 查看房型：最主要的转化入口，指向房型列表页 -->
          <RouterLink to="/rooms" class="home-hero__cta">查看房型</RouterLink>
          <!-- 电话预订：仅当配置了电话号码时展示，tel: 协议在移动端可直接唤起拨号 -->
          <a
            v-if="profile.contact.phone"
            class="home-hero__phone"
            :href="`tel:${profile.contact.phone}`"
          >
            电话预订 {{ profile.contact.phone }}
          </a>
        </div>
      </div>
      <!-- 主视觉插画容器：承载酒店立面 SVG，桌面端与文案左右并排 -->
      <div class="home-hero__art">
        <!-- 酒店立面插画：纯装饰，组件内部已声明 role=img 与 aria-label -->
        <HotelFacadeArt />
      </div>
    </section>

    <!-- 查询区块：aria-labelledby 关联内部 h2，读屏可播报区块名称 -->
    <section class="home-search" aria-labelledby="home-search-heading">
      <!-- 查询区块头部：左侧标题说明，右侧日期查询徽标 -->
      <header class="home-search__head">
        <!-- 标题说明容器：h2 与副文案成组 -->
        <div class="home-search__heading">
          <!-- 区块标题：与 section 的 aria-labelledby 对应 -->
          <h2 id="home-search-heading" class="home-search__title">查询可售房型</h2>
          <!-- 副标题：说明需要填写哪些条件以及能得到什么结果 -->
          <p class="home-search__desc">
            选择入住日、离店日与人数，查看对应日期的参考价格与可售情况。
          </p>
        </div>
        <!-- 徽标：标明这是「按日期查询」的能力，弱化但可见 -->
        <span class="home-search__badge">按日期查询</span>
      </header>
      <!-- 查询表单：传入默认条件，提交时由 handleSearch 跳转到列表页；首页不发起请求故 submitting 恒为 false -->
      <RoomSearchForm :initial-values="initialSearch" :submitting="false" @search="handleSearch" />
    </section>

    <!-- 房型入口区块：文案引导 + 大床房插图，推动用户进入房型列表 -->
    <section class="home-section home-room-entry" aria-labelledby="home-room-entry-heading">
      <!-- 房型入口文案容器 -->
      <div class="home-room-entry__body">
        <!-- 区块小标签：说明这是「客房」相关内容 -->
        <p class="home-section__eyebrow">客房</p>
        <!-- 区块标题：强调按需求挑选房型 -->
        <h2 id="home-room-entry-heading" class="home-section__title">挑选适合你的房型</h2>
        <!-- 区块说明：告知可按人数与日期筛选，以及详情页能看到哪些信息 -->
        <p class="home-section__desc">
          从舒适客房到宽敞套房，按出行人数与入住日期筛选，查看床型、设施与参考价格。
        </p>
        <!-- 浏览全部房型：进入房型列表页的文字链接 -->
        <RouterLink to="/rooms" class="home-section__link">浏览全部房型</RouterLink>
      </div>
      <!-- 大床房插图：纯装饰，alt 置空并 aria-hidden，避免读屏重复播报 -->
      <img class="home-room-entry__art" :src="roomKingUrl" alt="" aria-hidden="true" />
    </section>

    <!-- 预订流程区块：用有序列表讲清「查询 → 看详情 → 联系酒店」三步 -->
    <section class="home-section" aria-labelledby="home-steps-heading">
      <!-- 区块头部：小标签、标题与说明 -->
      <header class="home-section__head">
        <!-- 区块小标签：标明主题是「如何预订」 -->
        <p class="home-section__eyebrow">如何预订</p>
        <!-- 区块标题：强调流程只有三步，降低用户心理门槛 -->
        <h2 id="home-steps-heading" class="home-section__title">三步完成预订</h2>
        <!-- 区块说明：明确本版需要联系酒店确认，预订由前台在后台录入 -->
        <p class="home-section__desc">
          首版采用联系酒店的方式确认房型、报价与入住安排，预订由前台在后台录入。
        </p>
      </header>
      <!-- 步骤有序列表：ol 语义表达步骤有先后顺序 -->
      <ol class="home-steps">
        <!-- 逐个渲染预订步骤：key 用标题保证稳定复用 -->
        <li v-for="(step, index) in bookingSteps" :key="step.title" class="home-step">
          <!-- 步骤序号：补零成两位（01/02/03），纯装饰故 aria-hidden，避免读屏念出多余数字 -->
          <span class="home-step__index" aria-hidden="true">
            {{ String(index + 1).padStart(2, '0') }}
          </span>
          <!-- 步骤标题：如「查询可售房型」 -->
          <h3 class="home-step__title">{{ step.title }}</h3>
          <!-- 步骤说明：解释该步用户具体要做什么 -->
          <p class="home-step__desc">{{ step.desc }}</p>
        </li>
      </ol>
    </section>

    <!-- 联系方式区块：有任一联系方式时展示明细列表，否则给出缺省提示 -->
    <section class="home-section" aria-labelledby="home-contact-heading">
      <!-- 区块头部：小标签与标题 -->
      <header class="home-section__head">
        <!-- 区块小标签：标明主题是「联系我们」 -->
        <p class="home-section__eyebrow">联系我们</p>
        <!-- 区块标题：联系方式 -->
        <h2 id="home-contact-heading" class="home-section__title">联系方式</h2>
      </header>

      <!-- 联系方式定义列表：dl/dt/dd 表达「联系类型 — 具体号码/地址」的语义 -->
      <dl v-if="canContactHotel" class="home-contact">
        <!-- 电话项：配置了电话才渲染，tel: 链接便于移动端一键拨号 -->
        <div v-if="profile.contact.phone" class="home-contact__item">
          <dt>电话</dt>
          <dd>
            <a :href="`tel:${profile.contact.phone}`">{{ profile.contact.phone }}</a>
          </dd>
        </div>
        <!-- 邮箱项：mailto: 链接便于直接写邮件咨询 -->
        <div v-if="profile.contact.email" class="home-contact__item">
          <dt>邮箱</dt>
          <dd>
            <a :href="`mailto:${profile.contact.email}`">{{ profile.contact.email }}</a>
          </dd>
        </div>
        <!-- 地址项：纯文本展示，不生成地图链接以免引入外部服务 -->
        <div v-if="profile.contact.address" class="home-contact__item">
          <dt>地址</dt>
          <dd>{{ profile.contact.address }}</dd>
        </div>
        <!-- 服务时间项：说明何时能联系到前台 -->
        <div v-if="profile.contact.serviceHours" class="home-contact__item">
          <dt>服务时间</dt>
          <dd>{{ profile.contact.serviceHours }}</dd>
        </div>
      </dl>
      <!-- 兜底提示：完全没有联系方式时明确告知，避免区块空白让人困惑 -->
      <p v-else class="home-section__desc">酒店联系方式暂未提供。</p>
    </section>
  </div>
</template>

<style scoped>
/* 首页根容器：纵向排布各区块，用大间距形成清晰的版面节奏 */
.home-view {
  display: flex;
  flex-direction: column;
  gap: var(--space-8);
}

/* 品牌主视觉 */
/* 主视觉卡片：深棕到墨绿的斜向渐变 + 左上暖光径向光斑，营造暮色大堂氛围 */
.home-hero {
  position: relative;
  display: grid;
  gap: var(--space-6);
  padding: var(--space-6) var(--space-4) var(--space-8);
  overflow: hidden;
  color: var(--color-on-inverse);
  background:
    radial-gradient(
      circle at 16% 14%,
      color-mix(in srgb, var(--color-accent-highlight) 20%, transparent),
      transparent 46%
    ),
    linear-gradient(
      135deg,
      color-mix(in srgb, var(--color-surface-inverse) 88%, var(--color-brand)) 0%,
      var(--color-surface-inverse) 52%,
      color-mix(in srgb, var(--color-surface-inverse) 80%, var(--color-brand)) 100%
    );
  border: 1px solid color-mix(in srgb, var(--color-on-inverse) 12%, transparent);
  border-radius: var(--radius-card-large);
  box-shadow: var(--shadow-md);
}

/* 主视觉内描边：距边缘 10px 的细金线，模拟复古海报的双层边框 */
.home-hero::before {
  position: absolute;
  inset: 10px;
  pointer-events: none;
  border: 1px solid color-mix(in srgb, var(--color-accent-highlight) 22%, transparent);
  border-radius: calc(var(--radius-card-large) - 6px);
  content: '';
}

/* 主视觉文案容器：相对定位以盖在内描边之上，内容左对齐 */
.home-hero__body {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  align-items: flex-start;
}

/* 顶部标语：浅金色小字 + 大字距，起「眉标」作用 */
.home-hero__eyebrow {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--font-size-caption);
  letter-spacing: 0.18em;
  color: var(--color-accent-highlight);
}

/* 标语前的短金线：用伪元素画装饰引线，省去多余标签 */
.home-hero__eyebrow::before {
  display: inline-block;
  width: 28px;
  height: 1px;
  background-color: var(--color-accent-highlight);
  content: '';
}

/* 主标题：衬线大字 + 随视口缩放的字号（clamp），小屏不溢出、大屏有气势 */
.home-hero__title {
  font-family: var(--font-family-display);
  font-size: clamp(30px, 8vw, 46px);
  font-weight: 700;
  line-height: 1.22;
  color: var(--color-on-inverse);
  letter-spacing: 0.05em;
}

/* 酒店简介：限制约 34 字符宽的行长，提升长文本可读性 */
.home-hero__intro {
  max-width: 34em;
  font-size: var(--font-size-body-sm);
  line-height: 1.85;
  color: color-mix(in srgb, var(--color-on-inverse) 78%, transparent);
}

/* 行动按钮区：允许换行，窄屏时两个按钮不会互相挤压 */
.home-hero__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
  padding-top: var(--space-2);
}

/* 主行动按钮：黄铜金实底胶囊按钮，是首页最强的视觉引导 */
.home-hero__cta {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 46px;
  padding: 0 28px;
  font-size: var(--font-size-body-sm);
  font-weight: 700;
  color: var(--color-text);
  letter-spacing: 0.06em;
  background-color: var(--color-accent-highlight);
  border: 1px solid var(--color-accent-highlight);
  border-radius: var(--radius-pill);
  text-decoration: none;
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease;
}

/* 主按钮悬停：提亮金色，给出明确的悬停反馈 */
.home-hero__cta:hover {
  color: var(--color-text);
  background-color: var(--color-accent-soft);
  border-color: var(--color-accent-soft);
  text-decoration: none;
}

/* 电话预订按钮：透明底 + 半透明描边的次要按钮，不与主按钮抢焦点 */
.home-hero__phone {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 46px;
  padding: 0 20px;
  font-size: var(--font-size-body-sm);
  color: var(--color-on-inverse);
  border: 1px solid color-mix(in srgb, var(--color-on-inverse) 32%, transparent);
  border-radius: var(--radius-pill);
  text-decoration: none;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease;
}

/* 电话按钮悬停：淡色底 + 金色描边，提示可点击拨号 */
.home-hero__phone:hover {
  color: var(--color-on-inverse);
  background-color: color-mix(in srgb, var(--color-on-inverse) 8%, transparent);
  border-color: color-mix(in srgb, var(--color-accent-highlight) 70%, transparent);
  text-decoration: none;
}

/* 插画容器：限制最大宽度并居中，桌面端由媒体查询改为撑满右列 */
.home-hero__art {
  position: relative;
  width: min(100%, 380px);
  margin: 0 auto;
  border-radius: var(--radius-card-large);
  box-shadow: var(--shadow-lg);
}

/* 首页查询卡：压在主视觉下缘 */
/* 查询卡片：负外边距往上压，与主视觉形成「叠放」层次，z-index 保证盖在插画之上 */
.home-search {
  position: relative;
  z-index: 2;
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  width: 100%;
  max-width: 960px;
  padding: var(--space-5) var(--space-4);
  margin: calc(var(--space-4) * -1 - 16px) auto 0;
  background-color: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-card-large);
  box-shadow: var(--shadow-md);
}

/* 查询卡头部：移动端纵向堆叠标题与徽标 */
.home-search__head {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  align-items: flex-start;
}

/* 查询卡标题：衬线字体强调，比正文更有分量 */
.home-search__title {
  font-family: var(--font-family-display);
  font-size: var(--font-size-title-sm);
  font-weight: 700;
  color: var(--color-text);
  letter-spacing: 0.02em;
}

/* 查询卡说明文字：小字弱化，只做补充 */
.home-search__desc {
  font-size: var(--font-size-meta);
  color: var(--color-text-muted);
}

/* 「按日期查询」徽标：浅绿底 + 墨绿字，作为正向能力标签 */
.home-search__badge {
  padding: 2px 10px;
  font-size: var(--font-size-caption);
  color: var(--color-brand);
  letter-spacing: 0.08em;
  background-color: var(--color-brand-subtle);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-pill);
}

/* 内嵌查询表单：去掉它自身的卡片外观（内边距/描边/阴影），避免卡片套卡片 */
.home-search :deep(.room-search) {
  padding: 0;
  background: transparent;
  border: 0;
  box-shadow: none;
}

/* 通用区块 */
/* 通用区块容器：纵向排布头部与内容 */
.home-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* 区块头部：小标签、标题、说明纵向排列 */
.home-section__head {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

/* 区块小标签：金色小字 + 大字距，作为区块的引题 */
.home-section__eyebrow {
  font-size: var(--font-size-caption);
  color: var(--color-accent);
  letter-spacing: 0.16em;
}

/* 区块标题：衬线字体，比正文更强但弱于首屏主标题 */
.home-section__title {
  font-family: var(--font-family-display);
  font-size: var(--font-size-title);
  font-weight: 700;
  color: var(--color-text);
  letter-spacing: 0.02em;
}

/* 区块说明：限制约 42 字符宽的行长，避免长句横跨整屏 */
.home-section__desc {
  max-width: 42em;
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
}

/* 区块文字链接：墨绿字 + 金色下划线，形成弱化的行动入口 */
.home-section__link {
  display: inline-flex;
  align-items: center;
  min-height: 36px;
  font-size: var(--font-size-body-sm);
  font-weight: 600;
  color: var(--color-brand);
  text-decoration: none;
  border-bottom: 1px solid var(--color-accent-highlight);
}

/* 文字链接悬停：加深文字并改为墨绿下划线，明确可点击 */
.home-section__link:hover {
  color: var(--color-brand-hover);
  text-decoration: none;
  border-bottom-color: var(--color-brand);
}

/* 房型入口 */
/* 房型入口卡片：白底描边，与查询卡保持同一视觉语言 */
.home-room-entry {
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-5) var(--space-4);
  background-color: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-card-large);
}

/* 房型入口文案容器：纵向排列且左对齐，让按钮与文字成一条竖线 */
.home-room-entry__body {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
}

/* 房型入口插图：撑满容器宽度并加细描边，桌面端由媒体查询固定宽度 */
.home-room-entry__art {
  width: 100%;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-control);
}

/* 预订流程 */
/* 步骤列表：去掉默认序号与缩进（序号由 item 内部元素自行绘制） */
.home-steps {
  display: grid;
  gap: var(--space-3);
  padding: 0;
  margin: 0;
  list-style: none;
}

/* 单个步骤卡：白底 + 顶部金色粗边，形成「卡片列」的节奏感 */
.home-step {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-4);
  background-color: var(--color-surface);
  border: 1px solid var(--color-border);
  border-top: 3px solid var(--color-accent-highlight);
  border-radius: var(--radius-control);
}

/* 步骤序号：衬线大号金色数字，作为卡片里的视觉锚点 */
.home-step__index {
  font-family: var(--font-family-display);
  font-size: var(--font-size-title);
  font-weight: 700;
  line-height: 1;
  color: var(--color-accent);
}

/* 步骤标题：衬线字体，明确每一步做什么 */
.home-step__title {
  font-family: var(--font-family-display);
  font-size: var(--font-size-title-sm);
  font-weight: 700;
  color: var(--color-text);
}

/* 步骤说明：小字 + 宽松行高，保证长句可读 */
.home-step__desc {
  font-size: var(--font-size-meta);
  line-height: 1.75;
  color: var(--color-text-muted);
}

/* 联系方式 */
/* 联系方式列表：去掉 dl 默认外边距，移动端单列、桌面端两列 */
.home-contact {
  display: grid;
  gap: var(--space-3);
  width: 100%;
  margin: 0;
}

/* 单条联系方式卡：白底描边，标签与内容纵向排列 */
.home-contact__item {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-4);
  background-color: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-control);
}

/* 联系类型标签：金色小字 + 字间距，与内容区分层级 */
.home-contact__item dt {
  font-size: var(--font-size-caption);
  color: var(--color-accent);
  letter-spacing: 0.12em;
}

/* 联系内容：较大字号 + 允许断词，长邮箱地址不会撑破卡片 */
.home-contact__item dd {
  margin: 0;
  font-size: var(--font-size-body-sm);
  color: var(--color-text);
  word-break: break-word;
}

/* 可点击的联系内容：保留金色下划线暗示这是链接 */
.home-contact__item dd a {
  color: var(--color-text);
  text-decoration: none;
  border-bottom: 1px solid var(--color-accent-highlight);
}

/* 联系链接悬停：转为墨绿，与全站链接反馈一致 */
.home-contact__item dd a:hover {
  color: var(--color-brand);
  border-bottom-color: var(--color-brand);
}

/* 桌面端（≥768px）：主视觉左右分栏，各区块加宽留白，步骤三列、联系方式两列 */
@media (min-width: 768px) {
  /* 区块间距在桌面端保持大留白 */
  .home-view {
    gap: var(--space-8);
  }

  /* 主视觉改为两列：文案略宽（1.05fr）、插画略窄（0.95fr），底部留 64px 给查询卡叠压 */
  .home-hero {
    grid-template-columns: minmax(0, 1.05fr) minmax(0, 0.95fr);
    align-items: center;
    gap: var(--space-6);
    padding: var(--space-8) var(--space-8) 64px;
  }

  /* 桌面端主标题固定 44px，避免 clamp 在小桌面过小 */
  .home-hero__title {
    font-size: var(--font-size-display);
  }

  /* 桌面端简介字号略放大，配合更大的版面 */
  .home-hero__intro {
    font-size: var(--font-size-body-sm);
  }

  /* 插画撑满右列，取消移动端的最大宽度限制 */
  .home-hero__art {
    width: 100%;
    max-width: none;
  }

  /* 查询卡：内边距加大并上移 56px，形成更强的主视觉叠压效果 */
  .home-search {
    padding: var(--space-6);
    margin-top: -56px;
  }

  /* 查询卡头部改为横向：标题在左、徽标在右并底部对齐 */
  .home-search__head {
    flex-direction: row;
    align-items: flex-end;
    justify-content: space-between;
    gap: var(--space-4);
  }

  /* 查询卡标题放大到 22px，桌面端更醒目 */
  .home-search__title {
    font-size: var(--font-size-title);
  }

  /* 房型入口改为左右两栏：文案在左、插画在右 */
  .home-room-entry {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-6);
    padding: var(--space-6);
  }

  /* 平板宽度下插画可收缩，避免 width:100% 的图片把两栏布局撑出视口 */
  .home-room-entry__art {
    flex: 0 1 300px;
    width: 300px;
    min-width: 0;
    max-width: 100%;
    height: auto;
  }

  /* 预订流程改为三列并排，一眼看完全部步骤 */
  .home-steps {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  /* 联系方式改为两列，减少纵向长度 */
  .home-contact {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

/* 宽屏（≥960px）：房型入口插画固定 340px 宽，避免被拉得过大 */
@media (min-width: 960px) {
  /* 固定宽度且不参与伸缩，保证与左侧文案的比例稳定 */
  .home-room-entry__art {
    flex: 0 0 340px;
    width: 340px;
  }
}
</style>
