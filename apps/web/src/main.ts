/*
 * main.ts —— 前端应用启动入口
 *
 * 1. 创建 Vue 应用实例并挂载 App.vue；
 * 2. 注册 vue-router；
 * 3. 引入主题入口与服务式 API 样式（组件样式由 unplugin-vue-components 按需注入）。
 */
import { createApp } from 'vue'
import App from './App.vue'
import router from './router'

// 服务式 API 不经过模板组件解析，需显式引入对应样式
import 'element-plus/es/components/message/style/css'
import 'element-plus/es/components/message-box/style/css'
// 项目自定义主题（tokens/base/element 约束），需在组件样式之后保持语义覆盖
import './styles/theme.css'

const app = createApp(App)
// 最外层兜底：错误边界无法捕获的异常至少进入控制台，便于排查
app.config.errorHandler = (error, _instance, info) => {
  console.error('[unhandled]', info, error)
}
app.use(router)
app.mount('#app')
