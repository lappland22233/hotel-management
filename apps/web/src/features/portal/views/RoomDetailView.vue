<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { ElButton, ElTag } from 'element-plus'

import AsyncSection from '@/shared/AsyncSection.vue'
import { countNights, hotelToday, isCalendarDate } from '@/shared/hotel-date'
import { formatCurrency } from '@/shared/money'
import { fetchRoomTypeDetail, toApiError } from '@/features/portal/api/portal-api'
import { ErrorCode } from '@/shared/api-client'
import { addDays } from '@/features/portal/date'
import type { RoomType } from '@/features/portal/api/types'
import { canContactHotel, hotelProfile } from '@/features/portal/hotel-profile'

/**
 * 房型详情页：图片、床型、入住人数上限、设施和参考价格。
 * 首版提供联系酒店的预订入口，预订由前台在后台录入。
 * 不展示房号、住客资料或员工数据。
 */

const route = useRoute()

const roomTypeId = computed(() => String(route.params.roomTypeId ?? ''))

function parseGuests(value: unknown): number {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 2
}

function parseDate(value: unknown, fallback: string): string {
  return typeof value === 'string' && isCalendarDate(value) ? value : fallback
}

const defaultCheckIn = hotelToday()
const checkinDate = computed(() =>
  parseDate(route.query.checkinDate ?? route.query.checkInDate, defaultCheckIn),
)
const checkoutDate = computed(() =>
  parseDate(route.query.checkoutDate ?? route.query.checkOutDate, addDays(checkinDate.value, 1)),
)
const guestCount = computed(() => parseGuests(route.query.guestCount ?? route.query.guests))

const detail = ref<RoomType | null>(null)
const loading = ref(false)
const errorMessage = ref('')
const activeImageIndex = ref(0)

const nights = computed(() => countNights(checkinDate.value, checkoutDate.value))

const priceText = computed(() => {
  if (!detail.value) {
    return ''
  }
  return formatCurrency(detail.value.nightlyRateCents, detail.value.currency)
})

const totalText = computed(() => {
  if (!detail.value || nights.value <= 0) {
    return ''
  }
  return formatCurrency(detail.value.nightlyRateCents * nights.value, detail.value.currency)
})

const activeImage = computed(() => {
  const images = detail.value?.imageUrls ?? []
  return images[activeImageIndex.value] ?? images[0] ?? null
})

let controller: AbortController | null = null

async function loadDetail(): Promise<void> {
  controller?.abort()
  const current = new AbortController()
  controller = current

  loading.value = true
  errorMessage.value = ''
  activeImageIndex.value = 0

  try {
    const roomTypeResult = await fetchRoomTypeDetail(
      roomTypeId.value,
      {
        checkinDate: checkinDate.value,
        checkoutDate: checkoutDate.value,
        guestCount: guestCount.value,
      },
      current.signal,
    )
    if (controller !== current) {
      return
    }
    detail.value = roomTypeResult
  } catch (error) {
    if (controller !== current) {
      return
    }
    const apiError = toApiError(error)
    // 房型不存在或不支持所选人数时展示未找到态，其余按查询失败处理
    if (apiError.code !== ErrorCode.NOT_FOUND) {
      errorMessage.value = apiError.message
    }
    detail.value = null
  } finally {
    if (controller === current) {
      loading.value = false
    }
  }
}

watch([roomTypeId, checkinDate, checkoutDate, guestCount], () => {
  void loadDetail()
})

onMounted(() => {
  void loadDetail()
})

onBeforeUnmount(() => {
  controller?.abort()
  controller = null
})
</script>

