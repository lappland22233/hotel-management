<script setup lang="ts">
import { RouterLink, useRouter } from 'vue-router'

import roomKingUrl from '@/assets/room-king.svg'
import HotelFacadeArt from '@/features/portal/components/HotelFacadeArt.vue'
import RoomSearchForm from '@/features/portal/components/RoomSearchForm.vue'
import type { RoomSearchValues } from '@/features/portal/components/RoomSearchForm.vue'
import { addDays } from '@/features/portal/date'
import { canContactHotel, hotelProfile as profile } from '@/features/portal/hotel-profile'
import { hotelToday } from '@/shared/hotel-date'

/**
 * 门户首页：品牌主视觉、房型查询入口、预订流程与联系方式。
 * 查询直接复用房型列表的搜索表单，提交后携带条件进入 /rooms。
 */
const router = useRouter()

const today = hotelToday()
const initialSearch: RoomSearchValues = {
  checkinDate: today,
  checkoutDate: addDays(today, 1),
  guestCount: 2,
}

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
    <section class="home-hero">
      <div class="home-hero__body">
        <p v-if="profile.tagline" class="home-hero__eyebrow">{{ profile.tagline }}</p>
        <h1 class="home-hero__title">{{ profile.name }}</h1>
        <p v-if="profile.introduction" class="home-hero__intro">{{ profile.introduction }}</p>
        <div class="home-hero__actions">
          <RouterLink to="/rooms" class="home-hero__cta">查看房型</RouterLink>
          <a
            v-if="profile.contact.phone"
            class="home-hero__phone"
            :href="`tel:${profile.contact.phone}`"
          >
            电话预订 {{ profile.contact.phone }}
          </a>
        </div>
      </div>
      <div class="home-hero__art">
        <HotelFacadeArt />
      </div>
    </section>

    <section class="home-search" aria-labelledby="home-search-heading">
      <header class="home-search__head">
        <div class="home-search__heading">
          <h2 id="home-search-heading" class="home-search__title">查询可售房型</h2>
          <p class="home-search__desc">
            选择入住日、离店日与人数，查看对应日期的参考价格与可售情况。
          </p>
        </div>
        <span class="home-search__badge">按日期查询</span>
      </header>
      <RoomSearchForm :initial-values="initialSearch" :submitting="false" @search="handleSearch" />
    </section>

    <section class="home-section home-room-entry" aria-labelledby="home-room-entry-heading">
      <div class="home-room-entry__body">
        <p class="home-section__eyebrow">客房</p>
        <h2 id="home-room-entry-heading" class="home-section__title">挑选适合你的房型</h2>
        <p class="home-section__desc">
          从舒适客房到宽敞套房，按出行人数与入住日期筛选，查看床型、设施与参考价格。
        </p>
        <RouterLink to="/rooms" class="home-section__link">浏览全部房型</RouterLink>
      </div>
      <img class="home-room-entry__art" :src="roomKingUrl" alt="" aria-hidden="true" />
    </section>

    <section class="home-section" aria-labelledby="home-steps-heading">
      <header class="home-section__head">
        <p class="home-section__eyebrow">如何预订</p>
        <h2 id="home-steps-heading" class="home-section__title">三步完成预订</h2>
        <p class="home-section__desc">
          首版采用联系酒店的方式确认房型、报价与入住安排，预订由前台在后台录入。
        </p>
      </header>
      <ol class="home-steps">
        <li v-for="(step, index) in bookingSteps" :key="step.title" class="home-step">
          <span class="home-step__index" aria-hidden="true">
            {{ String(index + 1).padStart(2, '0') }}
          </span>
          <h3 class="home-step__title">{{ step.title }}</h3>
          <p class="home-step__desc">{{ step.desc }}</p>
        </li>
      </ol>
    </section>

    <section class="home-section" aria-labelledby="home-contact-heading">
      <header class="home-section__head">
        <p class="home-section__eyebrow">联系我们</p>
        <h2 id="home-contact-heading" class="home-section__title">联系方式</h2>
      </header>

      <dl v-if="canContactHotel" class="home-contact">
        <div v-if="profile.contact.phone" class="home-contact__item">
          <dt>电话</dt>
          <dd>
            <a :href="`tel:${profile.contact.phone}`">{{ profile.contact.phone }}</a>
          </dd>
        </div>
        <div v-if="profile.contact.email" class="home-contact__item">
          <dt>邮箱</dt>
          <dd>
            <a :href="`mailto:${profile.contact.email}`">{{ profile.contact.email }}</a>
          </dd>
        </div>
        <div v-if="profile.contact.address" class="home-contact__item">
          <dt>地址</dt>
          <dd>{{ profile.contact.address }}</dd>
        </div>
        <div v-if="profile.contact.serviceHours" class="home-contact__item">
          <dt>服务时间</dt>
          <dd>{{ profile.contact.serviceHours }}</dd>
        </div>
      </dl>
      <p v-else class="home-section__desc">酒店联系方式暂未提供。</p>
    </section>
  </div>
