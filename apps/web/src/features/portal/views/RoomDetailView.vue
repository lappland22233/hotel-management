<script setup lang="ts">
// 引入 Vue 能力：computed 派生参数与文案、onBeforeUnmount/onMounted 管理请求生命周期、ref 保存详情状态、watch 响应参数变化
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
// 引入路由：RouterLink 渲染返回链接，useRoute 读取路由参数与查询串
import { RouterLink, useRoute } from 'vue-router'

// 引入异步区组件：统一处理加载中 / 失败重试 / 内容三种状态
import AsyncSection from '@/shared/AsyncSection.vue'
// 统一空态：插画 + 标题 + 说明
import EmptyState from '@/shared/EmptyState.vue'
// 引入日期工具：countNights 计算房晚数，hotelToday 提供酒店当地今天的兜底值
import { countNights, hotelToday } from '@/shared/hotel-date'
// 引入金额格式化：把「分」为单位的整数按币种展示
import { formatCurrency } from '@/shared/money'
// 引入详情接口与错误归一化：fetchRoomTypeDetail 支持取消，toApiError 提供统一错误码
import { fetchRoomTypeDetail, toApiError } from '@/features/portal/api/portal-api'
// 引入统一错误码枚举：用于识别 NOT_FOUND（房型不存在/人数不支持）并展示「未找到」态
import { ErrorCode } from '@/shared/api-client'
// 引入日期顺延工具：用于离店日的兜底值（入住日 + 1 天）
import { addDays } from '@/features/portal/date'
// 引入查询参数解析工具：把地址栏字符串解析成合法日期、人数与页码
import { parseCalendarDate, parseGuestCount, parsePage } from '@/features/portal/query'
// 引入房型数据类型
import type { RoomType } from '@/features/portal/api/types'
// 引入酒店资料与联系方式可用性判断：用于价格下方的预订联系方式
import { canContactHotel, hotelProfile } from '@/features/portal/hotel-profile'

/**
 * 房型详情页：图片、床型、入住人数上限、设施和参考价格。
 * 首版提供联系酒店的预订入口，预订由前台在后台录入。
 * 不展示房号、住客资料或员工数据。
 */

// 当前路由：房型 id 在 params，日期/人数/页码在 query
const route = useRoute()

// 房型 id：路由参数可能为数组或空，统一转成字符串，空值交给接口返回 404
const roomTypeId = computed(() => String(route.params.roomTypeId ?? ''))

// 入住日：兼容驼峰与短横线两种参数名（历史链接），非法或缺失时兜底为酒店当地今天
const checkinDate = computed(() =>
  parseCalendarDate(route.query.checkinDate ?? route.query.checkInDate, hotelToday()),
)
// 离店日：同样兼容两种参数名，缺失时兜底为入住日次日，保证至少一晚
const checkoutDate = computed(() =>
  parseCalendarDate(
    route.query.checkoutDate ?? route.query.checkOutDate,
    addDays(checkinDate.value, 1),
  ),
)
// 入住人数：兼容 guestCount 与 guests 两种参数名，无法解析时为 undefined（表示未指定）
const guestCount = computed(() => parseGuestCount(route.query.guestCount ?? route.query.guests))
// 列表页码：从查询串还原，用于返回列表时定位到原来的页
const page = computed(() => parsePage(route.query.page))

/** 返回列表时复用当前 URL 的日期、人数与页码，避免清空筛选条件 */
// 返回列表的跳转目标：保留日期区间；人数与页码仅在有效/大于 1 时才带上，保持 URL 简洁
const listTarget = computed(() => ({
  name: 'portal-room-list',
  query: {
    checkinDate: checkinDate.value,
    checkoutDate: checkoutDate.value,
    ...(guestCount.value === undefined ? {} : { guestCount: String(guestCount.value) }),
    ...(page.value > 1 ? { page: String(page.value) } : {}),
  },
}))

