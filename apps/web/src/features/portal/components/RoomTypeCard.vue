<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import type { LocationQueryRaw } from 'vue-router'
import { ElButton, ElTag } from 'element-plus'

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
  <article class="room-card surface-card">
    <RouterLink class="room-card__media" :to="detailTarget">
      <img
        v-if="roomType.imageUrls[0]"
        :src="roomType.imageUrls[0]"
        :alt="roomType.name"
        loading="lazy"
      />
      <span v-else class="room-card__placeholder">暂无图片</span>
    </RouterLink>

    <div class="room-card__body">
      <div class="room-card__header">
        <h3 class="room-card__title">
          <RouterLink :to="detailTarget">{{ roomType.name }}</RouterLink>
        </h3>
        <ElTag
          v-if="roomType.available !== undefined"
          :type="roomType.available ? 'success' : 'danger'"
          effect="light"
          size="small"
        >
          {{ roomType.available ? '可售' : '无房' }}
        </ElTag>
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

      <ul class="room-card__amenities" aria-label="设施">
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
        <RouterLink :to="detailTarget">
          <ElButton type="primary" plain>查看房型详情</ElButton>
        </RouterLink>
      </div>
    </div>
  </article>
</template>

<style scoped>
.room-card {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.room-card__media {
  display: block;
  background-color: var(--color-page-bg);
}

.room-card__media img {
  width: 100%;
  aspect-ratio: 16 / 10;
  object-fit: cover;
}

.room-card__placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  aspect-ratio: 16 / 10;
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
  background-color: var(--color-page-bg);
}

.room-card__body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
}

.room-card__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-2);
}

.room-card__title {
  font-size: 18px;
}

.room-card__title a {
  color: var(--color-text);
}

.room-card__title a:hover {
  color: var(--color-brand);
}

.room-card__summary {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
}

.room-card__facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-2);
  margin: 0;
}

.room-card__fact dt {
  font-size: 12px;
  color: var(--color-text-muted);
}

.room-card__fact dd {
  margin: 0;
  font-size: var(--font-size-body-sm);
  color: var(--color-text);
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
  padding: var(--space-1) var(--space-2);
  font-size: 12px;
  color: var(--color-text-muted);
  background-color: var(--color-page-bg);
  border-radius: var(--radius-container);
}

.room-card__price {
  padding-top: var(--space-3);
  border-top: 1px solid var(--color-border);
}

.room-card__price-main {
  display: flex;
  align-items: baseline;
  gap: var(--space-1);
}

.room-card__price-amount {
  font-size: 20px;
  font-weight: 600;
  color: var(--color-text);
}

.room-card__price-unit {
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
}

.room-card__price-note {
  font-size: 12px;
  color: var(--color-text-muted);
}

.room-card__actions {
  display: flex;
}

@media (min-width: 768px) {
  .room-card {
    flex-direction: row;
  }

  .room-card__media {
    flex: 0 0 320px;
  }

  .room-card__media img,
  .room-card__placeholder {
    height: 100%;
    aspect-ratio: auto;
  }

  .room-card__body {
    flex: 1;
  }
}
</style>
