/*
 * main.ts —— 前端应用启动入口
 *
 * 1. 创建 Vue 应用实例并挂载 App.vue；
 * 2. 注册 vue-router；
 * 3. 引入 Element Plus 组件样式与项目主题。页面显式导入组件，
 *    unplugin-vue-components 不会为这些导入注入样式，因此这里加载完整样式表。
 */
import { createApp } from 'vue'
import App from './App.vue'
import router from './router'

// 组件在脚本里显式导入，按需解析器看不到它们，必须加载完整组件样式。
import 'element-plus/dist/index.css'
// 服务式 API 不经过组件样式入口，继续显式引入。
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
