<!--
  App.vue —— 应用根组件

  职责：
  1. 作为整棵组件树的根，向内提供 Element Plus 的全局配置（locale）；
  2. 通过 RouterView 渲染当前路由匹配到的页面组件，是页面切换的唯一出口；
  3. 自身不承载业务逻辑与布局细节，业务由各 feature 目录下的页面实现。
-->
<script setup lang="ts">
// 引入 Element Plus 的全局配置组件：用于统一注入语言包、尺寸等全局配置项
import { ElConfigProvider } from 'element-plus'
// 引入简体中文语言包：使分页、日期选择、表单校验提示等内置文案显示为中文
import zhCn from 'element-plus/es/locale/lang/zh-cn'
// 全局渲染错误边界：渲染异常时展示可重试兜底页，而不是整页空白
import AppErrorBoundary from '@/shared/AppErrorBoundary.vue'
// 监听路由并同步场景主题；主题 token 定义在 styles/tokens.css
import { watch } from 'vue'
import { useRoute, RouterView } from 'vue-router'

// 引入路由视图组件，作为当前路由页面的渲染出口
// Element Plus 统一使用中文语言包
// 提升为常量便于模板中绑定，也方便后续需要按用户语言动态切换时改为响应式引用
const locale = zhCn
const route = useRoute()

// 把场景写到 <html data-surface>：Element 传送到 body 的弹层也会继承同一套 token
watch(
  () => route.meta.surface ?? 'admin',
  (surface) => {
    document.documentElement.dataset.surface = surface
  },
  { immediate: true },
)
</script>

<template>
  <ElConfigProvider :locale="locale">
    <!-- 路由出口由错误边界包裹：路由切换时自动清除错误态 -->
    <AppErrorBoundary :reset-key="route.fullPath">
      <RouterView />
    </AppErrorBoundary>
  </ElConfigProvider>
</template>
