<script setup lang="ts">
// 引入 computed：派生出详情页跳转目标、单价文案与总价文案
import { computed } from 'vue'
// 引入 RouterLink：整卡图片与标题都可点击进入房型详情
import { RouterLink } from 'vue-router'
// 引入路由查询参数类型：用于透传筛选条件
import type { LocationQueryRaw } from 'vue-router'

// 引入金额格式化工具：把「分」为单位的整数按币种格式化成带符号的展示文本
import { formatCurrency } from '@/shared/money'

// 引入房型数据类型：卡片展示所需字段的契约
import type { RoomType } from '../api/types'

/**
 * 房型卡片：图片、床型、入住人数上限、设施和参考价格。
 * 价格按每晚参考价展示。
 * 不展示房号、住客资料或员工数据。
 */
// 组件 props：房型数据、详情页查询参数、日期区间文案、房晚数
const props = defineProps<{
  roomType: RoomType
  /** 查询参数透传给详情页，保持筛选条件 */
  detailQuery: LocationQueryRaw
  dateRange: string
  /** 房晚数，用于展示参考总价 */
  nights: number
}>()

// 详情页跳转目标：路由名 + 房型 id 参数 + 透传查询串，保证详情页能还原当前筛选
const detailTarget = computed(() => ({
  name: 'portal-room-detail',
  params: { roomTypeId: props.roomType.id },
  query: props.detailQuery,
}))

// 每晚参考价文案：按房型自带币种格式化，避免跨币种展示错符号
const priceText = computed(() =>
  formatCurrency(props.roomType.nightlyRateCents, props.roomType.currency),
)

// 参考总价文案：房晚数无效（≤0）时不展示，否则用「每晚价 × 晚数」算出总额
const totalText = computed(() => {
  // 房晚数非正说明日期区间尚未确定或非法，直接返回空串让模板隐藏该行
  if (props.nights <= 0) {
    return ''
  }
  // 每晚价（分）× 晚数，再交给格式化函数按币种输出
  return formatCurrency(props.roomType.nightlyRateCents * props.nights, props.roomType.currency)
})
</script>

<template>
  <article class="room-card">
    <!-- 图片区链接：整块封面图可点击进入详情，降低移动端点击成本 -->
    <RouterLink class="room-card__media" :to="detailTarget">
      <!-- 封面图：取图集第一张，lazy 延迟加载避免列表页一次性拉满图片 -->
      <img
        v-if="roomType.imageUrls[0]"
        :src="roomType.imageUrls[0]"
        :alt="roomType.name"
        loading="lazy"
      />
      <!-- 无图占位：没有图片时展示占位块，保持卡片高度一致不塌陷 -->
      <span v-else class="room-card__placeholder">暂无图片</span>
      <!-- 可售状态角标：仅当服务端返回 available 时展示，绿/红两态直观区分有无房 -->
      <span
        v-if="roomType.available !== undefined"
        class="room-card__status"
        :class="roomType.available ? 'is-available' : 'is-soldout'"
      >
        {{ roomType.available ? '可售' : '无房' }}
      </span>
    </RouterLink>

    <!-- 卡片正文区：标题、简介、关键参数、设施、价格与操作按钮 -->
    <div class="room-card__body">
      <!-- 标题行：为下方信息提供层级起点 -->
      <div class="room-card__header">
        <!-- 房型名称标题：h3 保持列表页标题层级，内部再包一层链接便于进入详情 -->
        <h3 class="room-card__title">
          <RouterLink :to="detailTarget">{{ roomType.name }}</RouterLink>
        </h3>
      </div>

      <!-- 房型简介：多行文本，样式上限三行，防止长描述把卡片撑高 -->
      <p class="room-card__summary">{{ roomType.description }}</p>

      <!-- 关键参数定义列表：床型与人数上限，用 dl/dt/dd 表达「名称—取值」的语义 -->
      <dl class="room-card__facts">
        <!-- 床型一项：dt 为字段名，dd 为取值 -->
        <div class="room-card__fact">
          <dt>床型</dt>
          <dd>{{ roomType.bedType }}</dd>
        </div>
        <!-- 入住人数上限一项：帮助顾客判断房间是否够住 -->
        <div class="room-card__fact">
          <dt>入住人数上限</dt>
          <dd>{{ roomType.capacity }} 人</dd>
        </div>
      </dl>

      <!-- 设施标签列表：仅有设施数据时渲染，aria-label 说明这是一组设施标签 -->
      <ul v-if="roomType.amenities.length" class="room-card__amenities" aria-label="设施">
        <!-- 只取前 4 项避免卡片过长，完整设施在详情页展示 -->
        <li v-for="amenity in roomType.amenities.slice(0, 4)" :key="amenity">{{ amenity }}</li>
      </ul>

      <!-- 价格区：主价格 + 参考总价说明 -->
      <div class="room-card__price">
        <!-- 主价格行：金额与「每晚参考价」单位并排，明确这是起价而非最终成交价 -->
        <p class="room-card__price-main">
          <span class="room-card__price-amount">{{ priceText }}</span>
          <span class="room-card__price-unit">每晚参考价</span>
        </p>
        <!-- 参考总价：仅在有有效房晚数时展示，把日期区间、晚数与总额一并说明 -->
        <p v-if="totalText" class="room-card__price-note">
          {{ dateRange }} · {{ nights }} 晚参考 {{ totalText }}
        </p>
      </div>

      <!-- 操作区：唯一的行动按钮，引导进入详情页查看完整信息 -->
      <div class="room-card__actions">
        <!-- 查看详情链接：同样指向详情页并携带筛选参数 -->
        <RouterLink :to="detailTarget" class="room-card__link">
          查看房型详情
          <span aria-hidden="true">→</span>
        </RouterLink>
      </div>
    </div>
  </article>
