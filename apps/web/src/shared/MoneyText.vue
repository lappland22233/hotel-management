<!--
  MoneyText.vue —— 金额展示组件（全站唯一金额出口）

  职责：
  1. 统一把「分」金额按币种格式化为货币文案；
  2. 支持把记录本币折算为顶栏选择的展示币种，并在跨币种时标注「按设置汇率估算」；
  3. 汇率缺失时绝不按 1:1 换算，回落本币并提示「未设置汇率」；
  4. 通过 data-* 属性暴露渲染结果，便于测试与线上排查。
-->
<script setup lang="ts">
/**
 * 金额展示组件。
 *
 * - 传输层金额一律是「分」，币种为 ISO 4217；本组件是本项目唯一的金额展示出口；
 * - 默认按记录自带币种展示；传入 `displayCurrency`（或顶栏选了展示币种）时按设置汇率折算，
 *   并标注「按设置汇率估算」；
 * - **汇率缺失时绝不按 1:1 换算**：回落为本币并提示「未设置汇率」；
 * - 金额已由服务端按当前汇率折算好时（报表 `converted`），调用方直接传入该币种金额并把
 *   `estimated` 置 true：不再用前端缓存的汇率重算，但仍保留「估算」标注。
 */
// 引入 computed：所有派生值（目标币种、换算结果、展示文案）都以计算属性实现，避免重复计算与状态不同步
import { computed } from 'vue'

// 换算与汇率状态：convertCents 做纯换算，useExchangeRates 读取全局展示币种偏好
import { convertCents, useExchangeRates } from './exchange-rates'
// 金额格式化：把整数分按币种渲染为本地化货币文案
import { formatCurrency } from './money'

// 组件属性：金额必填，其余可选
const props = defineProps<{
  /** 金额，单位「分」 */
  // 契约规定传输层是整数分，组件内部只做展示换算，不修改金额语义
  amountCents: number
  /** 记录本币，ISO 4217 三字母大写 */
  // 该笔金额在服务端存储所用的币种，也是换算的起点
  currency: string
  /** 目标展示币种；不传则使用顶栏的全局选择 */
  // 允许单点覆盖全局偏好（如报表按某币种固定展示）
  displayCurrency?: string | null
  /**
   * 强制标注「按设置汇率估算」。
   * 用于金额已经由服务端折算到目标币种的场景：此时无需前端换算，展示的仍是估算值。
   */
  // 默认关闭；为 true 时不重算但保留「估算」提示，避免误导用户以为是精确值
  estimated?: boolean
}>()

// 读取全局汇率与展示偏好状态（响应式）：顶栏切换币种时本组件会自动重新渲染
const rates = useExchangeRates()

/** 生效的目标币种：显式 prop 优先，其次全局选择 */
// null 表示「按记录本币展示」，此时不触发跨币种换算
const targetCurrency = computed(() => props.displayCurrency || rates.displayCurrency || null)

// 换算计算结果：把源金额与源币种折算到目标币种，可能返回 native/converted/missing
const conversion = computed(() =>
  convertCents(props.amountCents, props.currency, targetCurrency.value),
)

/** 跨币种换算过，或调用方声明该金额是服务端折算估算值时，都加「估算」标注 */
// 两种情况都意味着展示值不是精确入账金额，需要明确告知用户
const estimated = computed(() => conversion.value.kind === 'converted' || props.estimated === true)
// 是否缺少汇率：为真时金额按本币展示，并提示用户去配置汇率
const missingRate = computed(() => conversion.value.kind === 'missing')

// 最终展示文案：缺失汇率时用本币金额；否则用换算后的金额与币种
const displayText = computed(() => {
  // 取当前换算结果
  const result = conversion.value
  // 缺汇率分支：必须回落本币，绝不按 1:1 换算，避免展示错误金额
  if (result.kind === 'missing') {
    // 用原始金额与记录本币格式化
    return formatCurrency(props.amountCents, props.currency)
  }
  // 正常分支：金额与币种取自换算结果（native 时即原始值）
  return formatCurrency(result.amountCents, result.currency)
})

// 记录本币：用于缺失汇率时的提示文案与 data 属性，避免模板中反复读取 props
const nativeCurrency = computed(() => props.currency)

/** 数据属性便于测试与排查，不参与业务逻辑 */
// 实际渲染出的币种：缺汇率时为本币，否则为换算结果币种
const renderedCurrency = computed(() =>
  missingRate.value ? nativeCurrency.value : conversion.value.currency,
)
</script>

<template>
  <span
    class="money-text"
    :data-currency="renderedCurrency"
    :data-native-currency="nativeCurrency"
    :data-estimated="estimated ? 'true' : 'false'"
    :data-missing-rate="missingRate ? 'true' : 'false'"
  >
    <!-- 金额文本：按币种格式化的可读货币文案 -->
    <span class="money-text__amount">{{ displayText }}</span>
    <!-- 估算标注：发生了跨币种换算或调用方声明服务端折算，提示用户该值非精确入账金额 -->
    <span v-if="estimated" class="money-text__note">按设置汇率估算</span>
    <!-- 缺汇率提示：明确告知当前按本币显示，引导用户去设置汇率（绝不能沉默按 1:1 折算） -->
    <span v-else-if="missingRate" class="money-text__note money-text__note--warn">
      未设置汇率，暂按 {{ nativeCurrency }} 显示
    </span>
  </span>
</template>

<style scoped>
/* 容器：内联弹性布局，使金额与标注可同行排列，空间不足时整体换行 */
.money-text {
  /* 内联 flex，便于嵌在文本流中且保持对齐能力 */
  display: inline-flex;
  /* 允许子元素换行，窄容器下标注会落到下一行而不溢出 */
  flex-wrap: wrap;
  /* 以基线对齐，保证金额与标注文字底部对齐更自然 */
  align-items: baseline;
  /* 金额与标注之间留最小间距 */
  gap: var(--space-1);
}

/* 金额本体：等宽数字 + 不换行，保证表格列中金额对齐且不被拆断 */
.money-text__amount {
  /* 表格数字等宽，多行金额纵向对齐更整齐 */
  font-variant-numeric: tabular-nums;
  /* 禁止在货币符号与数字之间换行 */
  white-space: nowrap;
}

/* 标注文字：弱化的次要信息，使用小字号且不换行 */
.money-text__note {
  /* 次要文字色，降低视觉权重以免干扰金额读数 */
  color: var(--color-text-muted);
  /* 小一号正文字号，适合说明性标注 */
  font-size: var(--font-size-body-sm);
  /* 保持短语整体不换行，避免「按设置汇率 / 估算」被拆开 */
  white-space: nowrap;
}

/* 警示型标注（缺汇率）：用状态色提醒需要处理配置问题 */
.money-text__note--warn {
  /* 复用主题中的「清洁中」状态色作为警示色，保持全站状态色一致 */
  color: var(--color-status-cleaning);
}
</style>