// 房型详情数据：null 表示尚未加载成功（加载中或未找到）
const detail = ref<RoomType | null>(null)
// 是否正在请求：驱动异步区 loading 与进度态
const loading = ref(false)
// 请求失败文案：空串表示没有错误
const errorMessage = ref('')
// 当前选中的画廊图片下标：用户点缩略图时改变
const activeImageIndex = ref(0)

// 房晚数：由入住日与离店日推导，用于展示参考总价
const nights = computed(() => countNights(checkinDate.value, checkoutDate.value))

// 每晚参考价文案：详情未加载时返回空串，避免闪现「¥0」
const priceText = computed(() => {
  // 没有详情数据时无可展示的价格
  if (!detail.value) {
    return ''
  }
  // 按详情自带的币种格式化每晚价
  return formatCurrency(detail.value.nightlyRateCents, detail.value.currency)
})

// 参考总价文案：详情缺失或房晚数非正时不展示，否则用「每晚价 × 晚数」
const totalText = computed(() => {
  // 数据或日期无效时返回空串，让模板隐藏该行
  if (!detail.value || nights.value <= 0) {
    return ''
  }
  // 计算总价并按币种格式化
  return formatCurrency(detail.value.nightlyRateCents * nights.value, detail.value.currency)
})

// 当前展示的大图：优先取选中下标，越界时回落到第一张，无图时返回 null
const activeImage = computed(() => {
  // 图集可能为空，用空数组兜底避免访问 undefined
  const images = detail.value?.imageUrls ?? []
  // 依次尝试：当前选中 → 第一张 → null（渲染占位）
  return images[activeImageIndex.value] ?? images[0] ?? null
})

// 当前请求的取消控制器：参数变化或卸载时取消上一个请求，避免旧响应覆盖新数据
let controller: AbortController | null = null

// 加载详情：取消旧请求、重置状态、按当前参数请求房型详情并区分「未找到」与「查询失败」
async function loadDetail(): Promise<void> {
  // 取消上一次未完成的请求
  controller?.abort()
  // 为本次请求新建取消令牌，并作为「当前请求」的身份标识
  const current = new AbortController()
  controller = current

  // 进入加载态
  loading.value = true
  // 清空上一轮错误
  errorMessage.value = ''
  // 重置画廊到第一张，避免切换房型后下标越界
  activeImageIndex.value = 0

  try {
    // 请求详情：房型 id 走路径，日期与人数走查询条件（影响可售状态与价格）
    const roomTypeResult = await fetchRoomTypeDetail(
      roomTypeId.value,
      {
        checkinDate: checkinDate.value,
        checkoutDate: checkoutDate.value,
        guestCount: guestCount.value,
      },
      current.signal,
    )
    // 返回时若已不是最新请求，直接丢弃结果
    if (controller !== current) {
      return
    }
    // 写入详情数据，页面渲染房型信息
    detail.value = roomTypeResult
  } catch (error) {
    // 非最新请求的失败（通常是被取消）不提示用户
    if (controller !== current) {
      return
    }
    // 归一化错误，拿到错误码与文案
    const apiError = toApiError(error)
    // 房型不存在或不支持所选人数时展示未找到态，其余按查询失败处理
    if (apiError.code !== ErrorCode.NOT_FOUND) {
      errorMessage.value = apiError.message
    }
    // 清空详情，模板据此渲染「未找到该房型」空状态
    detail.value = null
  } finally {
    // 只有仍是最新请求时才结束加载态
    if (controller === current) {
      loading.value = false
    }
  }
}

// 监听影响详情的参数（房型 id、入住日、离店日、人数）：变化后立即重新加载
watch([roomTypeId, checkinDate, checkoutDate, guestCount], () => {
  void loadDetail()
})

// 首次挂载：按当前路由参数加载详情
onMounted(() => {
  void loadDetail()
})

// 卸载清理：取消进行中的请求并清空句柄，防止组件销毁后仍写入状态
onBeforeUnmount(() => {
  controller?.abort()
  controller = null
})
</script>

