<script setup lang="ts">
import { RouterLink } from 'vue-router'
import { ElButton, ElTag } from 'element-plus'

import { canContactHotel, hotelProfile as profile } from '@/features/portal/hotel-profile'
</script>

<template>
  <div class="home-view">
    <section class="home-hero surface-card">
      <div class="home-hero__body">
        <p v-if="profile.tagline" class="home-hero__tagline">{{ profile.tagline }}</p>
        <h1 class="home-hero__title">{{ profile.name }}</h1>
        <p v-if="profile.introduction" class="home-hero__intro">{{ profile.introduction }}</p>
        <div class="home-hero__actions">
          <RouterLink to="/rooms" class="home-hero__primary-action">
            <ElButton type="primary" size="large">查看房型</ElButton>
          </RouterLink>
        </div>
      </div>
    </section>

    <section class="home-section" aria-labelledby="home-room-entry-heading">
      <h2 id="home-room-entry-heading" class="home-section__title">房型</h2>
      <p class="home-section__desc">
        按入住日、离店日和人数查询可售房型，查看床型、设施与参考价格。
      </p>
      <RouterLink to="/rooms" class="home-section__link">浏览全部房型</RouterLink>
    </section>

    <section class="home-section" aria-labelledby="home-contact-heading">
      <h2 id="home-contact-heading" class="home-section__title">联系方式</h2>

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

    <section
      v-if="canContactHotel"
      class="home-section home-section--booking"
      aria-labelledby="home-booking-heading"
    >
      <h2 id="home-booking-heading" class="home-section__title">预订方式</h2>
      <p class="home-section__desc">请联系酒店确认房型、报价和入住安排。</p>
      <ElTag type="info" effect="plain">预订由前台录入</ElTag>
    </section>
  </div>
</template>

<style scoped>
.home-view {
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
}

.home-hero {
  padding: var(--space-6) var(--space-4);
}

.home-hero__body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.home-hero__tagline {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
}

.home-hero__title {
  font-size: var(--font-size-title);
}

.home-hero__intro {
  font-size: var(--font-size-body);
  color: var(--color-text);
  max-width: 44em;
}

.home-hero__actions {
  padding-top: var(--space-2);
}

.home-hero__primary-action {
  text-decoration: none;
}

.home-hero__primary-action:hover {
  text-decoration: none;
}

.home-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  align-items: flex-start;
}

.home-section__title {
  font-size: 18px;
}

.home-section__desc {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
  max-width: 44em;
}

.home-section__link {
  font-size: var(--font-size-body-sm);
  font-weight: 600;
}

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
  background-color: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-container);
}

.home-contact__item dt {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
}

.home-contact__item dd {
  margin: 0;
  font-size: var(--font-size-body);
  color: var(--color-text);
}

.home-section--booking {
  padding: var(--space-4);
  background-color: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-container);
}

@media (min-width: 768px) {
  .home-hero {
    padding: var(--space-8) var(--space-6);
  }

  .home-contact {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
