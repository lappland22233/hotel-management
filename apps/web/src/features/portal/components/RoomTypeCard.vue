<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import type { LocationQueryRaw } from 'vue-router'

import { formatCurrency } from '@/shared/money'

import type { RoomType } from '../api/types'

/**
 * 房型卡片：图片、床型、入住人数上限、设施和参考价格。
 * 价格按每晚参考价展示。
 * 不展示房号、住客资料或员工数据。
 */
const props = defineProps<{
  roomType: RoomType
  /** 查询参数透传给详情页，保持筛选条件 */
  detailQuery: LocationQueryRaw
  dateRange: string
  /** 房晚数，用于展示参考总价 */
  nights: number
}>()

const detailTarget = computed(() => ({
  name: 'portal-room-detail',
  params: { roomTypeId: props.roomType.id },
  query: props.detailQuery,
}))

const priceText = computed(() =>
  formatCurrency(props.roomType.nightlyRateCents, props.roomType.currency),
)

const totalText = computed(() => {
  if (props.nights <= 0) {
    return ''
  }
  return formatCurrency(props.roomType.nightlyRateCents * props.nights, props.roomType.currency)
})
</script>

<template>
  <article class="room-card">
    <RouterLink class="room-card__media" :to="detailTarget">
      <img
        v-if="roomType.imageUrls[0]"
        :src="roomType.imageUrls[0]"
        :alt="roomType.name"
        loading="lazy"
      />
      <span v-else class="room-card__placeholder">暂无图片</span>
      <span
        v-if="roomType.available !== undefined"
        class="room-card__status"
        :class="roomType.available ? 'is-available' : 'is-soldout'"
      >
        {{ roomType.available ? '可售' : '无房' }}
      </span>
    </RouterLink>

    <div class="room-card__body">
      <div class="room-card__header">
        <h3 class="room-card__title">
          <RouterLink :to="detailTarget">{{ roomType.name }}</RouterLink>
        </h3>
      </div>

      <p class="room-card__summary">{{ roomType.description }}</p>

      <dl class="room-card__facts">
        <div class="room-card__fact">
          <dt>床型</dt>
          <dd>{{ roomType.bedType }}</dd>
        </div>
        <div class="room-card__fact">
          <dt>入住人数上限</dt>
          <dd>{{ roomType.capacity }} 人</dd>
        </div>
      </dl>

      <ul v-if="roomType.amenities.length" class="room-card__amenities" aria-label="设施">
        <li v-for="amenity in roomType.amenities.slice(0, 4)" :key="amenity">{{ amenity }}</li>
      </ul>

      <div class="room-card__price">
        <p class="room-card__price-main">
          <span class="room-card__price-amount">{{ priceText }}</span>
          <span class="room-card__price-unit">每晚参考价</span>
        </p>
        <p v-if="totalText" class="room-card__price-note">
          {{ dateRange }} · {{ nights }} 晚参考 {{ totalText }}
        </p>
      </div>

      <div class="room-card__actions">
        <RouterLink :to="detailTarget" class="room-card__link">
          查看房型详情
          <span aria-hidden="true">→</span>
        </RouterLink>
      </div>
    </div>
  </article>
</template>

<style scoped>
.room-card {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  background-color: var(--portal-surface);
  border: 1px solid var(--portal-line);
  border-radius: var(--portal-radius);
  box-shadow: 0 8px 24px rgb(36 25 30 / 5%);
  transition:
    transform 0.18s ease,
    box-shadow 0.18s ease,
    border-color 0.18s ease;
}

.room-card:hover {
  border-color: var(--portal-line-strong);
  box-shadow: 0 16px 36px rgb(36 25 30 / 12%);
  transform: translateY(-2px);
}

.room-card__media {
  position: relative;
  display: block;
  overflow: hidden;
  background-color: #efe1c9;
}

.room-card__media img {
  width: 100%;
  aspect-ratio: 16 / 10;
  object-fit: cover;
  transition: transform 0.35s ease;
}

.room-card:hover .room-card__media img {
  transform: scale(1.03);
}

.room-card__placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  aspect-ratio: 16 / 10;
  font-family: var(--portal-serif);
  font-size: var(--font-size-body-sm);
  color: var(--portal-muted);
  background:
    repeating-linear-gradient(45deg, rgb(205 181 147 / 18%) 0 12px, transparent 12px 24px), #f3e7d4;
}

.room-card__status {
  position: absolute;
  top: var(--space-3);
  left: var(--space-3);
  padding: 3px 10px;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.06em;
  border-radius: 999px;
  border: 1px solid transparent;
  box-shadow: 0 4px 12px rgb(36 25 30 / 15%);
}

.room-card__status.is-available {
  color: #1f4a35;
  background-color: #edf5ef;
  border-color: #b9d3c2;
}

.room-card__status.is-soldout {
  color: #7c3a32;
  background-color: #fbeeeb;
  border-color: #e2bdb5;
}

.room-card__body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
}

.room-card__title {
  font-family: var(--portal-serif);
  font-size: 20px;
  font-weight: 700;
  line-height: 1.35;
  letter-spacing: 0.02em;
}

.room-card__title a {
  color: var(--portal-ink);
  text-decoration: none;
}

.room-card__title a:hover {
  color: var(--portal-green);
  text-decoration: none;
}

.room-card__summary {
  display: -webkit-box;
  overflow: hidden;
  font-size: 13px;
  line-height: 1.75;
  color: var(--portal-muted);
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
}

.room-card__facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-2);
  padding: var(--space-3);
  margin: 0;
  background-color: #f8f0e2;
  border-radius: var(--portal-radius-sm);
}

.room-card__fact dt {
  font-size: 11px;
  color: var(--portal-gold);
  letter-spacing: 0.1em;
}

.room-card__fact dd {
  margin: 2px 0 0;
  font-size: 13px;
  color: var(--portal-ink);
}

.room-card__amenities {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding: 0;
  margin: 0;
  list-style: none;
}

.room-card__amenities li {
  padding: 2px 9px;
  font-size: 12px;
  color: var(--portal-ink-soft);
  background-color: #f5eddf;
  border: 1px solid var(--portal-line);
  border-radius: 999px;
}

.room-card__price {
  padding-top: var(--space-3);
  margin-top: auto;
  border-top: 1px dashed var(--portal-line);
}

.room-card__price-main {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
}

.room-card__price-amount {
  font-family: var(--portal-serif);
  font-size: 26px;
  font-weight: 700;
  line-height: 1.1;
  color: var(--portal-ink);
}

.room-card__price-unit {
  font-size: 12px;
  color: var(--portal-muted);
}

.room-card__price-note {
  margin-top: var(--space-1);
  font-size: 12px;
  color: var(--portal-muted);
}

.room-card__actions {
  display: flex;
}

.room-card__link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  width: 100%;
  min-height: 42px;
  padding: 0 var(--space-4);
  font-size: 14px;
  font-weight: 600;
  color: var(--portal-ink);
  letter-spacing: 0.04em;
  background-color: transparent;
  border: 1px solid var(--portal-line-strong);
  border-radius: 999px;
  text-decoration: none;
  transition:
    background-color 0.15s ease,
    color 0.15s ease,
    border-color 0.15s ease;
}

.room-card__link:hover {
  color: #fbf3e4;
  background-color: var(--portal-green);
  border-color: var(--portal-green);
  text-decoration: none;
}
</style>
