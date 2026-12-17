<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'

import AsyncSection from '@/shared/AsyncSection.vue'
import { countNights, hotelToday } from '@/shared/hotel-date'
import { formatCurrency } from '@/shared/money'
import { fetchRoomTypeDetail, toApiError } from '@/features/portal/api/portal-api'
import { ErrorCode } from '@/shared/api-client'
import { addDays } from '@/features/portal/date'
import { parseCalendarDate, parseGuestCount, parsePage } from '@/features/portal/query'
import type { RoomType } from '@/features/portal/api/types'
import { canContactHotel, hotelProfile } from '@/features/portal/hotel-profile'

/**
 * 房型详情页：图片、床型、入住人数上限、设施和参考价格。
 * 首版提供联系酒店的预订入口，预订由前台在后台录入。
 * 不展示房号、住客资料或员工数据。
 */

const route = useRoute()

const roomTypeId = computed(() => String(route.params.roomTypeId ?? ''))

const checkinDate = computed(() =>
  parseCalendarDate(route.query.checkinDate ?? route.query.checkInDate, hotelToday()),
)
const checkoutDate = computed(() =>
  parseCalendarDate(
    route.query.checkoutDate ?? route.query.checkOutDate,
    addDays(checkinDate.value, 1),
  ),
)
const guestCount = computed(() => parseGuestCount(route.query.guestCount ?? route.query.guests))
const page = computed(() => parsePage(route.query.page))

/** 返回列表时复用当前 URL 的日期、人数与页码，避免清空筛选条件 */
const listTarget = computed(() => ({
  name: 'portal-room-list',
  query: {
    checkinDate: checkinDate.value,
    checkoutDate: checkoutDate.value,
    ...(guestCount.value === undefined ? {} : { guestCount: String(guestCount.value) }),
    ...(page.value > 1 ? { page: String(page.value) } : {}),
  },
}))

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
      <RouterLink :to="listTarget">房型</RouterLink>
      <span aria-hidden="true">/</span>
      <span aria-current="page">{{ detail?.name ?? '房型详情' }}</span>
    </nav>

    <AsyncSection :loading="loading" :error="errorMessage || null" :on-retry="loadDetail">
      <div v-if="!detail" class="room-detail-view__empty">
        <span class="room-detail-view__empty-ornament" aria-hidden="true">✦</span>
        <p class="room-detail-view__empty-title">未找到该房型</p>
        <p class="room-detail-view__empty-desc">
          该房型可能已下线，或不支持所选入住人数。请返回房型列表查看其他房型。
        </p>
        <RouterLink :to="listTarget" class="room-detail__pill">返回房型列表</RouterLink>
      </div>

      <article v-else class="room-detail">
        <section class="room-detail__gallery">
          <div class="room-detail__stage">
            <img
              v-if="activeImage"
              class="room-detail__image"
              :src="activeImage"
              :alt="`${detail.name} · 图片 ${activeImageIndex + 1}`"
            />
            <p v-else class="room-detail__image-placeholder">暂无图片</p>
          </div>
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

        <section class="room-detail__info">
          <header class="room-detail__header">
            <div class="room-detail__heading">
              <p class="room-detail__eyebrow">客房</p>
              <h1>{{ detail.name }}</h1>
            </div>
            <span
              v-if="detail.available !== undefined"
              class="room-detail__status"
              :class="detail.available ? 'is-available' : 'is-soldout'"
            >
              {{ detail.available ? '可售' : '无房' }}
            </span>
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
            <div v-if="guestCount !== undefined" class="room-detail__fact">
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

        <section class="room-detail__booking" aria-labelledby="detail-booking-heading">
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
            <RouterLink :to="listTarget" class="room-detail__pill room-detail__pill--dark">
              返回房型列表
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
  font-size: 13px;
  color: var(--portal-muted);
}

.room-detail-view__breadcrumb a {
  color: var(--portal-ink-soft);
  text-decoration: none;
}

.room-detail-view__breadcrumb a:hover {
  color: var(--portal-green);
  text-decoration: none;
}

.room-detail-view__breadcrumb [aria-current='page'] {
  color: var(--portal-ink);
  font-weight: 600;
}

.room-detail-view__empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-8) var(--space-4);
  text-align: center;
  background-color: var(--portal-surface);
  border: 1px dashed var(--portal-line-strong);
  border-radius: var(--portal-radius);
}