<template>
  <div class="room-detail-view">
    <!-- 面包屑导航：给出「首页 / 房型 / 当前房型」的位置感，aria-label 标明导航类型 -->
    <nav class="room-detail-view__breadcrumb" aria-label="面包屑">
      <!-- 首页链接：回到门户首页 -->
      <RouterLink to="/">首页</RouterLink>
      <!-- 分隔符：纯装饰，aria-hidden 避免读屏念出斜杠 -->
      <span aria-hidden="true">/</span>
      <!-- 房型链接：返回列表并保留当前日期、人数与页码 -->
      <RouterLink :to="listTarget">房型</RouterLink>
      <!-- 分隔符：纯装饰 -->
      <span aria-hidden="true">/</span>
      <!-- 当前项：aria-current=page 标明这是用户所在层级，标题未知时显示「房型详情」 -->
      <span aria-current="page">{{ detail?.name ?? '房型详情' }}</span>
    </nav>

    <!-- 异步区：统一接管加载中与失败重试，正常时渲染详情或未找到态 -->
    <AsyncSection :loading="loading" :error="errorMessage || null" :on-retry="loadDetail">
      <!-- 未找到态：房型已下线或所选人数超出上限时展示，给出返回列表的出口 -->
      <div v-if="!detail" class="room-detail-view__empty">
        <EmptyState
          title="未找到该房型"
          description="该房型可能已下线，或不支持所选入住人数。请返回房型列表查看其他房型。"
        />
        <!-- 返回列表按钮：保留原筛选条件，避免用户重新设置日期 -->
        <RouterLink :to="listTarget" class="room-detail__pill">返回房型列表</RouterLink>
      </div>

      <!-- 详情主体：图片画廊 + 房型信息 + 预订卡三段 -->
      <article v-else class="room-detail">
        <!-- 画廊区：大图舞台 + 缩略图列表 -->
        <section class="room-detail__gallery">
          <!-- 大图舞台：相对定位便于后续叠加控件，裁掉可能的溢出 -->
          <div class="room-detail__stage">
            <!-- 当前大图：alt 带房型名与序号，便于读屏用户区分多张图片 -->
            <img
              v-if="activeImage"
              class="room-detail__image"
              :src="activeImage"
              :alt="`${detail.name} · 图片 ${activeImageIndex + 1}`"
            />
            <!-- 无图占位：保持 16/10 比例，避免舞台高度塌陷 -->
            <p v-else class="room-detail__image-placeholder">暂无图片</p>
          </div>
          <!-- 缩略图条：仅当图片多于一张时展示，单图无需切换 -->
          <div v-if="detail.imageUrls.length > 1" class="room-detail__thumbs">
            <!-- 逐个渲染缩略图按钮：选中项加 is-active，点击切换大图 -->
            <button
              v-for="(image, index) in detail.imageUrls"
              :key="index"
              type="button"
              class="room-detail__thumb"
              :class="{ 'is-active': index === activeImageIndex }"
              :aria-label="`查看图片 ${index + 1}`"
              @click="activeImageIndex = index"
            >
              <!-- 缩略图本体：alt 置空，语义已由外层按钮的 aria-label 提供 -->
              <img :src="image" alt="" />
            </button>
          </div>
        </section>

        <!-- 房型信息区：标题、可售状态、简介、关键参数与设施 -->
        <section class="room-detail__info">
          <!-- 信息头部：标题块与可售状态角标左右分布 -->
          <header class="room-detail__header">
            <!-- 标题块：小标签 + 房型名 -->
            <div class="room-detail__heading">
              <!-- 小标签：标明这是「客房」栏目 -->
              <p class="room-detail__eyebrow">客房</p>
              <!-- 房型名称：详情页的 h1，页面主标题 -->
              <h1>{{ detail.name }}</h1>
            </div>
            <!-- 可售状态角标：仅当服务端返回 available 时展示，绿/红两态区分有无房 -->
            <span
              v-if="detail.available !== undefined"
              class="room-detail__status"
              :class="detail.available ? 'is-available' : 'is-soldout'"
            >
              {{ detail.available ? '可售' : '无房' }}
            </span>
          </header>

          <!-- 房型介绍：完整描述，详情页不做行数截断 -->
          <p class="room-detail__description">{{ detail.description }}</p>

          <!-- 关键参数：床型、人数上限、入住日期区间与（可选）入住人数 -->
          <dl class="room-detail__facts">
            <!-- 床型一项 -->
            <div class="room-detail__fact">
              <dt>床型</dt>
              <dd>{{ detail.bedType }}</dd>
            </div>
            <!-- 入住人数上限：帮助顾客判断是否够住 -->
            <div class="room-detail__fact">
              <dt>入住人数上限</dt>
              <dd>{{ detail.capacity }} 人</dd>
            </div>
            <!-- 入住日期区间：明确当前查看的是哪段日期的价格与可售状态 -->
            <div class="room-detail__fact">
              <dt>入住日期</dt>
              <dd>{{ checkinDate }} 至 {{ checkoutDate }}</dd>
            </div>
            <!-- 入住人数：仅当用户指定了人数时展示，避免出现「undefined 人」 -->
            <div v-if="guestCount !== undefined" class="room-detail__fact">
              <dt>入住人数</dt>
              <dd>{{ guestCount }} 人</dd>
            </div>
          </dl>

          <!-- 设施区块：aria-labelledby 关联内部 h2，读屏可播报区块名 -->
          <section class="room-detail__amenities" aria-labelledby="detail-amenities-heading">
            <!-- 设施小标题：与 section 的 aria-labelledby 对应 -->
            <h2 id="detail-amenities-heading">设施</h2>
            <!-- 设施标签列表：全部展示，不再像卡片那样截断 -->
            <ul>
              <!-- 逐个渲染设施名称，用名称本身作 key（同一房型内不重复） -->
              <li v-for="amenity in detail.amenities" :key="amenity">{{ amenity }}</li>
            </ul>
          </section>
        </section>

        <!-- 预订卡：价格、无房提示、联系方式与返回入口；aria-labelledby 关联内部 h2 -->
        <section class="room-detail__booking" aria-labelledby="detail-booking-heading">
          <!-- 预订卡标题：说明本区块是「价格 + 如何预订」 -->
          <h2 id="detail-booking-heading">参考价格与预订</h2>

          <!-- 价格区：主价格 + 参考总价 -->
          <div class="room-detail__price">
            <!-- 主价格行：金额与单位按基线对齐 -->
            <p class="room-detail__price-main">
              <span class="room-detail__price-amount">{{ priceText }}</span>
              <span class="room-detail__price-unit">每晚参考价</span>
            </p>
            <!-- 参考总价：有有效房晚数时展示日期区间、晚数与总额 -->
            <p v-if="totalText" class="room-detail__price-note">
              {{ checkinDate }} 至 {{ checkoutDate }} · {{ nights }} 晚参考 {{ totalText }}
            </p>
          </div>

          <!-- 无房提示：明确告知所选日期已售罄，role=status 让读屏播报 -->
          <p v-if="detail.available === false" class="room-detail__soldout" role="status">
            所选日期无房，请调整日期或联系酒店确认。
          </p>

          <!-- 预订说明：引导用户联系酒店确认报价与安排（本版不支持下单） -->
          <p v-if="canContactHotel" class="room-detail__booking-note">
            请联系酒店确认报价和入住安排。
          </p>

          <!-- 联系方式列表：有任一联系方式时展示电话/邮箱/地址/服务时间 -->
          <dl v-if="canContactHotel" class="room-detail__contact">
            <!-- 电话项：tel: 链接便于移动端一键拨号 -->
            <div v-if="hotelProfile.contact.phone" class="room-detail__contact-item">
              <dt>电话</dt>
              <dd>
                <a :href="`tel:${hotelProfile.contact.phone}`">{{ hotelProfile.contact.phone }}</a>
              </dd>
            </div>
            <!-- 邮箱项：mailto: 链接便于直接发邮件咨询 -->
            <div v-if="hotelProfile.contact.email" class="room-detail__contact-item">
              <dt>邮箱</dt>
              <dd>
                <a :href="`mailto:${hotelProfile.contact.email}`">{{
                  hotelProfile.contact.email
                }}</a>
              </dd>
            </div>
            <!-- 地址项：纯文本展示，不生成外部地图链接 -->
            <div v-if="hotelProfile.contact.address" class="room-detail__contact-item">
              <dt>地址</dt>
              <dd>{{ hotelProfile.contact.address }}</dd>
            </div>
            <!-- 服务时间项：说明何时能联系到前台 -->
            <div v-if="hotelProfile.contact.serviceHours" class="room-detail__contact-item">
              <dt>服务时间</dt>
              <dd>{{ hotelProfile.contact.serviceHours }}</dd>
            </div>
          </dl>
          <!-- 兜底提示：完全没有联系方式时明确告知，而不是留白 -->
          <p v-else class="room-detail__booking-note">酒店联系方式暂未提供。</p>

          <!-- 操作区：返回房型列表（深色描边胶囊按钮，适配深底预订卡） -->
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
/* 页面根容器：纵向排列面包屑与内容区 */
.room-detail-view {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* 面包屑：允许换行，窄屏不至于横向溢出 */
.room-detail-view__breadcrumb {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--font-size-meta);
  color: var(--color-text-muted);
}