</template>

<style scoped>
/* 卡片外壳：纵向弹性布局 + 满高，保证同一行卡片高度一致；圆角与阴影营造纸卡质感 */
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

/* 卡片悬停：轻微上浮 + 加深阴影与描边，提示整卡可交互 */
.room-card:hover {
  border-color: var(--portal-line-strong);
  box-shadow: 0 16px 36px rgb(36 25 30 / 12%);
  transform: translateY(-2px);
}

/* 图片区：相对定位以便状态角标绝对定位其上，并裁掉放大缩放的溢出 */
.room-card__media {
  position: relative;
  display: block;
  overflow: hidden;
  background-color: #efe1c9;
}

/* 封面图：固定 16/10 比例 + cover 裁切，保证所有卡片图片区域高度一致 */
.room-card__media img {
  width: 100%;
  aspect-ratio: 16 / 10;
  object-fit: cover;
  transition: transform 0.35s ease;
}

/* 卡片悬停时图片轻微放大，产生「推近」的细腻反馈 */
.room-card:hover .room-card__media img {
  transform: scale(1.03);
}

/* 无图占位：同样保持 16/10 比例，用斜纹底纹表示「暂无图片」 */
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

/* 状态角标基础样式：绝对定位在图片左上角，胶囊形 + 阴影保证在任意图片上都清晰 */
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

/* 可售角标：浅绿底 + 深绿字，传达「可以预订」的正向信号 */
.room-card__status.is-available {
  color: #1f4a35;
  background-color: #edf5ef;
  border-color: #b9d3c2;
}

/* 无房角标：浅红底 + 酒红字，传达「已满房」的负向信号但不刺眼 */
.room-card__status.is-soldout {
  color: #7c3a32;
  background-color: #fbeeeb;
  border-color: #e2bdb5;
}

/* 正文区：flex:1 撑满剩余高度，使不同文字量的卡片底部按钮仍能对齐 */
.room-card__body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
}

/* 房型标题：衬线字体 + 700 字重，作为卡片的内容主标题 */
.room-card__title {
  font-family: var(--portal-serif);
  font-size: 20px;
  font-weight: 700;
  line-height: 1.35;
  letter-spacing: 0.02em;
}

/* 标题链接：继承深棕主色并去掉下划线，避免标题出现装饰线 */
.room-card__title a {
  color: var(--portal-ink);
  text-decoration: none;
}

/* 标题链接悬停：转为墨绿，给出可点击反馈 */
.room-card__title a:hover {
  color: var(--portal-green);
  text-decoration: none;
}

/* 简介文本：限制 3 行并溢出隐藏，保证卡片高度可控且列表整齐 */
.room-card__summary {
  display: -webkit-box;
  overflow: hidden;
  font-size: 13px;
  line-height: 1.75;
  color: var(--portal-muted);
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
}

/* 关键参数块：两列网格 + 米色底，形成与正文区分的「信息卡中卡」 */
.room-card__facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-2);
  padding: var(--space-3);
  margin: 0;
  background-color: #f8f0e2;
  border-radius: var(--portal-radius-sm);
}

/* 参数字段名：金色小字 + 字间距，作为弱化的标签 */
.room-card__fact dt {
  font-size: 11px;
  color: var(--portal-gold);
  letter-spacing: 0.1em;
}

/* 参数字段值：深棕正文色，与标签形成明确的主次对比 */
.room-card__fact dd {
  margin: 2px 0 0;
  font-size: 13px;
  color: var(--portal-ink);
}

/* 设施标签列表：横向换行排列，去掉列表默认样式 */
.room-card__amenities {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding: 0;
  margin: 0;
  list-style: none;
}

/* 单个设施标签：胶囊形徽标，浅底细边，信息密度高又不抢价格焦点 */
.room-card__amenities li {
  padding: 2px 9px;
  font-size: 12px;
  color: var(--portal-ink-soft);
  background-color: #f5eddf;
  border: 1px solid var(--portal-line);
  border-radius: 999px;
}

/* 价格区：margin-top:auto 把它推到卡片底部，虚线分隔与上文信息切开 */
.room-card__price {
  padding-top: var(--space-3);
  margin-top: auto;
  border-top: 1px dashed var(--portal-line);
}

/* 主价格行：金额与单位按基线对齐，避免大小字错位 */
.room-card__price-main {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
}

/* 金额数字：衬线大字号，作为卡片最强的视觉焦点 */
.room-card__price-amount {
  font-family: var(--portal-serif);
  font-size: 26px;
  font-weight: 700;
  line-height: 1.1;
  color: var(--portal-ink);
}

/* 价格单位说明：小字弱化，避免与金额抢注意力 */
.room-card__price-unit {
  font-size: 12px;
  color: var(--portal-muted);
}

/* 参考总价说明：更小的辅助文字，补充日期与晚数信息 */
.room-card__price-note {
  margin-top: var(--space-1);
  font-size: 12px;
  color: var(--portal-muted);
}

/* 操作区容器：目前只有一个链接按钮，用 flex 便于后续扩展成多按钮 */
.room-card__actions {
  display: flex;
}

/* 查看详情按钮：整行胶囊描边按钮，高度 42px 满足触控要求 */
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

/* 详情按钮悬停：反转为墨绿实底浅字，明确指向「进入下一步」 */
.room-card__link:hover {
  color: #fbf3e4;
  background-color: var(--portal-green);
  border-color: var(--portal-green);
  text-decoration: none;
}
</style>