<template>
  <div class="room-detail-view">
    <nav class="room-detail-view__breadcrumb" aria-label="面包屑">
      <RouterLink to="/">首页</RouterLink>
      <span aria-hidden="true">/</span>
      <RouterLink
        :to="{
          name: 'portal-room-list',
          query: { checkinDate, checkoutDate, guestCount: String(guestCount) },
        }"
      >
        房型
      </RouterLink>
      <span aria-hidden="true">/</span>
      <span aria-current="page">{{ detail?.name ?? '房型详情' }}</span>
    </nav>

    <AsyncSection :loading="loading" :error="errorMessage || null" :on-retry="loadDetail">
      <div v-if="!detail" class="room-detail-view__empty">
        <p class="room-detail-view__empty-title">未找到该房型</p>
        <p class="room-detail-view__empty-desc">
          该房型可能已下线，或不支持所选入住人数。请返回房型列表查看其他房型。
        </p>
        <RouterLink :to="{ name: 'portal-room-list' }">
          <ElButton type="primary" plain>返回房型列表</ElButton>
        </RouterLink>
      </div>

      <article v-else class="room-detail">
        <section class="room-detail__gallery surface-card">
          <img
            v-if="activeImage"
            class="room-detail__image"
            :src="activeImage"
            :alt="`${detail.name} · 图片 ${activeImageIndex + 1}`"
          />
          <p v-else class="room-detail__image-placeholder">暂无图片</p>
          <div v-if="detail.imageUrls.length > 1" class="room-detail__thumbs">
            <button
              v-for="(image, index) in detail.imageUrls"
              :key="index"
              type="button"
              class="room-detail__thumb"
              :class="{ 'is-active': index === activeImageIndex }"
              :aria-label="`查看图片 ${index + 1}`"
              @click="activeImageIndex = index"
            >
              <img :src="image" alt="" />
            </button>
          </div>
        </section>

        <section class="room-detail__info surface-card">
          <header class="room-detail__header">
            <h1>{{ detail.name }}</h1>
            <ElTag
              v-if="detail.available !== undefined"
              :type="detail.available ? 'success' : 'danger'"
              effect="light"
            >
              {{ detail.available ? '可售' : '无房' }}
            </ElTag>
          </header>

          <p class="room-detail__description">{{ detail.description }}</p>

          <dl class="room-detail__facts">
            <div class="room-detail__fact">
              <dt>床型</dt>
              <dd>{{ detail.bedType }}</dd>
            </div>
            <div class="room-detail__fact">
              <dt>入住人数上限</dt>
              <dd>{{ detail.capacity }} 人</dd>
            </div>
            <div class="room-detail__fact">
              <dt>入住日期</dt>
              <dd>{{ checkinDate }} 至 {{ checkoutDate }}</dd>
            </div>
            <div class="room-detail__fact">
              <dt>入住人数</dt>
              <dd>{{ guestCount }} 人</dd>
            </div>
          </dl>

          <section class="room-detail__amenities" aria-labelledby="detail-amenities-heading">
            <h2 id="detail-amenities-heading">设施</h2>
            <ul>
              <li v-for="amenity in detail.amenities" :key="amenity">{{ amenity }}</li>
            </ul>
          </section>
        </section>

        <section class="room-detail__booking surface-card" aria-labelledby="detail-booking-heading">
          <h2 id="detail-booking-heading">参考价格与预订</h2>

          <div class="room-detail__price">
            <p class="room-detail__price-main">
              <span class="room-detail__price-amount">{{ priceText }}</span>
              <span class="room-detail__price-unit">每晚参考价</span>
            </p>
            <p v-if="totalText" class="room-detail__price-note">
              {{ checkinDate }} 至 {{ checkoutDate }} · {{ nights }} 晚参考 {{ totalText }}
            </p>
          </div>

          <p v-if="detail.available === false" class="room-detail__soldout" role="status">
            所选日期无房，请调整日期或联系酒店确认。
          </p>

          <p v-if="canContactHotel" class="room-detail__booking-note">
            请联系酒店确认报价和入住安排。
          </p>

          <dl v-if="canContactHotel" class="room-detail__contact">
            <div v-if="hotelProfile.contact.phone" class="room-detail__contact-item">
              <dt>电话</dt>
              <dd>
                <a :href="`tel:${hotelProfile.contact.phone}`">{{ hotelProfile.contact.phone }}</a>
              </dd>
            </div>
            <div v-if="hotelProfile.contact.email" class="room-detail__contact-item">
              <dt>邮箱</dt>
              <dd>
                <a :href="`mailto:${hotelProfile.contact.email}`">{{
                  hotelProfile.contact.email
                }}</a>
              </dd>
            </div>
            <div v-if="hotelProfile.contact.address" class="room-detail__contact-item">
              <dt>地址</dt>
              <dd>{{ hotelProfile.contact.address }}</dd>
            </div>
            <div v-if="hotelProfile.contact.serviceHours" class="room-detail__contact-item">
              <dt>服务时间</dt>
              <dd>{{ hotelProfile.contact.serviceHours }}</dd>
            </div>
          </dl>
          <p v-else class="room-detail__booking-note">酒店联系方式暂未提供。</p>

          <div class="room-detail__actions">
            <RouterLink
              :to="{
                name: 'portal-room-list',
                query: { checkinDate, checkoutDate, guestCount: String(guestCount) },
              }"
            >
              <ElButton plain>返回房型列表</ElButton>
            </RouterLink>
          </div>
        </section>
      </article>
    </AsyncSection>
  </div>