</template>

<style scoped>
.home-view {
  display: flex;
  flex-direction: column;
  gap: var(--space-8);
}

/* 品牌主视觉 */
.home-hero {
  position: relative;
  display: grid;
  gap: var(--space-6);
  padding: var(--space-6) var(--space-4) var(--space-8);
  overflow: hidden;
  color: #efe0cc;
  background:
    radial-gradient(circle at 16% 14%, rgb(221 180 130 / 20%), transparent 46%),
    linear-gradient(135deg, #2b1e22 0%, #24191e 52%, #1e3027 100%);
  border: 1px solid #3d2d2c;
  border-radius: var(--portal-radius);
  box-shadow: var(--portal-shadow);
}

.home-hero::before {
  position: absolute;
  inset: 10px;
  pointer-events: none;
  border: 1px solid rgb(221 180 130 / 22%);
  border-radius: calc(var(--portal-radius) - 6px);
  content: '';
}

.home-hero__body {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  align-items: flex-start;
}

.home-hero__eyebrow {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  font-size: 12px;
  letter-spacing: 0.18em;
  color: var(--portal-gold-soft);
}

.home-hero__eyebrow::before {
  display: inline-block;
  width: 28px;
  height: 1px;
  background-color: var(--portal-gold-soft);
  content: '';
}

.home-hero__title {
  font-family: var(--portal-serif);
  font-size: clamp(30px, 8vw, 46px);
  font-weight: 700;
  line-height: 1.22;
  color: #fffaf0;
  letter-spacing: 0.05em;
}

.home-hero__intro {
  max-width: 34em;
  font-size: 14px;
  line-height: 1.85;
  color: rgb(239 224 204 / 78%);
}

.home-hero__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
  padding-top: var(--space-2);
}

.home-hero__cta {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 46px;
  padding: 0 28px;
  font-size: 15px;
  font-weight: 700;
  color: var(--portal-ink);
  letter-spacing: 0.06em;
  background-color: var(--portal-gold-soft);
  border: 1px solid var(--portal-gold-soft);
  border-radius: 999px;
  text-decoration: none;
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease;
}

.home-hero__cta:hover {
  color: var(--portal-ink);
  background-color: #eccb9c;
  border-color: #eccb9c;
  text-decoration: none;
}

.home-hero__phone {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 46px;
  padding: 0 20px;
  font-size: 14px;
  color: #f4e6cf;
  border: 1px solid rgb(239 224 204 / 32%);
  border-radius: 999px;
  text-decoration: none;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease;
}

.home-hero__phone:hover {
  color: #fffaf0;
  background-color: rgb(239 224 204 / 8%);
  border-color: rgb(221 180 130 / 70%);
  text-decoration: none;
}

.home-hero__art {
  position: relative;
  width: min(100%, 380px);
  margin: 0 auto;
  border-radius: var(--portal-radius);
  box-shadow: 0 18px 40px rgb(10 6 8 / 35%);
}

/* 首页查询卡：压在主视觉下缘 */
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
  background-color: var(--portal-surface);
  border: 1px solid var(--portal-line);
  border-radius: var(--portal-radius);
  box-shadow: var(--portal-shadow);
}

.home-search__head {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  align-items: flex-start;
}

.home-search__title {
  font-family: var(--portal-serif);
  font-size: 20px;
  font-weight: 700;
  color: var(--portal-ink);
  letter-spacing: 0.02em;
}

.home-search__desc {
  font-size: 13px;
  color: var(--portal-muted);
}