.room-detail-view__empty-ornament {
  font-size: 20px;
  color: var(--portal-gold);
}

.room-detail-view__empty-title {
  font-family: var(--portal-serif);
  font-size: 18px;
  font-weight: 700;
  color: var(--portal-ink);
}

.room-detail-view__empty-desc {
  max-width: 36em;
  font-size: 14px;
  color: var(--portal-muted);
}

.room-detail-view :deep(.async-section__state) {
  padding: var(--space-8) var(--space-4);
  background-color: var(--portal-surface);
  border: 1px solid var(--portal-line);
  border-radius: var(--portal-radius);
}

.room-detail-view :deep(.async-section__spinner) {
  border-color: var(--portal-line);
  border-top-color: var(--portal-green);
}

/* 通用胶囊按钮 */
.room-detail__pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 42px;
  padding: 0 24px;
  font-size: 14px;
  font-weight: 600;
  color: #fbf3e4;
  letter-spacing: 0.04em;
  background-color: var(--portal-green);
  border: 1px solid var(--portal-green);
  border-radius: 999px;
  text-decoration: none;
  transition:
    background-color 0.15s ease,
    color 0.15s ease,
    border-color 0.15s ease;
}

.room-detail__pill:hover {
  color: #fbf3e4;
  background-color: var(--portal-green-dark);
  border-color: var(--portal-green-dark);
  text-decoration: none;
}

.room-detail__pill--dark {
  color: #f4e6cf;
  background-color: transparent;
  border-color: rgb(239 224 204 / 40%);
}

.room-detail__pill--dark:hover {
  color: var(--portal-ink);
  background-color: var(--portal-gold-soft);
  border-color: var(--portal-gold-soft);
}

.room-detail {
  display: grid;
  gap: var(--space-4);
}

/* 图片画廊 */
.room-detail__gallery {
  overflow: hidden;
  background-color: var(--portal-surface);
  border: 1px solid var(--portal-line);
  border-radius: var(--portal-radius);
  box-shadow: 0 10px 30px rgb(36 25 30 / 6%);
}

.room-detail__stage {
  position: relative;
  overflow: hidden;
  background-color: #efe1c9;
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
  font-family: var(--portal-serif);
  font-size: 14px;
  color: var(--portal-muted);
  background:
    repeating-linear-gradient(45deg, rgb(205 181 147 / 18%) 0 12px, transparent 12px 24px), #f3e7d4;
}

.room-detail__thumbs {
  display: flex;
  gap: var(--space-3);
  padding: var(--space-3);
  overflow-x: auto;
}

.room-detail__thumb {
  flex: 0 0 96px;
  padding: 0;
  overflow: hidden;
  background: none;
  border: 2px solid transparent;
  border-radius: var(--portal-radius-sm);
  cursor: pointer;
  opacity: 0.72;
  transition:
    border-color 0.15s ease,
    opacity 0.15s ease;
}

.room-detail__thumb:hover {
  opacity: 1;
}

.room-detail__thumb.is-active {
  border-color: var(--portal-gold);
  opacity: 1;
}

.room-detail__thumb img {
  display: block;
  width: 100%;
  aspect-ratio: 16 / 10;
  object-fit: cover;
}

/* 房型信息 */
.room-detail__info {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-5) var(--space-4);
  background-color: var(--portal-surface);
  border: 1px solid var(--portal-line);
  border-radius: var(--portal-radius);
}

.room-detail__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
}

.room-detail__eyebrow {
  font-size: 12px;
  color: var(--portal-gold);
  letter-spacing: 0.18em;
}

.room-detail__heading h1 {
  margin-top: var(--space-1);
  font-family: var(--portal-serif);
  font-size: 28px;
  font-weight: 700;
  color: var(--portal-ink);
  letter-spacing: 0.03em;
}

.room-detail__status {
  flex: 0 0 auto;
  padding: 4px 12px;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.06em;
  border: 1px solid transparent;
  border-radius: 999px;
}

.room-detail__status.is-available {
  color: #1f4a35;
  background-color: #edf5ef;
  border-color: #b9d3c2;
}

.room-detail__status.is-soldout {
  color: #7c3a32;
  background-color: #fbeeeb;
  border-color: #e2bdb5;
}

