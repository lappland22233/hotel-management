<script setup lang="ts">
import { onMounted, ref } from 'vue'

defineEmits<{ close: [] }>()
const srcdoc = ref('')
const failed = ref(false)
const back = ref<HTMLButtonElement>()

async function loadGame() {
  failed.value = false
  try {
    const { gameDocument } = await import('../little-days/document')
    srcdoc.value = gameDocument()
  } catch {
    failed.value = true
  }
}

onMounted(() => {
  back.value?.focus()
  void loadGame()
})
</script>

<template>
  <main class="game">
    <header>
      <button ref="back" type="button" @click="$emit('close')">
        <span aria-hidden="true">←</span> 返回登录
      </button>
    </header>
    <iframe v-if="srcdoc" :srcdoc="srcdoc" title="像素小屋 · Little Days" />
    <p v-else-if="failed" role="alert">
      小屋加载失败。<button type="button" @click="loadGame">重试</button>
    </p>
    <p v-else role="status">正在打开小屋…</p>
  </main>
</template>

<style scoped>
.game {
  display: grid;
  grid-template-rows: auto 1fr;
  height: 100vh;
  height: 100dvh;
  background: #f7f7fa;
}
header {
  padding: 4px 16px;
  background: var(--color-surface);
  border-bottom: 1px solid var(--color-border);
}
button {
  padding: 8px;
  font: inherit;
  color: var(--color-brand);
  background: transparent;
  border: 0;
  cursor: pointer;
}
button:hover {
  text-decoration: underline;
}
iframe {
  width: 100%;
  height: 100%;
  border: 0;
}
p {
  place-self: center;
}
</style>
