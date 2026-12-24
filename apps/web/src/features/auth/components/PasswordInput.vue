<script setup lang="ts">
/**
 * 密码输入框（登录 / 注册 / 重置密码共用）。
 *
 * 在 Element Plus 的 ElInput 右侧插槽里放一个「显示/隐藏密码」按钮：
 * - 用 defineModel 直接双向绑定父组件的密码字符串，父组件无需额外处理事件；
 * - 内部 visible 只控制 type 在 password / text 之间切换，不改变真实取值；
 * - disabled 透传到输入框与切换按钮，提交中禁止用户改动密码；
 * - label 用于拼出更准确的读屏文案（如「显示确认密码」）。
 */
// 引入 Vue 的 ref：保存密码当前是否明文显示
import { ref } from 'vue'
// 引入 Element Plus 输入框与图标容器：复用其样式、校验态与插槽能力
import { ElIcon, ElInput } from 'element-plus'
// 功能图标统一使用 Element Plus 图标集，不再为每个页面手绘独立 SVG
import { Hide, View } from '@element-plus/icons-vue'

// 双向绑定的密码值：required 表示父组件必须用 v-model 传入字符串
const model = defineModel<string>({ required: true })
// 密码是否以明文展示；默认 false，即进入页面时密码始终是遮蔽状态
const visible = ref(false)
// 组件 props：disabled 控制提交中禁用，label 用于拼接读屏按钮文案（如「确认密码」）
const props = defineProps<{ disabled: boolean; label?: string }>()
</script>

<template>
  <ElInput v-model="model" :disabled="props.disabled" :type="visible ? 'text' : 'password'">
    <!-- 输入框右侧后缀插槽：放置显隐切换按钮 -->
    <template #suffix>
      <!-- 显隐切换按钮：aria-label 随状态在「显示/隐藏 + 密码名」间切换，读屏可感知当前动作 -->
      <button
        class="password-toggle"
        type="button"
        :aria-label="(visible ? '隐藏' : '显示') + (props.label ?? '密码')"
        :disabled="props.disabled"
        @mousedown.prevent
        @click="visible = !visible"
      >
        <!-- 图标随状态互换：遮蔽时显示 View（点击可看），明文时显示 Hide；图标对读屏隐藏 -->
        <ElIcon aria-hidden="true">
          <Hide v-if="visible" />
          <View v-else />
        </ElIcon>
      </button>
    </template>
  </ElInput>
</template>

<style scoped>
/* 切换按钮：44×44 满足触控最小点击区，居中放置图标并去掉默认按钮外观 */
.password-toggle {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  margin-right: -12px;
  padding: 0;
  border: none;
  border-radius: var(--radius-container);
  background: transparent;
  cursor: pointer;
}

/* 悬停态：用主色浅底提示该图标可点击，同时不干扰输入框整体视觉 */
.password-toggle:hover {
  background: var(--el-color-primary-light-9);
}
</style>
