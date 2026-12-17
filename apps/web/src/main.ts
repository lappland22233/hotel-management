/*
 * main.ts —— 前端应用启动入口
 *
 * 模块职责：
 * 1. 创建 Vue 应用实例，挂载根组件 App.vue；
 * 2. 注册全局插件：Element Plus 组件库与 vue-router 路由；
 * 3. 引入全局样式（组件库样式 + 项目主题样式），保证与组件库 DOM 结构配套；
 * 4. 挂载到 index.html 中的 #app 节点，完成首屏渲染。
 */

// 从 vue 引入应用工厂函数 createApp，用于创建独立的应用实例（便于测试与多实例隔离）
import { createApp } from 'vue'
// 引入 Element Plus 组件库主入口，注册后全局可用 <el-*> 系列组件
import ElementPlus from 'element-plus'

// 引入根组件 App.vue：它内部通过 RouterView 承载所有页面
import App from './App.vue'
// 引入路由实例（默认导出），路由表、守卫等逻辑都在 router 目录内完成
import router from './router'

// 引入 Element Plus 的完整样式文件；必须先于项目主题样式，项目样式才能覆盖组件库默认外观
import 'element-plus/dist/index.css'
// 引入项目自定义主题样式（CSS 变量、布局基础样式等）
import './styles/theme.css'

// 基于根组件创建应用实例，后续所有插件注册与挂载都作用于该实例
const app = createApp(App)

// 注册 Element Plus：使全量组件、指令（如 v-loading）在任意组件模板中可直接使用
app.use(ElementPlus)
// 注册路由：使应用具备多页面能力，并触发首次导航与路由守卫
app.use(router)
// 挂载到 index.html 的 #app 容器，挂载后应用正式运行并渲染首屏
app.mount('#app')
