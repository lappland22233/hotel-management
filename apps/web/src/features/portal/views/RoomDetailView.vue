<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { ElButton, ElTag } from 'element-plus'

import AsyncSection from '@/features/portal/components/AsyncSection.vue'
import {
  fetchHotelProfile,
  fetchRoomTypeDetail,
  toApiError,
} from '@/features/portal/api/portal-api'
import {
  addDays,
  countNights,
  formatAmount,
  formatPriceUnit,
  formatValidRange,
  isValidLocalDate,
  today,
} from '@/features/portal/api/date-price'
import type { HotelProfile, RoomTypeDetail } from '@/features/portal/api/types'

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
  return typeof value === 'string' && isValidLocalDate(value) ? value : fallback
}

const defaultCheckIn = today()
const checkInDate = computed(() => parseDate(route.query.checkInDate, defaultCheckIn))
const checkOutDate = computed(() =>
  parseDate(route.query.checkOutDate, addDays(checkInDate.value, 1)),
)
const guests = computed(() => parseGuests(route.query.guests))

const detail = ref<RoomTypeDetail | null>(null)
const hotel = ref<HotelProfile | null>(null)
const loading = ref(false)
const errorMessage = ref('')
const activeImageIndex = ref(0)

const nights = computed(() => countNights(checkInDate.value, checkOutDate.value))

const isAvailable = computed(() => detail.value?.availability === 'available')

const priceText = computed(() => {
  if (!detail.value) {
    return ''
  }
  return formatAmount(detail.value.price.amountCents, detail.value.price.currency)
})

const totalText = computed(() => {
  if (!detail.value || nights.value <= 0) {
    return ''
  }
  return formatAmount(detail.value.price.amountCents * nights.value, detail.value.price.currency)
})

const activeImage = computed(() => {
  const images = detail.value?.images ?? []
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
    const [roomTypeResult, hotelResult] = await Promise.all([
      fetchRoomTypeDetail(
        roomTypeId.value,
        {
          checkInDate: checkInDate.value,
          checkOutDate: checkOutDate.value,
          guests: guests.value,
        },
        current.signal,
      ),
      fetchHotelProfile(current.signal),
    ])
    if (controller !== current) {
      return
    }
    detail.value = roomTypeResult
    hotel.value = hotelResult
  } catch (error) {
    if (controller !== current) {
      return
    }
    errorMessage.value = toApiError(error).message
    detail.value = null
  } finally {
    if (controller === current) {
      loading.value = false
    }
  }
}

watch([roomTypeId, checkInDate, checkOutDate, guests], () => {
  void loadDetail()
})

onMounted(() => {
  void loadDetail()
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
          query: { checkInDate, checkOutDate, guests: String(guests) },
        }"
      >
        房型
      </RouterLink>
      <span aria-hidden="true">/</span>
      <span aria-current="page">{{ detail?.name ?? '房型详情' }}</span>
    </nav>

    <AsyncSection
      :loading="loading"
      loading-text="正在加载房型详情…"
      :error-message="errorMessage"
      :empty="!loading && !errorMessage && !detail"
      empty-title="未找到该房型"
      empty-description="该房型可能已下线，请返回房型列表查看其他房型。"
      @retry="loadDetail"
    >
      <template #empty-action>
        <RouterLink :to="{ name: 'portal-room-list' }">
          <ElButton type="primary" plain>返回房型列表</ElButton>
        </RouterLink>
      </template>

      <article v-if="detail" class="room-detail">
        <section class="room-detail__gallery surface-card">
          <img
            v-if="activeImage"
            class="room-detail__image"
            :src="activeImage.url"
            :alt="activeImage.alt"
          />
          <div v-if="detail.images.length > 1" class="room-detail__thumbs">
            <button
              v-for="(image, index) in detail.images"
              :key="image.url"
              type="button"
              class="room-detail__thumb"
              :class="{ 'is-active': index === activeImageIndex }"
              :aria-label="`查看图片 ${index + 1}：${image.alt}`"
              @click="activeImageIndex = index"
            >
              <img :src="image.url" :alt="image.alt" />
            </button>
          </div>
        </section>

        <section class="room-detail__info surface-card">
          <header class="room-detail__header">
            <h1>{{ detail.name }}</h1>
            <ElTag :type="isAvailable ? 'success' : 'danger'" effect="light">
              {{ isAvailable ? '可售' : '无房' }}
            </ElTag>
          </header>

          <p class="room-detail__summary">{{ detail.summary }}</p>
          <p class="room-detail__description">{{ detail.description }}</p>

          <dl class="room-detail__facts">
            <div class="room-detail__fact">
              <dt>床型</dt>
              <dd>{{ detail.bedType }}</dd>
            </div>
            <div class="room-detail__fact">
              <dt>入住人数上限</dt>
              <dd>{{ detail.maxGuests }} 人</dd>
            </div>
            <div class="room-detail__fact">
              <dt>面积</dt>
              <dd>{{ detail.areaSqm }} 平方米</dd>
            </div>
            <div class="room-detail__fact">
              <dt>入住日期</dt>
              <dd>{{ checkInDate }} 至 {{ checkOutDate }}</dd>
            </div>
            <div class="room-detail__fact">
              <dt>入住人数</dt>
              <dd>{{ guests }} 人</dd>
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
              <span class="room-detail__price-unit">
                {{ formatPriceUnit(detail.price.unit) }}
              </span>
            </p>
            <p class="room-detail__price-note">
              适用日期 {{ formatValidRange(detail.price) }}
              <template v-if="totalText"> · {{ nights }} 晚参考 {{ totalText }}</template>
            </p>
          </div>

          <p v-if="!isAvailable" class="room-detail__soldout" role="status">
            所选日期无房，请调整日期或联系酒店确认。
          </p>

          <p class="room-detail__booking-note">
            首版提供联系酒店预订，预订由前台在后台录入。请通过以下方式联系酒店确认房型与入住安排。
          </p>

          <dl v-if="hotel" class="room-detail__contact">
            <div class="room-detail__contact-item">
              <dt>电话</dt>
              <dd>
                <a :href="`tel:${hotel.contact.phone}`">{{ hotel.contact.phone }}</a>
              </dd>
            </div>
            <div class="room-detail__contact-item">
              <dt>邮箱</dt>
              <dd>
                <a :href="`mailto:${hotel.contact.email}`">{{ hotel.contact.email }}</a>
              </dd>
            </div>
            <div class="room-detail__contact-item">
              <dt>服务时间</dt>
              <dd>{{ hotel.contact.serviceHours }}</dd>
            </div>
          </dl>

          <div class="room-detail__actions">
            <RouterLink
              :to="{
                name: 'portal-room-list',
                query: { checkInDate, checkOutDate, guests: String(guests) },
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

.room-detail__summary {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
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
