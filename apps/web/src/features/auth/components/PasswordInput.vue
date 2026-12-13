<script setup lang="ts">
import { ref } from 'vue'
import { ElInput } from 'element-plus'
import eye from '../assets/eye.svg'
import eyeOff from '../assets/eye-off.svg'

const model = defineModel<string>({ required: true })
const visible = ref(false)
const props = defineProps<{ disabled: boolean; label?: string }>()
</script>

<template>
  <ElInput v-model="model" :disabled="props.disabled" :type="visible ? 'text' : 'password'">
    <template #suffix>
      <button
        class="password-toggle"
        type="button"
        :aria-label="(visible ? '隐藏' : '显示') + (props.label ?? '密码')"
        :disabled="props.disabled"
        @mousedown.prevent
        @click="visible = !visible"
      >
        <img :src="visible ? eyeOff : eye" alt="" />
      </button>
    </template>
  </ElInput>
</template>

<style scoped>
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

.password-toggle:hover {
  background: var(--el-color-primary-light-9);
}
</style>