.home-search__badge {
  padding: 2px 10px;
  font-size: 12px;
  color: var(--portal-green);
  letter-spacing: 0.08em;
  background-color: #eaf0ec;
  border: 1px solid #c7d6cc;
  border-radius: 999px;
}

.home-search :deep(.room-search) {
  padding: 0;
  background: transparent;
  border: 0;
  box-shadow: none;
}

/* 通用区块 */
.home-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.home-section__head {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.home-section__eyebrow {
  font-size: 12px;
  color: var(--portal-gold);
  letter-spacing: 0.16em;
}

.home-section__title {
  font-family: var(--portal-serif);
  font-size: 22px;
  font-weight: 700;
  color: var(--portal-ink);
  letter-spacing: 0.02em;
}

.home-section__desc {
  max-width: 42em;
  font-size: 14px;
  color: var(--portal-muted);
}

.home-section__link {
  display: inline-flex;
  align-items: center;
  min-height: 36px;
  font-size: 14px;
  font-weight: 600;
  color: var(--portal-green);
  text-decoration: none;
  border-bottom: 1px solid var(--portal-gold-soft);
}

.home-section__link:hover {
  color: var(--portal-green-dark);
  text-decoration: none;
  border-bottom-color: var(--portal-green);
}

/* 房型入口 */
.home-room-entry {
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-5) var(--space-4);
  background-color: var(--portal-surface);
  border: 1px solid var(--portal-line);
  border-radius: var(--portal-radius);
}

.home-room-entry__body {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
}

.home-room-entry__art {
  width: 100%;
  border: 1px solid var(--portal-line);
  border-radius: var(--portal-radius-sm);
}

/* 预订流程 */
.home-steps {
  display: grid;
  gap: var(--space-3);
  padding: 0;
  margin: 0;
  list-style: none;
}

.home-step {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-4);
  background-color: var(--portal-surface);
  border: 1px solid var(--portal-line);
  border-top: 3px solid var(--portal-gold-soft);
  border-radius: var(--portal-radius-sm);
}

.home-step__index {
  font-family: var(--portal-serif);
  font-size: 24px;
  font-weight: 700;
  line-height: 1;
  color: var(--portal-gold);
}

.home-step__title {
  font-family: var(--portal-serif);
  font-size: 17px;
  font-weight: 700;
  color: var(--portal-ink);
}

.home-step__desc {
  font-size: 13px;
  line-height: 1.75;
  color: var(--portal-muted);
}

/* 联系方式 */
.home-contact {
  display: grid;
  gap: var(--space-3);
  width: 100%;
  margin: 0;
}

.home-contact__item {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-4);
  background-color: var(--portal-surface);
  border: 1px solid var(--portal-line);
  border-radius: var(--portal-radius-sm);
}

.home-contact__item dt {
  font-size: 12px;
  color: var(--portal-gold);
  letter-spacing: 0.12em;
}

.home-contact__item dd {
  margin: 0;
  font-size: 15px;
  color: var(--portal-ink);
  word-break: break-word;
}

.home-contact__item dd a {
  color: var(--portal-ink);
  text-decoration: none;
  border-bottom: 1px solid var(--portal-gold-soft);
}

.home-contact__item dd a:hover {
  color: var(--portal-green);
  border-bottom-color: var(--portal-green);
}

@media (min-width: 768px) {
  .home-view {
    gap: var(--space-8);
  }

  .home-hero {
    grid-template-columns: minmax(0, 1.05fr) minmax(0, 0.95fr);
    align-items: center;
    gap: var(--space-6);
    padding: var(--space-8) var(--space-8) 64px;
  }

  .home-hero__title {
    font-size: 44px;
  }

  .home-hero__intro {
    font-size: 15px;
  }

  .home-hero__art {
    width: 100%;
    max-width: none;
  }

  .home-search {
    padding: var(--space-6);
    margin-top: -56px;
  }

  .home-search__head {
    flex-direction: row;
    align-items: flex-end;
    justify-content: space-between;
    gap: var(--space-4);
  }

  .home-search__title {
    font-size: 22px;
  }

  .home-room-entry {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-6);
    padding: var(--space-6);
  }

  .home-steps {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .home-contact {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (min-width: 960px) {
  .home-room-entry__art {
    flex: 0 0 340px;
    width: 340px;
  }
}
</style>