/* 面包屑链接：次级文字色 + 去下划线，比当前项弱 */
.room-detail-view__breadcrumb a {
  color: var(--color-text-secondary);
  text-decoration: none;
}

/* 面包屑链接悬停：转为墨绿，与全站链接反馈一致 */
.room-detail-view__breadcrumb a:hover {
  color: var(--color-brand);
  text-decoration: none;
}

/* 当前层级项：加深并加粗，明确「你在这里」 */
.room-detail-view__breadcrumb [aria-current='page'] {
  color: var(--color-text);
  font-weight: 600;
}

/* 未找到态：由 EmptyState 提供插画与文案，返回按钮居中排列 */
.room-detail-view__empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
}

/* 通用胶囊按钮 */
/* 主胶囊按钮：墨绿实底 + 米白字，作为主要行动入口 */
.room-detail__pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 42px;
  padding: 0 24px;
  font-size: var(--font-size-body-sm);
  font-weight: 600;
  color: var(--color-on-inverse);
  letter-spacing: 0.04em;
  background-color: var(--color-brand);
  border: 1px solid var(--color-brand);
  border-radius: var(--radius-pill);
  text-decoration: none;
  transition:
    background-color 0.15s ease,
    color 0.15s ease,
    border-color 0.15s ease;
}

