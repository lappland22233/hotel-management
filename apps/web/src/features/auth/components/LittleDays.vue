<script setup lang="ts">
/**
 * 「Little Days｜像素小屋」彩蛋页面。
 *
 * 登录页当输入特定的账号+密码组合（由 `little-days/entry` 判定）时不发起认证，
 * 而是打开这个隐藏小游戏：用完整文档字符串写进 iframe 的 srcdoc，实现与主应用样式隔离。
 * 游戏代码按需动态 import（打包成独立 chunk），不玩游戏的员工不会为它付出首屏体积；
 * 加载失败只显示「重试」，不抛出错误，避免影响登录可用性。
 */
// 引入 onMounted：挂载后自动聚焦返回按钮并开始加载游戏
import { onMounted, ref } from 'vue'

// 声明向外事件：close 表示用户点击「返回登录」，父组件据此切回登录表单
defineEmits<{ close: [] }>()
// 小游戏的完整 HTML 文档字符串；为空表示尚未加载完成
const srcdoc = ref('')
// 游戏加载是否失败：失败时展示错误提示与重试入口，而不是空白 iframe
const failed = ref(false)
// 「返回登录」按钮的 DOM 引用：用于挂载后立刻把焦点移过去，方便键盘用户
const back = ref<HTMLButtonElement>()

// 加载小游戏：动态引入文档构造函数并把结果写入 srcdoc，异常时降级为「加载失败」
async function loadGame() {
  // 每次加载先清空失败态，保证点「重试」后回到正常加载流程
  failed.value = false
  try {
    // 按需加载游戏文档生成模块：拆成独立 chunk，仅在真的进入彩蛋时才下载
    const { gameDocument } = await import('../little-days/document')
    // 生成完整 HTML 文档串，稍后整体交给 iframe srcdoc 渲染
    srcdoc.value = gameDocument()
  } catch {
    // 动态加载失败（网络/分包缺失）：只标记失败让模板显示重试，不向上抛错
    failed.value = true
  }
}

// 挂载钩子：先把焦点送到返回按钮（从登录页进来时键盘可达），再异步启动游戏加载
onMounted(() => {
  back.value?.focus()
  void loadGame()
})
</script>

<template>
  <main class="game">
    <!-- 顶部工具条：只放「返回登录」，让用户随时能退出彩蛋回到认证流程 -->
    <header>
      <!-- 返回登录按钮：点击后向父组件抛出 close 事件，由父组件切回登录表单 -->
      <button ref="back" type="button" @click="$emit('close')">
        <span aria-hidden="true">←</span> 返回登录
      </button>
    </header>
    <!-- 游戏画布：文档就绪后用 srcdoc 一次性写入，title 供读屏播报 iframe 用途 -->
    <iframe v-if="srcdoc" :srcdoc="srcdoc" title="像素小屋 · Little Days" />
    <!-- 加载失败分支：role="alert" 让读屏立即播报，并给出「重试」按钮重新加载 -->
    <p v-else-if="failed" role="alert">
      小屋加载失败。<button type="button" @click="loadGame">重试</button>
    </p>
    <!-- 加载中分支：role="status" 以低优先级播报，避免用户以为页面卡死 -->
    <p v-else role="status">正在打开小屋…</p>
  </main>
</template>

<style scoped>
/* 页面容器：上下两行（顶栏自适应 + 游戏区占满剩余），并处理移动端 100dvh 视口高度 */
.game {
  display: grid;
  grid-template-rows: auto 1fr;
  height: 100vh;
  height: 100dvh;
  background: var(--color-page-bg);
}
/* 顶部工具条：白底 + 下边框，与下方游戏区形成清晰分界 */
header {
  padding: 4px 16px;
  background: var(--color-surface);
  border-bottom: 1px solid var(--color-border);
}
/* 顶栏按钮：去掉默认样式，用品牌色文字与手型光标提示可点击 */
button {
  padding: 8px;
  font: inherit;
  color: var(--color-brand);
  background: transparent;
  border: 0;
  cursor: pointer;
}
/* 悬停/键盘聚焦时加下划线，强化「这是链接式按钮」的反馈 */
button:hover {
  text-decoration: underline;
}
/* 游戏 iframe：去掉边框并撑满游戏区，让像素画面完整铺开 */
iframe {
  width: 100%;
  height: 100%;
  border: 0;
}
/* 状态文案（加载中 / 加载失败）：在游戏区中央居中显示 */
p {
  place-self: center;
}
</style>
