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
import { computed } from 'vue'

import { convertCents, useExchangeRates } from './exchange-rates'
import { formatCurrency } from './money'

const props = defineProps<{
  /** 金额，单位「分」 */
  amountCents: number
  /** 记录本币，ISO 4217 三字母大写 */
  currency: string
  /** 目标展示币种；不传则使用顶栏的全局选择 */
  displayCurrency?: string | null
  /**
   * 强制标注「按设置汇率估算」。
   * 用于金额已经由服务端折算到目标币种的场景：此时无需前端换算，展示的仍是估算值。
   */
  estimated?: boolean
}>()

const rates = useExchangeRates()

/** 生效的目标币种：显式 prop 优先，其次全局选择 */
const targetCurrency = computed(() => props.displayCurrency || rates.displayCurrency || null)

const conversion = computed(() =>
  convertCents(props.amountCents, props.currency, targetCurrency.value),
)

/** 跨币种换算过，或调用方声明该金额是服务端折算估算值时，都加「估算」标注 */
const estimated = computed(() => conversion.value.kind === 'converted' || props.estimated === true)
const missingRate = computed(() => conversion.value.kind === 'missing')

const displayText = computed(() => {
  const result = conversion.value
  if (result.kind === 'missing') {
    return formatCurrency(props.amountCents, props.currency)
  }
  return formatCurrency(result.amountCents, result.currency)
})

const nativeCurrency = computed(() => props.currency)

/** 数据属性便于测试与排查，不参与业务逻辑 */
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
    <span class="money-text__amount">{{ displayText }}</span>
    <span v-if="estimated" class="money-text__note">按设置汇率估算</span>
    <span v-else-if="missingRate" class="money-text__note money-text__note--warn">
      未设置汇率，暂按 {{ nativeCurrency }} 显示
    </span>
  </span>
</template>

<style scoped>
.money-text {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--space-1);
}

.money-text__amount {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.money-text__note {
  color: var(--color-text-muted);
  font-size: var(--font-size-body-sm);
  white-space: nowrap;
}

.money-text__note--warn {
  color: var(--color-status-cleaning);
}
</style>