.room-detail__description {
  max-width: 48em;
  font-size: 15px;
  line-height: 1.85;
  color: var(--portal-ink-soft);
}

.room-detail__facts {
  display: grid;
  gap: var(--space-3);
  padding: var(--space-4);
  margin: 0;
  background-color: #f8f0e2;
  border-radius: var(--portal-radius-sm);
}

.room-detail__fact dt {
  font-size: 11px;
  color: var(--portal-gold);
  letter-spacing: 0.1em;
}

.room-detail__fact dd {
  margin: 2px 0 0;
  font-size: 14px;
  color: var(--portal-ink);
}

.room-detail__amenities h2 {
  margin-bottom: var(--space-3);
  font-family: var(--portal-serif);
  font-size: 17px;
  font-weight: 700;
  color: var(--portal-ink);
  letter-spacing: 0.04em;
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
  padding: 4px 12px;
  font-size: 13px;
  color: var(--portal-ink-soft);
  background-color: #f5eddf;
  border: 1px solid var(--portal-line);
  border-radius: 999px;
}

/* 预订卡：深棕底金字，与首页主视觉呼应 */
.room-detail__booking {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-5) var(--space-4);
  color: #efe0cc;
  background:
    radial-gradient(circle at 85% 8%, rgb(221 180 130 / 16%), transparent 46%),
    linear-gradient(160deg, #2b1e22 0%, #24191e 60%, #1e3027 100%);
  border: 1px solid #3d2d2c;
  border-radius: var(--portal-radius);
  box-shadow: var(--portal-shadow);
}

.room-detail__booking h2 {
  font-family: var(--portal-serif);
  font-size: 18px;
  font-weight: 700;
  color: #fffaf0;
  letter-spacing: 0.04em;
}

.room-detail__price {
  padding-bottom: var(--space-4);
  border-bottom: 1px solid rgb(221 180 130 / 25%);
}

.room-detail__price-main {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
}

.room-detail__price-amount {
  font-family: var(--portal-serif);
  font-size: 34px;
  font-weight: 700;
  line-height: 1.1;
  color: var(--portal-gold-soft);
}

.room-detail__price-unit {
  font-size: 13px;
  color: rgb(239 224 204 / 70%);
}

.room-detail__price-note {
  margin-top: var(--space-2);
  font-size: 12px;
  color: rgb(239 224 204 / 68%);
}

.room-detail__soldout {
  padding: var(--space-3);
  font-size: 13px;
  color: #f6d9d2;
  background-color: rgb(124 58 50 / 32%);
  border: 1px solid rgb(214 138 125 / 45%);
  border-left: 3px solid #d68a7d;
  border-radius: var(--portal-radius-sm);
}

.room-detail__booking-note {
  max-width: 44em;
  font-size: 13px;
  color: rgb(239 224 204 / 74%);
}

.room-detail__contact {
  display: grid;
  gap: var(--space-3);
  margin: 0;
}

.room-detail__contact-item dt {
  font-size: 11px;
  color: var(--portal-gold-soft);
  letter-spacing: 0.12em;
}

.room-detail__contact-item dd {
  margin: 2px 0 0;
  font-size: 13px;
  color: #f4e6cf;
  word-break: break-word;
}

.room-detail__contact-item dd a {
  color: #f4e6cf;
  text-decoration: none;
  border-bottom: 1px solid rgb(221 180 130 / 45%);
}

.room-detail__contact-item dd a:hover {
  color: #fffaf0;
  border-bottom-color: var(--portal-gold-soft);
  text-decoration: none;
}

.room-detail__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding-top: var(--space-2);
}

@media (min-width: 768px) {
  .room-detail-view {
    gap: var(--space-5);
  }

  .room-detail__info,
  .room-detail__booking {
    padding: var(--space-6);
  }

  .room-detail__facts {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .room-detail__contact {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (min-width: 960px) {
  .room-detail {
    grid-template-columns: minmax(0, 1.7fr) minmax(300px, 0.9fr);
    grid-template-areas:
      'gallery booking'
      'info booking';
    align-items: start;
    gap: var(--space-6);
  }

  .room-detail__gallery {
    grid-area: gallery;
  }

  .room-detail__info {
    grid-area: info;
  }

  .room-detail__booking {
    position: sticky;
    top: 92px;
    grid-area: booking;
  }

  .room-detail__heading h1 {
    font-size: 32px;
  }
}
</style>