</template>

<style scoped>
.room-detail-view {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.room-detail-view__breadcrumb {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
}

.room-detail-view__empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-8) var(--space-4);
  text-align: center;
}

.room-detail-view__empty-title {
  font-size: var(--font-size-body);
  font-weight: 600;
  color: var(--color-text);
}

.room-detail-view__empty-desc {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
  max-width: 36em;
}

.room-detail {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.room-detail__gallery {
  overflow: hidden;
}

.room-detail__image {
  width: 100%;
  aspect-ratio: 16 / 10;
  object-fit: cover;
}

.room-detail__image-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  aspect-ratio: 16 / 10;
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
  background-color: var(--color-page-bg);
}

.room-detail__thumbs {
  display: flex;
  gap: var(--space-2);
  padding: var(--space-3);
  overflow-x: auto;
}

.room-detail__thumb {
  flex: 0 0 96px;
  padding: 0;
  background: none;
  border: 2px solid transparent;
  border-radius: var(--radius-container);
  cursor: pointer;
  overflow: hidden;
}

.room-detail__thumb.is-active {
  border-color: var(--color-brand);
}

.room-detail__thumb img {
  width: 100%;
  aspect-ratio: 16 / 10;
  object-fit: cover;
}

.room-detail__info,
.room-detail__booking {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-4);
}

.room-detail__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-2);
}

.room-detail__description {
  font-size: var(--font-size-body);
  color: var(--color-text);
  max-width: 48em;
}

.room-detail__facts {
  display: grid;
  gap: var(--space-3);
  margin: 0;
  padding-top: var(--space-4);
  border-top: 1px solid var(--color-border);
}

.room-detail__fact dt {
  font-size: 12px;
  color: var(--color-text-muted);
}

.room-detail__fact dd {
  margin: 0;
  font-size: var(--font-size-body-sm);
  color: var(--color-text);
}

.room-detail__amenities h2,
.room-detail__booking h2 {
  font-size: 18px;
  margin-bottom: var(--space-3);
}

.room-detail__amenities ul {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding: 0;
  margin: 0;
  list-style: none;
}

.room-detail__amenities li {
  padding: var(--space-1) var(--space-3);
  font-size: var(--font-size-body-sm);
  color: var(--color-text);
  background-color: var(--color-page-bg);
  border-radius: var(--radius-container);
}

.room-detail__price-main {
  display: flex;
  align-items: baseline;
  gap: var(--space-1);
}

.room-detail__price-amount {
  font-size: 24px;
  font-weight: 600;
  color: var(--color-text);
}

.room-detail__price-unit {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
}

.room-detail__price-note {
  font-size: 12px;
  color: var(--color-text-muted);
}

.room-detail__soldout {
  padding: var(--space-3);
  font-size: var(--font-size-body-sm);
  color: var(--color-text);
  background-color: var(--color-page-bg);
  border-left: 4px solid var(--color-status-cleaning);
  border-radius: var(--radius-container);
}

.room-detail__booking-note {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
  max-width: 44em;
}

.room-detail__contact {
  display: grid;
  gap: var(--space-3);
  margin: 0;
}

.room-detail__contact-item dt {
  font-size: 12px;
  color: var(--color-text-muted);
}

.room-detail__contact-item dd {
  margin: 0;
  font-size: var(--font-size-body-sm);
  color: var(--color-text);
}

.room-detail__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

@media (min-width: 768px) {
  .room-detail__info,
  .room-detail__booking {
    padding: var(--space-6);
  }

  .room-detail__facts {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .room-detail__contact {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
</style>