/* 主胶囊按钮悬停：加深墨绿，给出按下前的反馈 */
.room-detail__pill:hover {
  color: var(--color-on-inverse);
  background-color: var(--color-brand-hover);
  border-color: var(--color-brand-hover);
  text-decoration: none;
}

/* 深底场景的次要胶囊按钮：透明底 + 半透明描边，适配预订卡的深色背景 */
.room-detail__pill--dark {
  color: var(--color-on-inverse);
  background-color: transparent;
  border-color: color-mix(in srgb, var(--color-on-inverse) 40%, transparent);
}

/* 深底次要按钮悬停：反转为金色实底深字，形成明确对比 */
.room-detail__pill--dark:hover {
  color: var(--color-text);
  background-color: var(--color-accent-highlight);
  border-color: var(--color-accent-highlight);
}

/* 详情主体栅格：移动端单列（仅间距），桌面端由媒体查询改为「画廊+信息 / 预订卡」两列 */
.room-detail {
  display: grid;
  gap: var(--space-4);
}

/* 图片画廊 */
/* 画廊卡片：白底描边 + 圆角阴影，overflow 裁掉图片与缩略图的溢出 */
.room-detail__gallery {
  overflow: hidden;
  background-color: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-card-large);
  box-shadow: var(--shadow-sm);
}

