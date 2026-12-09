<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { ElButton, ElTag } from 'element-plus'

import AsyncSection from '@/features/portal/components/AsyncSection.vue'
import { fetchHotelProfile } from '@/features/portal/api/portal-api'
import { toApiError } from '@/shared/api-client'
import type { HotelProfile } from '@/features/portal/api/types'

/**
 * 门户首页：酒店简介、房型入口、联系方式和「查看房型」主操作。
 */
const profile = ref<HotelProfile | null>(null)
const loading = ref(false)
const errorMessage = ref('')

async function loadProfile(): Promise<void> {
  loading.value = true
  errorMessage.value = ''
  try {
    profile.value = await fetchHotelProfile()
  } catch (error) {
    errorMessage.value = toApiError(error).message
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void loadProfile()
})
</script>

<template>
  <div class="home-view">
    <section class="home-hero surface-card">
      <div class="home-hero__body">
        <p class="home-hero__tagline">{{ profile?.tagline ?? '城市中心 · 舒适入住' }}</p>
        <h1 class="home-hero__title">{{ profile?.name ?? '云栖酒店' }}</h1>
        <p class="home-hero__intro">
          {{ profile?.introduction ?? '正在加载酒店简介…' }}
        </p>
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

      <AsyncSection
        :loading="loading"
        loading-text="正在加载联系方式…"
        :error-message="errorMessage"
        @retry="loadProfile"
      >
        <dl v-if="profile" class="home-contact">
          <div class="home-contact__item">
            <dt>电话</dt>
            <dd>
              <a :href="`tel:${profile.contact.phone}`">{{ profile.contact.phone }}</a>
            </dd>
          </div>
          <div class="home-contact__item">
            <dt>邮箱</dt>
            <dd>
              <a :href="`mailto:${profile.contact.email}`">{{ profile.contact.email }}</a>
            </dd>
          </div>
          <div class="home-contact__item">
            <dt>地址</dt>
            <dd>{{ profile.contact.address }}</dd>
          </div>
          <div class="home-contact__item">
            <dt>服务时间</dt>
            <dd>{{ profile.contact.serviceHours }}</dd>
          </div>
        </dl>
      </AsyncSection>
    </section>

    <section class="home-section home-section--booking" aria-labelledby="home-booking-heading">
      <h2 id="home-booking-heading" class="home-section__title">预订方式</h2>
      <p class="home-section__desc">
        首版提供联系酒店预订，预订由前台在后台录入。请通过上方电话或邮箱联系酒店确认房型与入住安排。
      </p>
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