/* 大图舞台：相对定位 + 裁切，作为无处显示时的聚焦区域 */
.room-detail__stage {
  position: relative;
  overflow: hidden;
  background-color: var(--color-surface-subtle);
}

/* 大图：固定 16/10 比例 + cover 裁切，保证不同尺寸图片观感一致 */
.room-detail__image {
  width: 100%;
  aspect-ratio: 16 / 10;
  object-fit: cover;
}

/* 无图占位：保持同一比例，用斜纹底纹表示「暂无图片」 */
.room-detail__image-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  aspect-ratio: 16 / 10;
  font-family: var(--font-family-display);
  font-size: var(--font-size-body-sm);
  color: var(--color-text-muted);
  background:
    repeating-linear-gradient(
      45deg,
      color-mix(in srgb, var(--color-border-strong) 18%, transparent) 0 12px,
      transparent 12px 24px
    ),
    var(--color-surface-subtle);
}

/* 缩略图条：横向排列，图片多时允许横向滚动而不换行挤压 */
.room-detail__thumbs {
  display: flex;
  gap: var(--space-3);
  padding: var(--space-3);
  overflow-x: auto;
}

/* 缩略图按钮：固定 96px 宽，未被选中时半透明弱化 */
.room-detail__thumb {
  flex: 0 0 96px;
  padding: 0;
  overflow: hidden;
  background: none;
  border: 2px solid transparent;
  border-radius: var(--radius-control);
  cursor: pointer;
  opacity: 0.72;
  transition:
    border-color 0.15s ease,
    opacity 0.15s ease;
}

/* 缩略图悬停：提亮到完全不透明，提示可点击 */
.room-detail__thumb:hover {
  opacity: 1;
}

/* 选中的缩略图：金色描边 + 完全不透明，明确当前大图来源 */
.room-detail__thumb.is-active {
  border-color: var(--color-accent);
  opacity: 1;
}

/* 缩略图图片：块级 + 16/10 比例裁切，与缩略图按钮尺寸对齐 */
.room-detail__thumb img {
  display: block;
  width: 100%;
  aspect-ratio: 16 / 10;
  object-fit: cover;
}

/* 房型信息 */
/* 信息卡片：白底描边，纵向排列标题、简介、参数与设施 */
.room-detail__info {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-5) var(--space-4);
  background-color: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-card-large);
}

/* 信息头部：标题块与状态角标两端对齐，角标不参与收缩 */
.room-detail__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
}

/* 标题块小标签：金色小字 + 大字距，作为「客房」栏目提示 */
.room-detail__eyebrow {
  font-size: var(--font-size-caption);
  color: var(--color-accent);
  letter-spacing: 0.18em;
}

/* 房型名称：衬线大字号标题，页面视觉核心 */
.room-detail__heading h1 {
  margin-top: var(--space-1);
  font-family: var(--font-family-display);
  font-size: var(--font-size-display-sm);
  font-weight: 700;
  color: var(--color-text);
  letter-spacing: 0.03em;
}

/* 状态角标基础样式：胶囊形，flex 不收缩以免被长标题挤压 */
.room-detail__status {
  flex: 0 0 auto;
  padding: 4px 12px;
  font-size: var(--font-size-caption);
  font-weight: 600;
  letter-spacing: 0.06em;
  border: 1px solid transparent;
  border-radius: var(--radius-pill);
}

/* 可售角标：浅绿底 + 深绿字，传达正向信号 */
.room-detail__status.is-available {
  color: var(--tone-positive-fg);
  background-color: var(--tone-positive-bg);
  border-color: var(--tone-positive-border);
}

/* 无房角标：浅红底 + 酒红字，传达负向信号但不刺眼 */
.room-detail__status.is-soldout {
  color: var(--tone-neutral-fg);
  background-color: var(--tone-neutral-bg);
  border-color: var(--tone-neutral-border);
}

/* 房型介绍：限制约 48 字符宽的行长并放大字号，提升长文可读性 */
.room-detail__description {
  max-width: 48em;
  font-size: var(--font-size-body-sm);
  line-height: 1.85;
  color: var(--color-text-secondary);
}

/* 关键参数块：米色底 + 小圆角，与正文区分；移动端单列 */
.room-detail__facts {
  display: grid;
  gap: var(--space-3);
  padding: var(--space-4);
  margin: 0;
  background-color: var(--color-surface-subtle);
  border-radius: var(--radius-control);
}

/* 参数字段名：金色小字 + 字间距，作为弱化标签 */
.room-detail__fact dt {
  font-size: var(--font-size-caption);
  color: var(--color-accent);
  letter-spacing: 0.1em;
}

/* 参数字段值：深棕正文色，与标签形成主次对比 */
.room-detail__fact dd {
  margin: 2px 0 0;
  font-size: var(--font-size-body-sm);
  color: var(--color-text);
}

/* 设施小标题：衬线字体，与下方标签形成层级 */
.room-detail__amenities h2 {
  margin-bottom: var(--space-3);
  font-family: var(--font-family-display);
  font-size: var(--font-size-title-sm);
  font-weight: 700;
  color: var(--color-text);
  letter-spacing: 0.04em;
}

/* 设施列表：横向换行，去掉默认列表样式 */
.room-detail__amenities ul {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding: 0;
  margin: 0;
  list-style: none;
}

/* 单个设施标签：浅底细边的胶囊徽标 */
.room-detail__amenities li {
  padding: 4px 12px;
  font-size: var(--font-size-meta);
  color: var(--color-text-secondary);
  background-color: var(--color-surface-subtle);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-pill);
}

/* 预订卡：深棕底金字，与首页主视觉呼应 */
/* 预订卡容器：斜向深色渐变 + 右上暖光，形成「夜间前台」氛围 */
.room-detail__booking {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-5) var(--space-4);
  color: var(--color-on-inverse);
  background:
    radial-gradient(
      circle at 85% 8%,
      color-mix(in srgb, var(--color-accent-highlight) 16%, transparent),
      transparent 46%
    ),
    linear-gradient(
      160deg,
      color-mix(in srgb, var(--color-surface-inverse) 88%, var(--color-brand)) 0%,
      var(--color-surface-inverse) 60%,
      color-mix(in srgb, var(--color-surface-inverse) 80%, var(--color-brand)) 100%
    );
  border: 1px solid color-mix(in srgb, var(--color-on-inverse) 12%, transparent);
  border-radius: var(--radius-card-large);
  box-shadow: var(--shadow-md);
}

/* 预订卡标题：深底上的米白衬线字，保证对比度可读 */
.room-detail__booking h2 {
  font-family: var(--font-family-display);
  font-size: var(--font-size-title-sm);
  font-weight: 700;
  color: var(--color-on-inverse);
  letter-spacing: 0.04em;
}

/* 价格区：底部金色细线分隔，把价格与下方联系方式区分开 */
.room-detail__price {
  padding-bottom: var(--space-4);
  border-bottom: 1px solid color-mix(in srgb, var(--color-accent-highlight) 25%, transparent);
}

/* 主价格行：金额与单位按基线对齐 */
.room-detail__price-main {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
}

/* 金额数字：浅金大字号，是预订卡里最强的视觉焦点 */
.room-detail__price-amount {
  font-family: var(--font-family-display);
  font-size: var(--font-size-display-sm);
  font-weight: 700;
  line-height: 1.1;
  color: var(--color-accent-highlight);
}

/* 价格单位：半透明米色小字，弱化处理 */
.room-detail__price-unit {
  font-size: var(--font-size-meta);
  color: color-mix(in srgb, var(--color-on-inverse) 70%, transparent);
}

/* 参考总价说明：最小字号 + 更低透明度，属于辅助信息 */
.room-detail__price-note {
  margin-top: var(--space-2);
  font-size: var(--font-size-caption);
  color: color-mix(in srgb, var(--color-on-inverse) 68%, transparent);
}

/* 无房提示：酒红半透明底 + 左侧亮边条，在深底上仍然醒目 */
.room-detail__soldout {
  padding: var(--space-3);
  font-size: var(--font-size-meta);
  color: color-mix(in srgb, var(--color-danger) 18%, var(--color-on-inverse));
  background-color: color-mix(in srgb, var(--color-danger) 32%, transparent);
  border: 1px solid color-mix(in srgb, var(--color-danger) 45%, transparent);
  border-left: 3px solid color-mix(in srgb, var(--color-danger) 55%, var(--color-on-inverse));
  border-radius: var(--radius-control);
}

/* 预订说明与兜底提示：限制行宽，保证深底上的长句可读 */
.room-detail__booking-note {
  max-width: 44em;
  font-size: var(--font-size-meta);
  color: color-mix(in srgb, var(--color-on-inverse) 74%, transparent);
}

/* 联系方式列表：移动端单列，桌面端两列 */
.room-detail__contact {
  display: grid;
  gap: var(--space-3);
  margin: 0;
}

/* 联系类型标签：浅金小字 + 字间距，用于与内容区分层级 */
.room-detail__contact-item dt {
  font-size: var(--font-size-caption);
  color: var(--color-accent-highlight);
  letter-spacing: 0.12em;
}

/* 联系内容：米色正文 + 允许断词，长邮箱在深底卡片中也不会溢出 */
.room-detail__contact-item dd {
  margin: 2px 0 0;
  font-size: var(--font-size-meta);
  color: var(--color-on-inverse);
  word-break: break-word;
}

/* 可点击联系方式：金色半透明下划线暗示链接 */
.room-detail__contact-item dd a {
  color: var(--color-on-inverse);
  text-decoration: none;
  border-bottom: 1px solid color-mix(in srgb, var(--color-accent-highlight) 45%, transparent);
}

/* 联系链接悬停：提亮文字与下划线，明确可点击 */
.room-detail__contact-item dd a:hover {
  color: var(--color-on-inverse);
  border-bottom-color: var(--color-accent-highlight);
  text-decoration: none;
}

/* 操作区：允许换行，为后续增加按钮留出扩展空间 */
.room-detail__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding-top: var(--space-2);
}

/* 桌面端（≥768px）：加大内边距，参数与联系方式改为两列 */
@media (min-width: 768px) {
  /* 页面区块间距加大，桌面端更舒展 */
  .room-detail-view {
    gap: var(--space-5);
  }

  /* 信息卡与预订卡内边距放大 */
  .room-detail__info,
  .room-detail__booking {
    padding: var(--space-6);
  }

  /* 关键参数改为两列，缩短纵向长度 */
  .room-detail__facts {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  /* 联系方式改为两列 */
  .room-detail__contact {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

/* 宽屏（≥960px）：改为「左内容 / 右预订卡」两列，并用 grid-areas 精确摆放 */
@media (min-width: 960px) {
  /* 两列布局：左列内容较宽（1.7fr），右列预订卡较窄（0.9fr）且最小 300px */
  .room-detail {
    grid-template-columns: minmax(0, 1.7fr) minmax(300px, 0.9fr);
    grid-template-areas:
      'gallery booking'
      'info booking';
    align-items: start;
    gap: var(--space-6);
  }

  /* 画廊占据左上区域 */
  .room-detail__gallery {
    grid-area: gallery;
  }

  /* 信息卡占据左下区域 */
  .room-detail__info {
    grid-area: info;
  }

  /* 预订卡跨越右侧两行，并吸附在视口内，方便滚动看图时随时看到价格与联系入口 */
  .room-detail__booking {
    position: sticky;
    top: 92px;
    grid-area: booking;
  }

  /* 宽屏下房型名称放大，增强详情页的主标题气势 */
  .room-detail__heading h1 {
    font-size: var(--font-size-display-sm);
  }
}
</style>
